package com.stepup.app

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * The sitting reminder while the app is closed: every step reading (the all-day step service, or the 15-minute sample) tells it whether the person moved; when they have sat
 * too long inside their waking hours it posts one quiet notification with "remind me in 15 / 30 / 60 min" buttons. The decisions are SedentaryMath; the settings and the texts come from the web app.
 */
object SedentaryStore {
    private const val PREFS = "sedentary"
    private const val CHANNEL = "sitting"
    private const val NOTIF_ID = 3100

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun day(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    private fun config(ctx: Context): SedConfig? = SedentaryMath.parse(prefs(ctx).getString("cfg", "{}") ?: "{}")?.takeIf { it.on }

    /** Stores the settings from the page. Turning it on starts the "sitting" clock from now; turning it off cancels a waiting snooze. */
    fun configure(ctx: Context, json: String) {
        val cfg = SedentaryMath.parse(json) ?: return
        val p = prefs(ctx)
        val wasOn = SedentaryMath.parse(p.getString("cfg", "{}") ?: "{}")?.on == true
        val e = p.edit().putString("cfg", json)
        if (cfg.on && !wasOn) e.putLong("lastMoveAt", System.currentTimeMillis()).putLong("snoozeUntil", 0)
        e.apply()
        if (!cfg.on) { cancelAlarm(ctx); NotificationManagerCompat.from(ctx).cancel(NOTIF_ID) }
    }

    /** Called with today's step total on every reading. */
    fun onSteps(ctx: Context, steps: Long) {
        val p = prefs(ctx)
        if (p.getString("cfg", null) == null) return
        val prev = p.getLong("lastSteps", -1)
        val e = p.edit().putLong("lastSteps", steps)
        if (prev >= 0 && SedentaryMath.moved(prev, steps)) e.putLong("lastMoveAt", System.currentTimeMillis())
        e.apply()
        check(ctx)
    }

    private fun hourNow(): Double { val c = Calendar.getInstance(); return c.get(Calendar.HOUR_OF_DAY) + c.get(Calendar.MINUTE) / 60.0 }

    /** Posts the reminder when it is due. Safe to call often. */
    @SuppressLint("MissingPermission") // checked in NotifyStore.allowed()
    fun check(ctx: Context) {
        val cfg = config(ctx) ?: return
        val p = prefs(ctx); val now = System.currentTimeMillis()
        val today = day(); val n = if (p.getString("nudgeDay", "") == today) p.getInt("nudges", 0) else 0
        val snoozeUntil = p.getLong("snoozeUntil", 0); val snoozeSet = p.getLong("snoozeSetAt", 0)
        val steps = StepStore.today(ctx)
        if (!SedentaryMath.due(cfg, now, hourNow(), p.getLong("lastMoveAt", now), p.getLong("lastNudgeAt", 0), n, snoozeUntil, p.getLong("lastMoveAt", 0) > snoozeSet, steps, Tracking.running)) return
        if (!NotifyStore.allowed(ctx)) return
        p.edit().putLong("lastNudgeAt", now).putString("nudgeDay", today).putInt("nudges", if (snoozeUntil > 0) n else n + 1).putLong("snoozeUntil", 0).apply()
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(NotificationChannel(CHANNEL, "StepUp", NotificationManager.IMPORTANCE_DEFAULT))
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = PendingIntent.getActivity(ctx, 31, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("href", cfg.href), flags)
        val b = NotificationCompat.Builder(ctx, CHANNEL).setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle(cfg.title).setContentText(cfg.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(cfg.body)).setAutoCancel(true).setContentIntent(open).setCategory(NotificationCompat.CATEGORY_REMINDER)
        for ((i, m) in SedentaryMath.SNOOZE_MIN.withIndex()) {
            val snooze = PendingIntent.getBroadcast(ctx, 40 + i, Intent(ctx, SedentaryReceiver::class.java).setAction(SedentaryReceiver.SNOOZE).putExtra("min", m), flags)
            b.addAction(0, cfg.snoozeLabels[i], snooze)
        }
        NotificationManagerCompat.from(ctx).notify(NOTIF_ID, b.build())
    }

    /** "Remind me in [min] minutes": quiet until then; an alarm wakes the check at that time. */
    fun snooze(ctx: Context, min: Int) {
        if (min !in SedentaryMath.SNOOZE_MIN) return
        val now = System.currentTimeMillis()
        prefs(ctx).edit().putLong("snoozeUntil", now + min * 60_000L).putLong("snoozeSetAt", now).apply()
        NotificationManagerCompat.from(ctx).cancel(NOTIF_ID)
        arm(ctx, now + min * 60_000L)
    }

    private fun pending(ctx: Context): PendingIntent =
        PendingIntent.getBroadcast(ctx, 30, Intent(ctx, SedentaryReceiver::class.java).setAction(SedentaryReceiver.CHECK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun arm(ctx: Context, at: Long) {
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(ctx)) // inexact: no exact-alarm permission
    }
    private fun cancelAlarm(ctx: Context) { (ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending(ctx)) }

    /** After a reboot or an update the alarm is gone: set it again for a waiting snooze. */
    fun rearm(ctx: Context) {
        val until = prefs(ctx).getLong("snoozeUntil", 0)
        if (until > 0) arm(ctx, maxOf(until, System.currentTimeMillis() + 5_000))
    }
}

/** The notification's snooze buttons and the snooze alarm. */
class SedentaryReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            SNOOZE -> SedentaryStore.snooze(context, intent.getIntExtra("min", 0))
            CHECK -> SedentaryStore.check(context)
        }
    }
    companion object { const val SNOOZE = "com.stepup.app.SIT_SNOOZE"; const val CHECK = "com.stepup.app.SIT_CHECK" }
}
