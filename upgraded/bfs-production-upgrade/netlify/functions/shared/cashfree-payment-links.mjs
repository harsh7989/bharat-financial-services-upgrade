import { db, FieldValue } from './admin.mjs';

const currentEnvironment = () => process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';
const cashfreeBase = () => currentEnvironment() === 'production'
  ? 'https://api.cashfree.com/pg'
  : 'https://sandbox.cashfree.com/pg';

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function cleanPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}
function validateCustomer(linkCustomer, target) {
  const providerEmail = String(linkCustomer?.customer_email || '').trim().toLowerCase();
  const providerPhone = cleanPhone(linkCustomer?.customer_phone);
  const targetEmail = String(target.email || '').trim().toLowerCase();
  const targetPhone = cleanPhone(target.mobile);

  if (providerEmail && targetEmail && providerEmail !== targetEmail) {
    throw httpError('Cashfree link email does not match the selected record.', 409);
  }
  if (providerPhone && targetPhone && providerPhone !== targetPhone) {
    throw httpError('Cashfree link mobile number does not match the selected record.', 409);
  }
  return {
    emailMatched: Boolean(providerEmail && targetEmail && providerEmail === targetEmail),
    phoneMatched: Boolean(providerPhone && targetPhone && providerPhone === targetPhone),
    providerEmailPresent: Boolean(providerEmail),
    providerPhonePresent: Boolean(providerPhone),
  };
}

