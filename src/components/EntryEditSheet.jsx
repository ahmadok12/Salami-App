import React, { useEffect, useState } from 'react';
import { X, Archive, ArchiveRestore, Check } from 'lucide-react';
import { formatCurrency } from '../config/defaults.js';
import GiftPicker from './GiftPicker.jsx';

/**
 * Bottom sheet for editing a saved ledger entry, plus Archive / Restore.
 * Archiving is a soft delete: the row stays on the device and in the Google Sheet
 * (archived = TRUE) but is excluded from the ledger, totals and cash count.
 */
export default function EntryEditSheet({ entry, config, sessions = [], nextEnvelopeNo, onClose, onSave, onToggleArchive }) {
  const [form, setForm] = useState(null);

  useEffect(() => {
    if (!entry) {
      setForm(null);
      return;
    }
    setForm({
      guest_name: entry.guest_name || '',
      mode: entry.mode || 'Cash',
      amount: entry.amount === null || entry.amount === undefined ? '' : String(entry.amount),
      envelope_no: entry.envelope_no || '',
      event: entry.event || '',
      group: entry.group || '',
      side: entry.side || '',
      city: entry.city || '',
      note: entry.note || '',
      gifts: Array.isArray(entry.gifts) ? entry.gifts : [],
      gift_details: entry.gift_details || ''
    });
  }, [entry?.id]);

  if (!entry || !form) return null;

  const set = (key, val) => setForm((f) => ({ ...f, [key]: val }));
  const isArchived = Boolean(entry.archived);
  const vf = config.visible_fields || {};
  const numericAmount = Number(form.amount) || 0;

  const nameMissing = !form.guest_name.trim();
  const cashNeedsAmount = form.mode === 'Cash' && numericAmount <= 0;
  const giftMissing = form.mode === 'Gift' && form.gifts.length === 0 && !form.gift_details.trim();
  const canSave = !nameMissing && !cashNeedsAmount && !giftMissing;

  const switchMode = (m) => {
    setForm((f) => ({
      ...f,
      mode: m,
      envelope_no: m === 'Envelope' ? f.envelope_no || nextEnvelopeNo : f.envelope_no
    }));
  };

  // Shows a chip row if the field is turned on in settings OR this entry already has a value.
  const chipRow = (label, key, options, always = false) => {
    if (!always && !vf[key] && !entry[key]) return null;
    const list = Array.from(new Set([...(options || []), ...(entry[key] ? [entry[key]] : [])]));
    return (
      <div className="space-y-1.5">
        <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">{label}</span>
        <div className="flex flex-wrap gap-1.5">
          {list.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => set(key, form[key] === opt ? '' : opt)}
              className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${
                form[key] === opt ? 'bg-[#111111] text-white' : 'bg-[#F6F6F6] text-[#111111]'
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
      </div>
    );
  };

  const inputCls =
    'w-full rounded-2xl bg-[#F6F6F6] px-3.5 py-3 text-sm font-semibold text-[#111111] outline-none focus:ring-2 focus:ring-[#111111]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit entry"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-[430px] overflow-y-auto rounded-t-[32px] bg-white p-6 shadow-2xl"
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <span
              className={`inline-block rounded-full px-3 py-1 text-xs font-bold ${
                isArchived ? 'bg-neutral-200 text-neutral-600' : 'bg-[#FF7A00]/15 text-[#FF7A00]'
              }`}
            >
              {isArchived ? 'Archived entry' : 'Edit entry'}
            </span>
            <p className="mt-1.5 text-xs font-medium text-neutral-400">
              Logged {new Date(entry.timestamp).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
              {entry.collected_by ? ` by ${entry.collected_by}` : ''}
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

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">Guest Name *</label>
            <input
              type="text"
              value={form.guest_name}
              onChange={(e) => set('guest_name', e.target.value)}
              className={inputCls}
            />
          </div>

          <div className="grid grid-cols-3 gap-1 rounded-full bg-[#F6F6F6] p-1">
            {['Cash', 'Envelope', 'Gift'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                className={`rounded-full py-2 text-sm font-bold transition ${
                  form.mode === m ? 'bg-[#111111] text-white shadow-sm' : 'text-neutral-500'
                }`}
              >
                {m === 'Cash' ? '💵 Cash' : m === 'Envelope' ? '✉️ Envelope' : '🎁 Gift'}
              </button>
            ))}
          </div>

          {form.mode !== 'Gift' && (
          <div className={`grid gap-3 ${form.mode === 'Envelope' ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">
                Amount ({entry.currency || config.currency}){form.mode === 'Cash' ? ' *' : ''}
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={form.amount}
                placeholder={form.mode === 'Envelope' ? 'Blank = Pending' : '0'}
                onChange={(e) => set('amount', e.target.value.replace(/[^0-9]/g, '').slice(0, 8))}
                className={`${inputCls} text-lg font-extrabold`}
              />
            </div>
            {form.mode === 'Envelope' && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">Envelope #</label>
                <input
                  type="text"
                  value={form.envelope_no}
                  onChange={(e) => set('envelope_no', e.target.value.slice(0, 12))}
                  className={`${inputCls} text-lg font-extrabold`}
                />
              </div>
            )}
          </div>
          )}
          {form.mode !== 'Gift' && numericAmount > 0 && String(numericAmount) !== String(entry.amount ?? '') && (
            <p className="-mt-2 text-[11px] font-medium text-neutral-400">
              New amount {formatCurrency(numericAmount, entry.currency || config.currency)} — note count will be
              recalculated.
            </p>
          )}

          <GiftPicker
            giftTypes={config.gift_types}
            gifts={form.gifts}
            details={form.gift_details}
            required={form.mode === 'Gift'}
            onChange={({ gifts, details }) => setForm((f) => ({ ...f, gifts, gift_details: details }))}
          />

          {chipRow('Session', 'event', sessions, true)}
          {chipRow('Group / Relation', 'group', config.groups)}
          {chipRow('Side', 'side', config.sides)}

          {(vf.city || entry.city) && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">City</label>
              <input type="text" value={form.city} onChange={(e) => set('city', e.target.value)} className={inputCls} />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-neutral-400">Note</label>
            <input
              type="text"
              value={form.note}
              placeholder="e.g. Sent via brother"
              onChange={(e) => set('note', e.target.value)}
              className={inputCls}
            />
          </div>
        </div>

        <div className="mt-6 grid grid-cols-[auto_1fr] gap-2.5">
          <button
            type="button"
            onClick={() => onToggleArchive(entry)}
            className="flex items-center gap-1.5 rounded-[22px] bg-[#F6F6F6] px-4 py-3.5 text-sm font-extrabold text-[#111111] active:scale-[0.98]"
          >
            {isArchived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
            {isArchived ? 'Restore' : 'Archive'}
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => onSave(entry, form)}
            className="flex items-center justify-center gap-2 rounded-[22px] bg-[#FF7A00] px-5 py-3.5 text-sm font-extrabold text-white shadow-lg shadow-[#FF7A00]/25 disabled:opacity-40"
          >
            <Check className="h-4 w-4" /> Save Changes
          </button>
        </div>
        {!canSave && (
          <p className="mt-2 text-center text-[11px] font-semibold text-amber-700">
            {nameMissing
              ? 'Guest name is required.'
              : giftMissing
              ? 'Pick a gift or add details.'
              : 'Cash entries need an amount.'}
          </p>
        )}
      </div>
    </div>
  );
}
