package com.bharatfinance.alertrelay.core

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Matches services/direct-upi-gateway/src/security.ts byte-for-byte:
 *   X-Signature = HMAC-SHA256-HEX(secret, "${timestamp}.${rawBody}")
 */
object GatewaySigner {

    fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(value.toByteArray(StandardCharsets.UTF_8))
        return bytesToHex(digest)
    }

    fun hmacSha256Hex(secret: String, payload: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(StandardCharsets.UTF_8), "HmacSHA256"))
        val raw = mac.doFinal(payload.toByteArray(StandardCharsets.UTF_8))
        return bytesToHex(raw)
    }

    fun signTimestampedPayload(secret: String, timestamp: String, rawBody: String): String {
        return hmacSha256Hex(secret, "$timestamp.$rawBody")
    }

    private fun bytesToHex(bytes: ByteArray): String {
        val chars = CharArray(bytes.size * 2)
        val hex = "0123456789abcdef"
        for (i in bytes.indices) {
            val v = bytes[i].toInt() and 0xFF
            chars[i * 2] = hex[v ushr 4]
            chars[i * 2 + 1] = hex[v and 0x0F]
        }
        return String(chars)
    }
}
