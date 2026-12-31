# Keep Kotlin metadata and WorkManager workers intact
-keepattributes *Annotation*
-keep class com.bharatfinance.alertrelay.core.RetryWorker { *; }
