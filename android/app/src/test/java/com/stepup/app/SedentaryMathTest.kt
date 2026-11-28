package com.stepup.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SedentaryMathTest {
    private val min = 60_000L
    private val now = 1_800_000_000_000L
    private fun cfg(json: String = """{"on":true,"fromHour":8,"toHour":21,"afterMin":90,"gapMin":120,"maxPerDay":3,"goal":8000,"title":"T","body":"b","href":"#/workout/walk","snoozeLabels":["15 min","30 min","1 h"]}""") = SedentaryMath.parse(json)!!

    @Test fun parseClampsAndValidates() {
        val c = cfg("""{"on":true,"fromHour":30,"toHour":2,"afterMin":5,"gapMin":9999,"maxPerDay":0,"goal":-4,"title":"a\u0001b","href":"https://evil.example"}""")
        assertEquals(23, c.fromHour); assertEquals(24, c.toHour); assertEquals(30, c.afterMin); assertEquals(480, c.gapMin); assertEquals(1, c.maxPerDay); assertEquals(0L, c.goal)
        assertEquals("ab", c.title); assertEquals("", c.href); assertEquals(listOf("15", "30", "60"), c.snoozeLabels)
        assertNull(SedentaryMath.parse("not json")); assertFalse(SedentaryMath.parse("{}")!!.on)
        assertEquals("#/workout/walk", cfg().href); assertEquals(listOf("15 min", "30 min", "1 h"), cfg().snoozeLabels)
    }
    @Test fun movingNeedsEnoughSteps() { assertTrue(SedentaryMath.moved(100, 130)); assertFalse(SedentaryMath.moved(100, 110)); assertFalse(SedentaryMath.moved(500, 3)) }
    @Test fun remindsAfterLongSittingInTheWakingHours() {
        val c = cfg()
        assertFalse(SedentaryMath.due(c, now, 10.0, now - 60 * min, 0, 0, 0, false, 1000, false)) // only 60 min
        assertTrue(SedentaryMath.due(c, now, 10.0, now - 91 * min, 0, 0, 0, false, 1000, false))
        assertFalse(SedentaryMath.due(c, now, 7.5, now - 200 * min, 0, 0, 0, false, 1000, false)) // before the window
        assertFalse(SedentaryMath.due(c, now, 21.0, now - 200 * min, 0, 0, 0, false, 1000, false)) // the window ends at 21:00
        assertFalse(SedentaryMath.due(c.copy(on = false), now, 10.0, now - 200 * min, 0, 0, 0, false, 1000, false))
    }
    @Test fun quietWhileWorkingOutAtTheCapAndWithinTheGapOrAfterTheGoal() {
        val c = cfg(); val sat = now - 200 * min
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, 0, 0, 0, false, 1000, true))
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, 0, 3, 0, false, 1000, false))
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, now - 100 * min, 1, 0, false, 1000, false))
        assertTrue(SedentaryMath.due(c, now, 10.0, sat, now - 121 * min, 1, 0, false, 1000, false))
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, 0, 0, 0, false, 8000, false))
    }
    @Test fun snoozeIsQuietUntilTheChosenTimeThenRemindsAgainUnlessYouMoved() {
        val c = cfg(); val sat = now - 20 * min
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, now - 10 * min, 1, now + 5 * min, false, 1000, false))
        assertTrue(SedentaryMath.due(c, now, 10.0, sat, now - 40 * min, 3, now - 1, false, 1000, false)) // the cap and the 90 minutes do not apply to a snoozed reminder
        assertFalse(SedentaryMath.due(c, now, 10.0, sat, now - 40 * min, 3, now - 1, true, 1000, false))
        assertFalse(SedentaryMath.due(c, now, 22.0, sat, now - 40 * min, 3, now - 1, false, 1000, false)) // still not at night
    }
}
