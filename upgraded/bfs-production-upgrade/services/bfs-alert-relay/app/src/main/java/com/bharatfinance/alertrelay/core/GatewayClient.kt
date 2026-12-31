package com.bharatfinance.alertrelay.core

import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets

data class RelaySendResult(
    val ok: Boolean,
    val retryable: Boolean,
    val httpCode: Int,
    val outcome: String,
    val detail: String,
)

/**
 * Lightweight HTTPS-only client posting signed alerts directly to Direct UPI Gateway.
 */
object GatewayClient {

    fun checkHealth(gatewayUrl: String): Pair<Boolean, String> {
        val cleanBase = gatewayUrl.trim().trimEnd('/')
        if (!cleanBase.startsWith("https://")) {
            return false to "Gateway URL must use https://"
        }
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$cleanBase/healthz").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 6_000
                readTimeout = 6_000
                instanceFollowRedirects = false
            }
            val code = conn.responseCode
            val body = readBody(conn)
            if (code in 200..299 && body.contains("true")) {
                true to "Gateway reachable (HTTP $code)"
            } else {
                false to "Health check failed (HTTP $code)"
            }
        } catch (e: Exception) {
            false to (e.message ?: "Network error")
        } finally {
            conn?.disconnect()
        }
    }

    fun sendSignedAlert(settings: RelaySettings, alert: RelayCandidate): RelaySendResult {
        val cleanBase = settings.gatewayUrl.trim().trimEnd('/')
        if (!cleanBase.startsWith("https://")) {
            return RelaySendResult(false, false, 0, "invalid_url", "HTTPS required")
        }
        if (settings.deviceId.isBlank() || settings.deviceSecret.isBlank()) {
            return RelaySendResult(false, true, 0, "unconfigured", "Set Device ID & Secret")
        }

        val json = JSONObject()
            .put("channel", alert.channel)
            .put("sender", alert.sender)
            .put("subject", alert.subject)
            .put("body", alert.body)
            .put("receivedAtMs", alert.receivedAtMs)
            .put("messageId", alert.messageId)
        if (settings.receivingVpa.isNotBlank()) {
            json.put("receivingVpa", settings.receivingVpa)
        }

        val rawBody = json.toString()
        val timestamp = System.currentTimeMillis().toString()
        val signature = GatewaySigner.signTimestampedPayload(settings.deviceSecret, timestamp, rawBody)

        var conn: HttpURLConnection? = null
        return try {
            conn = (URL("$cleanBase/v1/ingest/alert").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8_000
                readTimeout = 8_000
                doOutput = true
                instanceFollowRedirects = false
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("X-Device-Id", settings.deviceId)
                setRequestProperty("X-Timestamp", timestamp)
                setRequestProperty("X-Signature", signature)
            }
            OutputStreamWriter(conn.outputStream, StandardCharsets.UTF_8).use { writer ->
                writer.write(rawBody)
                writer.flush()
            }
            val code = conn.responseCode
            val responseText = readBody(conn)
            if (code in 200..299) {
                val parsed = try {
                    JSONObject(responseText)
                } catch (_: Exception) {
                    JSONObject()
                }
                val outcome = parsed.optString("outcome", "accepted")
                val bank = parsed.optString("bankCode", "")
                val reason = parsed.optString("reason", "")
                val detail = listOfNotNull(
                    bank.takeIf { it.isNotBlank() && it != "null" },
                    reason.takeIf { it.isNotBlank() && it != "null" },
                ).joinToString(" · ")
                RelaySendResult(true, false, code, outcome, detail.ifBlank { "HTTP $code" })
            } else {
                val err = try {
                    JSONObject(responseText).optString("error", "HTTP $code")
                } catch (_: Exception) {
                    "HTTP $code"
                }
                val retryable = code == 429 || code >= 500
                RelaySendResult(false, retryable, code, if (code == 401) "auth_failed" else "http_$code", err)
            }
        } catch (e: Exception) {
            RelaySendResult(false, true, 0, "network_error", e.message ?: "Offline")
        } finally {
            conn?.disconnect()
        }
    }

    private fun readBody(conn: HttpURLConnection): String {
        val stream = try {
            if (conn.responseCode >= 400) conn.errorStream else conn.inputStream
        } catch (_: Exception) {
            null
        } ?: return ""
        return stream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
    }
}
