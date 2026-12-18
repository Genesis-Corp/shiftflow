import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { readDay, scanDates, scanReports, recoveryOnly } from '../../../automation/humanforce-sync.mjs';
import { HumanVerificationRequired } from '../../../automation/humanforce-session.mjs';
import { rosterStatus, openReviews, perthToday } from '../rosterStatus';
import { canOfferShift } from '../shiftUtils';
import { rosterPages } from '../rosterPages';
import { planHumanforceSync } from '../humanforcePlan';
import type { AutomationRun } from '../automationFlags';

const today = '2026-10-23';
const sample = readFileSync('src/lib/__tests__/fixtures/humanforce-anonymised.csv');
const report = { format: 'csv', bytes: sample };
const success = { can_apply: true, flags: [], date: today };
const issue = { kind: 'empty_read' as const, department: null, message: 'No report' };
const run: AutomationRun = { id: 'one', source: 'humanforce', roster_date: today, created_at: '2026-10-23T02:00:00Z',
  flags: [], acknowledged_at: null, shifts_created: 0, departments_applied: 3 };

describe('Recovering missing Humanforce dates', () => {
  it('allows one full scan in the morning and limits late wake-ups to empty dates', () => {
    const morning = new Date('2026-10-22T21:00:00Z');
    expect(recoveryOnly(undefined, morning)).toBe(false);
    expect(recoveryOnly(today, morning)).toBe(true);
    expect(recoveryOnly(undefined, new Date('2026-10-22T21:45:00Z'))).toBe(true);
    expect(recoveryOnly('2026-10-22', new Date('2026-10-23T05:00:00Z'))).toBe(true);
  });

  it('freezes Perth dates and recovers only confirmed gaps, today first', () => {
    const instant = new Date('2026-10-22T16:00:00Z');
    expect(perthToday(instant)).toBe(today);
    expect(scanDates({ offset: 0, max: 21 }, instant, { today, missing: ['2026-10-25', today, '2026-12-01'] }))
      .toEqual([today, '2026-10-25']);
    expect(scanDates({ offset: 0, max: 21 }, instant, { today, missing: [] })).toEqual([]);
    expect(() => scanDates({ offset: 0, max: 21 }, instant, { today: '2026-10-22', missing: [] })).toThrow();
  });

  it('retries an empty today and transient export error once before sending any roster', async () => {
    const wait = vi.fn();
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(report);
    expect(await readDay(today, today, read, wait)).toBe(report);
    expect(read.mock.calls).toEqual([[false], [true]]);
    const transient = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(report);
    expect(await readDay(today, today, transient, wait)).toBe(report);
    const future = vi.fn().mockResolvedValue(null);
    await readDay('2026-10-24', today, future, wait);
    expect(future).toHaveBeenCalledTimes(1);
    const challenge = vi.fn().mockRejectedValue(new HumanVerificationRequired());
    await expect(readDay(today, today, challenge, wait)).rejects.toBeInstanceOf(HumanVerificationRequired);
    expect(challenge).toHaveBeenCalledTimes(1);
  });

  it('surfaces missing today even with later success, isolates invalid reports and never submits them', async () => {
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ ...report, bytes: Buffer.from('bad') })
      .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(report);
    const apply = vi.fn().mockResolvedValue(success), record = vi.fn();
    const summary = await scanReports(['2026-10-20','2026-10-21','2026-10-22',today], '2026-10-20', read, apply, record);
    expect(summary).toEqual({ checked: 1, review: true, failed: 2 });
    expect(record.mock.calls).toEqual([['2026-10-20','unpublished'], ['2026-10-21','validation'], ['2026-10-22','export']]);
    expect(apply.mock.calls).toEqual([[today, report]]);
  });

  it('never replays an uncertain import or treats a blocked date as healthy', async () => {
    const read = vi.fn().mockResolvedValue(report), apply = vi.fn().mockRejectedValue(new Error('timeout'));
    await expect(scanReports([today, '2026-10-24'],today,read,apply,vi.fn())).rejects.toThrow('timeout');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(await scanReports([today],today,read,vi.fn().mockResolvedValue({ ...success, can_apply: false }),vi.fn()))
      .toMatchObject({ review: true });
  });

  it('distinguishes a failed refresh from an earlier success, regardless of dismissal', () => {
    const blocked = { ...run, id: 'two', flags: [issue], created_at: '2026-10-23T05:00:00Z' };
    const status = rosterStatus([blocked, run]);
    expect(status[today].lastSuccess).toBe(run.created_at);
    expect(openReviews(status)).toEqual([blocked]);
    expect(openReviews(rosterStatus([run, blocked]))).toEqual([]);
    expect(openReviews(rosterStatus([{ ...blocked, acknowledged_at: 'now' }, run]))).toEqual([]);
    expect(rosterStatus([blocked])[today].lastSuccess).toBeNull();
  });

  it('handles Office and Admin Office only when unambiguous', () => {
    const entry = { name:'Alex Doe', department:'Office', start_time:'09:00:00', end_time:'14:00:00', has_break:false,
      break_duration_minutes:0, status:null, truncated:false };
    const people = [{ id:'person', name:entry.name, active:true }];
    const admin = { id:'one', name:'Admin Office' };
    expect(planHumanforceSync([entry], people, [admin], []).canApply).toBe(true);
    expect(planHumanforceSync([entry], people, [admin, { id:'two', name:'Office' }], []).canApply).toBe(false);
  });

  it('filters cover offers by time left, including overnight shifts', () => {
    const shift = { date: today, start_time: '06:00', end_time: '15:00' };
    expect(canOfferShift(shift, today, '12:00')).toBe(true);
    expect(canOfferShift(shift, today, '12:01')).toBe(false);
    expect(canOfferShift({ ...shift, start_time: '22:00', end_time: '04:00' }, '2026-10-24', '00:30')).toBe(true);
  });

  it('loads dates beyond 1,000 rows and fails visibly on a partial response', async () => {
    const rows = Array.from({length: 1500}, (_, i) => i);
    const fetch = vi.fn(async (a: number, b: number) => ({ data: rows.slice(a,b + 1), error: null }));
    expect(await rosterPages(fetch)).toEqual(rows);
    expect(fetch).toHaveBeenCalledTimes(4);
    await expect(rosterPages(async start => start ? { data: null, error: { message: 'offline' } } :
      { data: rows.slice(0,500), error: null })).rejects.toThrow('offline');
  });
});
