package com.bharatfinance.alertrelay.core

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class RelaySettings(
    val enabled: Boolean,
    val smsEnabled: Boolean,
    val pushEnabled: Boolean,
    val gatewayUrl: String,
    val deviceId: String,
    val deviceSecret: String,
    val receivingVpa: String,
    val enabledPackages: Set<String>,
) {
    val isConfigured: Boolean
        get() = gatewayUrl.startsWith("https://") &&
            deviceId.isNotBlank() &&
            deviceSecret.length >= 8
}

data class ActivityEntry(
    val atMs: Long,
    val channel: String,
    val sender: String,
    val status: String,
    val detail: String,
) {
    fun formattedLine(): String {
        val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date(atMs))
        return "[$time] $channel · $sender → $status${if (detail.isNotBlank()) " ($detail)" else ""}"
    }
}

/**
 * Stores relay configuration with Android KeyStore AES-256-GCM encryption for the device secret.
 */
class RelayPrefs(context: Context) {

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): RelaySettings {
        val url = (prefs.getString(KEY_GATEWAY_URL, DEFAULT_GATEWAY_URL) ?: DEFAULT_GATEWAY_URL)
            .trim()
            .trimEnd('/')
        val packagesRaw = prefs.getString(KEY_PACKAGES, null)
        val packages = if (packagesRaw.isNullOrBlank()) {
            AlertFilter.DEFAULT_PAYMENT_PACKAGES
        } else {
            packagesRaw.split(",").map { it.trim() }.filter { it.isNotEmpty() }.toSet()
        }
        return RelaySettings(
            enabled = prefs.getBoolean(KEY_ENABLED, true),
            smsEnabled = prefs.getBoolean(KEY_SMS_ENABLED, true),
            pushEnabled = prefs.getBoolean(KEY_PUSH_ENABLED, true),
            gatewayUrl = url,
            deviceId = (prefs.getString(KEY_DEVICE_ID, "") ?: "").trim(),
            deviceSecret = decryptSecret(prefs.getString(KEY_SECRET_ENC, null)),
            receivingVpa = (prefs.getString(KEY_VPA, "") ?: "").trim().lowercase(Locale.ROOT),
            enabledPackages = packages,
        )
    }

    fun save(settings: RelaySettings) {
        val editor = prefs.edit()
            .putBoolean(KEY_ENABLED, settings.enabled)
            .putBoolean(KEY_SMS_ENABLED, settings.smsEnabled)
            .putBoolean(KEY_PUSH_ENABLED, settings.pushEnabled)
            .putString(KEY_GATEWAY_URL, settings.gatewayUrl.trim().trimEnd('/'))
            .putString(KEY_DEVICE_ID, settings.deviceId.trim())
            .putString(KEY_VPA, settings.receivingVpa.trim().lowercase(Locale.ROOT))
            .putString(KEY_PACKAGES, settings.enabledPackages.joinToString(","))

        if (settings.deviceSecret.isBlank()) {
            editor.remove(KEY_SECRET_ENC)
        } else {
            editor.putString(KEY_SECRET_ENC, encryptSecret(settings.deviceSecret.trim()))
        }
        editor.apply()
    }

    fun setEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_ENABLED, enabled).apply()
    }

    fun recordRecentHash(hash: String, nowMs: Long = System.currentTimeMillis()): Boolean {
        val raw = prefs.getString(KEY_RECENT_HASHES, "[]") ?: "[]"
        val kept = mutableListOf<JSONObject>()
        var duplicate = false
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val t = obj.optLong("t", 0L)
                if (nowMs - t > 10 * 60_000L) continue
                if (obj.optString("h") == hash) duplicate = true
                kept.add(obj)
            }
        } catch (_: Exception) {
            kept.clear()
        }
        if (duplicate) return false
        kept.add(JSONObject().put("h", hash).put("t", nowMs))
        val trimmed = kept.takeLast(80)
        val out = JSONArray()
        trimmed.forEach { out.put(it) }
        prefs.edit().putString(KEY_RECENT_HASHES, out.toString()).apply()
        return true
    }

    fun appendActivity(entry: ActivityEntry) {
        val existing = getActivity().toMutableList()
        existing.add(0, entry)
        val out = JSONArray()
        existing.take(30).forEach {
            out.put(
                JSONObject()
                    .put("atMs", it.atMs)
                    .put("channel", it.channel)
                    .put("sender", it.sender.take(40))
                    .put("status", it.status.take(28))
                    .put("detail", it.detail.take(80)),
            )
        }
        prefs.edit().putString(KEY_ACTIVITY, out.toString()).apply()
    }

    fun getActivity(): List<ActivityEntry> {
        val raw = prefs.getString(KEY_ACTIVITY, "[]") ?: "[]"
        val list = mutableListOf<ActivityEntry>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                list.add(
                    ActivityEntry(
                        atMs = o.optLong("atMs", 0L),
                        channel = o.optString("channel", ""),
                        sender = o.optString("sender", ""),
                        status = o.optString("status", ""),
                        detail = o.optString("detail", ""),
                    ),
                )
            }
        } catch (_: Exception) {
            return emptyList()
        }
        return list
    }

    fun clearActivity() {
        prefs.edit().remove(KEY_ACTIVITY).apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun encryptSecret(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(plain.toByteArray(StandardCharsets.UTF_8))
        val combined = ByteArray(1 + iv.size + ct.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(ct, 0, combined, 1 + iv.size, ct.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    private fun decryptSecret(encoded: String?): String {
        if (encoded.isNullOrBlank()) return ""
        return try {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size < 2) return ""
            val ivLen = combined[0].toInt() and 0xFF
            if (ivLen <= 0 || 1 + ivLen >= combined.size) return ""
            val iv = combined.copyOfRange(1, 1 + ivLen)
            val ct = combined.copyOfRange(1 + ivLen, combined.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(ct), StandardCharsets.UTF_8)
        } catch (_: Exception) {
            ""
        }
    }

    companion object {
        private const val PREFS_NAME = "bfs_alert_relay_prefs"
        private const val DEFAULT_GATEWAY_URL = "https://pay-api.bharatfinance.capital"
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "bfs_relay_secret_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"

        private const val KEY_ENABLED = "enabled"
        private const val KEY_SMS_ENABLED = "sms_enabled"
        private const val KEY_PUSH_ENABLED = "push_enabled"
        private const val KEY_GATEWAY_URL = "gateway_url"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_SECRET_ENC = "device_secret_enc"
        private const val KEY_VPA = "receiving_vpa"
        private const val KEY_PACKAGES = "enabled_packages"
        private const val KEY_RECENT_HASHES = "recent_hashes"
        private const val KEY_ACTIVITY = "activity_log"
    }
}
