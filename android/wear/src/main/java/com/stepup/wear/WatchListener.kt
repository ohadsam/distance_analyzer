package com.stepup.wear

import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.WearableListenerService

/** Hears the phone: acknowledgements of workouts it has stored, and its list of recent workouts. */
class WatchListener : WearableListenerService() {
    override fun onDataChanged(events: DataEventBuffer) {
        for (e in events) {
            if (e.type != DataEvent.TYPE_CHANGED) continue
            val path = e.dataItem.uri.path ?: continue
            if (path.startsWith(Sync.ACK)) {
                val id = path.removePrefix(Sync.ACK).toLongOrNull() ?: continue
                WatchStore.acked(this, id); Sync.clearItems(this, id)
            } else if (path == Sync.RECENT) {
                val json = DataMapItem.fromDataItem(e.dataItem).dataMap.getString("json") ?: continue
                WatchStore.saveRecent(this, json)
            }
        }
    }
}
