import React, { useState } from 'react';
import { X, Plus, Check, Layers } from 'lucide-react';
import { formatCurrency } from '../config/defaults.js';

/**
 * Picks the session (e.g. Mehndi, Barat, Walima) this device is collecting for, or creates a new one.
 * New entries are saved into the active session, and the Ledger + Summary show only that session.
 */
export default function SessionSheet({ open, sessions, stats, activeSession, currency, onSelect, onCreate, onClose }) {
  const [draft, setDraft] = useState('');
  if (!open) return null;

  const trimmed = draft.trim();
  const exists = sessions.some((s) => s.toLowerCase() === trimmed.toLowerCase());

  const create = () => {
    if (!trimmed) return;
    if (exists) {
      onSelect(sessions.find((s) => s.toLowerCase() === trimmed.toLowerCase()));
    } else {
      onCreate(trimmed);
    }
    setDraft('');
  };

  const row = (value, label, sub) => {
    const selected = activeSession === value;
    return (
      <button
        key={value || '__all'}
        type="button"
        onClick={() => onSelect(value)}
        className={`flex w-full items-center justify-between rounded-2xl px-4 py-3.5 text-left transition active:scale-[0.99] ${
          selected ? 'bg-[#111111] text-white' : 'bg-[#F6F6F6] text-[#111111]'
        }`}
      >
        <div>
          <div className="text-sm font-extrabold">{label}</div>
          <div className={`text-[11px] font-semibold ${selected ? 'text-neutral-300' : 'text-neutral-400'}`}>{sub}</div>
        </div>
        {selected && <Check className="h-5 w-5 text-[#FF7A00]" />}
      </button>
    );
  };

  const subFor = (key) => {
    const s = stats[key] || { count: 0, total: 0 };
    return `${s.count} ${s.count === 1 ? 'entry' : 'entries'} • ${formatCurrency(s.total, currency)}`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[2px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose session"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full max-w-[430px] overflow-y-auto rounded-t-[32px] bg-white p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-xl font-extrabold tracking-tight text-[#111111]">Sessions</h2>
            <p className="text-xs font-medium text-neutral-500">
              New entries go into the selected session.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[#F6F6F6]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2">
          {sessions.map((s) => row(s, s, subFor(s)))}
          {row('', (
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-4 w-4" /> All sessions
            </span>
          ), `View everything • ${subFor('')}`)}
        </div>

        <div className="mt-5 space-y-2 rounded-[22px] bg-[#F6F6F6] p-4">
          <label className="text-xs font-bold uppercase tracking-wider text-neutral-500">Start a new session</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, 30))}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), create())}
              placeholder="e.g. Barat, Nikkah, Dholki"
              className="flex-1 rounded-2xl bg-white px-3.5 py-3 text-sm font-semibold outline-none focus:ring-2 focus:ring-[#111111]"
            />
            <button
              type="button"
              onClick={create}
              disabled={!trimmed}
              aria-label="Add session"
              className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FF7A00] text-white disabled:opacity-40"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>
          {trimmed && exists && (
            <p className="text-[11px] font-semibold text-neutral-500">“{trimmed}” already exists — tap + to switch to it.</p>
          )}
        </div>
      </div>
    </div>
  );
}
