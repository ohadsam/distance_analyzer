package com.stepup.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WearMathTest {
    @Test fun idFromPath() {
        assertEquals(1_800_000_000_000L, WearMath.idOf("/stepup/workout/1800000000000")); assertNull(WearMath.idOf("/stepup/workout/abc")); assertNull(WearMath.idOf("/stepup/ack/5"))
        assertNull(WearMath.idOf(null)); assertNull(WearMath.idOf("/stepup/workout/0")); assertNull(WearMath.idOf("/stepup/workout/-5")); assertNull(WearMath.idOf("/stepup/workout/99999999999999999999"))
    }
    @Test fun workoutShape() {
        assertTrue(WearMath.looksLikeWorkout("""{"kind":"run","startedAt":1800000000000,"distanceM":5000}"""))
        assertFalse(WearMath.looksLikeWorkout("[]")); assertFalse(WearMath.looksLikeWorkout("{}")); assertFalse(WearMath.looksLikeWorkout("""{"kind":"run"}""")); assertFalse(WearMath.looksLikeWorkout(""))
        assertFalse(WearMath.looksLikeWorkout("{\"kind\":\"run\",\"startedAt\":1," + "x".repeat(WearMath.MAX_JSON) + "}"))
    }
    @Test fun idsFromThePage() { assertEquals(listOf(5L, 7L), WearMath.ids("5, 7,x,-3,0")); assertEquals(emptyList<Long>(), WearMath.ids("")) }
}
