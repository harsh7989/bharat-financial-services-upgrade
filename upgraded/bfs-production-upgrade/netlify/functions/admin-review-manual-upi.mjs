import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { audit } from './shared/audit.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { isValidManualUpiUtr, normalizeManualUpiUtr, manualUpiUtrLockId, parseINRAmountToPaise } from './shared/manual-upi.mjs';

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const admin = await requireUser(request, ['admin']);
    await rateLimit(admin, 'admin-review-manual-upi', 40, 10 * 60 * 1000);
    const body = await parseJson(request);
    const orderId = String(body?.orderId || '');
    const decision = String(body?.decision || '');
    const reason = String(body?.reason || '').trim().slice(0, 500);
    if (!/^bfsupi_[a-f0-9]{32}$/.test(orderId)) return badRequest('Invalid manual UPI payment ID.');
    if (!['confirm', 'reject'].includes(decision)) return badRequest('Choose confirm or reject.');

    const paymentRef = db.collection('payments').doc(orderId);
    const paymentSnap = await paymentRef.get();
    if (!paymentSnap.exists || paymentSnap.data().provider !== 'manual_upi') return badRequest('Manual UPI payment not found.', 404);
    const initial = paymentSnap.data();
    const targetRef = initial.targetType === 'application'
      ? db.collection('agentApplications').doc(String(initial.applicationId || initial.targetId))
      : db.collection('leads').doc(String(initial.leadId || initial.targetId));
    const utr = normalizeManualUpiUtr(body?.utr || initial.upiUtr || '');
    if (decision === 'confirm') {
      if (body?.confirmBankCredit !== true) return badRequest('Confirm that you personally matched this credit in the receiving bank account.');
      if (!isValidManualUpiUtr(utr)) return badRequest('Enter the UTR visible in the receiving bank statement.');
      const receivedPaise = parseINRAmountToPaise(body?.receivedAmount);
      if (!Number.isSafeInteger(receivedPaise) || receivedPaise !== Number(initial.amountPaise)) {
        return badRequest('The bank-credit amount must exactly match the requested amount. Resolve any mismatch manually before confirming.');
      }
    } else if (reason.length < 3) {
      return badRequest('Enter a reason for rejecting this UTR/payment.');
    }

    const utrRef = decision === 'confirm'
      ? db.collection('manualUpiUtrLocks').doc(manualUpiUtrLockId(utr))
      : null;
    const notificationRef = db.collection('notifications').doc('manual-upi-reviewed-' + orderId);
    const paymentLockRef = initial.targetType === 'application'
      ? db.collection('paymentOrderLocks').doc(String(initial.applicationId || initial.targetId))
      : null;
    const result = await db.runTransaction(async tx => {
      const [freshPayment, targetSnap, utrSnap, noticeSnap, paymentLockSnap] = await Promise.all([
        tx.get(paymentRef),
        tx.get(targetRef),
        utrRef ? tx.get(utrRef) : Promise.resolve(null),
        tx.get(notificationRef),
        paymentLockRef ? tx.get(paymentLockRef) : Promise.resolve(null),
      ]);
      if (!freshPayment.exists || freshPayment.data().provider !== 'manual_upi' || !targetSnap.exists) {
        throw Object.assign(new Error('Payment or target record no longer exists.'), { status: 404 });
      }
      const payment = freshPayment.data();
      const target = targetSnap.data();
      if (['SUCCESS', 'DUPLICATE_PAID'].includes(String(payment.status || ''))) {
        return { alreadyFinal: true, status: payment.status };
      }
      if (!['PENDING', 'PENDING_REVIEW'].includes(String(payment.status || ''))) {
        throw Object.assign(new Error('This manual UPI payment is not awaiting review.'), { status: 409 });
      }

      if (decision === 'confirm') {
        if (utrSnap?.exists && utrSnap.data().orderId !== orderId) {
          throw Object.assign(new Error('This UTR has already been used for another payment.'), { status: 409 });
        }
        if (payment.targetType === 'application') {
          if (target.status === 'rejected') {
            tx.update(paymentRef, {
              status: 'DUPLICATE_PAID',
              duplicatePaidAt: FieldValue.serverTimestamp(),
              reviewedByUid: admin.uid,
              updatedAt: FieldValue.serverTimestamp(),
            });
            if (!noticeSnap.exists) tx.create(notificationRef, {
              recipientRole: 'admin', recipientUid: null,
              title: 'Late direct UPI payment on rejected application: refund review needed',
              message: 'Manual UPI payment ' + orderId + ' was verified in the bank account after application ' + targetRef.id + ' had already been rejected. Review and refund as appropriate.',
              paymentOrderId: orderId, applicationId: targetRef.id,
              createdAt: FieldValue.serverTimestamp(), read: false,
            });
            if (paymentLockRef && paymentLockSnap?.exists) {
              tx.update(paymentLockRef, { status: 'duplicate_paid', updatedAt: FieldValue.serverTimestamp() });
            }
            return { duplicate: true, status: 'DUPLICATE_PAID' };
          }
          if (target.uid !== payment.uid || target.status !== 'payment_pending') {
            const priorOrder = String(target.paymentOrderId || target.currentOrderId || '');
            if (priorOrder && priorOrder !== orderId && ['manual_verification_pending', 'additional_information_requested', 'payment_completed', 'approved', 'rejected'].includes(String(target.status || ''))) {
              tx.update(paymentRef, { status: 'DUPLICATE_PAID', duplicatePaidAt: FieldValue.serverTimestamp(), reviewedByUid: admin.uid, updatedAt: FieldValue.serverTimestamp() });
              if (!noticeSnap.exists) tx.create(notificationRef, {
                recipientRole: 'admin', recipientUid: null,
                title: 'Duplicate manual UPI payment: refund review needed',
                message: 'UPI payment ' + orderId + ' was received for an application already marked paid. Check the bank account and refund if required.',
                paymentOrderId: orderId, applicationId: targetRef.id, createdAt: FieldValue.serverTimestamp(), read: false,
              });
              return { duplicate: true, status: 'DUPLICATE_PAID' };
            }
            throw Object.assign(new Error('The application is no longer linked to this pending payment.'), { status: 409 });
          }
        } else {
          const external = target.externalPayment || {};
          if (external.orderId !== orderId || external.provider !== 'manual_upi') {
            throw Object.assign(new Error('This lead is no longer linked to this payment request.'), { status: 409 });
          }
        }

        if (!utrSnap?.exists) {
          tx.create(utrRef, {
            orderId, utr, targetType: payment.targetType || null,
            targetId: payment.targetId || payment.applicationId || payment.leadId || null,
            verifiedByUid: admin.uid, createdAt: FieldValue.serverTimestamp(),
          });
        }
        tx.update(paymentRef, {
          status: 'SUCCESS',
          upiUtr: utr,
          bankVerified: true,
          verifiedByUid: admin.uid,
          verifiedByEmail: admin.email || '',
          verifiedAt: FieldValue.serverTimestamp(),
          receivedAmount: Number(payment.amount),
          reviewReason: null,
          updatedAt: FieldValue.serverTimestamp(),
        });

        if (payment.targetType === 'application') {
          if (paymentLockRef && paymentLockSnap?.exists) {
            tx.update(paymentLockRef, { status: 'paid', updatedAt: FieldValue.serverTimestamp() });
          }
          tx.update(targetRef, {
            status: 'manual_verification_pending',
            paymentOrderId: orderId,
            currentOrderId: orderId,
            paymentProvider: 'manual_upi',
            manualPaymentReviewStatus: 'VERIFIED',
            manualUpiPayment: {
              ...(target.manualUpiPayment || {}),
              orderId,
              status: 'PAID',
              verifiedAt: FieldValue.serverTimestamp(),
            },
            automaticVerification: {
              ...(target.automaticVerification || {}),
              paymentVerified: true,
              checkedAt: FieldValue.serverTimestamp(),
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
          if (payment.uid) {
            tx.create(db.collection('notifications').doc('manual-upi-paid-applicant-' + orderId), {
              recipientUid: payment.uid,
              title: 'Registration payment confirmed',
              message: 'BFS has verified your direct UPI bank payment. Your application is awaiting manual review.',
              applicationId: targetRef.id,
              createdAt: FieldValue.serverTimestamp(),
              read: false,
            });
          }
        } else {
          tx.update(targetRef, {
            externalPayment: {
              ...target.externalPayment,
              status: 'PAID',
              linkStatus: 'PAID',
              amountPaid: Number(payment.amount),
              amountComparison: 'MATCHED',
              verifiedAt: FieldValue.serverTimestamp(),
              verifiedByUid: admin.uid,
              upiUtr: utr,
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        if (!noticeSnap.exists) tx.create(notificationRef, {
          recipientRole: 'admin', recipientUid: null,
          title: 'Direct UPI payment verified',
          message: 'Manual UPI payment ' + orderId + ' was matched against the receiving bank account and confirmed.',
          paymentOrderId: orderId,
          applicationId: payment.applicationId || null,
          leadId: payment.leadId || null,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
        return { confirmed: true, status: 'SUCCESS' };
      }

      tx.update(paymentRef, {
        status: 'REJECTED',
        reviewReason: reason,
        reviewedByUid: admin.uid,
        reviewedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (payment.targetType === 'application') {
        if (paymentLockRef && paymentLockSnap?.exists) {
          tx.update(paymentLockRef, { status: 'rejected', updatedAt: FieldValue.serverTimestamp() });
        }
        tx.update(targetRef, {
          manualPaymentReviewStatus: 'REJECTED',
          manualPaymentReviewReason: reason,
          manualUpiPayment: {
            ...(target.manualUpiPayment || {}),
            orderId,
            status: 'REJECTED',
            reviewReason: reason,
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (payment.uid) tx.create(db.collection('notifications').doc('manual-upi-rejected-' + orderId), {
          recipientUid: payment.uid,
          title: 'Direct UPI payment needs attention',
          message: 'BFS could not verify your submitted UPI payment reference. Please contact BFS support before making another payment.',
          applicationId: targetRef.id,
          createdAt: FieldValue.serverTimestamp(),
          read: false,
        });
      } else {
        tx.update(targetRef, {
          externalPayment: {
            ...target.externalPayment,
            status: 'REJECTED',
            linkStatus: 'REJECTED',
            reviewReason: reason,
            verifiedByUid: admin.uid,
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return { rejected: true, status: 'REJECTED' };
    });

    if (result.confirmed || result.rejected || result.duplicate) {
      await audit(admin, 'manual-upi.payment-' + decision + (result.duplicate ? '-duplicate' : ''), initial.targetType === 'application' ? 'agentApplication' : 'lead', initial.targetId, {
        orderId, amount: initial.amount, utr: decision === 'confirm' ? utr : null, reason: decision === 'reject' ? reason : null,
      }).catch(error => console.error('Manual UPI review audit failed', error));
    }
    return json(200, { ok: true, ...result });
  } catch (error) {
    console.error('admin-review-manual-upi', error);
    return json(errorStatus(error), { error: error.message || 'Could not review the manual UPI payment.' });
  }
};
