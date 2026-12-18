import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { requireUser, unauthorized } from '@/lib/auth';

import { rosterStatus, openReviews, perthToday } from '@/lib/rosterStatus';
import { addDays } from '@/lib/shiftUtils';

/**
 * What the in-app banner reads: automation runs (currently just the
 * Humanforce roster pipeline) that still have open flags and haven't been
 * acknowledged by a manager yet.
 */

export async function GET(req: NextRequest) {
  const user = await requireUser();
  if (!user) return unauthorized();

  const today = perthToday();
  const { data, error } = await supabase
    .from('automation_runs')
    .select('*')
    .eq('source', 'humanforce')
    .gte('roster_date', today).lte('roster_date', addDays(today, 20))
    .order('created_at', { ascending: false })
    .limit(1000);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const days = rosterStatus(data ?? []);
  return NextResponse.json(req.nextUrl.searchParams.get('view') === 'status' ? days : openReviews(days),
    { headers: { 'Cache-Control': 'private, no-store' } });
}

/** Dismiss only the visible alerts, never a new failure that raced the click. */
export async function PATCH(req: NextRequest) {
  const user = await requireUser();
  if (!user) return unauthorized();

  const body = await req.json().catch(() => null);
  const ids = Array.isArray(body?.ids) ? body.ids : [body?.id];
  if (!ids.length || ids.length > 21 || !ids.every((id: unknown) => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id))) {
    return NextResponse.json({ error: 'Choose valid alerts.' }, { status: 400 });
  }
  const { error } = await supabase.from('automation_runs').update({ acknowledged_at: new Date().toISOString() })
    .in('id', ids).eq('source', 'humanforce').is('acknowledged_at', null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
