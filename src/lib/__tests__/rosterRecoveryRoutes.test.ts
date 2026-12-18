import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import Papa from 'papaparse';
import { GET as gaps, POST as report } from '../../app/api/automation/gaps/route';
import { POST as recover } from '../../app/api/shifts/recover/route';
import { GET as readShifts } from '../../app/api/shifts/route';
import { perthToday } from '../rosterStatus';
import { addDays } from '../shiftUtils';

const mock = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), insert: vi.fn(), user: vi.fn(), remove: vi.fn(),
}));
vi.mock('../supabaseAdmin', () => ({ supabaseAdmin: mock }));
vi.mock('../auth', async original => ({ ...await original<typeof import('../auth')>(), requireUser: mock.user }));

const date = perthToday();
const next = addDays(date, 1), later = addDays(date, 2);
const csv = Papa.unparse([{
  textBox1: 'Phoenix / Spearwood',
  titleTextBox: 'Daily Staff Coverage By Role for ' + new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
  }).format(new Date(date)).replace(',', '').replace('Sept ', 'Sep '),
  textBox2: 'Dairy', tbDetailsMainText: 'Assistant', tbDetailsSubText: 'Sample Person',
  tbShift_1: '07:00 - 13:00', tbShift_2: '',
}]);
function request(body?: unknown, authorized = false) {
  return new NextRequest('https://test.example/api/automation/gaps', {
    headers: authorized ? { authorization: 'Bearer test-token' } : {},
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
}

let existing = false;
beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTOMATION_TOKEN = 'test-token';
  existing = false;
  mock.user.mockResolvedValue({ id: 'manager' });
  mock.insert.mockResolvedValue({ error: null });
  mock.rpc.mockResolvedValue({ data: { can_apply:true, flags:[], shifts_created:1, run_id:'saved' }, error:null });
  mock.from.mockImplementation((table: string) => {
    let day = date;
    const query = {
      insert: mock.insert, delete: mock.remove,
      select: () => query, gte: () => query, order: () => query,
      eq: (col: string, value: string) => { if (col === 'date') day = value; return query; },
      in: async () => ({ data: table === 'automation_runs' ? [{ roster_date: later }] : [], error: null }),
      limit: async () => ({ data: day === next ? [{ id: 'placed' }] : [], error: null }),
      range: async () => {
        if (table === 'departments') return { data: [{ id: 'dept', name: 'Dairy' }] };
        if (table === 'staff') return { data: [{ id: 'person', name: 'Sample Person', active: true }] };
        return { data: existing ? [{ id:'existing', date: addDays(date,-1), status:'open', start_time:'07:00', end_time:'13:00' }] : [] };
      },
    };
    return query;
  });
});

describe('Humanforce recovery boundaries', () => {
  it('gates the runner and manager endpoints separately', async () => {
    mock.user.mockResolvedValue(null);
    expect((await gaps(request())).status).toBe(401);
    expect((await report(request({ date, reason:'login' }))).status).toBe(401);
    expect((await recover(request({ date, csv, dryRun:false }, true))).status).toBe(401);
    expect(mock.from).not.toHaveBeenCalled();
  });
  it('omits both an existing roster and a successful day cleared after import', async () => {
    const result = await gaps(request(undefined,true));
    expect(await result.json()).toMatchObject({ today:date, missing:[date] });
  });
  it('records only predefined runner failures', async () => {
    expect((await report(request({ date, reason:'anything else' },true))).status).toBe(400);
    expect(mock.insert).not.toHaveBeenCalled();
    expect((await report(request({ date, reason:'unpublished' },true))).status).toBe(200);
    expect(mock.insert).toHaveBeenCalledWith(expect.objectContaining({ roster_date:date, shifts_created:0 }));
  });
  it('requires a valid preview or apply action and checks the printed date', async () => {
    expect((await recover(request({ date, csv }))).status).toBe(422);
    expect((await recover(request({ date:next, csv, dryRun:false }))).status).toBe(422);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it('previews and applies only against an empty snapshot, refusing any intervening shift', async () => {
    expect((await recover(request({ date, csv, dryRun:true }))).status).toBe(200);
    expect(mock.rpc.mock.calls[0][1]).toMatchObject({ p_expected:[], p_dry_run:true });
    expect(mock.insert).not.toHaveBeenCalled();
    existing = true;
    expect((await recover(request({ date, csv, dryRun:false }))).status).toBe(409);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    existing = false;
    expect((await recover(request({ date, csv, dryRun:false }))).status).toBe(200);
    expect(mock.rpc.mock.calls[1][1]).toMatchObject({ p_expected:[], p_dry_run:false });
  });
  it('saves a blocked apply for review but never writes a dry-run audit', async () => {
    const flags = [{ department:'Dairy', kind:'unmatched_staff', message:'Check the name' }];
    mock.rpc.mockResolvedValue({ data:{ can_apply:false, flags, run_id:null }, error:null });
    await recover(request({ date, csv, dryRun:true }));
    expect(mock.insert).not.toHaveBeenCalled();
    await recover(request({ date, csv, dryRun:false }));
    expect(mock.insert).toHaveBeenCalledWith(expect.objectContaining({ flags, roster_date:date }));
  });
  it('preserves expired open shifts in the roster and filters them from cover', async () => {
    existing = true;
    expect(await (await readShifts(request())).json()).toHaveLength(1);
    expect(await (await readShifts(new NextRequest('https://test.example/api/shifts?status=open'))).json()).toEqual([]);
    expect(mock.remove).not.toHaveBeenCalled();
  });
});
