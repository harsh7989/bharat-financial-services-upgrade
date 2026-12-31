package com.bharatfinance.alertrelay.core

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class RetryWorker(
    appContext: Context,
    params: WorkerParameters,
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val remaining = RelayDispatcher.flushQueueInternal(applicationContext)
        return if (remaining > 0) Result.retry() else Result.success()
    }
}
