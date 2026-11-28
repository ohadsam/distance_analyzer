package com.stepup.wear

import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin
import kotlin.math.sqrt

/** One GPS reading. */
data class Fix(val lat: Double, val lon: Double, val t: Long, val acc: Float)

/** Pure watch-side maths (no Android types, so it is JVM-tested): distance, pace, energy. Mirrors the phone app's workout.js. */
object WatchMath {
    const val MAX_ACC_M = 35f
    const val MAX_SPEED_MPS = 12.0
    const val MOVE_MPS = 0.5
    const val GAP_MS = 15_000L
    const val MIN_SAVE_M = 20.0
    const val MAX_POINTS = 3000
    const val MAX_MARKS = 50

    fun haversineM(aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
        val r = 6_371_000.0
        val p1 = Math.toRadians(aLat); val p2 = Math.toRadians(bLat)
        val dp = p2 - p1; val dl = Math.toRadians(bLon - aLon)
        val h = sin(dp / 2) * sin(dp / 2) + cos(p1) * cos(p2) * sin(dl / 2) * sin(dl / 2)
        return 2 * r * atan2(sqrt(h), sqrt(1 - h))
    }
    fun valid(lat: Double, lon: Double) = lat in -90.0..90.0 && lon in -180.0..180.0 && !(lat == 0.0 && lon == 0.0)

    /** Energy: MET x kg x hours (walk 3.5, run 9.8); the phone recomputes it with the person's own weight. */
    fun kcal(kind: String, movingMs: Long, weightKg: Double = 70.0): Int = ((if (kind == "run") 9.8 else 3.5) * weightKg * (movingMs / 3_600_000.0)).roundToInt()
    /** Seconds per kilometre, 0 when the distance is too short to say. */
    fun paceSec(distanceM: Double, movingMs: Long): Int = if (distanceM >= 20) (movingMs / 1000.0 / (distanceM / 1000.0)).roundToInt() else 0
}

/** A workout being recorded on the watch: fixes in, distance / moving time / kilometre splits / points / interim points out, as the record the phone app imports. */
class WatchWorkout(val kind: String, val startedAt: Long) {
    var endedAt = 0L; private set
    var distanceM = 0.0; private set
    var movingMs = 0L; private set
    var paused = false; private set
    private var pausedAt = 0L
    private var pausedMs = 0L
    var last: Fix? = null; private set
    private var lastPoint: Fix? = null
    val splits = ArrayList<LongArray>()      // [km, atMs]
    val points = ArrayList<DoubleArray>()    // [lat, lon, t]
    val marks = ArrayList<JSONObject>()

    val finished get() = endedAt > 0
    /** Wall-clock time without the paused stretches. */
    fun elapsedMs(now: Long): Long {
        val end = if (finished) endedAt else now
        return maxOf(0L, end - startedAt - pausedMs - (if (paused && !finished) end - pausedAt else 0L))
    }
    fun pause(now: Long) { if (!paused && !finished) { paused = true; pausedAt = now; last = null } }   // no last fix: the pause is not a jump
    fun resume(now: Long) { if (paused) { pausedMs += now - pausedAt; paused = false; pausedAt = 0 } }
    fun finish(now: Long) { if (paused) resume(now); if (!finished) endedAt = maxOf(now, startedAt + 1) }

    /** Takes a fix; true when it was used (good accuracy, newer than the last one, not a teleport). */
    fun addFix(f: Fix): Boolean {
        if (paused || finished || !WatchMath.valid(f.lat, f.lon) || f.acc > WatchMath.MAX_ACC_M) return false
        val prev = last
        if (prev == null) { last = f; addPoint(f); return true }
        val dt = f.t - prev.t; if (dt <= 0) return false
        val d = WatchMath.haversineM(prev.lat, prev.lon, f.lat, f.lon)
        if (d / (dt / 1000.0) > WatchMath.MAX_SPEED_MPS) return false
        last = f
        if (d / (dt / 1000.0) >= WatchMath.MOVE_MPS) {
            val before = distanceM
            distanceM += d; movingMs += minOf(dt, WatchMath.GAP_MS)
            val km0 = (before / 1000).toInt(); val km1 = (distanceM / 1000).toInt()
            for (k in km0 + 1..km1) splits.add(longArrayOf(k.toLong(), movingMs))
        }
        addPoint(f); return true
    }
    private fun addPoint(f: Fix) {
        val lp = lastPoint
        if (lp != null && WatchMath.haversineM(lp.lat, lp.lon, f.lat, f.lon) < 8 && f.t - lp.t < 10_000) return
        lastPoint = f; points.add(doubleArrayOf(f.lat, f.lon, f.t.toDouble()))
        if (points.size > WatchMath.MAX_POINTS) { val keep = points.filterIndexed { i, _ -> i % 2 == 0 }; points.clear(); points.addAll(keep) } // thin out a very long workout
    }

