import type { AutomationRun } from './automationFlags';

export function perthToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export function perthTime(now = new Date()) {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Perth', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now);
}

export type RosterStatus = Record<string, { latest: AutomationRun; lastSuccess: string | null }>;

// Input is newest first. Dismissing an alert never changes whether a date synced.
export function rosterStatus(rows: AutomationRun[]): RosterStatus {
  const days: RosterStatus = {};
  for (const row of rows) {
    const day = days[row.roster_date] ??= { latest: row, lastSuccess: null };
    if (!row.flags.length && !day.lastSuccess) day.lastSuccess = row.created_at;
  }
  return days;
}

export function openReviews(days: RosterStatus) {
  return Object.values(days).map(d => d.latest)
    .filter(run => run.flags.length > 0 && !run.acknowledged_at)
    .sort((a, b) => a.roster_date.localeCompare(b.roster_date));
}
