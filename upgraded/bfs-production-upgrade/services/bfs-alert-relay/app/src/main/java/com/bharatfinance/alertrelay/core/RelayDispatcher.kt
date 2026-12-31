package com.bharatfinance.alertrelay.core

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Single entry point that filters, deduplicates, persists, sends immediately, and schedules retries.
 */
object RelayDispatcher {

    private val executor = Executors.newSingleThreadExecutor()

    fun handleIncoming(context: Context, candidate: RelayCandidate) {
        val appContext = context.applicationContext
        val prefs = RelayPrefs(appContext)
        val settings = prefs.load()
        if (!settings.enabled) return
        if (candidate.channel == "sms" && !settings.smsEnabled) return
        if (candidate.channel == "app_push" && !settings.pushEnabled) return

        val (allowed, reason) = AlertFilter.shouldForward(candidate, settings.enabledPackages)
        if (!allowed) {
            if (reason == "not_credit" || reason == "non_credit_filtered") {
                // Keep log quiet for personal texts; only log bank/UPI items filtered for non-credit
                prefs.appendActivity(
                    ActivityEntry(
                        atMs = System.currentTimeMillis(),
                        channel = candidate.channel,
                        sender = candidate.sender,
                        status = "ignored",
                        detail = reason,
                    ),
                )
            }
            return
        }

        val dedupeHash = GatewaySigner.sha256Hex(
            "${candidate.channel}|${candidate.sender.trim().lowercase()}|${candidate.subject.trim()}|${candidate.body.trim().take(500)}",
        )
        if (!prefs.recordRecentHash(dedupeHash)) {
            return
        }

        val queue = RelayQueue(appContext)
        queue.enqueue(candidate)

        executor.execute {
            val pendingNow = flushQueueInternal(appContext)
            if (pendingNow > 0) {
                scheduleRetry(appContext)
            }
        }
    }

    fun flushQueueAsync(context: Context, onDone: ((sent: Int, remaining: Int) -> Unit)? = null) {
        val appContext = context.applicationContext
        executor.execute {
            val before = RelayQueue(appContext).count()
            val after = flushQueueInternal(appContext)
            if (after > 0) scheduleRetry(appContext)
            onDone?.invoke((before - after).coerceAtLeast(0), after)
        }
    }

    fun flushQueueInternal(context: Context): Int {
        val appContext = context.applicationContext
        val prefs = RelayPrefs(appContext)
        val settings = prefs.load()
        val queue = RelayQueue(appContext)

        if (!settings.isConfigured) {
            return queue.count()
        }

        val batch = queue.pending(limit = 20)
        for (item in batch) {
            val result = GatewayClient.sendSignedAlert(
                settings = settings,
                alert = RelayCandidate(
                    channel = item.channel,
                    sender = item.sender,
                    subject = item.subject,
                    body = item.body,
                    receivedAtMs = item.receivedAtMs,
                    messageId = item.messageId,
                ),
            )
            if (result.ok) {
                queue.delete(item.id)
                prefs.appendActivity(
                    ActivityEntry(
                        atMs = System.currentTimeMillis(),
                        channel = item.channel,
                        sender = item.sender,
                        status = result.outcome,
                        detail = result.detail,
                    ),
                )
            } else if (!result.retryable) {
                queue.delete(item.id)
                prefs.appendActivity(
                    ActivityEntry(
                        atMs = System.currentTimeMillis(),
                        channel = item.channel,
                        sender = item.sender,
                        status = result.outcome,
                        detail = result.detail,
                    ),
                )
            } else {
                queue.recordFailure(item.id)
                prefs.appendActivity(
                    ActivityEntry(
                        atMs = System.currentTimeMillis(),
                        channel = item.channel,
                        sender = item.sender,
                        status = "queued",
                        detail = result.detail,
                    ),
                )
            }
        }
        return queue.count()
    }

    fun scheduleRetry(context: Context) {
        val request = OneTimeWorkRequestBuilder<RetryWorker>()
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context.applicationContext)
            .enqueueUniqueWork(RETRY_WORK_NAME, ExistingWorkPolicy.KEEP, request)
    }

    private const val RETRY_WORK_NAME = "bfs_relay_retry_queue"
}
