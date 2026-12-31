package com.bharatfinance.alertrelay

import com.bharatfinance.alertrelay.core.AlertFilter
import com.bharatfinance.alertrelay.core.GatewaySigner
import com.bharatfinance.alertrelay.core.RelayCandidate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertFilterAndSignerTest {

    @Test
    fun acceptsValidPnbCreditSmsWithOtpSafetyDisclaimer() {
        val candidate = RelayCandidate(
            channel = "sms",
            sender = "AD-PNBSMS",
            subject = "",
            body = "A/c XX1234 credited with Rs.499.01 on 31-12-26 Ref 636512345678. Never share OTP/PIN with anyone.",
            receivedAtMs = 1_700_000_000_000L,
            messageId = "sms-1",
        )
        val (allowed, reason) = AlertFilter.shouldForward(candidate, AlertFilter.DEFAULT_PAYMENT_PACKAGES)
        assertTrue("Expected credit SMS to pass, got $reason", allowed)
    }

    @Test
    fun rejectsPersonalSmsAndOtpMessages() {
        val personal = RelayCandidate(
            channel = "sms",
            sender = "+919876543210",
            subject = "",
            body = "I received Rs.500 from you thanks",
            receivedAtMs = 1_700_000_000_000L,
            messageId = "sms-2",
        )
        assertFalse(AlertFilter.shouldForward(personal, AlertFilter.DEFAULT_PAYMENT_PACKAGES).first)

        val otp = RelayCandidate(
            channel = "sms",
            sender = "AD-PNBSMS",
            subject = "",
            body = "123456 is your OTP for Rs.499.00 transaction. Do not share.",
            receivedAtMs = 1_700_000_000_000L,
            messageId = "sms-3",
        )
        assertFalse(AlertFilter.shouldForward(otp, AlertFilter.DEFAULT_PAYMENT_PACKAGES).first)
    }

    @Test
    fun rejectsDebitAlerts() {
        val debit = RelayCandidate(
            channel = "sms",
            sender = "VK-HDFCBK",
            subject = "",
            body = "Rs.1200.00 debited from A/c XX4321 via UPI.",
            receivedAtMs = 1_700_000_000_000L,
            messageId = "sms-4",
        )
        assertFalse(AlertFilter.shouldForward(debit, AlertFilter.DEFAULT_PAYMENT_PACKAGES).first)
    }

    @Test
    fun acceptsFamAppPushNotification() {
        val push = RelayCandidate(
            channel = "app_push",
            sender = "com.fampay.in",
            subject = "Payment Received",
            body = "You received ₹1.02 from customer@okicici. UPI Ref 636599887766",
            receivedAtMs = 1_700_000_000_000L,
            messageId = "push-1",
        )
        assertTrue(AlertFilter.shouldForward(push, AlertFilter.DEFAULT_PAYMENT_PACKAGES).first)
    }

    @Test
    fun hmacSignatureMatchesGatewayVector() {
        val sig = GatewaySigner.signTimestampedPayload(
            secret = "test_secret_123",
            timestamp = "1700000000000",
            rawBody = """{"channel":"sms","body":"hi"}""",
        )
        assertEquals("01d7c4480768c929526f39a163950bc624416ab7a94759ec416ad94de3f0e6c7", sig)
    }
}
