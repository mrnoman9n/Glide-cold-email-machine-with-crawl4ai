// Pure UTC <-> IANA recipient timezone scheduling utilities using Node ICU Intl.DateTimeFormat.

const DAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseHm(hm: string): number {
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr || 0);
  const m = Number(mStr || 0);
  return h * 60 + m;
}

export function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function getLocalParts(utcDate: Date, timeZone: string): {
  weekdayShort: string;
  weekdayNum: number;
  minutesOfDay: number;
  dateKey: string;
} {
  const safeTz = isValidIanaTimezone(timeZone) ? timeZone : 'America/New_York';
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(utcDate);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const weekdayShort = get('weekday');
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  const year = get('year');
  const month = get('month');
  const day = get('day');
  return {
    weekdayShort,
    weekdayNum: DAY_MAP[weekdayShort] ?? 1,
    minutesOfDay: hour * 60 + minute,
    dateKey: `${year}-${month}-${day}`,
  };
}

export function isWithinLocalSendingWindow(
  utcDate: Date,
  timeZone: string,
  sendingDays: string[],
  startTimeHm: string,
  endTimeHm: string
): boolean {
  const local = getLocalParts(utcDate, timeZone);
  if (!sendingDays.includes(local.weekdayShort)) {
    return false;
  }
  const startMin = parseHm(startTimeHm);
  const endMin = parseHm(endTimeHm);
  return local.minutesOfDay >= startMin && local.minutesOfDay <= endMin;
}

/**
 * Finds the next UTC ISO timestamp >= fromUtcDate that falls within the recipient's
 * local IANA timezone business hours and allowed sending days.
 */
export function computeNextValidSendUtc(
  fromUtcDate: Date,
  timeZone: string,
  sendingDays: string[],
  startTimeHm: string,
  endTimeHm: string,
  jitterMinutes = 0
): string {
  const safeDays = sendingDays.length > 0 ? sendingDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const startMin = parseHm(startTimeHm);
  const endMin = parseHm(endTimeHm);
  const safeEndMin = endMin > startMin ? endMin : startMin + 60;

  let cursor = new Date(fromUtcDate.getTime() + jitterMinutes * 60_000);
  // Step in 15-minute increments up to 14 days to find the exact next valid local slot
  const maxSteps = 14 * 24 * 4;
  for (let i = 0; i < maxSteps; i++) {
    const local = getLocalParts(cursor, timeZone);
    if (safeDays.includes(local.weekdayShort) && local.minutesOfDay >= startMin && local.minutesOfDay <= safeEndMin) {
      return cursor.toISOString();
    }
    cursor = new Date(cursor.getTime() + 15 * 60_000);
  }
  return fromUtcDate.toISOString();
}
