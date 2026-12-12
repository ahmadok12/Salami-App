import { db, loadSheetMeta, upsertSyncedEntries, mergeRemoteConfig } from '../db/indexedDb.js';
import { getAccessToken, expireToken } from './googleAuth.js';
import {
  appendLedgerRow,
  updateLedgerRowById,
  writeConfigTab,
  ensureLedgerHeaders,
  fetchLedgerAndConfig
} from './googleSheets.js';
import { LEDGER_HEADERS } from '../config/defaults.js';

let isSyncing = false;
const headersChecked = new Set();

export function isSyncInProgress() {
  return isSyncing;
}

async function queueCount() {
  return db.syncQueue.count();
}

/**
 * Drains the local IndexedDB syncQueue to Google Sheets.
 * - Items for the same entry stay in order (APPEND before UPDATE).
 * - A failing entry no longer blocks every other entry behind it: its later items are
 *   skipped for this run and retried next time.
 * - A 401 means the Google token expired: stop, mark the token expired, report needsAuth.
 * Pass { pull: true } to also download rows/config other collectors added.
 */
export async function processSyncQueue({ pull = false } = {}) {
  if (isSyncing) return { synced: 0, remaining: await queueCount(), busy: true };
  if (!navigator.onLine) return { synced: 0, remaining: await queueCount(), offline: true };

  const sheetMeta = await loadSheetMeta();
  if (!sheetMeta.spreadsheetId) {
    return { synced: 0, remaining: await queueCount(), localOnly: true };
  }
  const token = getAccessToken();
  if (!token) {
    return { synced: 0, remaining: await queueCount(), needsAuth: true };
  }

  isSyncing = true;
  let syncedCount = 0;
  let failed = 0;
  let needsAuth = false;
  let pulled = 0;
  let config = null;

  try {
    if (!headersChecked.has(sheetMeta.spreadsheetId)) {
      try {
        await ensureLedgerHeaders(token, sheetMeta.spreadsheetId);
        headersChecked.add(sheetMeta.spreadsheetId);
      } catch (err) {
        if (err.status === 401) throw err;
        console.warn('Could not upgrade Ledger headers:', err.message);
      }
    }

    const queue = await db.syncQueue.orderBy('queueId').toArray();
    const blockedEntries = new Set();
    for (const item of queue) {
      if (blockedEntries.has(item.entryId)) continue;
      try {
        if (item.action === 'APPEND') {
          await appendLedgerRow(token, sheetMeta.spreadsheetId, item.payload);
          await db.entries.update(item.entryId, { sync_status: 'synced' });
        } else if (item.action === 'UPDATE') {
          await updateLedgerRowById(token, sheetMeta.spreadsheetId, item.payload);
          await db.entries.update(item.entryId, { sync_status: 'synced' });
        } else if (item.action === 'SYNC_CONFIG') {
          await writeConfigTab(token, sheetMeta.spreadsheetId, item.payload);
        }
        await db.syncQueue.delete(item.queueId);
        syncedCount += 1;
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          needsAuth = true;
          if (err.status === 401) expireToken();
          break;
        }
        failed += 1;
        blockedEntries.add(item.entryId);
        await db.syncQueue.update(item.queueId, {
          retryCount: (item.retryCount || 0) + 1,
          lastError: err.message
        });
        console.warn('Sync item failed, will retry later:', err.message);
        if (!err.status) break; // network dropped mid-run: stop and wait for 'online'
      }
    }

    if (pull && !needsAuth) {
      const remote = await fetchLedgerAndConfig(token, sheetMeta.spreadsheetId);
      pulled = await upsertSyncedEntries(remote.entries);
      config = await mergeRemoteConfig(remote.config);
    }
  } catch (err) {
    if (err.status === 401) {
      needsAuth = true;
      expireToken();
    } else {
      console.warn('Sync failed:', err.message);
    }
  } finally {
    isSyncing = false;
  }

  return { synced: syncedCount, remaining: await queueCount(), failed, needsAuth, pulled, config };
}

/**
 * Exports all IndexedDB entries to a downloadable .CSV file (works 100% offline).
 */
export function exportEntriesToCSV(entries, weddingTitle = 'SalamiBook') {
  const escapeCsv = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = [
    LEDGER_HEADERS.join(','),
    ...entries.map((e) =>
      [
        e.id, e.timestamp, e.guest_name, e.amount ?? '', e.currency, e.mode,
        e.envelope_no, e.status, e.notes_breakdown, e.collected_by,
        e.event, e.group, e.side, e.city, e.note,
        e.archived ? 'TRUE' : 'FALSE', e.updated_at || '',
        Array.isArray(e.gifts) ? e.gifts.join(', ') : e.gifts || '', e.gift_details || ''
      ]
        .map(escapeCsv)
        .join(',')
    )
  ];

  const blob = new Blob(['﻿' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${weddingTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-ledger.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
