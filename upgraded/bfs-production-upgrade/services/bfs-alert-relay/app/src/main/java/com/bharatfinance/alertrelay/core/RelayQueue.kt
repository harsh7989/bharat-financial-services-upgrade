package com.bharatfinance.alertrelay.core

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

data class QueuedAlert(
    val id: Long,
    val channel: String,
    val sender: String,
    val subject: String,
    val body: String,
    val receivedAtMs: Long,
    val messageId: String,
    val attempts: Int,
)

/**
 * Bounded, crash-safe SQLite outbox so alerts survive brief mobile data drops.
 */
class RelayQueue(context: Context) : SQLiteOpenHelper(context.applicationContext, DB_NAME, null, DB_VERSION) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS pending_alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                channel TEXT NOT NULL,
                sender TEXT NOT NULL,
                subject TEXT NOT NULL,
                body TEXT NOT NULL,
                received_at_ms INTEGER NOT NULL,
                message_id TEXT NOT NULL UNIQUE,
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at_ms INTEGER NOT NULL
            )
            """.trimIndent(),
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Future migrations go here without dropping user queues.
    }

    @Synchronized
    fun enqueue(candidate: RelayCandidate): Long {
        val db = writableDatabase
        val values = ContentValues().apply {
            put("channel", candidate.channel)
            put("sender", candidate.sender)
            put("subject", candidate.subject)
            put("body", candidate.body.take(4000))
            put("received_at_ms", candidate.receivedAtMs)
            put("message_id", candidate.messageId)
            put("attempts", 0)
            put("created_at_ms", System.currentTimeMillis())
        }
        val id = db.insertWithOnConflict("pending_alerts", null, values, SQLiteDatabase.CONFLICT_IGNORE)
        // Enforce bounded storage (keep newest 100 alerts)
        db.execSQL(
            """
            DELETE FROM pending_alerts
            WHERE id NOT IN (SELECT id FROM pending_alerts ORDER BY id DESC LIMIT 100)
            """.trimIndent(),
        )
        return id
    }

    @Synchronized
    fun pending(limit: Int = 20): List<QueuedAlert> {
        val rows = mutableListOf<QueuedAlert>()
        readableDatabase.rawQuery(
            "SELECT id, channel, sender, subject, body, received_at_ms, message_id, attempts FROM pending_alerts ORDER BY id ASC LIMIT ?",
            arrayOf(limit.toString()),
        ).use { c ->
            while (c.moveToNext()) {
                rows.add(
                    QueuedAlert(
                        id = c.getLong(0),
                        channel = c.getString(1),
                        sender = c.getString(2),
                        subject = c.getString(3),
                        body = c.getString(4),
                        receivedAtMs = c.getLong(5),
                        messageId = c.getString(6),
                        attempts = c.getInt(7),
                    ),
                )
            }
        }
        return rows
    }

    @Synchronized
    fun count(): Int {
        readableDatabase.rawQuery("SELECT COUNT(*) FROM pending_alerts", null).use { c ->
            return if (c.moveToFirst()) c.getInt(0) else 0
        }
    }

    @Synchronized
    fun delete(id: Long) {
        writableDatabase.delete("pending_alerts", "id = ?", arrayOf(id.toString()))
    }

    @Synchronized
    fun recordFailure(id: Long, maxAttempts: Int = 12) {
        val db = writableDatabase
        db.execSQL("UPDATE pending_alerts SET attempts = attempts + 1 WHERE id = ?", arrayOf<Any>(id))
        db.delete("pending_alerts", "id = ? AND attempts >= ?", arrayOf(id.toString(), maxAttempts.toString()))
    }

    companion object {
        private const val DB_NAME = "bfs_relay_queue.db"
        private const val DB_VERSION = 1
    }
}
