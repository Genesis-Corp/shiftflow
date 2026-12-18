import { NextRequest, NextResponse } from 'next/server';
import { automationUnauthorized, requireAutomationToken } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { readAutomationBody, recordReview, SYNC_PROTOCOL } from '@/lib/humanforceSync';
import { addDays } from '@/lib/shiftUtils';
import { perthToday } from '@/lib/rosterStatus';
import { validDate } from '@/lib/humanforceCsv.mjs';

// Recovery runs only request empty dates. Do not restore a roster that
// someone intentionally cleared after a successful import this morning.
export async function GET(req: NextRequest) {
  if (!requireAutomationToken(req)) return automationUnauthorized();
  const today = perthToday();
  const dates = [today, addDays(today, 1), addDays(today, 2)];
  const [runs, ...existing] = await Promise.all([
    supabaseAdmin.from('automation_runs').select('roster_date')
      .eq('source', 'humanforce').eq('flags', '[]').gte('created_at', today + 'T00:00:00+08:00').in('roster_date', dates),
    ...dates.map(date => supabaseAdmin.from('shifts').select('id').eq('date', date).limit(1)),
  ]);
  if (runs.error || existing.some(r => r.error)) {
    return NextResponse.json({ error: 'Cannot check roster coverage.' }, { status: 503 });
  }
  const done = new Set(runs.data.map(r => r.roster_date));
  const missing = dates.filter((date, i) => !done.has(date) && !existing[i].data?.length);
  return NextResponse.json({ ready: true, protocol: SYNC_PROTOCOL, today, missing }, { headers: { 'Cache-Control': 'no-store' } });
}

const reasons = {
  unpublished: 'Humanforce returned an empty report twice. Check publication and the store filters.',
  validation: 'The CSV failed validation. Check the date, site, shift times and overlapping assignments.',
  export: 'Could not download the Humanforce report. Check the export menu and session.',
  login: 'Could not sign in to Humanforce. Check the saved session on the sync PC.',
  verification: 'Humanforce requires verification. Run session setup on the sync PC.',
};

// Never accept arbitrary browser diagnostics or staff data from the runner.
export async function POST(req: NextRequest) {
  if (!requireAutomationToken(req)) return automationUnauthorized();
  const body = await readAutomationBody(req, 1024).catch(() => null);
  const today = perthToday();
  if (!validDate(body?.date) || body.date < today || body.date > addDays(today, 119) ||
      typeof body.reason !== 'string' || !Object.hasOwn(reasons, body.reason)) {
    return NextResponse.json({ error: 'Invalid report failure.' }, { status: 400 });
  }
  const message = reasons[body.reason as keyof typeof reasons];
  if (!await recordReview(body.date, [{ department: null, kind: 'error', message }])) {
    return NextResponse.json({ error: 'Unable to log report failure.' }, { status: 503 });
  }
  return NextResponse.json({ protocol: SYNC_PROTOCOL, recorded: true });
}
