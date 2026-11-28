package com.stepup.app

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.Asset
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.GZIPInputStream

/** Workouts recorded on the watch wait here (one file each, app-private) until the web app has imported them; the watch is told as soon as one is stored. */
object WearInbox {
    private fun dir(ctx: Context): File = File(ctx.filesDir, "wear").also { it.mkdirs() }

    /** Keeps a workout; false when it is not acceptable or the inbox is full. An id already waiting counts as kept. */
    fun add(ctx: Context, id: Long, json: String): Boolean {
        if (!WearMath.looksLikeWorkout(json)) return false
        val f = File(dir(ctx), "$id.json")
        if (f.exists()) return true
        if (ids(ctx).size >= WearMath.MAX_WAITING) return false
        f.writeText(json); return true
    }
    fun ids(ctx: Context): List<Long> = (dir(ctx).listFiles() ?: emptyArray()).mapNotNull { it.name.removeSuffix(".json").toLongOrNull() }.sorted()
    fun read(ctx: Context, id: Long): String = File(dir(ctx), "$id.json").takeIf { it.exists() }?.readText() ?: ""
    fun done(ctx: Context, id: Long) { File(dir(ctx), "$id.json").delete() }

    /** Offers the watch a short list of recent workouts to show (a JSON array of { s: start, k: kind, d: metres }). */
    fun publishRecent(ctx: Context, json: String) {
        try {
            val req = PutDataMapRequest.create(WearMath.RECENT); req.dataMap.putString("json", json)
            Wearable.getDataClient(ctx).putDataItem(req.asPutDataRequest().setUrgent())
        } catch (_: Exception) { /* no Play Services or no watch: nothing to do */ }
    }
}

/** Receives a finished workout from the watch (a compressed JSON in a Data Layer asset), stores it for the page and acknowledges it, so the watch can forget it. */
class WearListener : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        for (e in events) {
            if (e.type != DataEvent.TYPE_CHANGED) continue
            val id = WearMath.idOf(e.dataItem.uri.path) ?: continue
            val asset = DataMapItem.fromDataItem(e.dataItem).dataMap.getAsset("json") ?: continue
            val json = try { readAsset(asset) } catch (_: Exception) { null } ?: continue
            if (WearInbox.add(this, id, json)) acknowledge(id)
        }
    }

    private fun readAsset(asset: Asset): String? {
        val response = Tasks.await(Wearable.getDataClient(this).getFdForAsset(asset))
        return response.inputStream.use { raw -> GZIPInputStream(raw).use { gz -> readLimited(gz) } }
    }

    /** The whole stream as text, or null when it is longer than the limit. */
    private fun readLimited(input: java.io.InputStream): String? {
        val out = ByteArrayOutputStream(); val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > WearMath.MAX_JSON) return null
        }
        return out.toString(Charsets.UTF_8.name())
    }

    private fun acknowledge(id: Long) {
        try { Wearable.getDataClient(this).putDataItem(PutDataRequest.create(WearMath.ACK + id).setUrgent()) } catch (_: Exception) { /* the watch offers it again next time */ }
    }
}
