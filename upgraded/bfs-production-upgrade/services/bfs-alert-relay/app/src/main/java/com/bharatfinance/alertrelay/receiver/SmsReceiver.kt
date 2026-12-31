package com.bharatfinance.alertrelay.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import com.bharatfinance.alertrelay.core.GatewaySigner
import com.bharatfinance.alertrelay.core.RelayCandidate
import com.bharatfinance.alertrelay.core.RelayDispatcher

/**
 * Reassembles multi-part incoming SMS alerts and hands them to RelayDispatcher immediately.
 */
class SmsReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isNullOrEmpty()) return

        val grouped = linkedMapOf<String, StringBuilder>()
        val timestamps = mutableMapOf<String, Long>()
        for (sms in messages) {
            val sender = (sms.originatingAddress ?: "").trim()
            val body = sms.messageBody ?: ""
            if (sender.isEmpty() || body.isEmpty()) continue
            grouped.getOrPut(sender) { StringBuilder() }.append(body)
            val ts = sms.timestampMillis
            if (ts > 0 && !timestamps.containsKey(sender)) {
                timestamps[sender] = ts
            }
        }

        for ((sender, builder) in grouped) {
            val body = builder.toString().trim()
            val receivedAtMs = timestamps[sender] ?: System.currentTimeMillis()
            val msgId = "sms_${GatewaySigner.sha256Hex("$sender|$receivedAtMs|$body").take(24)}"
            RelayDispatcher.handleIncoming(
                context,
                RelayCandidate(
                    channel = "sms",
                    sender = sender,
                    subject = "",
                    body = body,
                    receivedAtMs = receivedAtMs,
                    messageId = msgId,
                ),
            )
        }
    }
}
