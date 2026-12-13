import React from 'react';
import { createPortal } from 'react-dom';
import { CURRENCY_PRESETS, formatCurrency } from '../config/defaults.js';
import { describeEntry } from '../services/reports.js';

/**
 * Printable report (hidden on screen). window.print() shows only this — use "Save as PDF"
 * in the print dialog to keep or send a copy. Rendered into <body> so print CSS can hide the app.
 */
export default function PrintReport({ config, sessionLabel, collector, stats, entries, showSession }) {
  const preset = CURRENCY_PRESETS[config.currency] || CURRENCY_PRESETS.PKR;
  const rows = [...entries].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const notes = preset.denominations.filter((d) => stats.denomCounts[d] > 0);
  const gifts = Object.entries(stats.giftCounts || {}).sort((a, b) => b[1] - a[1]);

  return createPortal(
    <div className="print-report">
      <div className="report-doc" data-report-doc>
      <header>
        <img src="./logo-mark.png" alt="" />
        <div>
          <h1>{config.wedding_title || 'Wedding Salami'}</h1>
          <p>
            {sessionLabel}
            {collector && collector !== 'All' ? ` • Collected by ${collector}` : ''} • Printed{' '}
            {new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
          </p>
        </div>
      </header>

      <section className="pr-stats">
        <div>
          <b>{formatCurrency(stats.totalAmount, config.currency)}</b>
          <span>Total cash</span>
        </div>
        <div>
          <b>{stats.guestCount}</b>
          <span>Guests</span>
        </div>
        <div>
          <b>
            {stats.clearedEnvelopes}/{stats.totalEnvelopes}
          </b>
          <span>Envelopes opened</span>
        </div>
        <div>
          <b>{stats.giftEntries}</b>
          <span>Gave gifts</span>
        </div>
      </section>

      {/* Always render both tables so every session's report has the same layout */}
      <div className="pr-cols">
        <table>
          <thead>
            <tr>
              <th>Note</th>
              <th>Count</th>
              <th className="r">Amount</th>
            </tr>
          </thead>
          <tbody>
            {notes.length > 0 ? (
              notes.map((d) => (
                <tr key={d}>
                  <td>
                    {preset.symbol} {d.toLocaleString()}
                  </td>
                  <td>× {stats.denomCounts[d]}</td>
                  <td className="r">{(d * stats.denomCounts[d]).toLocaleString()}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={3} className="pr-empty">No cash notes recorded</td>
              </tr>
            )}
          </tbody>
        </table>
        <table>
          <thead>
            <tr>
              <th>Gifts &amp; other currencies</th>
              <th className="r">Qty / Total</th>
            </tr>
          </thead>
          <tbody>
            {gifts.map(([g, n]) => (
              <tr key={g}>
                <td>{g}</td>
                <td className="r">× {n}</td>
              </tr>
            ))}
            {Object.entries(stats.otherCurrencies || {}).map(([code, total]) => (
              <tr key={code}>
                <td>{code}</td>
                <td className="r">{formatCurrency(total, code)}</td>
              </tr>
            ))}
            {gifts.length === 0 && Object.keys(stats.otherCurrencies || {}).length === 0 && (
              <tr>
                <td colSpan={2} className="pr-empty">No gifts or other currencies</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2>Guest list ({rows.length})</h2>
      <table className="pr-list">
        <thead>
          <tr>
            <th>#</th>
            <th>Time</th>
            <th>Guest</th>
            {showSession && <th>Session</th>}
            <th>Given</th>
            <th>Collector</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e, i) => (
            <tr key={e.id}>
              <td>{i + 1}</td>
              <td>{new Date(e.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
              <td>
                {e.guest_name}
                {e.group || e.city ? <small> — {[e.group, e.city].filter(Boolean).join(', ')}</small> : null}
              </td>
              {showSession && <td>{e.event || '—'}</td>}
              <td>{describeEntry(e)}</td>
              <td>{e.collected_by}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={showSession ? 6 : 5} className="pr-empty">No guests recorded yet</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="pr-foot">Recorded with Salami — offline-first wedding salami ledger</p>
      </div>
    </div>,
    document.body
  );
}
