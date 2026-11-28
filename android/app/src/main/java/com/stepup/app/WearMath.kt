package com.stepup.app

/** Pure rules of the watch hand-over (no Android types, so it is JVM-tested): the data-item paths and what the phone accepts from the watch. */
object WearMath {
    const val WORKOUT = "/stepup/workout/"
    const val ACK = "/stepup/ack/"
    const val RECENT = "/stepup/recent"
    /** The most JSON text (uncompressed) accepted for one workout from the watch. */
    const val MAX_JSON = 6_000_000
    const val MAX_WAITING = 60

    /** The workout id (its start time) from a data-item path, or null when it is not one of ours. */
    fun idOf(path: String?): Long? {
        if (path == null || !path.startsWith(WORKOUT)) return null
        val n = path.removePrefix(WORKOUT).toLongOrNull() ?: return null
        return if (n in 1L..4_000_000_000_000L) n else null
    }
    /** Cheap shape check before a record is kept for the page (the page validates it again): a JSON object that names a kind and a start time. */
    fun looksLikeWorkout(json: String): Boolean = json.length in 20..MAX_JSON && json.trimStart().startsWith("{") && json.contains("\"kind\"") && json.contains("\"startedAt\"")
    /** The ids in the page's call ("12,34") as numbers; anything else is dropped. */
    fun ids(csv: String): List<Long> = csv.split(',').mapNotNull { it.trim().toLongOrNull() }.filter { it > 0 }
}
