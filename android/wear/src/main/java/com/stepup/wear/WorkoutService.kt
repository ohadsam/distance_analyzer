package com.stepup.wear

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.IBinder
import androidx.core.app.NotificationCompat

/** The workout being recorded, shared between the service (which writes it) and the screen (which reads it). */
object Engine {
    @Volatile var current: WatchWorkout? = null
    @Volatile var gpsGood = false
}

/**
 * Records a workout with the screen off: a foreground service of type location, started only from the app in front. Every fix goes into the workout, and a snapshot is saved
 * about every 10 seconds, so the app or the service being killed does not lose it (the screen finishes such a workout the next time it opens). Everything stays on the watch
 * until the phone acknowledges it (Sync): no phone is needed during the workout.
 */
class WorkoutService : Service(), LocationListener {
    private var lastSave = 0L
    private var lm: LocationManager? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val now = System.currentTimeMillis()
        when (intent?.action) {
            ACTION_START -> begin(intent.getStringExtra("kind") ?: "walk", now)
            ACTION_PAUSE -> { Engine.current?.pause(now); save(true) }
            ACTION_RESUME -> { Engine.current?.resume(now); save(true) }
            ACTION_MARK -> { Engine.current?.mark(now); save(true) }
            ACTION_FINISH -> end(now)
            else -> if (Engine.current == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission") // the screen asks for the location permission before it starts this service
    private fun begin(kind: String, now: Long) {
        if (Engine.current != null) return
        Engine.current = WatchWorkout(if (kind == "run") "run" else "walk", now)
        startForeground(NOTIF_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        try {
            lm = (getSystemService(Context.LOCATION_SERVICE) as LocationManager).also { it.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this) }
        } catch (_: SecurityException) { /* no permission: the screen shows "looking for GPS" and the workout can still be finished */ }
        save(true)
    }

    override fun onLocationChanged(location: Location) {
        val w = Engine.current ?: return
        Engine.gpsGood = location.accuracy <= WatchMath.MAX_ACC_M
        w.addFix(Fix(location.latitude, location.longitude, location.time, location.accuracy)); save(false)
    }

    private fun save(force: Boolean) {
        val w = Engine.current ?: return; val now = System.currentTimeMillis()
        if (force || now - lastSave > 10_000) { lastSave = now; WatchStore.saveActive(this, w.snapshot().toString()) }
    }

    private fun end(now: Long) {
        val w = Engine.current
        try { lm?.removeUpdates(this) } catch (_: SecurityException) { /* nothing to remove */ }
        lm = null
        if (w != null) { w.finish(now); if (w.distanceM >= WatchMath.MIN_SAVE_M) { WatchStore.queue(this, w); Sync.flush(this) } }
        WatchStore.clearActive(this); Engine.current = null; Engine.gpsGood = false
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
    }

    override fun onDestroy() { try { lm?.removeUpdates(this) } catch (_: SecurityException) { /* already removed */ }; super.onDestroy() }

    private fun notification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return NotificationCompat.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle(getString(R.string.app_name)).setContentText(getString(R.string.recording))
            .setOngoing(true).setCategory(NotificationCompat.CATEGORY_SERVICE).setContentIntent(open).build()
    }

    companion object {
        const val ACTION_START = "com.stepup.wear.START"
        const val ACTION_PAUSE = "com.stepup.wear.PAUSE"
        const val ACTION_RESUME = "com.stepup.wear.RESUME"
        const val ACTION_MARK = "com.stepup.wear.MARK"
        const val ACTION_FINISH = "com.stepup.wear.FINISH"
        private const val CHANNEL = "workout"
        private const val NOTIF_ID = 1
    }
}
