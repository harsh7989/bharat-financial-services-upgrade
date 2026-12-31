package com.bharatfinance.alertrelay.core

import java.util.Locale

data class RelayCandidate(
    val channel: String, // "sms" or "app_push"
    val sender: String,
    val subject: String,
    val body: String,
    val receivedAtMs: Long,
    val messageId: String,
)

/**
 * Local privacy & signal filter so personal messages, OTPs, and debits never leave the phone.
 */
object AlertFilter {

    val DEFAULT_PAYMENT_PACKAGES = linkedSetOf(
        "com.fampay.in",
        "com.pnb.one",
        "com.phonepe.app",
        "com.google.android.apps.nbu.paisa.user",
        "net.one97.paytm",
        "com.paytm.business",
        "com.snapwork.hdfc",
        "com.csam.icici.bank.imobile",
        "com.sbi.lotusintouch",
        "com.sbi.upi",
        "com.axis.mobile",
        "com.msf.kbank.mobile",
        "com.bankofbaroda.mconnect",
        "com.canarabank.mobility",
        "com.fss.unionsim",
        "com.fedmobile",
        "com.fss.indus",
        "com.idfcfirstbank.optimus",
        "com.yesbank",
        "com.indianbank.indsmart",
        "com.dreamplug.androidapp",
    )

    private val DLT_HEADER_REGEX = Regex("^(?:[A-Z]{2}-)?[A-Z0-9]{4,10}$", RegexOption.IGNORE_CASE)
    private val KNOWN_BANK_SMS_REGEX = Regex(
        "(?:PNB|FAMPAY|FAMAPP|FAMCRD|FAMUPI|HDFC|ICICI|SBI|AXIS|KOTAK|BOB|CANBNK|CANARA|UBOI|UNIONB|FEDBNK|INDUS|IDFC|YESBNK|INDBNK|PAYTM|PHONEPE|GPAY)",
        RegexOption.IGNORE_CASE,
    )
    private val AMOUNT_REGEX = Regex(
        "(?:rs\\.?|inr|₹)\\s*[0-9][0-9,]*(?:\\.[0-9]{1,2})?",
        RegexOption.IGNORE_CASE,
    )
    private val CREDIT_SIGNAL_REGEX = Regex(
        "\\b(?:credited|received|deposited|payment\\s+of|added\\s+to|got\\s+paid|sent\\s+you|paid\\s+you)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val STRONG_REJECT_REGEX = Regex(
        "\\b(?:one\\s*time\\s*password|otp\\s+is|otp\\s*:|verification\\s+code|login\\s+code|cvv|debited|withdrawn|spent|paid\\s+to|sent\\s+to|transfer\\s+failed|payment\\s+failed|declined|reversed|refund\\s+initiated|bill\\s+due|cashback\\s+offer|flat\\s+\\d+%\\s+off)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val OTP_SAFETY_DISCLAIMER_REGEX = Regex(
        "(?:do\\s+not\\s+share|never\\s+share)[^.]{0,80}(?:otp|pin|password|cvv)",
        RegexOption.IGNORE_CASE,
    )

    fun isAllowedSmsSender(sender: String): Boolean {
        val clean = sender.trim()
        if (clean.isEmpty()) return false
        // Reject ordinary 10-digit personal phone numbers immediately
        val digitsOnly = clean.replace(Regex("[^0-9]"), "")
        if (digitsOnly.length >= 10 && !clean.contains("-")) return false
        return DLT_HEADER_REGEX.matches(clean) && KNOWN_BANK_SMS_REGEX.containsMatchIn(clean)
    }

    fun isAllowedPackage(packageName: String, enabledPackages: Set<String>): Boolean {
        val clean = packageName.trim().lowercase(Locale.ROOT)
        if (clean.isEmpty()) return false
        return enabledPackages.any { it.trim().lowercase(Locale.ROOT) == clean }
    }

    fun shouldForward(candidate: RelayCandidate, enabledPackages: Set<String>): Pair<Boolean, String> {
        val fullText = if (candidate.subject.isNotBlank()) {
            "${candidate.subject}\n${candidate.body}"
        } else {
            candidate.body
        }.trim()

        if (fullText.length < 10) return false to "too_short"

        if (candidate.channel == "sms") {
            if (!isAllowedSmsSender(candidate.sender)) return false to "sender_ignored"
        } else {
            if (!isAllowedPackage(candidate.sender, enabledPackages)) return false to "package_ignored"
        }

        // Remove harmless safety disclaimers like "Never share OTP/PIN" before checking OTP keywords
        val cleaned = OTP_SAFETY_DISCLAIMER_REGEX.replace(fullText, " ")

        if (!AMOUNT_REGEX.containsMatchIn(cleaned)) return false to "no_amount"
        if (!CREDIT_SIGNAL_REGEX.containsMatchIn(cleaned)) return false to "not_credit"
        if (STRONG_REJECT_REGEX.containsMatchIn(cleaned)) return false to "non_credit_filtered"

        return true to "ok"
    }
}