async function cashfreeGet(path) {
  if (!process.env.CASHFREE_CLIENT_ID || !process.env.CASHFREE_CLIENT_SECRET) {
    throw httpError('Cashfree server credentials have not been configured.', 503);
  }
  const response = await fetch(cashfreeBase() + path, {
    headers: {
      'x-api-version': process.env.CASHFREE_PAYMENT_LINK_API_VERSION || '2026-01-01',
      'x-client-id': process.env.CASHFREE_CLIENT_ID,
      'x-client-secret': process.env.CASHFREE_CLIENT_SECRET,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 404) throw httpError('Cashfree could not find this Link ID in the configured environment.', 404);
  if (!response.ok) {
    console.error('Cashfree payment-link API failed', response.status, payload?.code || payload?.message || '');
    throw httpError('Cashfree could not verify this payment link. Try syncing again shortly.', 502);
  }
  return payload;
}

export async function reconcileCashfreePaymentLink({
  linkId,
  targetType,
  targetId,
  expectedAmount,
  confirmedByUid = null,
  allowCreate = false,
  eventKey = null,
}) {
  const environment = currentEnvironment();
  const linkRef = db.collection('externalPaymentLinks').doc(linkId);
  const priorLinkSnap = await linkRef.get();

  if (!priorLinkSnap.exists && !allowCreate) {
    return { ignored: true, reason: 'not_attached' };
  }
  if (priorLinkSnap.exists) {
    const prior = priorLinkSnap.data();
    if (prior.targetType !== targetType || prior.targetId !== targetId) {
      throw httpError('This Cashfree Link ID is already associated with another record.', 409);
    }
    if (prior.environment && prior.environment !== environment) {
      throw httpError('This link was first recorded in a different Cashfree environment.', 409);
    }
  }

  if (!['application', 'lead'].includes(targetType)) throw httpError('Invalid payment target type.');

  const targetRef = targetType === 'application'
    ? db.collection('agentApplications').doc(targetId)
    : db.collection('leads').doc(targetId);
  const targetSnap = await targetRef.get();
  if (!targetSnap.exists) throw httpError(targetType === 'application' ? 'Agent application not found.' : 'Customer lead not found.', 404);

  const target = targetSnap.data();
  if (targetType === 'application' && (
    target.paymentRequired === false ||
    (target.paymentRequired === undefined && Number(target.registrationFee ?? 499) <= 0)
  )) {
    throw httpError('This agent application has no registration fee configured. A Cashfree payment link cannot be attached.', 409);
  }
  if (!Number.isFinite(Number(expectedAmount)) || Number(expectedAmount) < 1 || Number(expectedAmount) > 10000) {
    throw httpError('Expected amount must be between ₹1 and ₹10,000.');
  }
  expectedAmount = Number(expectedAmount);

  const link = await cashfreeGet('/links/' + encodeURIComponent(linkId));
  if (String(link.link_id || '') !== linkId) throw httpError('Cashfree returned a different Link ID.', 502);
  if (String(link.link_currency || '').toUpperCase() !== 'INR') throw httpError('Only INR Cashfree payment links can be reconciled.', 422);

  const linkAmount = Number(link.link_amount);
  const amountPaid = Number(link.link_amount_paid || 0);
  if (!Number.isFinite(linkAmount) || linkAmount <= 0 || !Number.isFinite(amountPaid) || amountPaid < 0 || amountPaid > 100000000) {
    throw httpError('Cashfree returned invalid payment-link amounts.', 502);
  }
  if (linkAmount + 0.01 < expectedAmount) {
    throw httpError('The Cashfree link amount is below the expected amount for this record. Create a link for at least ₹' + expectedAmount + '.', 422);
  }
  if (targetType === 'application' && link.link_partial_payments === true) {
    throw httpError('Agent application payment links must require one full payment. Disable partial payments in Cashfree.', 422);
  }

  // Fetch the underlying paid PG orders. The link summary alone is not enough
  // to safely attribute collected funds to the selected applicant or lead.
  const orders = await cashfreeGet('/links/' + encodeURIComponent(linkId) + '/orders');
  if (!Array.isArray(orders)) throw httpError('Cashfree returned an unexpected payment-link orders response.', 502);
  // Cashfree can include unpaid/active order attempts in this response.
  // Only PAID orders represent collected funds and belong in reconciliation.
  const paidOrders = orders.filter(order => String(order?.order_status || '').toUpperCase() === 'PAID');
  if (amountPaid > 0 && paidOrders.length === 0) {
    throw httpError('Cashfree reports money received but returned no successful paid orders. Check the Cashfree dashboard.', 502);
  }

  let paidOrderTotal = 0;
  const orderMatches = [];
  for (const order of paidOrders) {
    if (order.order_currency && String(order.order_currency).toUpperCase() !== 'INR') {
      throw httpError('Only INR Cashfree transactions can be reconciled.', 422);
    }
    const orderAmount = Number(order.order_amount);
    if (!Number.isFinite(orderAmount) || orderAmount <= 0) throw httpError('Cashfree returned an invalid paid-order amount.', 502);
    paidOrderTotal += orderAmount;
    const customerMatch = validateCustomer(order.customer_details || link.customer_details, target);
    if ((target.email || target.mobile) && !customerMatch.emailMatched && !customerMatch.phoneMatched) {
      throw httpError('A successful payment does not match the selected person’s email or mobile number. It may be a shared link.', 409);
    }
    orderMatches.push(customerMatch);
  }
  if (amountPaid > 0 && Math.abs(paidOrderTotal - amountPaid) >= 0.02) {
    throw httpError('Cashfree link total does not match its successful-order total. No payment record was changed.', 502);
  }

  const match = orderMatches.length
    ? {
        emailMatched: orderMatches.some(x => x.emailMatched),
        phoneMatched: orderMatches.some(x => x.phoneMatched),
        providerEmailPresent: orderMatches.some(x => x.providerEmailPresent),
        providerPhonePresent: orderMatches.some(x => x.providerPhonePresent),
        paidOrderCount: orderMatches.length,
      }
    : validateCustomer(link.customer_details, target);

  const linkStatus = String(link.link_status || 'UNKNOWN').toUpperCase();
  const fullyPaid = linkStatus === 'PAID' || amountPaid >= linkAmount - 0.01;
  const status = ['EXPIRED', 'CANCELLED'].includes(linkStatus)
    ? linkStatus
    : fullyPaid
      ? 'PAID'
      : amountPaid > 0
        ? 'PARTIAL'
        : 'PENDING';
  const amountComparison = amountPaid > expectedAmount + 0.01
    ? 'OVERPAID'
    : amountPaid + 0.01 < expectedAmount
      ? 'UNDERPAID'
      : 'MATCHED';
  const eligibleForApplicationPayment = status === 'PAID' && amountPaid >= expectedAmount - 0.01;
  const eventRef = eventKey
    ? db.collection('cashfreePaymentLinkWebhookEvents').doc(eventKey)
    : null;

  return db.runTransaction(async tx => {
    const freshLinkSnap = await tx.get(linkRef);
    const freshTargetSnap = await tx.get(targetRef);
    const eventSnap = eventRef ? await tx.get(eventRef) : null;

    if (eventSnap?.exists) {
      return { duplicateEvent: true, status: freshLinkSnap.data()?.status || status };
    }
    if (!freshTargetSnap.exists) throw httpError('The selected record no longer exists.', 404);
    if (!freshLinkSnap.exists && !allowCreate) return { ignored: true, reason: 'not_attached' };
    if (freshLinkSnap.exists) {
      const prior = freshLinkSnap.data();
      if (prior.targetType !== targetType || prior.targetId !== targetId) {
        throw httpError('This Cashfree Link ID is already associated with another record.', 409);
      }
      if (prior.environment && prior.environment !== environment) {
        throw httpError('This link was first recorded in a different Cashfree environment.', 409);
      }
    }

    const freshTarget = freshTargetSnap.data();
    let internalPaymentSnap = null;
    if (targetType === 'application') {
      const existingExternalId = String(freshTarget.externalPaymentLinkId || '');
      if (existingExternalId && existingExternalId !== linkId &&
          ['PENDING', 'PARTIAL', 'PAID', 'DUPLICATE_PAID'].includes(String(freshTarget.externalPaymentStatus || ''))) {
        throw httpError('Another Cashfree payment link is already active or paid for this application.', 409);
      }
      const internalOrderId = freshTarget.paymentOrderId || freshTarget.currentOrderId;
      if (internalOrderId) {
        internalPaymentSnap = await tx.get(db.collection('payments').doc(String(internalOrderId)));
        const internalStatus = internalPaymentSnap.exists ? String(internalPaymentSnap.data().status || '') : '';
        if (allowCreate && ['CREATING', 'CREATE_UNKNOWN', 'PENDING'].includes(internalStatus)) {
          throw httpError('An existing Cashfree checkout is still pending. Resolve it before attaching another payment link.', 409);
        }
      }
    }

    let finalStatus = status;
    let duplicatePayment = false;
    if (targetType === 'application' && eligibleForApplicationPayment) {
      const existingExternalId = String(freshTarget.externalPaymentLinkId || '');
      const internalAlreadyPaid = Boolean(internalPaymentSnap?.exists &&
        ['SUCCESS', 'DUPLICATE_PAID'].includes(String(internalPaymentSnap.data().status || '')));
      const applicationAlreadyPaid = internalAlreadyPaid || [
        'manual_verification_pending',
        'additional_information_requested',
        'payment_completed',
        'approved',
        'rejected',
      ].includes(String(freshTarget.status || ''));
      if (internalAlreadyPaid || (applicationAlreadyPaid && existingExternalId !== linkId)) {
        duplicatePayment = true;
        finalStatus = 'DUPLICATE_PAID';
      }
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
      status: finalStatus,
      partialPaymentsEnabled: Boolean(link.link_partial_payments),
      targetName: String(freshTarget.fullName || freshTarget.name || '').slice(0, 100),
      purpose: String(link.link_purpose || '').slice(0, 200),
      paymentUrl: String(link.link_url || '').slice(0, 500),
      customerName: String(link.customer_details?.customer_name || '').slice(0, 100),
      customerEmail: String(link.customer_details?.customer_email || '').slice(0, 160),
      customerPhone: String(link.customer_details?.customer_phone || '').slice(0, 30),
      customerMatch: match,
      uniqueLinkConfirmedByUid: freshLinkSnap.data()?.uniqueLinkConfirmedByUid || confirmedByUid || null,
      lastSyncedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      lastWebhookError: FieldValue.delete(),
      lastWebhookErrorAt: FieldValue.delete(),
      ...(eventKey ? { lastWebhookEventAt: FieldValue.serverTimestamp() } : {}),
      ...(freshLinkSnap.exists
        ? {}
        : { createdAt: FieldValue.serverTimestamp(), uniqueLinkConfirmedAt: FieldValue.serverTimestamp() }),
    };

    tx.set(linkRef, paymentData, { merge: true });

    if (targetType === 'application') {
      if (!duplicatePayment) {
        const next = {
          registrationFee: expectedAmount,
          externalPaymentLinkId: linkId,
          externalPaymentStatus: finalStatus,
          externalPaymentAmountPaid: amountPaid,
          externalPaymentExpectedAmount: expectedAmount,
          externalPaymentAmountComparison: amountComparison,
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (eligibleForApplicationPayment) {
          if (freshTarget.status === 'payment_pending') next.status = 'manual_verification_pending';
          next.automaticVerification = {
            ...(freshTarget.automaticVerification || {}),
            paymentVerified: true,
            checkedAt: FieldValue.serverTimestamp(),
          };
        } else if (String(freshTarget.externalPaymentLinkId || '') === linkId) {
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
          message: 'Cashfree link ' + linkId + ' received ₹' + amountPaid + ', but application ' + targetId + ' is already marked paid. Review for possible refund.',
          applicationId: targetId,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
      }
    } else {
      const currentPayment = freshTarget.externalPayment || null;
      if (currentPayment?.linkId && currentPayment.linkId !== linkId) {
        const previousStatus = String(currentPayment.status || '').toUpperCase();
        const previousAmountPaid = Number(currentPayment.amountPaid ?? 0);
        const previousLinkIsReplaceable =
          ['CANCELLED', 'EXPIRED'].includes(previousStatus) &&
          Number.isFinite(previousAmountPaid) &&
          previousAmountPaid === 0;
        if (!previousLinkIsReplaceable) {
          throw httpError(
            'This lead already has a different external payment link recorded. Only a cancelled or expired link with ₹0 received can be replaced.',
            409
          );
        }
      }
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

    if (eventRef) {
      tx.create(eventRef, {
        linkId,
        eventKey,
        linkStatus,
        amountPaid,
        receivedAt: FieldValue.serverTimestamp(),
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
}
