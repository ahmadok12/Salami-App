import React from 'react';
import { DEFAULT_GIFT_TYPES } from '../config/defaults.js';

export const GIFT_EMOJI = {
  Sweets: '🍬',
  Mithai: '🍬',
  Bouquet: '💐',
  Flowers: '💐',
  'Dry Fruit': '🥜',
  'Gift Box': '🎁',
  Clothes: '👔',
  Jewellery: '💍',
  Gold: '💍',
  Cake: '🎂',
  Other: '✨'
};

export function giftLabel(g) {
  return `${GIFT_EMOJI[g] || '🎁'} ${g}`;
}

/** Multi-select gift chips (sweets, bouquet…) plus a free-text details box. */
export default function GiftPicker({ giftTypes, gifts, details, onChange, required = false, onGrey = false }) {
  const idle = onGrey ? 'bg-white' : 'bg-[#F6F6F6]';
  const types = Array.isArray(giftTypes) && giftTypes.length > 0 ? giftTypes : DEFAULT_GIFT_TYPES;
  // keep gifts that came from another device even if this device's list doesn't have them
  const list = Array.from(new Set([...types, ...gifts]));

  const toggle = (g) => {
    const next = gifts.includes(g) ? gifts.filter((x) => x !== g) : [...gifts, g];
    onChange({ gifts: next, details });
  };

  return (
    <div className="space-y-2">
      <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
        {required ? 'Gift *' : 'Also gave (optional)'}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {list.map((g) => {
          const on = gifts.includes(g);
          return (
            <button
              key={g}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(g)}
              className={`rounded-full px-3.5 py-2 text-xs font-bold transition ${
                on ? 'bg-[#111111] text-white' : `${idle} text-[#111111]`
              }`}
            >
              {giftLabel(g)}
            </button>
          );
        })}
      </div>
      <input
        type="text"
        value={details}
        onChange={(e) => onChange({ gifts, details: e.target.value.slice(0, 120) })}
        placeholder="Details (e.g. 2 kg mithai, red roses)"
        className={`w-full rounded-2xl ${idle} px-3.5 py-2.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#111111]`}
      />
    </div>
  );
}
