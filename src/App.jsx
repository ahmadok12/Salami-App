import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Settings, Mic, MicOff, ArrowRight, Home, ListChecks, BarChart3,
  FileSpreadsheet, Plus, Search, Download, RefreshCw, Cloud, CloudOff,
  CheckCircle2, ExternalLink, FolderOpen, AlertTriangle, Undo2, Delete,
  Pencil, ArchiveRestore, ChevronDown, MapPin, Gift, Share2, Printer, History, ChevronRight, FileDown, Loader2
} from 'lucide-react';
import {
  CURRENCY_PRESETS,
  DEFAULT_CONFIG,
  LEDGER_HEADERS,
  formatCurrency,
  breakdownAmountToNotes,
  serializeNotesBreakdown,
  parseNotesBreakdown,
  generateEntryId,
  CURRENCY_VOICE_DEFAULT
} from './config/defaults.js';
import {
  loadLocalConfig,
  saveLocalConfig,
  loadSheetMeta,
  saveSheetMeta,
  getAllEntries,
  addEntryOfflineFirst,
  updateEntryOfflineFirst,
  discardEntryOfflineFirst,
  getPendingQueueCount,
  requestPersistentStorage,
  upsertSyncedEntries,
  isOnboardingCompleted,
  setOnboardingCompleted,
  mergeRemoteConfig,
  loadActiveSession,
  saveActiveSession
} from './db/indexedDb.js';
import { isGoogleConfigured, signInWithGoogle, getAccessToken, getStoredUser } from './services/googleAuth.js';
import {
  createWeddingSpreadsheet,
  openGooglePicker,
  fetchLedgerAndConfig
} from './services/googleSheets.js';
import { processSyncQueue, exportEntriesToCSV, isSyncInProgress } from './services/syncEngine.js';
import SettingsDrawer from './components/SettingsDrawer.jsx';
import EnvelopeClearSheet from './components/EnvelopeClearSheet.jsx';
import BanknoteTile from './components/BanknoteTile.jsx';
import Preloader from './components/Preloader.jsx';
import OnboardingFlow from './components/OnboardingFlow.jsx';
import EntryEditSheet from './components/EntryEditSheet.jsx';
import SessionSheet from './components/SessionSheet.jsx';
import GiftPicker, { giftLabel } from './components/GiftPicker.jsx';
import PrintReport from './components/PrintReport.jsx';
import { saveReportAsPdf, buildPdfFileName } from './services/pdfExport.js';
import { groupByGuest, describeEntry, buildSummaryText, normalizeGuestName } from './services/reports.js';

