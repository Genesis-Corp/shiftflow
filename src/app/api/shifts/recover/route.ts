import { NextRequest, NextResponse } from 'next/server';
import { requireUser, unauthorized } from '@/lib/auth';
import { parseHumanforceCsv } from '@/lib/humanforceCsv.mjs';
import { readAutomationBody, reconcileHumanforce } from '@/lib/humanforceSync';
import { perthToday } from '@/lib/rosterStatus';
import { addDays } from '@/lib/shiftUtils';

// Manager fallback for an empty day. No automation credential reaches the browser.
export async function POST(req: NextRequest) {
  if (!await requireUser()) return unauthorized();
  let body, entries;
  try {
    body = await readAutomationBody(req, 2_100_000);
    const today = perthToday();
    if (body?.date < today || body?.date > addDays(today, 20) || typeof body?.dryRun !== 'boolean') {
      throw new Error('Choose a day within the next 21 days and a preview or import action.');
    }
    entries = parseHumanforceCsv(body.csv, body.date, process.env.HUMANFORCE_SITE || 'Phoenix / Spearwood').entries;
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Invalid report.' }, { status: 422 });
  }
  return reconcileHumanforce(body.date, entries, body.dryRun, [], true);
}
