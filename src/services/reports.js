import { CURRENCY_PRESETS, formatCurrency } from '../config/defaults.js';

export function normalizeGuestName(name = '') {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Groups entries by guest (case/space-insensitive) so you can see everything a family gave
 * across Mehndi, Barat, Walima… Cash totals only count the wedding's main currency.
 */
export function groupByGuest(entries, currency) {
  const map = new Map();
  entries.forEach((e) => {
    const key = normalizeGuestName(e.guest_name);
    if (!key) return;
    if (!map.has(key)) {
      map.set(key, { key, name: e.guest_name.trim(), total: 0, entries: [], gifts: [], sessions: new Set(), pending: 0 });
    }
    const g = map.get(key);
    g.entries.push(e);
    if (e.event) g.sessions.add(e.event);
    if (e.status === 'Pending') g.pending += 1;
    if (e.status === 'Collected' && e.amount && (e.currency || currency) === currency) g.total += Number(e.amount);
    (e.gifts || []).forEach((x) => g.gifts.push(x));
    if (e.gift_details) g.gifts.push(e.gift_details);
  });
  return Array.from(map.values())
    .map((g) => ({ ...g, sessions: Array.from(g.sessions) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

/** One-line description of what an entry was: "Rs. 5,000", "Envelope #A-3 (pending)", "🎁 Sweets". */
export function describeEntry(e) {
  const parts = [];
  if (e.status === 'Pending') parts.push(`Envelope #${e.envelope_no} (pending)`);
  else if (e.amount) parts.push(formatCurrency(e.amount, e.currency));
  const gifts = [...(e.gifts || []), e.gift_details].filter(Boolean);
  if (gifts.length) parts.push(`🎁 ${gifts.join(', ')}`);
  return parts.join(' + ') || '—';
}

/** Plain-text summary for WhatsApp / share sheet. */
export function buildSummaryText({ config, sessionLabel, stats, collector }) {
  const preset = CURRENCY_PRESETS[config.currency] || CURRENCY_PRESETS.PKR;
  const date = new Date().toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  const lines = [
    `*${config.wedding_title || 'Wedding Salami'}*`,
    `${sessionLabel}${collector && collector !== 'All' ? ` • ${collector}` : ''} • ${date}`,
    '',
    `💰 Total cash: *${formatCurrency(stats.totalAmount, config.currency)}*`,
    `👥 Guests: ${stats.guestCount}${stats.entryCount !== stats.guestCount ? ` (${stats.entryCount} entries)` : ''}`
  ];
  if (stats.totalEnvelopes > 0) {
    lines.push(`✉️ Envelopes: ${stats.clearedEnvelopes}/${stats.totalEnvelopes} opened${stats.pendingCount ? ` • ${stats.pendingCount} still sealed` : ''}`);
  }
  const notes = preset.denominations.filter((d) => stats.denomCounts[d] > 0);
  if (notes.length) {
    lines.push('', '*Cash by note*');
    notes.forEach((d) => {
      lines.push(`${preset.symbol} ${d.toLocaleString()} × ${stats.denomCounts[d]} = ${(d * stats.denomCounts[d]).toLocaleString()}`);
    });
  }
  const others = Object.entries(stats.otherCurrencies || {});
  if (others.length) {
    lines.push('', '*Other currencies*');
    others.forEach(([code, total]) => lines.push(formatCurrency(total, code)));
  }
  const gifts = Object.entries(stats.giftCounts || {}).sort((a, b) => b[1] - a[1]);
  if (gifts.length) {
    lines.push('', `*Gifts* (${stats.giftEntries} guests)`);
    gifts.forEach(([g, n]) => lines.push(`${g} × ${n}`));
  }
  lines.push('', '_Recorded with Salami app_');
  return lines.join('\n');
}