    /** An interim finish point: where you are and the totals so far; null without a position, while paused or finished, within 3 s of the last one, or at the cap. */
    fun mark(now: Long, weightKg: Double = 70.0): JSONObject? {
        val l = last ?: return null
        if (paused || finished || marks.size >= WatchMath.MAX_MARKS) return null
        if (marks.isNotEmpty() && now - marks.last().getLong("t") < 3000) return null
        val m = JSONObject().put("n", marks.size + 1).put("lat", l.lat).put("lon", l.lon).put("t", now).put("distM", distanceM.roundToLong()).put("movingMs", movingMs)
            .put("elapsedMs", elapsedMs(now)).put("paceSec", WatchMath.paceSec(distanceM, movingMs)).put("kcal", WatchMath.kcal(kind, movingMs, weightKg))
        marks.add(m); return m
    }

    /** The record the phone app imports (the shape of its history records). */
    fun toJson(): JSONObject {
        val o = JSONObject().put("kind", kind).put("startedAt", startedAt).put("endedAt", endedAt).put("elapsedMs", elapsedMs(endedAt)).put("distanceM", distanceM.roundToLong()).put("movingMs", movingMs)
        val sp = JSONArray(); for (s in splits) sp.put(JSONObject().put("km", s[0]).put("atMs", s[1])); o.put("splits", sp)
        val pt = JSONArray(); for (p in points) pt.put(JSONArray().put(p[0]).put(p[1]).put(p[2].toLong())); o.put("points", pt)
        o.put("marks", JSONArray(marks.map { it })); return o
    }

    /** The running state, to survive the app or the service being killed. */
    fun snapshot(): JSONObject {
        val o = toJson(); o.put("paused", paused).put("pausedAt", pausedAt).put("pausedMs", pausedMs)
        last?.let { o.put("last", JSONObject().put("lat", it.lat).put("lon", it.lon).put("t", it.t).put("acc", it.acc.toDouble())) }
        return o
    }

    companion object {
        /** A workout from a snapshot, or null when it is not one. */
        fun fromSnapshot(o: JSONObject): WatchWorkout? {
            val kind = o.optString("kind", ""); val started = o.optLong("startedAt", 0)
            if ((kind != "walk" && kind != "run") || started <= 0) return null
            val w = WatchWorkout(kind, started)
            w.endedAt = o.optLong("endedAt", 0); w.distanceM = o.optDouble("distanceM", 0.0); w.movingMs = o.optLong("movingMs", 0)
            w.paused = o.optBoolean("paused", false); w.pausedAt = o.optLong("pausedAt", 0); w.pausedMs = o.optLong("pausedMs", 0)
            o.optJSONArray("splits")?.let { a -> for (i in 0 until a.length()) { val s = a.getJSONObject(i); w.splits.add(longArrayOf(s.getLong("km"), s.getLong("atMs"))) } }
            o.optJSONArray("points")?.let { a -> for (i in 0 until a.length()) { val p = a.getJSONArray(i); w.points.add(doubleArrayOf(p.getDouble(0), p.getDouble(1), p.getDouble(2))) } }
            o.optJSONArray("marks")?.let { a -> for (i in 0 until a.length()) w.marks.add(a.getJSONObject(i)) }
            o.optJSONObject("last")?.let { l -> w.last = Fix(l.getDouble("lat"), l.getDouble("lon"), l.getLong("t"), l.optDouble("acc", 5.0).toFloat()) }
            return w
        }
    }
}
