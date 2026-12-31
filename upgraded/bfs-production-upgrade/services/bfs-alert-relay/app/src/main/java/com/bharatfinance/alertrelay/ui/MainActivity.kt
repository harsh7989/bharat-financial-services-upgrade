package com.bharatfinance.alertrelay.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.CheckBox
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.bharatfinance.alertrelay.R
import com.bharatfinance.alertrelay.core.ActivityEntry
import com.bharatfinance.alertrelay.core.AlertFilter
import com.bharatfinance.alertrelay.core.GatewayClient
import com.bharatfinance.alertrelay.core.RelayCandidate
import com.bharatfinance.alertrelay.core.RelayDispatcher
import com.bharatfinance.alertrelay.core.RelayPrefs
import com.bharatfinance.alertrelay.core.RelayQueue
import com.bharatfinance.alertrelay.core.RelaySettings
import com.bharatfinance.alertrelay.service.PaymentNotificationListener
import com.google.android.material.button.MaterialButton
import com.google.android.material.switchmaterial.SwitchMaterial
import com.google.android.material.textfield.TextInputEditText
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var prefs: RelayPrefs
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private lateinit var switchRelayEnabled: SwitchMaterial
    private lateinit var txtPendingCount: TextView
    private lateinit var badgeSms: TextView
    private lateinit var badgePush: TextView
    private lateinit var badgeBattery: TextView
    private lateinit var inputGatewayUrl: TextInputEditText
    private lateinit var inputDeviceId: TextInputEditText
    private lateinit var inputDeviceSecret: TextInputEditText
    private lateinit var inputReceivingVpa: TextInputEditText
    private lateinit var inputPackages: TextInputEditText
    private lateinit var checkSms: CheckBox
    private lateinit var checkPush: CheckBox
    private lateinit var txtTestResult: TextView
    private lateinit var txtActivityLog: TextView
    private lateinit var txtFooter: TextView

    private var footerTapCount = 0
    private var lastFooterTapMs = 0L

    private val smsPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { refreshStatus() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = RelayPrefs(this)

        switchRelayEnabled = findViewById(R.id.switchRelayEnabled)
        txtPendingCount = findViewById(R.id.txtPendingCount)
        badgeSms = findViewById(R.id.badgeSms)
        badgePush = findViewById(R.id.badgePush)
        badgeBattery = findViewById(R.id.badgeBattery)
        inputGatewayUrl = findViewById(R.id.inputGatewayUrl)
        inputDeviceId = findViewById(R.id.inputDeviceId)
        inputDeviceSecret = findViewById(R.id.inputDeviceSecret)
        inputReceivingVpa = findViewById(R.id.inputReceivingVpa)
        inputPackages = findViewById(R.id.inputPackages)
        checkSms = findViewById(R.id.checkSms)
        checkPush = findViewById(R.id.checkPush)
        txtTestResult = findViewById(R.id.txtTestResult)
        txtActivityLog = findViewById(R.id.txtActivityLog)
        txtFooter = findViewById(R.id.txtFooter)

        loadSettingsIntoForm()

        switchRelayEnabled.setOnCheckedChangeListener { _, isChecked ->
            prefs.setEnabled(isChecked)
            toast(if (isChecked) "Relay resumed" else "Relay paused")
        }

        findViewById<MaterialButton>(R.id.btnGrantSms).setOnClickListener {
            val perms = mutableListOf(Manifest.permission.RECEIVE_SMS)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                perms.add(Manifest.permission.POST_NOTIFICATIONS)
            }
            smsPermissionLauncher.launch(perms.toTypedArray())
        }

        findViewById<MaterialButton>(R.id.btnGrantPush).setOnClickListener {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }

        findViewById<MaterialButton>(R.id.btnBattery).setOnClickListener {
            requestBatteryExemption()
        }

        findViewById<MaterialButton>(R.id.btnSave).setOnClickListener {
            saveForm()
        }

        findViewById<MaterialButton>(R.id.btnTest).setOnClickListener {
            val settings = readForm()
            if (!settings.gatewayUrl.startsWith("https://")) {
                showTestResult("Gateway URL must start with https://", isError = true)
                return@setOnClickListener
            }
            prefs.save(settings)
            runConnectivityTest(settings)
        }

        findViewById<MaterialButton>(R.id.btnFlush).setOnClickListener {
            saveForm(silent = true)
            RelayDispatcher.flushQueueAsync(this) { sent, remaining ->
                runOnUiThread {
                    refreshStatus()
                    toast("Sent $sent · $remaining pending")
                }
            }
        }

        findViewById<MaterialButton>(R.id.btnClearLog).setOnClickListener {
            prefs.clearActivity()
            refreshStatus()
        }

        // Subtle Easter egg: tapping version line 5 times reveals attribution quietly
        txtFooter.setOnClickListener {
            val now = System.currentTimeMillis()
            if (now - lastFooterTapMs > 3_000L) footerTapCount = 0
            lastFooterTapMs = now
            footerTapCount += 1
            if (footerTapCount >= 5) {
                footerTapCount = 0
                txtFooter.text = getString(R.string.easter_egg_credit)
                txtFooter.alpha = 0.75f
            }
        }
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    override fun onDestroy() {
        super.onDestroy()
        ioExecutor.shutdown()
    }

    private fun loadSettingsIntoForm() {
        val s = prefs.load()
        switchRelayEnabled.isChecked = s.enabled
        inputGatewayUrl.setText(s.gatewayUrl)
        inputDeviceId.setText(s.deviceId)
        inputDeviceSecret.setText(s.deviceSecret)
        inputReceivingVpa.setText(s.receivingVpa)
        inputPackages.setText(s.enabledPackages.joinToString(", "))
        checkSms.isChecked = s.smsEnabled
        checkPush.isChecked = s.pushEnabled
    }

    private fun readForm(): RelaySettings {
        val url = (inputGatewayUrl.text?.toString() ?: "").trim().trimEnd('/')
        val packagesRaw = inputPackages.text?.toString() ?: ""
        val parsedPackages = packagesRaw
            .split(",")
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toSet()
            .ifEmpty { AlertFilter.DEFAULT_PAYMENT_PACKAGES }
        return RelaySettings(
            enabled = switchRelayEnabled.isChecked,
            smsEnabled = checkSms.isChecked,
            pushEnabled = checkPush.isChecked,
            gatewayUrl = url.ifBlank { getString(R.string.default_gateway_url) },
            deviceId = (inputDeviceId.text?.toString() ?: "").trim(),
            deviceSecret = (inputDeviceSecret.text?.toString() ?: "").trim(),
            receivingVpa = (inputReceivingVpa.text?.toString() ?: "").trim().lowercase(),
            enabledPackages = parsedPackages,
        )
    }

    private fun saveForm(silent: Boolean = false) {
        val s = readForm()
        if (!s.gatewayUrl.startsWith("https://")) {
            toast("Gateway URL must use https://")
            return
        }
        prefs.save(s)
        refreshStatus()
        if (!silent) toast("Settings saved securely")
    }

    private fun runConnectivityTest(settings: RelaySettings) {
        showTestResult("Checking gateway and signature…", isError = false)
        ioExecutor.execute {
            val (healthOk, healthMsg) = GatewayClient.checkHealth(settings.gatewayUrl)
            if (!healthOk) {
                runOnUiThread { showTestResult(healthMsg, isError = true) }
                return@execute
            }
            if (settings.deviceId.isBlank() || settings.deviceSecret.isBlank()) {
                runOnUiThread {
                    showTestResult("$healthMsg · Enter Device ID & Secret to test signed ingestion.", isError = false)
                }
                return@execute
            }
            // Harmless connectivity ping: gateway authenticates HMAC signature and safely ignores non-credit body.
            val res = GatewayClient.sendSignedAlert(
                settings = settings,
                alert = RelayCandidate(
                    channel = "sms",
                    sender = "RELAY-TEST",
                    subject = "",
                    body = "BFS Alert Relay connectivity check",
                    receivedAtMs = System.currentTimeMillis(),
                    messageId = "ping_${System.currentTimeMillis()}",
                ),
            )
            prefs.appendActivity(
                ActivityEntry(
                    atMs = System.currentTimeMillis(),
                    channel = "test",
                    sender = settings.deviceId,
                    status = if (res.ok) "verified" else res.outcome,
                    detail = res.detail,
                ),
            )
            runOnUiThread {
                if (res.ok) {
                    showTestResult("Connected & HMAC signature verified (HTTP ${res.httpCode}).", isError = false)
                } else {
                    showTestResult("Health OK, but signed test failed: ${res.detail}", isError = true)
                }
                refreshStatus()
            }
        }
    }

    private fun refreshStatus() {
        val hasSms = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECEIVE_SMS,
        ) == PackageManager.PERMISSION_GRANTED
        setBadge(badgeSms, hasSms, "Ready", "Needed")

        val hasPush = isNotificationListenerEnabled()
        setBadge(badgePush, hasPush, "Ready", "Needed")

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)
        setBadge(badgeBattery, batteryOk, "OK", "Optimize off")

        val pending = RelayQueue(this).count()
        txtPendingCount.text = if (pending == 1) "1 pending in queue" else "$pending pending in queue"

        val entries = prefs.getActivity()
        txtActivityLog.text = if (entries.isEmpty()) {
            "No alerts captured yet."
        } else {
            entries.joinToString("\n") { it.formattedLine() }
        }
    }

    private fun setBadge(view: TextView, ok: Boolean, okLabel: String, warnLabel: String) {
        view.text = if (ok) okLabel else warnLabel
        view.setBackgroundResource(if (ok) R.drawable.bg_badge_green else R.drawable.bg_badge_amber)
        view.setTextColor(
            ContextCompat.getColor(this, if (ok) R.color.bfs_green_text else R.color.bfs_amber_text),
        )
    }

    private fun showTestResult(msg: String, isError: Boolean) {
        txtTestResult.visibility = View.VISIBLE
        txtTestResult.text = msg
        txtTestResult.setTextColor(
            ContextCompat.getColor(this, if (isError) R.color.bfs_red_text else R.color.bfs_green_text),
        )
    }

    private fun isNotificationListenerEnabled(): Boolean {
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: return false
        val expected = ComponentName(this, PaymentNotificationListener::class.java).flattenToString()
        return flat.split(":").any { it.equals(expected, ignoreCase = true) }
    }

    @SuppressLint("BatteryLife")
    private fun requestBatteryExemption() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) {
            toast("Battery optimization is already disabled")
            return
        }
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }
}
