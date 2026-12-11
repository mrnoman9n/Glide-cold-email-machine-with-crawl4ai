import React from 'react';
import { parse24hToParts, partsTo24h } from '../lib/datetime';

interface TimePicker12hProps {
  value: string;
  onChange: (next24h: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

const HOURS_12 = ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'];
const MINUTES_60 = Array.from({ length: 60 }, (_, idx) => String(idx).padStart(2, '0'));

export const TimePicker12h: React.FC<TimePicker12hProps> = ({
  value,
  onChange,
  ariaLabel = 'Select time',
  disabled = false,
  className = '',
}) => {
  const parts = parse24hToParts(value);

  return (
    <div
      className={`w-full inline-flex items-center justify-between gap-1 rounded-lg border border-slate-800 bg-[#060913] px-2 py-1.5 font-mono ${
        disabled ? 'opacity-60 pointer-events-none' : ''
      } ${className}`}
      role="group"
      aria-label={ariaLabel}
    >
      <div className="inline-flex items-center gap-0.5">
        <select
          aria-label={`${ariaLabel} hour`}
          disabled={disabled}
          value={parts.hour12}
          onChange={(e) => onChange(partsTo24h(e.target.value, parts.minute, parts.period))}
          className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer"
        >
          {HOURS_12.map((h) => (
            <option key={h} value={h} className="bg-[#0B101E] text-white">
              {h}
            </option>
          ))}
        </select>

        <span className="text-xs font-semibold text-slate-500">:</span>

        <select
          aria-label={`${ariaLabel} minute`}
          disabled={disabled}
          value={parts.minute}
          onChange={(e) => onChange(partsTo24h(parts.hour12, e.target.value, parts.period))}
          className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer"
        >
          {MINUTES_60.map((m) => (
            <option key={m} value={m} className="bg-[#0B101E] text-white">
              {m}
            </option>
          ))}
        </select>
      </div>

      <div className="inline-flex rounded border border-slate-700/80 overflow-hidden shrink-0">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(partsTo24h(parts.hour12, parts.minute, 'AM'))}
          className={`px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
            parts.period === 'AM'
              ? 'bg-blue-600/30 text-blue-200'
              : 'bg-[#0B101E] text-slate-400 hover:text-slate-200'
          }`}
        >
          AM
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(partsTo24h(parts.hour12, parts.minute, 'PM'))}
          className={`px-1.5 py-0.5 text-[10px] font-semibold border-l border-slate-700/80 transition-colors ${
            parts.period === 'PM'
              ? 'bg-blue-600/30 text-blue-200'
              : 'bg-[#0B101E] text-slate-400 hover:text-slate-200'
          }`}
        >
          PM
        </button>
      </div>
    </div>
  );
};
