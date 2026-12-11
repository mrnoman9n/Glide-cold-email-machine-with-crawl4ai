export interface Time12hParts {
  hour12: string; // '1' .. '12'
  minute: string; // '00' .. '59'
  period: 'AM' | 'PM';
}

export function normalizeTime24h(raw: string | null | undefined, fallback = '08:30'): string {
  const clean = String(raw || '').trim();
  const match12 = clean.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/i);
  if (match12) {
    let h = Number(match12[1]);
    const m = Number(match12[2]);
    const period = match12[3].toUpperCase();
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (period === 'AM') {
        if (h === 12) h = 0;
      } else {
        if (h < 12) h += 12;
      }
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }
  const match24 = clean.match(/^(\d{1,2}):(\d{2})$/);
  if (match24) {
    const h = Number(match24[1]);
    const m = Number(match24[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }
  return fallback;
}

export function parse24hToParts(hm: string | null | undefined, fallback = '08:30'): Time12hParts {
  const norm = normalizeTime24h(hm, fallback);
  const [hStr, mStr] = norm.split(':');
  const h24 = Number(hStr);
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    hour12: String(h12),
    minute: mStr || '00',
    period,
  };
}

export function partsTo24h(hour12: string | number, minute: string | number, period: 'AM' | 'PM'): string {
  let h = Math.max(1, Math.min(12, Number(hour12) || 12));
  const m = Math.max(0, Math.min(59, Number(minute) || 0));
  if (period === 'AM') {
    if (h === 12) h = 0;
  } else {
    if (h < 12) h += 12;
  }
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTimeHm12h(hm: string | null | undefined, fallback = '8:30 AM'): string {
  if (!hm) return fallback;
  const parts = parse24hToParts(hm);
  return `${parts.hour12}:${parts.minute} ${parts.period}`;
}

export function formatSendingWindow12h(
  startHm: string | null | undefined,
  endHm: string | null | undefined
): string {
  return `${formatTimeHm12h(startHm || '08:30', '8:30 AM')} – ${formatTimeHm12h(endHm || '17:00', '5:00 PM')}`;
}

export function formatDateTime12h(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const baseOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  };
  try {
    return d.toLocaleString('en-US', timeZone ? { ...baseOptions, timeZone } : baseOptions);
  } catch {
    return d.toLocaleString('en-US', baseOptions);
  }
}

export function formatDateTimeCompact12h(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const baseOptions: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  };
  try {
    return d.toLocaleString('en-US', timeZone ? { ...baseOptions, timeZone } : baseOptions);
  } catch {
    return d.toLocaleString('en-US', baseOptions);
  }
}

export function formatTimeOnly12h(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const baseOptions: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  };
  try {
    return d.toLocaleTimeString('en-US', timeZone ? { ...baseOptions, timeZone } : baseOptions);
  } catch {
    return d.toLocaleTimeString('en-US', baseOptions);
  }
}
