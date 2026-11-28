package com.stepup.wear

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchMathTest {
    private val t0 = 1_800_000_000_000L
    /** A point [metres] east of (32.0, 34.8). */
    private fun fixAt(metres: Double, sec: Int, acc: Float = 5f) = Fix(32.0, 34.8 + metres / (111_320.0 * Math.cos(Math.toRadians(32.0))), t0 + sec * 1000L, acc)
    private fun walk(w: WatchWorkout, seconds: Int, mps: Double = 3.0, from: Int = 0) { for (s in from..from + seconds) w.addFix(fixAt(mps * s, s)) }

    @Test fun distanceAndMovingTimeFromSteadyFixes() {
        val w = WatchWorkout("run", t0); walk(w, 100)
        assertEquals(300.0, w.distanceM, 3.0); assertEquals(100_000L, w.movingMs); assertEquals(333.0, WatchMath.paceSec(w.distanceM, w.movingMs).toDouble(), 3.0)
    }
    @Test fun badAccuracyAndTeleportsAreRejected() {
        val w = WatchWorkout("walk", t0); assertTrue(w.addFix(fixAt(0.0, 0)))
        assertFalse(w.addFix(fixAt(10.0, 1, acc = 80f))); assertFalse(w.addFix(fixAt(5000.0, 2))); assertFalse(w.addFix(fixAt(1.0, 0)))
        assertFalse(w.addFix(Fix(0.0, 0.0, t0 + 5000, 5f))); assertTrue(w.addFix(fixAt(3.0, 3)))
    }
    @Test fun standingStillAddsNoDistance() {
        val w = WatchWorkout("walk", t0); for (s in 0..60) w.addFix(fixAt(0.2 * (s % 2), s)); assertTrue(w.distanceM < 1.0); assertEquals(0L, w.movingMs)
    }
    @Test fun pauseIsNotCountedAndDoesNotCreateAJump() {
        val w = WatchWorkout("walk", t0); walk(w, 20); val d = w.distanceM
        w.pause(t0 + 20_000); assertFalse(w.addFix(fixAt(100.0, 25))); w.resume(t0 + 60_000)
        assertEquals(20_000L, w.elapsedMs(t0 + 60_000)); w.addFix(fixAt(500.0, 61)); assertEquals(d, w.distanceM, 0.01) // the first fix after a pause only sets the start
        for (s in 62..72) w.addFix(fixAt(500.0 + 3.0 * (s - 61), s)); assertTrue(w.distanceM > d + 25)
    }
    @Test fun kilometreSplitsAreRecorded() {
        val w = WatchWorkout("run", t0); walk(w, 700, 3.0); assertEquals(listOf(1L, 2L), w.splits.map { it[0] }); assertTrue(w.splits[0][1] in 330_000L..336_000L)
    }
    @Test fun interimPointsNeedAPositionAndKeepMeasuring() {
        val w = WatchWorkout("run", t0); assertNull(w.mark(t0 + 1000)); walk(w, 60)
        val m = w.mark(t0 + 61_000, 80.0)!!; assertEquals(1, m.getInt("n")); assertEquals(180.0, m.getDouble("distM"), 3.0); assertEquals(WatchMath.kcal("run", w.movingMs, 80.0), m.getInt("kcal"))
        assertNull(w.mark(t0 + 62_000)); walk(w, 30, from = 61); assertTrue(w.distanceM > 250); assertNotNull(w.mark(t0 + 100_000)); w.pause(t0 + 101_000); assertNull(w.mark(t0 + 110_000))
    }
    @Test fun theRecordHasTheShapeThePhoneImports() {
        val w = WatchWorkout("run", t0); walk(w, 120); w.mark(t0 + 121_000); w.finish(t0 + 125_000)
        val o = w.toJson(); assertEquals("run", o.getString("kind")); assertEquals(t0, o.getLong("startedAt")); assertEquals(125_000L, o.getLong("elapsedMs")); assertEquals(120_000L, o.getLong("movingMs"))
        assertTrue(o.getJSONArray("points").length() > 10); assertEquals(3, o.getJSONArray("points").getJSONArray(0).length()); assertEquals(1, o.getJSONArray("marks").length()); assertTrue(w.finished)
    }
    @Test fun snapshotRoundTripKeepsTheRunningState() {
        val w = WatchWorkout("walk", t0); walk(w, 40)
        val back = WatchWorkout.fromSnapshot(w.snapshot())!!
        assertEquals(w.distanceM, back.distanceM, 1.0); assertFalse(back.paused); assertEquals(w.points.size, back.points.size); assertNotNull(back.last)
        w.pause(t0 + 41_000); assertTrue(WatchWorkout.fromSnapshot(w.snapshot())!!.paused)
        assertNull(WatchWorkout.fromSnapshot(org.json.JSONObject("{\"kind\":\"swim\",\"startedAt\":5}"))); assertNull(WatchWorkout.fromSnapshot(org.json.JSONObject("{}")))
    }
    @Test fun aVeryLongWorkoutIsThinnedToTheCap() {
        val w = WatchWorkout("walk", t0); for (s in 0..9000) w.addFix(fixAt(9.0 * s, s)); assertTrue(w.points.size <= WatchMath.MAX_POINTS)
    }
    @Test fun energyAndPace() { assertEquals(245, WatchMath.kcal("walk", 3_600_000L)); assertEquals(686, WatchMath.kcal("run", 3_600_000L)); assertEquals(0, WatchMath.paceSec(10.0, 5000)); assertEquals(300, WatchMath.paceSec(1000.0, 300_000)) }
}
