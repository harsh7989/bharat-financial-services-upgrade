package com.bharatfinance.alertrelay.service

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.bharatfinance.alertrelay.core.GatewaySigner
import com.bharatfinance.alertrelay.core.RelayCandidate
import com.bharatfinance.alertrelay.core.RelayDispatcher

/**
 * Captures instant UPI / bank app push notifications (e.g. FamApp, PNB, PhonePe, GPay, Paytm)
 * even on small test amounts where banks may skip SMS alerts.
 */
class PaymentNotificationListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        sbn ?: return
        val pkg = sbn.packageName ?: return
        if (pkg == packageName) return

        val extras = sbn.notification?.extras ?: return
        val title = (extras.getCharSequence(Notification.EXTRA_TITLE) ?: "").toString().trim()
        val text = (extras.getCharSequence(Notification.EXTRA_TEXT) ?: "").toString().trim()
        val bigText = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: "").toString().trim()
        val body = when {
            bigText.length >= text.length && bigText.isNotBlank() -> bigText
            else -> text
        }
        if (body.isBlank() && title.isBlank()) return

        val postedAtMs = if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
        val msgId = "push_${GatewaySigner.sha256Hex("$pkg|$postedAtMs|$title|$body").take(24)}"

        RelayDispatcher.handleIncoming(
            applicationContext,
            RelayCandidate(
                channel = "app_push",
                sender = pkg,
                subject = title,
                body = body,
                receivedAtMs = postedAtMs,
                messageId = msgId,
            ),
        )
    }
}
