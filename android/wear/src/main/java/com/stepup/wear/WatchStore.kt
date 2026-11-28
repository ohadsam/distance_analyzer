package com.stepup.wear

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * What the watch keeps on itself (app-private): the running workout's snapshot, the finished workouts waiting to reach the phone (the "outbox", one file each, removed
 * only when the phone has acknowledged), the last few finished workouts for the screen, and the list of recent workouts the phone sent.
 */
object WatchStore {
    private const val PREFS = "watch"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun outbox(ctx: Context): File = File(ctx.filesDir, "outbox").also { it.mkdirs() }

    fun saveActive(ctx: Context, json: String) { prefs(ctx).edit().putString("active", json).apply() }
    fun loadActive(ctx: Context): WatchWorkout? = try { prefs(ctx).getString("active", null)?.let { WatchWorkout.fromSnapshot(JSONObject(it)) } } catch (_: Exception) { null }
    fun clearActive(ctx: Context) { prefs(ctx).edit().remove("active").apply() }

    /** A finished workout joins the outbox and the short local history. */
    fun queue(ctx: Context, w: WatchWorkout) {
        File(outbox(ctx), "${w.startedAt}.json").writeText(w.toJson().toString())
        val h = history(ctx); h.add(0, JSONObject().put("kind", w.kind).put("startedAt", w.startedAt).put("distM", Math.round(w.distanceM)).put("elapsedMs", w.elapsedMs(w.endedAt)))
        prefs(ctx).edit().putString("history", JSONArray(h.take(10)).toString()).apply()
    }
    fun outboxIds(ctx: Context): List<Long> = (outbox(ctx).listFiles() ?: emptyArray()).mapNotNull { it.name.removeSuffix(".json").toLongOrNull() }.sorted()
    fun readOutbox(ctx: Context, id: Long): String? = File(outbox(ctx), "$id.json").takeIf { it.exists() }?.readText()
    /** The phone has the workout: it can go. */
    fun acked(ctx: Context, id: Long) { File(outbox(ctx), "$id.json").delete() }

    fun history(ctx: Context): MutableList<JSONObject> = try {
        val a = JSONArray(prefs(ctx).getString("history", "[]") ?: "[]"); (0 until a.length()).map { a.getJSONObject(it) }.toMutableList()
    } catch (_: Exception) { mutableListOf() }

    /** The phone's list of recent workouts (a small JSON array it publishes). */
    fun saveRecent(ctx: Context, json: String) { if (json.length < 20_000) prefs(ctx).edit().putString("recent", json).apply() }
    fun recent(ctx: Context): List<JSONObject> = try {
        val a = JSONArray(prefs(ctx).getString("recent", "[]") ?: "[]"); (0 until minOf(a.length(), 5)).map { a.getJSONObject(it) }
    } catch (_: Exception) { emptyList() }
}
