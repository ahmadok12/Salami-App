import Dexie from 'dexie';
import { DEFAULT_CONFIG } from '../config/defaults.js';

export const db = new Dexie('SalamiBookDB');

db.version(1).stores({
  entries: 'id, timestamp, guest_name, mode, status, collected_by, event, sync_status',
  config: 'key',
  syncQueue: '++queueId, entryId, action, createdAt'
});

/**
 * Request persistent browser storage so Android/iOS doesn't evict IndexedDB under storage pressure.
 */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      const persisted = await navigator.storage.persist();
      return persisted;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Estimate remaining browser storage for offline confidence display.
 */
export async function getStorageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      return { usage, quota };
    }
  } catch {
    // ignore
  }
  return { usage: 0, quota: 0 };
}

export async function loadLocalConfig() {
  const row = await db.config.get('wedding_config');
  if (row && row.value) {
    return {
      ...DEFAULT_CONFIG,
      ...row.value,
      visible_fields: {
        ...DEFAULT_CONFIG.visible_fields,
        ...(row.value.visible_fields || {})
      }
    };
  }
  await db.config.put({ key: 'wedding_config', value: DEFAULT_CONFIG });
  return { ...DEFAULT_CONFIG };
}

export async function saveLocalConfig(newConfig, enqueueSync = true) {
  const merged = {
    ...DEFAULT_CONFIG,
    ...newConfig,
    visible_fields: {
      ...DEFAULT_CONFIG.visible_fields,
      ...(newConfig.visible_fields || {})
    },
    updated_at: new Date().toISOString()
  };
  await db.config.put({ key: 'wedding_config', value: merged });
  if (enqueueSync) {
    // Deduplicate pending config syncs
    await db.syncQueue.where('action').equals('SYNC_CONFIG').delete();
    await db.syncQueue.add({
      entryId: 'wedding_config',
      action: 'SYNC_CONFIG',
      payload: merged,
      createdAt: new Date().toISOString(),
      retryCount: 0
    });
  }
  return merged;
}

export async function loadSheetMeta() {
  const row = await db.config.get('sheet_meta');
  return row?.value || { spreadsheetId: null, spreadsheetUrl: null, spreadsheetName: null };
}

export async function saveSheetMeta(meta) {
  await db.config.put({ key: 'sheet_meta', value: meta });
  return meta;
}

export async function getAllEntries() {
  return db.entries.orderBy('timestamp').reverse().toArray();
}

export async function addEntryOfflineFirst(entry) {
  const record = {
    ...entry,
    sync_status: 'pending'
  };
  await db.entries.put(record);
  await db.syncQueue.add({
    entryId: record.id,
    action: 'APPEND',
    payload: record,
    createdAt: new Date().toISOString(),
    retryCount: 0
  });
  return record;
}

export async function updateEntryOfflineFirst(entry) {
  const record = {
    ...entry,
    sync_status: 'pending'
  };
  await db.entries.put(record);
  await db.syncQueue.add({
    entryId: record.id,
    action: 'UPDATE',
    payload: record,
    createdAt: new Date().toISOString(),
    retryCount: 0
  });
  return record;
}

export async function deleteEntryOfflineFirst(entryId) {
  await db.entries.delete(entryId);
  // If it was never synced (still in APPEND queue), just remove from queue
  const pendingAppends = await db.syncQueue
    .where('entryId')
    .equals(entryId)
    .and((item) => item.action === 'APPEND')
    .toArray();
  if (pendingAppends.length > 0) {
    await db.syncQueue.where('entryId').equals(entryId).delete();
  }
}

/**
 * Removes an entry the safe way.
 * - Never reached the Sheet (APPEND still queued) and no sync is running → hard delete.
 * - Already in the Sheet → archive instead, so the Sheet row is marked archived
 *   rather than left behind as an orphan that comes back on the next "Join Shared Sheet".
 * Returns 'deleted' or 'archived'.
 */
export async function discardEntryOfflineFirst(entryId, { allowHardDelete = true } = {}) {
  const entry = await db.entries.get(entryId);
  if (!entry) return 'deleted';
  const pendingAppend = await db.syncQueue
    .where('entryId')
    .equals(entryId)
    .and((item) => item.action === 'APPEND')
    .count();
  if (allowHardDelete && pendingAppend > 0) {
    await deleteEntryOfflineFirst(entryId);
    return 'deleted';
  }
  await updateEntryOfflineFirst({ ...entry, archived: true, updated_at: new Date().toISOString() });
  return 'archived';
}

export async function getPendingQueueCount() {
  return db.syncQueue.count();
}

/**
 * Merges rows pulled from the Sheet into the device without clobbering local work:
 * - entries with changes still waiting in the sync queue keep the local version;
 * - otherwise the newer version wins (by updated_at), and new remote rows are added.
 * Returns how many local rows changed.
 */
export async function upsertSyncedEntries(remoteEntries) {
  if (!Array.isArray(remoteEntries) || remoteEntries.length === 0) return 0;
  const queued = new Set((await db.syncQueue.toArray()).map((q) => q.entryId));
  const localById = new Map((await db.entries.toArray()).map((e) => [e.id, e]));
  const toPut = [];
  for (const remote of remoteEntries) {
    if (queued.has(remote.id)) continue;
    const local = localById.get(remote.id);
    if (local && (local.updated_at || '') > (remote.updated_at || '')) continue;
    const merged = { ...remote, sync_status: 'synced' };
    if (local && JSON.stringify({ ...local, sync_status: 'synced' }) === JSON.stringify(merged)) continue;
    toPut.push(merged);
  }
  if (toPut.length > 0) await db.entries.bulkPut(toPut);
  return toPut.length;
}

/** Applies a config pulled from the Sheet unless a local change is still waiting to upload. */
export async function mergeRemoteConfig(remoteConfig, { force = false } = {}) {
  if (!remoteConfig || Object.keys(remoteConfig).length === 0) return null;
  const pending = await db.syncQueue.where('action').equals('SYNC_CONFIG').count();
  if (pending > 0 && !force) return null;
  const local = await loadLocalConfig();
  if (!force && (remoteConfig.updated_at || '') <= (local.updated_at || '')) return null;
  const merged = {
    ...local,
    ...remoteConfig,
    // device-specific values never come from the shared sheet
    active_collector: local.active_collector,
    envelope_prefix: local.envelope_prefix,
    visible_fields: { ...local.visible_fields, ...(remoteConfig.visible_fields || {}) }
  };
  await db.config.put({ key: 'wedding_config', value: merged });
  return merged;
}

/** The session (e.g. "Barat") this device is collecting for. '' = all sessions. Device-local. */
export async function loadActiveSession() {
  const row = await db.config.get('active_session');
  return typeof row?.value === 'string' ? row.value : '';
}

export async function saveActiveSession(name) {
  await db.config.put({ key: 'active_session', value: name || '' });
}


export async function isOnboardingCompleted() {
  const row = await db.config.get('onboarding_completed');
  if (row && row.value === true) return true;
  // Returning users who already logged entries before this update skip onboarding automatically
  const existingCount = await db.entries.count();
  if (existingCount > 0) {
    await db.config.put({ key: 'onboarding_completed', value: true });
    return true;
  }
  return false;
}

export async function setOnboardingCompleted(done = true) {
  await db.config.put({ key: 'onboarding_completed', value: Boolean(done) });
}
