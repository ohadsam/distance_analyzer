package com.stepup.app

import org.json.JSONObject

/** The sitting-reminder settings the web app hands over (hours, how long, spacing, cap, today's step goal and the texts, which the web app owns so they follow the language). */
data class SedConfig(
    val on: Boolean, val fromHour: Int, val toHour: Int, val afterMin: Int, val gapMin: Int, val maxPerDay: Int, val goal: Long,
    val title: String, val body: String, val href: String, val snoozeLabels: List<String>,
)

/** Pure decisions of the sitting reminder (no Android types, so it is JVM-tested): when steps count as moving, and when to remind. Mirrors web/js/reminders.js smartNudge. */
object SedentaryMath {
    const val MOVE_STEPS = 20L
    val SNOOZE_MIN = listOf(15, 30, 60)

    private fun clamp(v: Int, lo: Int, hi: Int) = if (v < lo) lo else if (v > hi) hi else v
    private fun text(o: JSONObject, key: String, max: Int) = o.optString(key, "").filter { it >= ' ' }.take(max)

    /** The config from the page's JSON, or null when it is not valid JSON. Numbers are clamped, texts are short, the href must be an in-app route. */
    fun parse(json: String): SedConfig? {
        val o = try { JSONObject(json) } catch (_: Exception) { return null }
        val from = clamp(o.optInt("fromHour", 8), 0, 23)
        val to = clamp(o.optInt("toHour", 21), 1, 24)
        val href = o.optString("href", "")
        val labels = o.optJSONArray("snoozeLabels")
        return SedConfig(
            on = o.optBoolean("on", false), fromHour = from, toHour = if (to > from) to else minOf(24, from + 1),
            afterMin = clamp(o.optInt("afterMin", 90), 30, 480), gapMin = clamp(o.optInt("gapMin", 120), 30, 480), maxPerDay = clamp(o.optInt("maxPerDay", 3), 1, 8),
            goal = o.optLong("goal", 0).coerceIn(0L, 100_000L), title = text(o, "title", 80), body = text(o, "body", 200),
            href = if (Regex("^#/[A-Za-z0-9/_-]{0,60}$").matches(href)) href else "",
            snoozeLabels = SNOOZE_MIN.indices.map { i -> if (labels != null && i < labels.length()) labels.optString(i, "").filter { it >= ' ' }.take(30) else "${SNOOZE_MIN[i]}" },
        )
    }

    /** True when today's step total grew enough since the last reading to count as moving. */
    fun moved(prevSteps: Long, steps: Long): Boolean = steps - prevSteps >= MOVE_STEPS

    /**
     * Whether to remind now. [hour] is the local time of day (7.5 = 07:30). [snoozeUntil] is the time the person asked to be reminded again (0 = none): until then it stays quiet,
     * afterwards it reminds again (hours, workout and goal still apply) unless the person moved since they asked ([movedSinceSnooze]).
     */
    fun due(cfg: SedConfig, now: Long, hour: Double, lastMoveAt: Long, lastNudgeAt: Long, nudgesToday: Int, snoozeUntil: Long, movedSinceSnooze: Boolean, stepsToday: Long, workoutRunning: Boolean): Boolean {
        if (!cfg.on || workoutRunning) return false
        if (snoozeUntil > now) return false
        if (hour < cfg.fromHour || hour >= cfg.toHour) return false
        val snoozed = snoozeUntil > 0
        if (snoozed && movedSinceSnooze) return false
        if (!snoozed && (nudgesToday >= cfg.maxPerDay || (lastNudgeAt > 0 && now - lastNudgeAt < cfg.gapMin * 60_000L))) return false
        if (cfg.goal > 0 && stepsToday >= cfg.goal) return false
        return snoozed || now - lastMoveAt >= cfg.afterMin * 60_000L
    }
}