export default function App() {
  const [activeTab, setActiveTab] = useState('collect'); // collect | ledger | summary | sheet
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [entries, setEntries] = useState([]);
  const [sheetMeta, setSheetMeta] = useState({ spreadsheetId: null, spreadsheetName: null, spreadsheetUrl: null });
  const [googleUser, setGoogleUser] = useState(() => getStoredUser());
  const [needsAuth, setNeedsAuth] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingQueue, setPendingQueue] = useState(0);
  const [syncingNow, setSyncingNow] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showPreloader, setShowPreloader] = useState(true);
  const [preloaderFading, setPreloaderFading] = useState(false);
  const [onboardingDone, setOnboardingDone] = useState(true);
  const [activeSession, setActiveSession] = useState(''); // '' = all sessions
  const [sessionSheetOpen, setSessionSheetOpen] = useState(false);

  // Collect form state (all optional fields deselected by default)
  const [mode, setMode] = useState('Cash'); // Cash | Envelope | Gift
  const [amount, setAmount] = useState(0);
  const [notesMap, setNotesMap] = useState({});
  const [customAmountInput, setCustomAmountInput] = useState('');
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [selectedSide, setSelectedSide] = useState('');
  const [selectedCity, setSelectedCity] = useState('');
  const [customCity, setCustomCity] = useState('');
  const [note, setNote] = useState('');
  const [gifts, setGifts] = useState([]);
  const [giftDetails, setGiftDetails] = useState('');
  const [showGiftPicker, setShowGiftPicker] = useState(false);
  const [listening, setListening] = useState(false);

  // Ledger / Summary / Sheet tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState('All');
  const [clearingEntry, setClearingEntry] = useState(null);
  const [editingEntry, setEditingEntry] = useState(null);
  const [summaryCollector, setSummaryCollector] = useState('All');
  const [sheetPreviewTab, setSheetPreviewTab] = useState('Ledger');
  const [ledgerView, setLedgerView] = useState('entries'); // entries | guests
  const [expandedGuest, setExpandedGuest] = useState(null);
  const [savingPdf, setSavingPdf] = useState(false);

  // Toast with Undo
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const nameInputRef = useRef(null);

  const currencyPreset = CURRENCY_PRESETS[config.currency] || CURRENCY_PRESETS.PKR;
  const activeQuickChips =
    Array.isArray(config.quick_chips) && config.quick_chips.length > 0
      ? config.quick_chips
      : currencyPreset.quickChips;

  // Boot: load IndexedDB, request persistent storage, listen to online/offline
  useEffect(() => {
    (async () => {
      const minDelay = new Promise((resolve) => setTimeout(resolve, 950));
      await requestPersistentStorage();
      const [cfg, meta, savedEntries, qCount, onboarded, session] = await Promise.all([
        loadLocalConfig(),
        loadSheetMeta(),
        getAllEntries(),
        getPendingQueueCount(),
        isOnboardingCompleted(),
        loadActiveSession()
      ]);
      setActiveSession(session);
      setConfig(cfg);
      setSheetMeta(meta);
      setEntries(savedEntries);
      setPendingQueue(qCount);
      setOnboardingDone(onboarded);
      await minDelay;
      setPreloaderFading(true);
      setTimeout(() => setShowPreloader(false), 320);
      if (meta?.spreadsheetId) applySyncResult(await processSyncQueue({ pull: true }));
    })();

    const onOnline = async () => {
      setIsOnline(true);
      applySyncResult(await processSyncQueue({ pull: true }));
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Every minute while online and connected: upload anything queued and pull other collectors' rows
  useEffect(() => {
    if (!sheetMeta.spreadsheetId) return undefined;
    const id = setInterval(async () => {
      if (!navigator.onLine || !getAccessToken() || document.hidden) return;
      applySyncResult(await processSyncQueue({ pull: true }));
    }, 60_000);
    return () => clearInterval(id);
  }, [sheetMeta.spreadsheetId]);

  // onUndo: optional async callback shown as an "Undo" button on the toast
  const showToast = (message, onUndo = null) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, onUndo });
    toastTimerRef.current = setTimeout(() => setToast(null), onUndo ? 6000 : 4000);
  };

  // Message left by an automatic reload (e.g. after an app update)
  useEffect(() => {
    const msg = sessionStorage.getItem('salami_toast_after_reload');
    if (msg) {
      sessionStorage.removeItem('salami_toast_after_reload');
      showToast(msg);
    }
  }, []);

  // Archived entries stay on the device + Sheet but drop out of every working view and total
  const activeEntries = useMemo(() => entries.filter((e) => !e.archived), [entries]);
  const archivedEntries = useMemo(() => entries.filter((e) => e.archived), [entries]);

  // Single place that reacts to a sync run (queue count, reconnect prompt, pulled rows/config)
  async function applySyncResult(res) {
    if (!res) return res;
    setPendingQueue(res.remaining);
    setNeedsAuth(Boolean(res.needsAuth));
    if (res.config) setConfig(res.config);
    if (res.synced > 0 || res.pulled > 0) setEntries(await getAllEntries());
    return res;
  }

  const runSync = async (opts) => applySyncResult(await processSyncQueue(opts));

  const refreshAfterWrite = async () => {
    setEntries(await getAllEntries());
    setPendingQueue(await getPendingQueueCount());
    await runSync();
  };

  // ---------- Sessions (Mehndi / Barat / Walima …) ----------
  const sessions = useMemo(() => {
    const fromEntries = entries.map((e) => e.event).filter(Boolean);
    return Array.from(new Set([...(config.events || []), ...fromEntries]));
  }, [config.events, entries]);

  // Entries of the active session (or everything when "All sessions" is selected)
  const scopedEntries = useMemo(
    () => (activeSession ? activeEntries.filter((e) => e.event === activeSession) : activeEntries),
    [activeEntries, activeSession]
  );
  const scopedArchived = useMemo(
    () => (activeSession ? archivedEntries.filter((e) => e.event === activeSession) : archivedEntries),
    [archivedEntries, activeSession]
  );

  const sessionStats = useMemo(() => {
    const stats = { '': { count: 0, total: 0 } };
    activeEntries.forEach((e) => {
      const key = e.event || '';
      if (!stats[key]) stats[key] = { count: 0, total: 0 };
      const add = (k) => {
        stats[k].count += 1;
        if (e.status === 'Collected' && e.amount && (e.currency || config.currency) === config.currency) {
          stats[k].total += Number(e.amount);
        }
      };
      add(key);
      if (key) add('');
    });
    return stats;
  }, [activeEntries, config.currency]);

  const selectSession = async (name) => {
    setActiveSession(name);
    await saveActiveSession(name);
    setSessionSheetOpen(false);
    setLedgerFilter('All');
    setSummaryCollector('All');
  };

  const createSession = async (name) => {
    const saved = await saveLocalConfig({ ...config, events: [...(config.events || []), name] }, true);
    setConfig(saved);
    await selectSession(name);
    showToast(`Started session: ${name}`);
    await runSync();
  };

  // Next auto-incrementing envelope number scoped to device prefix
  const nextEnvelopeNo = useMemo(() => {
    const prefix = config.envelope_prefix || '';
    let maxNum = 0;
    entries.forEach((e) => {
      if (e.envelope_no && e.envelope_no.startsWith(prefix)) {
        const numPart = parseInt(e.envelope_no.slice(prefix.length).replace(/^#/, ''), 10);
        if (!Number.isNaN(numPart) && numPart > maxNum) maxNum = numPart;
      }
    });
    return `${prefix}${maxNum + 1}`;
  }, [entries, config.envelope_prefix]);

  // Auto-adaptive cities (most frequent floated to front)
  const adaptiveCities = useMemo(() => {
    const counts = {};
    entries.forEach((e) => {
      if (e.city) counts[e.city] = (counts[e.city] || 0) + 1;
    });
    const merged = Array.from(new Set([...Object.keys(counts), ...(config.cities_adaptive || [])]));
    return merged.sort((a, b) => (counts[b] || 0) - (counts[a] || 0)).slice(0, 6);
  }, [entries, config.cities_adaptive]);

  // Smart autocomplete suggestions for guest names
  const nameSuggestions = useMemo(() => {
    const q = guestName.trim().toLowerCase();
    if (q.length < 2) return [];
    const unique = Array.from(new Set(activeEntries.map((e) => e.guest_name)));
    return unique.filter((n) => n.toLowerCase().includes(q) && n.toLowerCase() !== q).slice(0, 4);
  }, [guestName, activeEntries]);

  // Duplicate warning within last 2 minutes
  const recentDuplicate = useMemo(() => {
    const q = guestName.trim().toLowerCase();
    if (q.length < 3) return null;
    const twoMinAgo = Date.now() - 2 * 60 * 1000;
    return activeEntries.find(
      (e) => e.guest_name.toLowerCase() === q && new Date(e.timestamp).getTime() > twoMinAgo
    );
  }, [guestName, activeEntries]);

  // What this guest gave earlier (any session) — shown while collecting
  const guestHistory = useMemo(() => {
    const q = normalizeGuestName(guestName);
    if (q.length < 3) return [];
    return activeEntries.filter((e) => normalizeGuestName(e.guest_name) === q);
  }, [guestName, activeEntries]);

  const tapQuickChip = (chipVal) => {
    setShowCustomInput(false);
    const nextAmount = amount + chipVal;
    setAmount(nextAmount);
    const updatedNotes = { ...notesMap };
    if (currencyPreset.denominations.includes(chipVal)) {
      updatedNotes[chipVal] = (updatedNotes[chipVal] || 0) + 1;
    } else {
      const broken = breakdownAmountToNotes(chipVal, config.currency);
      Object.entries(broken).forEach(([d, q]) => {
        updatedNotes[d] = (updatedNotes[d] || 0) + q;
      });
    }
    setNotesMap(updatedNotes);
  };

  const applyCustomAmount = (valStr) => {
    const cleaned = valStr.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '').slice(0, 8);
    setCustomAmountInput(cleaned);
    const num = Math.max(0, parseInt(cleaned, 10) || 0);
    setAmount(num);
    setNotesMap(breakdownAmountToNotes(num, config.currency));
  };

  const tapCustomNumpadKey = (key) => {
    if (key === 'DEL') {
      applyCustomAmount(customAmountInput.slice(0, -1));
    } else if (key === 'CLEAR') {
      applyCustomAmount('');
    } else if (key === '00') {
      if (customAmountInput) applyCustomAmount(customAmountInput + '00');
    } else {
      applyCustomAmount(customAmountInput + key);
    }
  };

  const tapHonorific = (prefix) => {
    setGuestName((prev) => {
      const trimmed = prev.trim();
      if (trimmed.toLowerCase().startsWith(prefix.toLowerCase() + ' ')) return prev;
      return `${prefix} ${trimmed}`.trimStart();
    });
    nameInputRef.current?.focus();
  };

  const toggleVoiceInput = () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast('Voice input is not supported in this browser.');
      return;
    }
    if (listening) {
      setListening(false);
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = config.voice_lang || CURRENCY_VOICE_DEFAULT[config.currency] || 'en-PK';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setGuestName((prev) => (prev ? `${prev.trim()} ${transcript}` : transcript));
      setListening(false);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const resetCollectForm = () => {
    setAmount(0);
    setNotesMap({});
    setCustomAmountInput('');
    setShowCustomInput(false);
    setGuestName('');
    setSelectedGroup('');
    setSelectedSide('');
    setSelectedCity('');
    setCustomCity('');
    setNote('');
    setGifts([]);
    setGiftDetails('');
    setShowGiftPicker(false);
  };

  const handleSaveAndNext = async () => {
    const trimmedName = guestName.trim();
    if (!trimmedName) {
      showToast('Please enter Guest Name.');
      return;
    }
    if (mode === 'Cash' && amount <= 0) {
      showToast('Please tap an amount.');
      return;
    }
    if (mode === 'Gift' && gifts.length === 0 && !giftDetails.trim()) {
      showToast('Pick a gift (e.g. Sweets) or add details.');
      return;
    }

    const finalCity = customCity.trim() || selectedCity;
    const isEnvelope = mode === 'Envelope';
    const isGift = mode === 'Gift';
    const hasCash = mode === 'Cash';
    const breakdown = hasCash ? serializeNotesBreakdown(notesMap) : '';

    const entry = {
      id: generateEntryId(),
      timestamp: new Date().toISOString(),
      guest_name: trimmedName,
      amount: hasCash ? amount : null,
      currency: config.currency,
      mode,
      envelope_no: isEnvelope ? nextEnvelopeNo : '',
      status: isEnvelope ? 'Pending' : 'Collected',
      notes_breakdown: breakdown,
      notes_map: hasCash ? notesMap : {},
      collected_by: googleUser?.name || config.active_collector || 'Collector 1',
      event: activeSession,
      group: selectedGroup,
      side: selectedSide,
      city: finalCity,
      note: note.trim(),
      archived: false,
      updated_at: '',
      gifts: [...gifts],
      gift_details: giftDetails.trim()
    };

    await addEntryOfflineFirst(entry);
    setEntries(await getAllEntries());
    setPendingQueue(await getPendingQueueCount());
    resetCollectForm();

    const giftText = entry.gifts.length ? entry.gifts.join(', ') : entry.gift_details;
    showToast(
      isEnvelope
        ? `Saved Envelope ${entry.envelope_no} — ${entry.guest_name}`
        : isGift
        ? `Saved ${entry.guest_name} — 🎁 ${giftText}`
        : `Saved ${entry.guest_name} — ${formatCurrency(entry.amount, entry.currency)}${giftText ? ' + 🎁' : ''}`,
      () => handleUndoSave(entry.id)
    );

    // Trigger background sync if online & connected
    await runSync();
  };

  // Undo of a brand-new save: hard-delete if it never reached the Sheet, otherwise archive it
  // (previously a synced entry was deleted locally but its row stayed in the Sheet).
  const handleUndoSave = async (entryId) => {
    setToast(null);
    const outcome = await discardEntryOfflineFirst(entryId, { allowHardDelete: !isSyncInProgress() });
    await refreshAfterWrite();
    if (outcome === 'archived') showToast('Already synced — moved to Archived instead.');
  };

  const handleSaveEdit = async (original, form) => {
    const currency = original.currency || config.currency;
    const newAmount = form.amount === '' ? null : Number(form.amount);
    const isEnvelope = form.mode === 'Envelope';
    const isGift = form.mode === 'Gift';
    const amountChanged = newAmount !== (original.amount ?? null);

    let notesMap = original.notes_map || {};
    if (!newAmount || isGift) notesMap = {};
    else if (amountChanged || Object.keys(notesMap).length === 0) {
      notesMap = breakdownAmountToNotes(newAmount, currency);
    }

    const updated = {
      ...original,
      guest_name: form.guest_name.trim(),
      mode: form.mode,
      amount: isGift ? null : newAmount,
      envelope_no: isEnvelope ? form.envelope_no.trim() : '',
      status: isEnvelope && !newAmount ? 'Pending' : 'Collected',
      notes_map: notesMap,
      notes_breakdown: serializeNotesBreakdown(notesMap),
      event: form.event,
      group: form.group,
      side: form.side,
      city: form.city.trim(),
      note: form.note.trim(),
      gifts: [...form.gifts],
      gift_details: form.gift_details.trim(),
      updated_at: new Date().toISOString()
    };

    await updateEntryOfflineFirst(updated);
    setEditingEntry(null);
    showToast(`Updated ${updated.guest_name}`, async () => {
      setToast(null);
      await updateEntryOfflineFirst({ ...original, updated_at: new Date().toISOString() });
      await refreshAfterWrite();
    });
    await refreshAfterWrite();
  };

  const handleToggleArchive = async (entry) => {
    const archiving = !entry.archived;
    await updateEntryOfflineFirst({ ...entry, archived: archiving, updated_at: new Date().toISOString() });
    setEditingEntry(null);
    showToast(archiving ? `Archived ${entry.guest_name}` : `Restored ${entry.guest_name}`, async () => {
      setToast(null);
      await updateEntryOfflineFirst({ ...entry, updated_at: new Date().toISOString() });
      await refreshAfterWrite();
    });
    await refreshAfterWrite();
  };

  const handleClearEnvelope = async (entry, clearedAmount) => {
    const breakdownObj = breakdownAmountToNotes(clearedAmount, entry.currency || config.currency);
    const updated = {
      ...entry,
      amount: clearedAmount,
      status: 'Collected',
      notes_breakdown: serializeNotesBreakdown(breakdownObj),
      notes_map: breakdownObj,
      updated_at: new Date().toISOString()
    };
    await updateEntryOfflineFirst(updated);
    const freshEntries = await getAllEntries();
    setEntries(freshEntries);
    setPendingQueue(await getPendingQueueCount());

    const nextPending = freshEntries.find(
      (e) =>
        e.status === 'Pending' &&
        !e.archived &&
        e.id !== entry.id &&
        (!activeSession || e.event === activeSession)
    );
    setClearingEntry(nextPending || null);
    showToast(`Cleared ${entry.envelope_no} — ${formatCurrency(clearedAmount, updated.currency)}`);
    await runSync();
  };

  const handleSaveConfig = async (newCfg) => {
    const saved = await saveLocalConfig(newCfg, true);
    setConfig(saved);
    setPendingQueue(await getPendingQueueCount());
    showToast('Wedding settings saved.');
    await runSync();
  };

  const handleCompleteOnboarding = async (newCfg) => {
    const saved = await saveLocalConfig(newCfg, true);
    await setOnboardingCompleted(true);
    setConfig(saved);
    setOnboardingDone(true);
    setPendingQueue(await getPendingQueueCount());
    showToast(`Ready for ${saved.wedding_title}!`);
  };

  // Google Auth & Sheet Actions
  const handleGoogleSignIn = async () => {
    try {
      const { accessToken, user } = await signInWithGoogle();
      setGoogleUser(user);
      setNeedsAuth(false);

      let activeCfg = config;
      if (user.name && (!config.active_collector || config.active_collector === 'Collector 1')) {
        activeCfg = await saveLocalConfig({ ...config, active_collector: user.name }, false);
        setConfig(activeCfg);
      }

      const existingMeta = await loadSheetMeta();
      if (!existingMeta?.spreadsheetId) {
        setSyncingNow(true);
        try {
          const meta = await createWeddingSpreadsheet(accessToken, activeCfg);
          await saveSheetMeta(meta);
          setSheetMeta(meta);
          await runSync();
          setEntries(await getAllEntries());
          showToast(`Signed in & created "${meta.spreadsheetName}"!`);
        } catch (sheetErr) {
          showToast(`Signed in, but sheet creation failed: ${sheetErr.message}`);
        } finally {
          setSyncingNow(false);
        }
      } else {
        setSyncingNow(true);
        try {
          const res = await runSync({ pull: true });
          setEntries(await getAllEntries());
          showToast(
            res.synced > 0
              ? `Signed in as ${user.name} • Synced ${res.synced} item(s)`
              : `Signed in as ${user.name}`
          );
        } finally {
          setSyncingNow(false);
        }
      }
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleCreateSheet = async () => {
    const token = getAccessToken();
    if (!token) {
      showToast('Sign in with Google first.');
      return;
    }
    try {
      setSyncingNow(true);
      const meta = await createWeddingSpreadsheet(token, config);
      await saveSheetMeta(meta);
      setSheetMeta(meta);
      await runSync();
      setEntries(await getAllEntries());
      showToast('Wedding Google Sheet created & linked!');
    } catch (err) {
      showToast(err.message);
    } finally {
      setSyncingNow(false);
    }
  };

  const handleJoinSharedSheet = async () => {
    const token = getAccessToken();
    if (!token) {
      showToast('Sign in with Google first.');
      return;
    }
    try {
      const picked = await openGooglePicker(token);
      if (!picked) return;
      setSyncingNow(true);
      await saveSheetMeta(picked);
      setSheetMeta(picked);
      const remote = await fetchLedgerAndConfig(token, picked.spreadsheetId);
      // keeps this device's collector name + envelope prefix, and any edits not yet uploaded
      const mergedCfg = await mergeRemoteConfig(remote.config, { force: true });
      if (mergedCfg) setConfig(mergedCfg);
      await upsertSyncedEntries(remote.entries);
      setEntries(await getAllEntries());
      await runSync();
      showToast(`Connected to ${picked.spreadsheetName}`);
    } catch (err) {
      showToast(err.message);
    } finally {
      setSyncingNow(false);
    }
  };

  const handleManualSync = async () => {
    setSyncingNow(true);
    const res = await runSync({ pull: true });
    setEntries(await getAllEntries());
    setSyncingNow(false);
    if (res.offline) showToast('Offline — entries safely stored on device.');
    else if (res.localOnly) showToast('Local Mode — connect a Google Sheet to sync.');
    else if (res.needsAuth) showToast('Google session expired — tap Reconnect to keep syncing.');
    else if (res.busy) showToast('Sync already running…');
    else {
      const parts = [`Uploaded ${res.synced}`];
      if (res.pulled) parts.push(`downloaded ${res.pulled}`);
      if (res.failed) parts.push(`${res.failed} will retry`);
      showToast(parts.join(' • '));
    }
  };

  // Derived metrics
  const pendingEnvelopes = useMemo(() => scopedEntries.filter((e) => e.status === 'Pending'), [scopedEntries]);
  const collectors = useMemo(
    () => Array.from(new Set(scopedEntries.map((e) => e.collected_by).filter(Boolean))),
    [scopedEntries]
  );

  const filteredLedger = useMemo(() => {
    const base = ledgerFilter === 'Archived' ? scopedArchived : scopedEntries;
    return base.filter((e) => {
      if (ledgerFilter === 'Pending' && e.status !== 'Pending') return false;
      if (ledgerFilter === 'Gifts' && !(e.gifts?.length || e.gift_details)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return [e.guest_name, e.envelope_no, e.city, e.note, e.group, e.gift_details, (e.gifts || []).join(' ')]
          .some((v) => (v || '').toLowerCase().includes(q));
      }
      return true;
    });
  }, [scopedEntries, scopedArchived, ledgerFilter, searchQuery]);

  const giftEntryCount = useMemo(
    () => scopedEntries.filter((e) => e.gifts?.length || e.gift_details).length,
    [scopedEntries]
  );

  const guestGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const groups = groupByGuest(scopedEntries, config.currency);
    return q ? groups.filter((g) => g.name.toLowerCase().includes(q)) : groups;
  }, [scopedEntries, searchQuery, config.currency]);

  // Leave the Archived filter once nothing is archived (e.g. after restoring the last one)
  useEffect(() => {
    if (ledgerFilter === 'Archived' && scopedArchived.length === 0) setLedgerFilter('All');
    if (ledgerFilter === 'Gifts' && giftEntryCount === 0) setLedgerFilter('All');
  }, [ledgerFilter, scopedArchived.length, giftEntryCount]);


  const summaryStats = useMemo(() => {
    const scoped =
      summaryCollector === 'All'
        ? scopedEntries
        : scopedEntries.filter((e) => e.collected_by === summaryCollector);

    let totalAmount = 0;
    const otherCurrencies = {};
    const giftCounts = {};
    let giftEntries = 0;
    let totalNotes = 0;
    const denomCounts = {};
    currencyPreset.denominations.forEach((d) => {
      denomCounts[d] = 0;
    });

    scoped.forEach((e) => {
      if (e.gifts?.length || e.gift_details) {
        giftEntries += 1;
        (e.gifts?.length ? e.gifts : ['Other']).forEach((g) => {
          giftCounts[g] = (giftCounts[g] || 0) + 1;
        });
      }
      const entryCurrency = e.currency || config.currency;
      if (e.status === 'Collected' && e.amount && entryCurrency !== config.currency) {
        // never mix currencies into one total — list them separately
        otherCurrencies[entryCurrency] = (otherCurrencies[entryCurrency] || 0) + Number(e.amount);
        return;
      }
      if (e.status === 'Collected' && e.amount) {
        totalAmount += Number(e.amount);
        const map =
          e.notes_map && Object.keys(e.notes_map).length > 0
            ? e.notes_map
            : parseNotesBreakdown(e.notes_breakdown || '');
        const resolved =
          Object.keys(map).length > 0 ? map : breakdownAmountToNotes(e.amount, e.currency || config.currency);
        Object.entries(resolved).forEach(([d, q]) => {
          const denom = Number(d);
          const qty = Number(q);
          denomCounts[denom] = (denomCounts[denom] || 0) + qty;
          totalNotes += qty;
        });
      }
    });

    const totalEnvelopes = scoped.filter((e) => e.mode === 'Envelope').length;
    const clearedEnvelopes = scoped.filter((e) => e.mode === 'Envelope' && e.status === 'Collected').length;

    const uniqueGuests = new Set(scoped.map((e) => e.guest_name.trim().toLowerCase().replace(/\s+/g, ' ')));

    return {
      totalAmount,
      otherCurrencies,
      giftCounts,
      giftEntries,
      entryCount: scoped.length,
      guestCount: uniqueGuests.size,
      pendingCount: scoped.filter((e) => e.status === 'Pending').length,
      totalEnvelopes,
      clearedEnvelopes,
      totalNotes,
      denomCounts
    };
  }, [scopedEntries, summaryCollector, currencyPreset, config.currency]);

  const sessionLabel = activeSession ? `${activeSession} session` : 'All sessions';
  const summaryEntries =
    summaryCollector === 'All' ? scopedEntries : scopedEntries.filter((e) => e.collected_by === summaryCollector);

  const summaryText = () =>
    buildSummaryText({ config, sessionLabel, stats: summaryStats, collector: summaryCollector });

  const shareOnWhatsApp = () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(summaryText())}`, '_blank', 'noopener');
  };

  const handleSavePdf = async () => {
    if (savingPdf) return;
    setSavingPdf(true);
    try {
      const fileName = buildPdfFileName(config.wedding_title, sessionLabel);
      const { pages } = await saveReportAsPdf(fileName);
      showToast(`PDF saved to Downloads — ${pages} page${pages === 1 ? "" : "s"}`);
      sessionStorage.removeItem('salami_reloaded_for_update');
    } catch (err) {
      console.error(err);
      // After an app update the old page asks for PDF files that no longer exist — reload once to get the new version
      const staleApp = /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch/i.test(
        String(err?.message || '')
      );
      if (staleApp && !sessionStorage.getItem('salami_reloaded_for_update')) {
        sessionStorage.setItem('salami_reloaded_for_update', '1');
        sessionStorage.setItem('salami_toast_after_reload', 'App updated — tap Save PDF again');
        showToast('Updating app…');
        setTimeout(() => window.location.reload(), 600);
        return;
      }
      showToast(`PDF failed: ${err.message || 'try Print / PDF instead'}`);
    } finally {
      setSavingPdf(false);
    }
  };

  const shareNative = async () => {
    const text = summaryText();
    try {
      if (navigator.share) {
        await navigator.share({ title: config.wedding_title, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      showToast('Summary copied — paste it anywhere.');
    } catch (err) {
      if (err?.name !== 'AbortError') showToast('Could not share — try WhatsApp or Print.');
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F2D5BB] sm:py-6">
      {/* Mobile Shell */}
      <div className="relative flex min-h-screen w-full max-w-[430px] flex-col bg-white shadow-2xl sm:min-h-[844px] sm:rounded-[44px] sm:overflow-hidden">
        {/* Animated Splash Preloader */}
        {showPreloader && <Preloader fadingOut={preloaderFading} />}

        {/* First-Time Onboarding Flow */}
        {!onboardingDone ? (
          <OnboardingFlow initialConfig={config} onComplete={handleCompleteOnboarding} />
        ) : (
        <>
        {/* Toast */}
        {toast && (
          <div className="fixed top-4 left-1/2 z-50 flex w-[92%] max-w-[390px] -translate-x-1/2 items-center justify-between rounded-2xl bg-[#111111] px-4 py-3 text-xs font-semibold text-white shadow-xl">
            <span className="truncate pr-2">{toast.message}</span>
            {toast.onUndo && (
              <button
                onClick={toast.onUndo}
                className="flex shrink-0 items-center gap-1 rounded-full bg-[#FF7A00] px-3 py-1 text-xs font-bold text-white"
              >
                <Undo2 className="h-3 w-3" /> Undo
              </button>
            )}
          </div>
        )}

        {/* Top Header */}
        <header className="flex items-center justify-between px-6 pt-6 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="./logo-mark.png"
              alt="Salami"
              className="h-10 w-10 shrink-0 rounded-2xl bg-[#4B006E]/[0.06] p-1 object-contain"
            />
            <div className="min-w-0">
              <p className="truncate text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                {config.wedding_title}
              </p>
              <h1 className="text-[24px] font-extrabold leading-tight tracking-tight text-[#111111]">
                {activeTab === 'collect' && 'Collect Salami'}
                {activeTab === 'ledger' && 'My Ledger'}
                {activeTab === 'summary' && 'Summary'}
                {activeTab === 'sheet' && 'Google Sheet'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => (needsAuth && isOnline ? handleGoogleSignIn() : setActiveTab('sheet'))}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold ${
                needsAuth && isOnline
                  ? 'bg-amber-100 text-amber-800'
                  : !isOnline
                  ? 'bg-amber-100 text-amber-800'
                  : sheetMeta.spreadsheetId && pendingQueue === 0
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-[#F6F6F6] text-[#111111]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  !isOnline || needsAuth ? 'bg-amber-500' : sheetMeta.spreadsheetId ? 'bg-emerald-500' : 'bg-[#FF7A00]'
                }`}
              />
              {needsAuth && isOnline
                ? `Reconnect${pendingQueue ? ` (${pendingQueue})` : ''}`
                : !isOnline
                ? `Offline (${pendingQueue})`
                : sheetMeta.spreadsheetId
                ? pendingQueue > 0
                  ? `${pendingQueue} Pending`
                  : 'Synced'
                : 'Local PWA'}
            </button>

            <button
              onClick={() => setSettingsOpen(true)}
              aria-label="Wedding Settings"
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F6F6F6] text-[#111111] active:scale-95"
            >
              <Settings className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Active session switcher (Mehndi / Barat / Walima …) */}
        {activeTab !== 'sheet' && (
          <div className="px-6 pb-3">
            <button
              type="button"
              onClick={() => setSessionSheetOpen(true)}
              className="flex w-full items-center justify-between rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 text-left active:scale-[0.99]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <MapPin className="h-4 w-4 shrink-0 text-[#FF7A00]" />
                <span className="truncate text-sm font-extrabold text-[#111111]">
                  {activeSession || 'All sessions'}
                </span>
                <span className="shrink-0 text-[11px] font-semibold text-neutral-400">
                  {(sessionStats[activeSession]?.count || 0)} entries
                </span>
              </span>
              <span className="flex items-center gap-1 text-[11px] font-bold text-[#FF7A00]">
                {activeSession ? 'Switch' : 'Choose'} <ChevronDown className="h-4 w-4" />
              </span>
            </button>
          </div>
        )}

        {/* Scrollable Body */}
        <main className="flex-1 overflow-y-auto px-6 pb-28">
          {/* ================= COLLECT TAB ================= */}
          {activeTab === 'collect' && (
            <div className="space-y-5">
              {/* Mode Toggle */}
              <div className="grid grid-cols-3 gap-1 rounded-full bg-[#F6F6F6] p-1">
                {['Cash', 'Envelope', 'Gift'].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded-full py-2.5 text-[13px] font-bold transition ${
                      mode === m ? 'bg-[#111111] text-white shadow-sm' : 'text-neutral-500'
                    }`}
                  >
                    {m === 'Cash' ? '💵 Cash' : m === 'Envelope' ? '✉️ Envelope' : '🎁 Gift only'}
                  </button>
                ))}
              </div>

              {/* Amount Card or Envelope Serial Card */}
              {mode === 'Cash' ? (
                <div className="rounded-[24px] bg-[#F6F6F6] p-4">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                      Amount ({config.currency}) *
                    </span>
                    {amount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setAmount(0);
                          setNotesMap({});
                          setCustomAmountInput('');
                        }}
                        className="text-xs font-bold text-[#FF7A00]"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="mt-1 flex items-center justify-between">
                    <div className="text-4xl font-extrabold tracking-tight text-[#111111]">
                      {formatCurrency(amount, config.currency)}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCustomInput((v) => {
                          const next = !v;
                          if (next) {
                            setCustomAmountInput(amount > 0 ? String(amount) : '');
                          }
                          return next;
                        });
                      }}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-bold shadow-sm transition ${
                        showCustomInput
                          ? 'bg-[#111111] text-white'
                          : 'bg-white text-[#111111]'
                      }`}
                    >
                      {showCustomInput ? 'Chips' : 'Custom'}
                    </button>
                  </div>

                  {Object.keys(notesMap).length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {Object.entries(notesMap)
                        .filter(([, q]) => q > 0)
                        .sort((a, b) => Number(b[0]) - Number(a[0]))
                        .map(([d, q]) => (
                          <span
                            key={d}
                            className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-neutral-600"
                          >
                            {Number(d).toLocaleString()} × {q}
                          </span>
                        ))}
                    </div>
                  )}

                  {showCustomInput ? (
                    <div className="mt-3.5 space-y-2.5">
                      <div className="grid grid-cols-3 gap-2">
                        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0', 'DEL'].map((k) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => tapCustomNumpadKey(k)}
                            aria-label={k === 'DEL' ? 'Backspace' : k}
                            className={`flex h-14 items-center justify-center rounded-[18px] text-xl font-extrabold shadow-sm transition active:scale-95 ${
                              k === 'DEL'
                                ? 'bg-neutral-200/80 text-[#111111] active:bg-[#111111] active:text-white'
                                : 'bg-white text-[#111111] active:bg-[#111111] active:text-white'
                            }`}
                          >
                            {k === 'DEL' ? <Delete className="h-5 w-5" /> : k}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className={`mt-4 grid gap-2.5 ${activeQuickChips.length <= 4 ? 'grid-cols-2' : 'grid-cols-3'}`}>
                      {activeQuickChips.map((val) => (
                        <BanknoteTile
                          key={val}
                          amount={val}
                          currency={config.currency}
                          onClick={tapQuickChip}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ) : mode === 'Gift' ? (
                <div className="rounded-[24px] bg-[#F6F6F6] p-4">
                  <GiftPicker
                    giftTypes={config.gift_types}
                    gifts={gifts}
                    details={giftDetails}
                    required
                    onGrey
                    onChange={({ gifts: g, details }) => {
                      setGifts(g);
                      setGiftDetails(details);
                    }}
                  />
                </div>
              ) : (
                <div className="rounded-[24px] bg-[#111111] p-5 text-white">
                  <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                    Write on Envelope
                  </span>
                  <div className="mt-1 flex items-baseline justify-between">
                    <span className="text-4xl font-extrabold text-[#FF7A00]">#{nextEnvelopeNo}</span>
                    <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-neutral-200">
                      Amount Pending
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-neutral-400">
                    Mark this number on the sealed lifafa and clear the amount later in Ledger.
                  </p>
                </div>
              )}

              {/* Optional non-cash gift alongside cash / envelope */}
              {mode !== 'Gift' &&
                (showGiftPicker || gifts.length > 0 || giftDetails ? (
                  <div className="rounded-[24px] border border-neutral-100 p-4">
                    <GiftPicker
                      giftTypes={config.gift_types}
                      gifts={gifts}
                      details={giftDetails}
                      onChange={({ gifts: g, details }) => {
                        setGifts(g);
                        setGiftDetails(details);
                      }}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowGiftPicker(true)}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-neutral-300 py-2.5 text-xs font-bold text-neutral-500 active:bg-[#F6F6F6]"
                  >
                    <Gift className="h-4 w-4" /> Also gave a gift? (sweets, bouquet…)
                  </button>
                ))}

              {/* Guest Name + Honorifics (Starting from Haji) */}
              <div className="space-y-2.5">
                <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                  Guest Name *
                </label>

                <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                  {config.honorifics.map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => tapHonorific(h)}
                      className="shrink-0 rounded-full bg-[#F6F6F6] px-3.5 py-2 text-xs font-bold text-[#111111] active:bg-[#111111] active:text-white"
                    >
                      {h}
                    </button>
                  ))}
                </div>

                <div className="relative flex items-center">
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Tap prefix or type / speak name..."
                    className="w-full rounded-2xl bg-[#F6F6F6] py-3.5 pl-4 pr-12 text-base font-semibold text-[#111111] outline-none focus:ring-2 focus:ring-[#111111]"
                  />
                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    aria-label="Voice input"
                    className={`absolute right-2 flex h-10 w-10 items-center justify-center rounded-xl transition ${
                      listening ? 'bg-[#FF7A00] text-white animate-pulse' : 'bg-white text-[#111111]'
                    }`}
                  >
                    {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>
                </div>

                {/* Smart Autocomplete */}
                {nameSuggestions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {nameSuggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setGuestName(s)}
                        className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-semibold text-neutral-700"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}

                {/* Duplicate warning */}
                {recentDuplicate && (
                  <div className="flex items-center gap-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                    <span>
                      <strong>{recentDuplicate.guest_name}</strong> was logged just now — save anyway?
                    </span>
                  </div>
                )}

                {/* Guest history: what they gave before (other sessions too) */}
                {!recentDuplicate && guestHistory.length > 0 && (
                  <div className="flex items-start gap-2 rounded-2xl bg-[#4B006E]/[0.06] px-3.5 py-2.5 text-xs font-semibold text-[#4B006E]">
                    <History className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Gave before:{' '}
                      {guestHistory
                        .slice(0, 3)
                        .map((e) => `${describeEntry(e)}${e.event ? ` (${e.event})` : ''}`)
                        .join(' • ')}
                      {guestHistory.length > 3 ? ` +${guestHistory.length - 3} more` : ''}
                    </span>
                  </div>
                )}
              </div>

              {/* Optional Fields — Hidden by default; toggled in Wedding Settings */}
              {(() => {
                const vf = config.visible_fields || {};
                const anyVisible = vf.group || vf.side || vf.city || vf.note;
                if (!anyVisible) return null;
                return (
                  <div className="space-y-4 border-t border-neutral-100 pt-4">
                    {vf.group && (
                      <div className="space-y-1.5">
                        <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                          Group / Relation (Optional)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {config.groups.map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => setSelectedGroup(selectedGroup === g ? '' : g)}
                              className={`rounded-full px-3.5 py-2 text-xs font-bold transition ${
                                selectedGroup === g
                                  ? 'bg-[#111111] text-white'
                                  : 'bg-[#F6F6F6] text-[#111111]'
                              }`}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {vf.side && (
                      <div className="grid grid-cols-1 gap-3">
                        {vf.side && (
                          <div className="space-y-1.5">
                            <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                              Side (Optional)
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {config.sides.map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() => setSelectedSide(selectedSide === s ? '' : s)}
                                  className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${
                                    selectedSide === s
                                      ? 'bg-[#111111] text-white'
                                      : 'bg-[#F6F6F6] text-[#111111]'
                                  }`}
                                >
                                  {s}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {vf.city && (
                      <div className="space-y-1.5">
                        <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                          City (Optional)
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {adaptiveCities.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => {
                                setSelectedCity(selectedCity === c ? '' : c);
                                setCustomCity('');
                              }}
                              className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                                selectedCity === c
                                  ? 'bg-[#111111] text-white'
                                  : 'bg-[#F6F6F6] text-[#111111]'
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          value={customCity}
                          onChange={(e) => {
                            setCustomCity(e.target.value);
                            if (e.target.value) setSelectedCity('');
                          }}
                          placeholder="Or type another city..."
                          className="mt-1.5 w-full rounded-2xl bg-[#F6F6F6] px-3.5 py-2.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#111111]"
                        />
                      </div>
                    )}

                    {vf.note && (
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Optional note (e.g. Sent via brother)..."
                        className="w-full rounded-2xl bg-[#F6F6F6] px-3.5 py-2.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#111111]"
                      />
                    )}
                  </div>
                );
              })()}

              {/* Signature Orange CTA Banner */}
              <button
                type="button"
                onClick={handleSaveAndNext}
                className="flex w-full items-center justify-between rounded-[24px] bg-[#FF7A00] px-5 py-4 text-left text-white shadow-lg shadow-[#FF7A00]/25 active:scale-[0.99]"
              >
                <div>
                  <div className="text-base font-extrabold">Save & Next</div>
                  <div className="text-xs font-medium text-white/85">
                    {(mode === 'Cash'
                      ? amount > 0
                        ? `Log ${formatCurrency(amount, config.currency)}`
                        : 'Saves instantly to device & Sheet'
                      : mode === 'Gift'
                      ? 'Log gift (no cash)'
                      : `Assign Envelope #${nextEnvelopeNo} as Pending`) +
                      (activeSession ? ` • ${activeSession}` : '')}
                  </div>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#111111] text-white">
                  <ArrowRight className="h-5 w-5" />
                </span>
              </button>
            </div>
          )}

          {/* ================= LEDGER TAB ================= */}
          {activeTab === 'ledger' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-1.5 rounded-full bg-[#F6F6F6] p-1">
                {[
                  ['entries', 'Entries'],
                  ['guests', 'By guest']
                ].map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setLedgerView(v)}
                    className={`rounded-full py-2 text-sm font-bold transition ${
                      ledgerView === v ? 'bg-[#111111] text-white shadow-sm' : 'text-neutral-500'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search guest, envelope #, or city..."
                  className="w-full rounded-2xl bg-[#F6F6F6] py-3 pl-10 pr-4 text-sm font-semibold outline-none focus:ring-2 focus:ring-[#111111]"
                />
              </div>

              {ledgerView === 'guests' ? (
                <div className="space-y-2.5">
                  {activeSession && (
                    <p className="text-[11px] font-semibold text-neutral-400">
                      Showing {activeSession} only — switch to All sessions for totals across every function.
                    </p>
                  )}
                  {guestGroups.length === 0 && (
                    <div className="rounded-[24px] bg-[#F6F6F6] p-8 text-center text-sm font-bold text-neutral-500">
                      No guests yet.
                    </div>
                  )}
                  {guestGroups.map((g) => {
                    const open = expandedGuest === g.key;
                    return (
                      <div key={g.key} className="rounded-[22px] bg-[#F6F6F6] p-4">
                        <button
                          type="button"
                          onClick={() => setExpandedGuest(open ? null : g.key)}
                          className="flex w-full items-start justify-between gap-2 text-left"
                          aria-expanded={open}
                        >
                          <div className="min-w-0">
                            <h3 className="truncate text-base font-extrabold text-[#111111]">{g.name}</h3>
                            <p className="mt-0.5 text-xs font-medium text-neutral-400">
                              {g.entries.length} {g.entries.length === 1 ? 'time' : 'times'}
                              {g.sessions.length ? ` • ${g.sessions.join(', ')}` : ''}
                              {g.pending ? ` • ${g.pending} sealed` : ''}
                            </p>
                            {g.gifts.length > 0 && (
                              <p className="mt-1 text-xs font-semibold text-[#4B006E]">🎁 {g.gifts.join(', ')}</p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <span className="text-base font-extrabold text-[#111111]">
                              {g.total ? formatCurrency(g.total, config.currency) : '—'}
                            </span>
                            <ChevronRight className={`h-4 w-4 text-neutral-400 transition ${open ? 'rotate-90' : ''}`} />
                          </div>
                        </button>
                        {open && (
                          <div className="mt-3 space-y-1.5 border-t border-neutral-200 pt-3">
                            {g.entries.map((e) => (
                              <button
                                key={e.id}
                                type="button"
                                onClick={() => (e.status === 'Pending' ? setClearingEntry(e) : setEditingEntry(e))}
                                className="flex w-full items-center justify-between rounded-xl bg-white px-3 py-2 text-left text-xs"
                              >
                                <span className="font-semibold text-neutral-500">
                                  {e.event || 'No session'} •{' '}
                                  {new Date(e.timestamp).toLocaleString([], {
                                    day: 'numeric',
                                    month: 'short',
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  })}
                                </span>
                                <span className="font-extrabold text-[#111111]">{describeEntry(e)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
              <>
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                {[
                  'All',
                  'Pending',
                  ...(giftEntryCount > 0 ? ['Gifts'] : []),
                  ...(scopedArchived.length > 0 ? ['Archived'] : [])
                ].map((f) => (
                  <button
                    key={f}
                    onClick={() => setLedgerFilter(f)}
                    className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition ${
                      ledgerFilter === f
                        ? 'bg-[#111111] text-white'
                        : 'bg-[#F6F6F6] text-neutral-600'
                    }`}
                  >
                    {f === 'Pending'
                      ? `Pending Envelopes (${pendingEnvelopes.length})`
                      : f === 'Archived'
                      ? `Archived (${scopedArchived.length})`
                      : f === 'Gifts'
                      ? `🎁 Gifts (${giftEntryCount})`
                      : f}
                  </button>
                ))}
              </div>

              {filteredLedger.length === 0 ? (
                <div className="rounded-[24px] bg-[#F6F6F6] p-8 text-center">
                  {scopedEntries.length === 0 && ledgerFilter !== 'Archived' ? (
                    <>
                      <p className="text-sm font-bold text-neutral-500">No entries yet.</p>
                      <p className="mt-1 text-xs text-neutral-400">
                        Tap the + button below to log your first salami.
                      </p>
                    </>
                  ) : (
                    <p className="text-sm font-bold text-neutral-500">Nothing matches this filter.</p>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredLedger.map((item) => {
                    const isPending = item.status === 'Pending' && !item.archived;
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => (isPending ? setClearingEntry(item) : setEditingEntry(item))}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') isPending ? setClearingEntry(item) : setEditingEntry(item);
                        }}
                        className={`cursor-pointer rounded-[22px] bg-[#F6F6F6] p-4 transition active:scale-[0.99] ${
                          isPending ? 'ring-2 ring-[#FF7A00]/40' : ''
                        } ${item.archived ? 'opacity-60' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <span className="text-[11px] font-bold text-[#FF7A00]">
                              {isPending
                                ? `Pending Envelope #${item.envelope_no} — Tap to Clear`
                                : `${item.mode === 'Gift' ? '🎁 Gift' : item.mode}${
                                    item.envelope_no ? ` #${item.envelope_no}` : ''
                                  }${item.event && !activeSession ? ` • ${item.event}` : ''}`}
                            </span>
                            <h3 className="mt-0.5 text-base font-extrabold text-[#111111]">
                              {item.guest_name}
                            </h3>
                            <p className="mt-0.5 text-xs font-medium text-neutral-400">
                              {[
                                new Date(item.timestamp).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                }),
                                item.group,
                                item.city,
                                item.collected_by
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                            </p>
                            {(item.gifts?.length > 0 || item.gift_details) && (
                              <p className="mt-1 text-xs font-semibold text-[#4B006E]">
                                {[...(item.gifts || []).map(giftLabel), item.gift_details].filter(Boolean).join(' • ')}
                              </p>
                            )}
                            {item.note && (
                              <p className="mt-0.5 text-xs italic text-neutral-500">“{item.note}”</p>
                            )}
                          </div>

                          <div className="text-right">
                            <div className="text-base font-extrabold text-[#111111]">
                              {isPending ? '—' : item.mode === 'Gift' ? '🎁' : formatCurrency(item.amount, item.currency)}
                            </div>
                            <span
                              className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                item.sync_status === 'synced'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-neutral-200 text-neutral-600'
                              }`}
                            >
                              {item.sync_status === 'synced' ? 'Synced' : 'Local'}
                            </span>
                            <div className="mt-2 flex justify-end">
                              <button
                                type="button"
                                aria-label={item.archived ? `Restore ${item.guest_name}` : `Edit ${item.guest_name}`}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  item.archived ? handleToggleArchive(item) : setEditingEntry(item);
                                }}
                                className="flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-[#111111] shadow-sm active:scale-95"
                              >
                                {item.archived ? (
                                  <><ArchiveRestore className="h-3 w-3" /> Restore</>
                                ) : (
                                  <><Pencil className="h-3 w-3" /> Edit</>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              </>
              )}
            </div>
          )}

          {/* ================= SUMMARY TAB ================= */}
          {activeTab === 'summary' && (
            <div className="space-y-4">
              {/* Collector Filter */}
              {collectors.length > 0 && (
                <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
                  {['All', ...collectors].map((c) => (
                    <button
                      key={c}
                      onClick={() => setSummaryCollector(c)}
                      className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold ${
                        summaryCollector === c
                          ? 'bg-[#111111] text-white'
                          : 'bg-[#F6F6F6] text-neutral-600'
                      }`}
                    >
                      {c === 'All' ? 'All Collectors' : c}
                    </button>
                  ))}
                </div>
              )}

              {/* Jet-Black Hero Card */}
              <div className="rounded-[28px] bg-[#111111] p-5 text-white">
                <div className="mb-3 text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                  {activeSession ? `${activeSession} session` : 'All sessions'}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <div className="text-xl font-extrabold text-[#FF7A00]">
                      {summaryStats.totalAmount.toLocaleString()}
                    </div>
                    <div className="text-[11px] font-semibold text-neutral-400">
                      Total ({config.currency})
                    </div>
                  </div>
                  <div>
                    <div className="text-xl font-extrabold">{summaryStats.guestCount}</div>
                    <div className="text-[11px] font-semibold text-neutral-400">
                      Guests{summaryStats.entryCount !== summaryStats.guestCount ? ` (${summaryStats.entryCount} entries)` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-xl font-extrabold">{summaryStats.pendingCount}</div>
                    <div className="text-[11px] font-semibold text-neutral-400">Pending</div>
                  </div>
                </div>

                {/* Envelope Progress Bar */}
                <div className="mt-4">
                  <div className="mb-1.5 flex justify-between text-[11px] font-semibold text-neutral-400">
                    <span>Envelopes Cleared</span>
                    <span>
                      {summaryStats.clearedEnvelopes}/{summaryStats.totalEnvelopes}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-[#FF7A00] transition-all"
                      style={{
                        width: `${
                          summaryStats.totalEnvelopes === 0
                            ? 100
                            : Math.round(
                                (summaryStats.clearedEnvelopes / summaryStats.totalEnvelopes) * 100
                              )
                        }%`
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Share / print this session's summary */}
              <button
                type="button"
                onClick={handleSavePdf}
                disabled={savingPdf}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#4B006E] py-3.5 text-sm font-extrabold text-white shadow-lg shadow-[#4B006E]/20 active:scale-[0.99] disabled:opacity-70"
              >
                {savingPdf ? <Loader2 className="h-5 w-5 animate-spin" /> : <FileDown className="h-5 w-5" />}
                {savingPdf ? 'Creating PDF…' : `Save PDF — ${sessionLabel}`}
              </button>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={shareOnWhatsApp}
                  className="flex flex-col items-center gap-1 rounded-2xl bg-[#25D366] py-3 text-[11px] font-extrabold text-white active:scale-95"
                >
                  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden="true">
                    <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.2 2.2 2.2 0 0 0 .1-1.2c0-.1-.2-.2-.5-.3Z" />
                  </svg>
                  WhatsApp
                </button>
                <button
                  type="button"
                  onClick={shareNative}
                  className="flex flex-col items-center gap-1 rounded-2xl bg-[#F6F6F6] py-3 text-[11px] font-extrabold text-[#111111] active:scale-95"
                >
                  <Share2 className="h-5 w-5" />
                  {typeof navigator !== 'undefined' && navigator.share ? 'Share' : 'Copy text'}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex flex-col items-center gap-1 rounded-2xl bg-[#F6F6F6] py-3 text-[11px] font-extrabold text-[#111111] active:scale-95"
                >
                  <Printer className="h-5 w-5" />
                  Print
                </button>
              </div>

              {/* Cash by Note Denomination Card */}
              <div className="rounded-[24px] bg-[#F6F6F6] p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-extrabold text-[#111111]">
                      Cash by Note Denomination
                    </h2>
                    <p className="text-xs font-medium text-neutral-500">
                      {summaryCollector === 'All'
                        ? 'Combined cash bundle verification'
                        : `Bundle held by ${summaryCollector}`}
                    </p>
                  </div>
                  <span className="rounded-full bg-[#111111] px-3 py-1 text-xs font-bold text-white">
                    {summaryStats.totalNotes} notes
                  </span>
                </div>

                <div className="space-y-2">
                  {currencyPreset.denominations.map((denom) => {
                    const qty = summaryStats.denomCounts[denom] || 0;
                    const subtotal = denom * qty;
                    const accent = currencyPreset.noteColors?.[denom] || '#111111';
                    return (
                      <div
                        key={denom}
                        className="flex items-center justify-between rounded-2xl bg-white px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className="h-3 w-3 rounded-full"
                            style={{ backgroundColor: accent }}
                          />
                          <span className="text-sm font-extrabold text-[#111111]">
                            {currencyPreset.symbol} {denom.toLocaleString()}
                          </span>
                        </div>
                        <div className="flex items-center gap-4">
                          <span className="text-xs font-bold text-neutral-400">× {qty}</span>
                          <span className="w-24 text-right text-sm font-extrabold text-[#111111]">
                            {subtotal.toLocaleString()}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-neutral-200 pt-3 text-sm font-extrabold">
                  <span>Total Cash Verified</span>
                  <span className="text-[#FF7A00]">
                    {formatCurrency(summaryStats.totalAmount, config.currency)}
                  </span>
                </div>

                {Object.keys(summaryStats.otherCurrencies).length > 0 && (
                  <div className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                    <div className="mb-1 font-extrabold">Other currencies (not in total above)</div>
                    {Object.entries(summaryStats.otherCurrencies).map(([code, total]) => (
                      <div key={code} className="flex justify-between">
                        <span>{code}</span>
                        <span>{formatCurrency(total, code)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Non-cash gifts */}
              {summaryStats.giftEntries > 0 && (
                <div className="rounded-[24px] bg-[#F6F6F6] p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-extrabold text-[#111111]">Gifts Received</h2>
                      <p className="text-xs font-medium text-neutral-500">Sweets, bouquets and other non-cash gifts</p>
                    </div>
                    <span className="rounded-full bg-[#111111] px-3 py-1 text-xs font-bold text-white">
                      {summaryStats.giftEntries} guests
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(summaryStats.giftCounts)
                      .sort((a, b) => b[1] - a[1])
                      .map(([g, n]) => (
                        <div key={g} className="flex items-center justify-between rounded-2xl bg-white px-3.5 py-2.5">
                          <span className="text-sm font-bold text-[#111111]">{giftLabel(g)}</span>
                          <span className="text-sm font-extrabold text-[#111111]">× {n}</span>
                        </div>
                      ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('ledger');
                      setLedgerFilter('Gifts');
                    }}
                    className="mt-3 w-full rounded-full bg-white py-2.5 text-xs font-bold text-[#111111]"
                  >
                    See who gave what
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ================= GOOGLE SHEET & SYNC TAB ================= */}
          {activeTab === 'sheet' && (
            <div className="space-y-4">
              {/* Connection Card */}
              <div className="rounded-[24px] bg-[#111111] p-5 text-white">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {isOnline ? (
                      <Cloud className="h-5 w-5 text-[#FF7A00]" />
                    ) : (
                      <CloudOff className="h-5 w-5 text-amber-400" />
                    )}
                    <span className="text-sm font-extrabold">
                      {googleUser ? googleUser.name : 'Local Offline Mode'}
                    </span>
                  </div>
                  <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold">
                    {pendingQueue} queued
                  </span>
                </div>

                <p className="mt-2 text-xs text-neutral-400">
                  {!isGoogleConfigured()
                    ? 'Google Cloud Client ID is not set in .env yet. All entries are safely saved in IndexedDB and ready for CSV export.'
                    : sheetMeta.spreadsheetId
                    ? `Linked to "${sheetMeta.spreadsheetName}" via drive.file scope.`
                    : 'Sign in with Gmail — your wedding Google Sheet will be created automatically.'}
                </p>

                <div className="mt-4 flex flex-wrap gap-2">
                  {!googleUser ? (
                    <button
                      onClick={handleGoogleSignIn}
                      disabled={syncingNow}
                      className="rounded-full bg-[#FF7A00] px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-60"
                    >
                      {syncingNow ? 'Setting up Sheet...' : 'Sign in with Google'}
                    </button>
                  ) : (
                    <>
                      {(needsAuth || !getAccessToken()) && (
                        <button
                          onClick={handleGoogleSignIn}
                          disabled={syncingNow}
                          className="rounded-full bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-[#111111]"
                        >
                          Reconnect Google
                        </button>
                      )}
                      <button
                        onClick={handleCreateSheet}
                        disabled={syncingNow}
                        className="rounded-full bg-[#FF7A00] px-4 py-2.5 text-xs font-extrabold text-white"
                      >
                        Create New Sheet
                      </button>
                      <button
                        onClick={handleJoinSharedSheet}
                        disabled={syncingNow}
                        className="flex items-center gap-1.5 rounded-full bg-white/15 px-4 py-2.5 text-xs font-bold text-white"
                      >
                        <FolderOpen className="h-3.5 w-3.5" /> Join Shared Sheet
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={handleManualSync}
                  disabled={syncingNow}
                  className="flex items-center justify-center gap-2 rounded-2xl bg-[#F6F6F6] py-3.5 text-xs font-extrabold text-[#111111]"
                >
                  <RefreshCw className={`h-4 w-4 ${syncingNow ? 'animate-spin' : ''}`} />
                  Sync Now
                </button>
                <button
                  onClick={() => exportEntriesToCSV(entries, config.wedding_title)}
                  className="flex items-center justify-center gap-2 rounded-2xl bg-[#F6F6F6] py-3.5 text-xs font-extrabold text-[#111111]"
                >
                  <Download className="h-4 w-4" />
                  Export .CSV
                </button>
              </div>

              {sheetMeta.spreadsheetUrl && (
                <a
                  href={sheetMeta.spreadsheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between rounded-2xl bg-[#F6F6F6] px-4 py-3.5 text-xs font-extrabold text-[#111111]"
                >
                  <span className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    Open in Google Sheets
                  </span>
                  <ExternalLink className="h-4 w-4 text-neutral-400" />
                </a>
              )}

              {/* Live 2-Tab Schema Preview */}
              <div className="rounded-[24px] bg-[#F6F6F6] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-neutral-500">
                    Sheet Schema Preview
                  </span>
                  <div className="flex gap-1 rounded-full bg-white p-1">
                    {['Ledger', '_Config'].map((t) => (
                      <button
                        key={t}
                        onClick={() => setSheetPreviewTab(t)}
                        className={`rounded-full px-3 py-1 text-[11px] font-bold ${
                          sheetPreviewTab === t ? 'bg-[#111111] text-white' : 'text-neutral-500'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                {sheetPreviewTab === 'Ledger' ? (
                  <div className="overflow-x-auto rounded-xl bg-white p-2">
                    <table className="w-full text-left text-[11px]">
                      <thead>
                        <tr className="border-b border-neutral-100 text-neutral-400">
                          {LEDGER_HEADERS.slice(0, 7).map((h) => (
                            <th key={h} className="px-2 py-1.5 font-bold">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {entries.slice(0, 5).map((e) => (
                          <tr key={e.id} className="border-b border-neutral-50 font-medium">
                            <td className="px-2 py-1.5 text-neutral-400">{e.id.slice(0, 8)}</td>
                            <td className="px-2 py-1.5">
                              {new Date(e.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </td>
                            <td className="px-2 py-1.5 font-bold">{e.guest_name}</td>
                            <td className="px-2 py-1.5">{e.amount ?? '—'}</td>
                            <td className="px-2 py-1.5">{e.currency}</td>
                            <td className="px-2 py-1.5">{e.mode}</td>
                            <td className="px-2 py-1.5">{e.envelope_no || '—'}</td>
                          </tr>
                        ))}
                        {entries.length === 0 && (
                          <tr>
                            <td colSpan={7} className="px-2 py-4 text-center text-neutral-400">
                              No rows yet — add an entry to preview.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="space-y-1.5 rounded-xl bg-white p-3 text-xs">
                    {Object.entries(config).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3 border-b border-neutral-50 pb-1">
                        <span className="font-bold text-neutral-500">{k}</span>
                        <span className="truncate font-semibold text-[#111111]">
                          {Array.isArray(v) ? v.join(', ') : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="text-center">
                <a
                  href="./privacy.html"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-neutral-400 underline"
                >
                  Zero-Server Privacy Policy
                </a>
              </div>
            </div>
          )}
        </main>

        {/* Docked 4-Tab Bottom Nav with Central Quick-Add Button */}
        <nav className="fixed bottom-0 left-1/2 z-40 flex w-full max-w-[430px] -translate-x-1/2 items-center justify-around border-t border-neutral-100 bg-white/95 px-3 py-3 backdrop-blur-md sm:absolute">
          <button
            onClick={() => setActiveTab('collect')}
            className={`flex flex-col items-center gap-0.5 text-[11px] font-bold ${
              activeTab === 'collect' ? 'text-[#FF7A00]' : 'text-neutral-400'
            }`}
          >
            <Home className="h-5 w-5" />
            Collect
          </button>

          <button
            onClick={() => setActiveTab('ledger')}
            className={`relative flex flex-col items-center gap-0.5 text-[11px] font-bold ${
              activeTab === 'ledger' ? 'text-[#FF7A00]' : 'text-neutral-400'
            }`}
          >
            <ListChecks className="h-5 w-5" />
            Ledger
            {pendingEnvelopes.length > 0 && (
              <span className="absolute -top-1 -right-2 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#FF7A00] px-1 text-[9px] font-extrabold text-white">
                {pendingEnvelopes.length}
              </span>
            )}
          </button>

          <button
            onClick={() => {
              setActiveTab('collect');
              setTimeout(() => nameInputRef.current?.focus(), 100);
            }}
            aria-label="Quick Add"
            className="-mt-6 flex h-14 w-14 items-center justify-center rounded-full bg-[#111111] text-white shadow-xl active:scale-95"
          >
            <Plus className="h-6 w-6" />
          </button>

          <button
            onClick={() => setActiveTab('summary')}
            className={`flex flex-col items-center gap-0.5 text-[11px] font-bold ${
              activeTab === 'summary' ? 'text-[#FF7A00]' : 'text-neutral-400'
            }`}
          >
            <BarChart3 className="h-5 w-5" />
            Summary
          </button>

          <button
            onClick={() => setActiveTab('sheet')}
            className={`flex flex-col items-center gap-0.5 text-[11px] font-bold ${
              activeTab === 'sheet' ? 'text-[#FF7A00]' : 'text-neutral-400'
            }`}
          >
            <FileSpreadsheet className="h-5 w-5" />
            Sheet
          </button>
        </nav>

        {/* Modals */}
        <SettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          config={config}
          onSaveConfig={handleSaveConfig}
          onRerunOnboarding={() => setOnboardingDone(false)}
        />

        <EnvelopeClearSheet
          entry={clearingEntry}
          remainingCount={pendingEnvelopes.length}
          currency={clearingEntry?.currency || config.currency}
          quickChips={activeQuickChips}
          onClose={() => setClearingEntry(null)}
          onSaveAndNext={handleClearEnvelope}
        />

        <PrintReport
          config={config}
          sessionLabel={sessionLabel}
          collector={summaryCollector}
          stats={summaryStats}
          entries={summaryEntries}
          showSession={!activeSession}
        />

        <SessionSheet
          open={sessionSheetOpen}
          sessions={sessions}
          stats={sessionStats}
          activeSession={activeSession}
          currency={config.currency}
          onSelect={selectSession}
          onCreate={createSession}
          onClose={() => setSessionSheetOpen(false)}
        />

        <EntryEditSheet
          entry={editingEntry}
          config={config}
          sessions={sessions}
          nextEnvelopeNo={nextEnvelopeNo}
          onClose={() => setEditingEntry(null)}
          onSave={handleSaveEdit}
          onToggleArchive={handleToggleArchive}
        />
        </>
        )}
      </div>
    </div>
  );
}
