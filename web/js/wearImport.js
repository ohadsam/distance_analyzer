// Imports the workouts recorded on a Wear OS watch (Android app only). The phone app receives them in the background (WearInbox); this hands each one to the history,
// validated like any restored record and never replacing a workout that is already saved, then clears the inbox. Everything stays on the device.
import { native } from './native.js';
import { sanitizeWorkout } from './workout.js';
import { saveRecord } from './store.js';
import { pushAlert } from './ui/notify.js';

let busy = false;
/** Returns how many new workouts were added. */
export async function importWear() {
  if (!native.available || busy) return 0; busy = true;
  try {
    const ids = native.wearIds(); if (!ids.length) return 0; let added = 0;
    for (const id of ids) {
      let rec = null; try { rec = sanitizeWorkout(JSON.parse(native.wearTake(id))); } catch { rec = null; }
      if (rec && rec.distanceM >= 20 && await saveRecord(rec)) added++; // a duplicate or garbage is dropped; either way the inbox is cleared below
    }
    native.wearDone(ids);
    if (added) import('./syncNative.js').then((m) => m.syncNative()).catch(() => { /* the lists refresh at the next sync */ }); // the widgets and the watch's list follow the new workout (loaded on demand)
    if (added) pushAlert({ id: `wear-${Date.now()}`, kind: 'info', title: 'wearImported', lines: ['wearImportedBody'], params: { n: added }, href: '#/history' });
    return added;
  } finally { busy = false; }
}
