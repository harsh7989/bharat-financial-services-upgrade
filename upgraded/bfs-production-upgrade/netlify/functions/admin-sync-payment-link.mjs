import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';

const currentEnvironment = () => process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';
const cashfreeBase = () => currentEnvironment() === 'production'
  ? 'https://api.cashfree.com/pg'
  : 'https://sandbox.cashfree.com/pg';

function cleanPhone(value) {
  const digits = String(value || '').replace(/\\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}
function validateCustomer(linkCustomer, target) {
  const providerEmail = String(linkCustomer?.customer_email || '').trim().toLowerCase();
  const providerPhone = cleanPhone(linkCustomer?.customer_phone);
  const targetEmail = String(target.email || '').trim().toLowerCase();
  const targetPhone = cleanPhone(target.mobile);

  if (providerEmail && targetEmail && providerEmail !== targetEmail) {
    throw Object.assign(new Error('Cashfree link email does not match the selected record. Check the link and applicant details.'), { status: 409 });
  }
  if (providerPhone && targetPhone && providerPhone !== targetPhone) {
    throw Object.assign(new Error('Cashfree link mobile number does not match the selected record. Check the link and applicant details.'), { status: 409 });
  }
  return {
    emailMatched: Boolean(providerEmail && targetEmail && providerEmail === targetEmail),
    phoneMatched: Boolean(providerPhone && targetPhone && providerPhone === targetPhone),
    providerEmailPresent: Boolean(providerEmail),
    providerPhonePresent: Boolean(providerPhone),
  };
}

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin']);
    const body = await parseJson(request);
    const targetType = String(body?.targetType || '');
    const targetId = String(body?.targetId || '').trim();
    const linkId = String(body?.linkId || '').trim();
    const confirmUnique = body?.confirmUniqueLink === true;

    if (!['application', 'lead'].includes(targetType)) return badRequest('Choose a CSC application or customer lead.');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(targetId)) return badRequest('Enter a valid record ID.');
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(linkId)) return badRequest('Enter the Cashfree Link ID (not the public payment URL).');
    if (!confirmUnique) return badRequest('Confirm that this is a unique link assigned only to this person.');
    if (!process.env.CASHFREE_CLIENT_ID || !process.env.CASHFREE_CLIENT_SECRET) {
      return json(503, { error: 'Cashfree server credentials have not been configured.' });
    }

    const environment = currentEnvironment();
    const linkRef = db.collection('externalPaymentLinks').doc(linkId);
    const priorLinkSnap = await linkRef.get();
    if (priorLinkSnap.exists) {
      const prior = priorLinkSnap.data();
      if (prior.targetType !== targetType || prior.targetId !== targetId) {
        return json(409, { error: 'This Cashfree Link ID is already associated with another record. A payment link cannot be reassigned.' });
      }
      if (prior.environment && prior.environment !== environment) {
        return json(409, { error: 'This link was first recorded in a different Cashfree environment.' });
      }
    }

    const targetRef = targetType === 'application'
      ? db.collection('agentApplications').doc(targetId)
      : db.collection('leads').doc(targetId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) return badRequest(targetType === 'application' ? 'CSC application not found.' : 'Customer lead not found.', 404);
    const target = targetSnap.data();

    let internalPaymentStatus = '';
    if (targetType === 'application') {
      if (target.externalPaymentLinkId && target.externalPaymentLinkId !== linkId &&
          ['PENDING', 'PARTIAL', 'PAID', 'DUPLICATE_PAID'].includes(String(target.externalPaymentStatus || ''))) {
        return json(409, { error: 'Another Cashfree payment link is already active or paid for this application.' });
      }
      const internalOrderId = target.paymentOrderId || target.currentOrderId;
      if (internalOrderId) {
        const internalPaymentSnap = await db.collection('payments').doc(String(internalOrderId)).get();
        internalPaymentStatus = internalPaymentSnap.exists ? String(internalPaymentSnap.data().status || '') : '';
        if (['CREATING', 'CREATE_UNKNOWN', 'PENDING'].includes(internalPaymentStatus)) {
          return json(409, { error: 'An existing Cashfree checkout is still pending for this application. Resolve it before attaching another payment link.' });
        }
      }
    }

    let expectedAmount;
    if (targetType === 'application') {
      const settingSnap = await db.collection('settings').doc('registration').get();
      expectedAmount = Number(target.registrationFee ?? settingSnap.data()?.fee ?? 499);
    } else {
      expectedAmount = Number(body?.expectedAmount);
    }
    if (!Number.isFinite(expectedAmount) || expectedAmount < 1 || expectedAmount > 10000) {
      return badRequest(targetType === 'lead'
        ? 'Enter an expected amount between ₹1 and ₹10,000 for this lead.'
        : 'The configured registration fee is invalid.');
    }

    const providerResponse = await fetch(`${cashfreeBase()}/links/${encodeURIComponent(linkId)}`, {
      headers: {
        'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
        'x-client-id': process.env.CASHFREE_CLIENT_ID,
        'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
      },
    });
    const link = await providerResponse.json().catch(() => ({}));
    if (providerResponse.status === 404) return badRequest('Cashfree could not find this Link ID in the currently configured environment.', 404);
    if (!providerResponse.ok) {
      console.error('Cashfree payment-link lookup failed', providerResponse.status, link?.code || link?.message || '');
      return json(502, { error: 'Cashfree could not verify this payment link. Check the Link ID and Cashfree environment.' });
    }

    if (String(link.link_id || '') !== linkId) return json(502, { error: 'Cashfree returned a different Link ID. No payment record was changed.' });
    if (String(link.link_currency || '').toUpperCase() !== 'INR') return badRequest('Only INR Cashfree payment links can be reconciled here.', 422);

    const linkAmount = Number(link.link_amount);
    const amountPaid = Number(link.link_amount_paid || 0);
    if (!Number.isFinite(linkAmount) || linkAmount <= 0 || !Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > 100000000) {
      return json(502, { error: 'Cashfree returned invalid payment-link amounts.' });
    }
    if (linkAmount + 0.01 < expectedAmount) {
      return badRequest('The Cashfree link amount is below the expected amount for this record. Create a link for at least ₹' + expectedAmount + '.', 422);
    }
    if (targetType === 'application' && link.link_partial_payments === true) {
      return badRequest('CSC registration links must require one full payment. Disable partial payments in Cashfree before attaching this link.', 422);
    }

    // Fetch the paid orders as well as the link summary. A reusable link with
    // multiple successful orders cannot be safely attributed to one person.
    const ordersResponse = await fetch(`${cashfreeBase()}/links/${encodeURIComponent(linkId)}/orders?status=PAID`, {
      headers: {
        'x-api-version': process.env.CASHFREE_API_VERSION || '2023-08-01',
        'x-client-id': process.env.CASHFREE_CLIENT_ID,
        'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
      },
    });
    const paidOrders = await ordersResponse.json().catch(() => null);
    if (!ordersResponse.ok || !Array.isArray(paidOrders)) {
      console.error('Cashfree payment-link orders lookup failed', ordersResponse.status);
      return json(502, { error: 'Cashfree could not verify the transactions behind this link. No payment record was changed.' });
    }
    if (amountPaid > 0 && paidOrders.length === 0) {
      return json(502, { error: 'Cashfree reports money received but returned no successful orders. Ask the administrator to check the Cashfree dashboard.' });
    }
    let paidOrderTotal = 0;
    const paidOrderMatches = [];
    for (const paidOrder of paidOrders) {
      if (String(paidOrder.order_status || '').toUpperCase() !== 'PAID') {
        return json(502, { error: 'Cashfree returned a non-paid order in its paid-order list.' });
      }
      if (paidOrder.order_currency && String(paidOrder.order_currency).toUpperCase() !== 'INR') {
        return badRequest('Only INR Cashfree transactions can be reconciled here.', 422);
      }
      const orderAmount = Number(paidOrder.order_amount);
      if (!Number.isFinite(orderAmount) || orderAmount <= 0) {
        return json(502, { error: 'Cashfree returned an invalid paid-order amount.' });
      }
      paidOrderTotal += orderAmount;
      const customerMatch = validateCustomer(paidOrder.customer_details || link.customer_details, target);
      if ((target.email || target.mobile) && !customerMatch.emailMatched && !customerMatch.phoneMatched) {
        return json(409, { error: 'A successful payment on this link does not match the selected person’s email or mobile number. It may be a shared link.' });
      }
      paidOrderMatches.push(customerMatch);
    }
    if (amountPaid > 0 && Math.abs(paidOrderTotal - amountPaid) >= 0.02) {
      return json(502, { error: 'Cashfree link total does not match the sum of its successful orders. No payment record was changed.' });
    }
    const paidOrder = paidOrders[0] || null;
    const match = paidOrderMatches.length
      ? {
          emailMatched: paidOrderMatches.some(x=>x.emailMatched),
          phoneMatched: paidOrderMatches.some(x=>x.phoneMatched),
          providerEmailPresent: paidOrderMatches.some(x=>x.providerEmailPresent),
          providerPhonePresent: paidOrderMatches.some(x=>x.providerPhonePresent),
          paidOrderCount: paidOrderMatches.length,
        }
      : validateCustomer(link.customer_details, target);
    const linkStatus = String(link.link_status || 'UNKNOWN').toUpperCase();
    const fullyPaid = linkStatus === 'PAID' || amountPaid >= linkAmount - 0.01;
    const status = fullyPaid
      ? 'PAID'
      : amountPaid > 0
        ? 'PARTIAL'
        : ['EXPIRED', 'CANCELLED'].includes(linkStatus) ? linkStatus : 'PENDING';
    const amountComparison = amountPaid > expectedAmount + 0.01
      ? 'OVERPAID'
      : amountPaid + 0.01 < expectedAmount
        ? 'UNDERPAID'
        : 'MATCHED';
    const eligibleForApplicationPayment = fullyPaid && amountPaid >= expectedAmount - 0.01;

    const result = await db.runTransaction(async tx => {
      const freshLinkSnap = await tx.get(linkRef);
      const freshTargetSnap = await tx.get(targetRef);
      if (!freshTargetSnap.exists) throw Object.assign(new Error('The selected record no longer exists.'), { status: 404 });
      if (freshLinkSnap.exists) {
        const prior = freshLinkSnap.data();
        if (prior.targetType !== targetType || prior.targetId !== targetId) {
          throw Object.assign(new Error('This Cashfree Link ID is already associated with another record.'), { status: 409 });
        }
      }

      const freshTarget = freshTargetSnap.data();
      let finalStatus = status;
      let duplicatePayment = false;

      if (targetType === 'application') {
        const existingExternalLinkId = String(freshTarget.externalPaymentLinkId || '');
        const internalOrderId = freshTarget.paymentOrderId || freshTarget.currentOrderId;
        const internalPaymentSnap = internalOrderId
          ? await tx.get(db.collection('payments').doc(String(internalOrderId)))
          : null;
        const internalAlreadyPaid = Boolean(internalPaymentSnap?.exists &&
          ['SUCCESS', 'DUPLICATE_PAID'].includes(String(internalPaymentSnap.data().status || '')));
        const alreadyPaid = internalAlreadyPaid || [
          'manual_verification_pending',
          'additional_information_requested',
          'payment_completed',
          'approved',
          'rejected',
        ].includes(String(freshTarget.status || ''));
        if (eligibleForApplicationPayment &&
            (internalAlreadyPaid || (alreadyPaid && existingExternalLinkId !== linkId))) {
          duplicatePayment = true;
          finalStatus = 'DUPLICATE_PAID';
        }

        const paymentData = {
          linkId,
          targetType,
          targetId,
          environment,
          linkStatus,
          linkAmount,
          amountPaid,
          paidOrderId: paidOrder?.order_id || null,
          paidOrderAmount: Number(paidOrder?.order_amount || 0),
          currency: 'INR',
          expectedAmount,
          amountComparison,
          status: finalStatus,
          partialPaymentsEnabled: Boolean(link.link_partial_payments),
          targetName: String(freshTarget.fullName || freshTarget.name || '').slice(0, 100),
          purpose: String(link.link_purpose || '').slice(0, 200),
          paymentUrl: String(link.link_url || '').slice(0, 500),
          customerName: String(link.customer_details?.customer_name || '').slice(0, 100),
          customerEmail: String(link.customer_details?.customer_email || '').slice(0, 160),
          customerPhone: String(link.customer_details?.customer_phone || '').slice(0, 30),
          customerMatch: match,
          uniqueLinkConfirmedByUid: admin.uid,
          uniqueLinkConfirmedAt: FieldValue.serverTimestamp(),
          lastSyncedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          ...(priorLinkSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
        };
        tx.set(linkRef, paymentData, { merge: true });

        if (!duplicatePayment) {
          const next = {
            externalPaymentLinkId: linkId,
            externalPaymentStatus: finalStatus,
            externalPaymentAmountPaid: amountPaid,
            externalPaymentExpectedAmount: expectedAmount,
            externalPaymentAmountComparison: amountComparison,
            updatedAt: FieldValue.serverTimestamp(),
          };
          if (eligibleForApplicationPayment) {
            if (freshTarget.status === 'payment_pending') {
              next.status = 'manual_verification_pending';
            }
            next.automaticVerification = {
              ...(freshTarget.automaticVerification || {}),
              paymentVerified: true,
              checkedAt: FieldValue.serverTimestamp(),
            };
          } else if (existingExternalLinkId === linkId) {
            next.automaticVerification = {
              ...(freshTarget.automaticVerification || {}),
              paymentVerified: false,
              checkedAt: FieldValue.serverTimestamp(),
            };
          }
          tx.update(targetRef, next);
        } else {
          tx.create(db.collection('notifications').doc(), {
            recipientRole: 'admin',
            recipientUid: null,
            title: 'Duplicate external payment detected',
            message: `Cashfree link ${linkId} received ₹${amountPaid}, but application ${targetId} is already marked paid. Review for possible refund.`,
            applicationId: targetId,
            createdAt: FieldValue.serverTimestamp(),
            read: false,
          });
        }
      } else {
        const currentPayment = freshTarget.externalPayment || null;
        if (currentPayment?.linkId && currentPayment.linkId !== linkId) {
          throw Object.assign(new Error('This lead already has a different external payment link recorded.'), { status: 409 });
        }
        const paymentData = {
          linkId,
          targetType,
          targetId,
          environment,
          linkStatus,
          linkAmount,
          amountPaid,
          currency: 'INR',
          expectedAmount,
          amountComparison,
          status,
          partialPaymentsEnabled: Boolean(link.link_partial_payments),
          targetName: String(freshTarget.fullName || freshTarget.name || '').slice(0, 100),
          purpose: String(link.link_purpose || '').slice(0, 200),
          paymentUrl: String(link.link_url || '').slice(0, 500),
          customerName: String(link.customer_details?.customer_name || '').slice(0, 100),
          customerEmail: String(link.customer_details?.customer_email || '').slice(0, 160),
          customerPhone: String(link.customer_details?.customer_phone || '').slice(0, 30),
          customerMatch: match,
          uniqueLinkConfirmedByUid: admin.uid,
          lastSyncedAt: FieldValue.serverTimestamp(),
        };
        tx.set(linkRef, { ...paymentData, createdAt: priorLinkSnap.exists ? (priorLinkSnap.data().createdAt || FieldValue.serverTimestamp()) : FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.update(targetRef, {
          externalPayment: {
            linkId,
            status,
            linkStatus,
            linkAmount,
            amountPaid,
            expectedAmount,
            amountComparison,
            paymentUrl: paymentData.paymentUrl,
            lastSyncedAt: FieldValue.serverTimestamp(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {
        status: finalStatus,
        linkStatus,
        linkAmount,
        amountPaid,
        expectedAmount,
        amountComparison,
        targetPaymentVerified: targetType === 'application' && eligibleForApplicationPayment && !duplicatePayment,
        duplicatePayment,
      };
    });

    await audit(admin, 'cashfree.payment-link.synced', targetType === 'application' ? 'agentApplication' : 'lead', targetId, {
      linkId,
      status: result.status,
      linkAmount,
      amountPaid,
      expectedAmount,
      environment,
    });

    return json(200, {
      ok: true,
      targetType,
      targetId,
      linkId,
      environment,
      ...result,
    });
  } catch (error) {
    console.error('admin-sync-payment-link', error);
    return json(errorStatus(error), { error: error.message || 'Could not sync Cashfree payment link.' });
  }
};
