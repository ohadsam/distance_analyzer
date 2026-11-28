package com.stepup.wear

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/**
 * The watch screen, built in code (a small screen, a few lines): start a walk or a run; while it runs the distance, time and pace, and pause / resume, an interim finish
 * point and finish; and what is waiting to reach the phone, plus the phone's recent workouts. The same actions as the phone, recorded locally.
 */
class MainActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var root: LinearLayout
    private var shown = ""
    private val tick = object : Runnable { override fun run() { paint(); ui.postDelayed(this, 1000) } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        recoverUnfinished()
        val scroll = ScrollView(this); root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_HORIZONTAL; setPadding(dp(28), dp(24), dp(28), dp(40)) }
        scroll.addView(root); setContentView(scroll)
    }

    override fun onResume() { super.onResume(); Sync.flush(this); shown = ""; paint(); ui.postDelayed(tick, 1000) }
    override fun onPause() { ui.removeCallbacks(tick); super.onPause() }

    /** A workout whose service was killed (a snapshot, but nothing running): finish it where it stopped, so nothing recorded is lost. */
    private fun recoverUnfinished() {
        if (Engine.current != null) return
        val w = WatchStore.loadActive(this) ?: return
        w.finish(w.last?.t ?: System.currentTimeMillis())
        if (w.distanceM >= WatchMath.MIN_SAVE_M) WatchStore.queue(this, w)
        WatchStore.clearActive(this)
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun text(s: String, size: Float = 14f, bold: Boolean = false) = TextView(this).apply { this.text = s; textSize = size; gravity = Gravity.CENTER; if (bold) setTypeface(typeface, Typeface.BOLD); setTextColor(0xFFFFFFFF.toInt()) }
    private fun button(label: String, onClick: () -> Unit) = Button(this).apply { text = label; isAllCaps = false; minHeight = dp(48); setOnClickListener { onClick() } }
    private fun send(action: String, kind: String? = null) { startService(Intent(this, WorkoutService::class.java).setAction(action).apply { if (kind != null) putExtra("kind", kind) }); shown = ""; ui.postDelayed({ paint() }, 150) }

    private fun start(kind: String) {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) { pendingKind = kind; requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION), 7); return }
        ContextCompat.startForegroundService(this, Intent(this, WorkoutService::class.java).setAction(WorkoutService.ACTION_START).putExtra("kind", kind)); shown = ""; ui.postDelayed({ paint() }, 300)
    }
    private var pendingKind = ""
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 7 && grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED && pendingKind.isNotEmpty()) start(pendingKind)
        pendingKind = ""
    }

    private fun clock(ms: Long): String { val s = ms / 1000; return if (s >= 3600) String.format(Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) else String.format(Locale.US, "%d:%02d", s / 60, s % 60) }
    private fun pace(sec: Int) = if (sec > 0) String.format(Locale.US, "%d:%02d", sec / 60, sec % 60) else "–"

    private fun paint() {
        val w = Engine.current; val now = System.currentTimeMillis()
        // the lines that change every second are refreshed in place; the buttons are rebuilt only when the state changes
        val state = if (w == null) "idle:${WatchStore.outboxIds(this).size}:${WatchStore.recent(this).size}" else if (w.paused) "paused" else "running"
        if (state != shown) { shown = state; build(w) }
        if (w != null) { live?.text = String.format(Locale.US, "%.2f %s", w.distanceM / 1000, getString(R.string.km)); liveSub?.text = "${clock(w.elapsedMs(now))}  ·  ${pace(WatchMath.paceSec(w.distanceM, w.movingMs))} ${getString(R.string.per_km)}"
            gps?.text = if (Engine.gpsGood) "" else getString(R.string.looking_for_gps) }
    }
    private var live: TextView? = null; private var liveSub: TextView? = null; private var gps: TextView? = null

    private fun build(w: WatchWorkout?) {
        root.removeAllViews(); live = null; liveSub = null; gps = null
        if (w == null) {
            root.addView(text(getString(R.string.app_name), 18f, true))
            root.addView(button(getString(R.string.walk)) { start("walk") }); root.addView(button(getString(R.string.run)) { start("run") })
            val waiting = WatchStore.outboxIds(this).size
            root.addView(text(if (waiting > 0) getString(R.string.waiting_to_sync, waiting) else getString(R.string.all_synced), 12f))
            val local = WatchStore.history(this).take(3).map { Pair(it.optLong("startedAt"), "${String.format(Locale.US, "%.2f", it.optLong("distM") / 1000.0)} ${getString(R.string.km)}") }
            val phone = WatchStore.recent(this).map { Pair(it.optLong("s"), "${String.format(Locale.US, "%.2f", it.optDouble("d", 0.0) / 1000)} ${getString(R.string.km)}") }
            val rows = (local + phone).distinctBy { it.first }.sortedByDescending { it.first }.take(5)
            root.addView(text(getString(R.string.recent), 14f, true).apply { setPadding(0, dp(12), 0, dp(4)) })
            if (rows.isEmpty()) root.addView(text(getString(R.string.none_yet), 12f)) else for (r in rows) root.addView(text("${DateFormat.getDateInstance(DateFormat.SHORT).format(Date(r.first))}  ${r.second}", 12f))
        } else {
            live = text("0.00", 34f, true); liveSub = text("", 14f); gps = text("", 12f)
            root.addView(live); root.addView(liveSub); root.addView(gps)
            root.addView(button(getString(if (w.paused) R.string.resume else R.string.pause)) { send(if (w.paused) WorkoutService.ACTION_RESUME else WorkoutService.ACTION_PAUSE) })
            if (!w.paused) root.addView(button(getString(R.string.mark)) { send(WorkoutService.ACTION_MARK) })
            root.addView(button(getString(R.string.finish)) { send(WorkoutService.ACTION_FINISH) })
        }
    }
}
