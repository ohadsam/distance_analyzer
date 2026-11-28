package com.stepup.wear

import android.content.Context
import android.net.Uri
import com.google.android.gms.wearable.Asset
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

/**
 * Sends finished workouts to the phone through the Data Layer. A data item stays in the Data Layer and is delivered whenever the phone is reachable, so a workout recorded
 * without the phone around reaches it later by itself; the phone answers with an acknowledgement item, and only then does the watch forget the workout.
 */
object Sync {
    const val WORKOUT = "/stepup/workout/"
    const val ACK = "/stepup/ack/"
    const val RECENT = "/stepup/recent"

    private fun gzip(b: ByteArray): ByteArray { val o = ByteArrayOutputStream(); GZIPOutputStream(o).use { it.write(b) }; return o.toByteArray() }

    /** (Re)offers every workout that is still waiting. Identical content is not sent twice by the Data Layer. */
    fun flush(ctx: Context) {
        for (id in WatchStore.outboxIds(ctx)) {
            val json = WatchStore.readOutbox(ctx, id) ?: continue
            try {
                val req = PutDataMapRequest.create(WORKOUT + id)
                req.dataMap.putAsset("json", Asset.createFromBytes(gzip(json.toByteArray(Charsets.UTF_8))))
                Wearable.getDataClient(ctx).putDataItem(req.asPutDataRequest().setUrgent())
            } catch (_: Exception) { /* no Play Services / not ready: the next flush tries again */ }
        }
    }

    /** After the phone's acknowledgement: forget the workout and clear both data items. */
    fun clearItems(ctx: Context, id: Long) {
        try {
            val c = Wearable.getDataClient(ctx)
            c.deleteDataItems(Uri.parse("wear://*" + WORKOUT + id)); c.deleteDataItems(Uri.parse("wear://*" + ACK + id))
        } catch (_: Exception) { /* harmless: the items only take a little space */ }
    }
}
