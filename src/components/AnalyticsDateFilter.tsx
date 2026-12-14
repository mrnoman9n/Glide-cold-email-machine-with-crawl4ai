import React from 'react';
import { Calendar } from 'lucide-react';
import type { AnalyticsDateRangePreset } from '../types.ts';

export interface AnalyticsDateFilterValue {
  range: AnalyticsDateRangePreset;
  startDate: string;
  endDate: string;
}

interface AnalyticsDateFilterProps {
  value: AnalyticsDateFilterValue;
  onChange: (next: AnalyticsDateFilterValue) => void;
  compact?: boolean;
}

const PRESETS: Array<{ key: AnalyticsDateRangePreset; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

export function buildAnalyticsQueryString(
  filter: AnalyticsDateFilterValue,
  extra?: Record<string, string | undefined>
): string {
  const params = new URLSearchParams();
  params.set('range', filter.range);
  if (filter.range === 'custom') {
    if (filter.startDate) params.set('startDate', filter.startDate);
    if (filter.endDate) params.set('endDate', filter.endDate);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== '') params.set(k, v);
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function AnalyticsDateFilter({ value, onChange, compact = false }: AnalyticsDateFilterProps) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const weekAgoIso = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <div className="inline-flex items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg">
        <Calendar className="w-3.5 h-3.5 text-slate-500 ml-2 mr-1 shrink-0" />
        {PRESETS.map((p) => {
          const active = value.range === p.key;
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => {
                if (p.key === 'custom') {
                  onChange({
                    range: 'custom',
                    startDate: value.startDate || weekAgoIso,
                    endDate: value.endDate || todayIso,
                  });
                } else {
                  onChange({
                    range: p.key,
                    startDate: value.startDate,
                    endDate: value.endDate,
                  });
                }
              }}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                active ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {value.range === 'custom' && (
        <div className={`flex flex-wrap items-center gap-1.5 ${compact ? '' : 'bg-[#0B101E] border border-slate-800/80 rounded-lg px-2.5 py-1'}`}>
          <input
            type="date"
            aria-label="Start date"
            value={value.startDate}
            onChange={(e) => onChange({ ...value, range: 'custom', startDate: e.target.value })}
            className="bg-[#060913] border border-slate-800 rounded px-2 py-1 text-slate-200 font-mono text-[11px]"
          />
          <span className="text-slate-500">to</span>
          <input
            type="date"
            aria-label="End date"
            value={value.endDate}
            onChange={(e) => onChange({ ...value, range: 'custom', endDate: e.target.value })}
            className="bg-[#060913] border border-slate-800 rounded px-2 py-1 text-slate-200 font-mono text-[11px]"
          />
        </div>
      )}
    </div>
  );
}
