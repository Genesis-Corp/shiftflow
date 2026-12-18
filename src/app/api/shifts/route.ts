import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import {
  requiresBreak, BREAK_DURATION_MINUTES, shiftDurationMinutes, MIN_SHIFT_MINUTES,
  canOfferShift,
} from '@/lib/shiftUtils';
import { requireUser, unauthorized } from '@/lib/auth';
import { localDateNow, localTimeNow } from '@/lib/sms/config';
import { rosterPages } from '@/lib/rosterPages';
import { retentionCutoff } from '@/lib/shiftRetention';

export async function GET(req: NextRequest) {
  const user = await requireUser();
  if (!user) return unauthorized();

  // Reading a roster must never delete a shift. Keep expired offers in
  // the roster and omit them only from the cover queue.
  const nowDate = localDateNow();
  const nowTime = localTimeNow();
  const { searchParams } = new URL(req.url);
  const date = searchParams.get('date');
  const status = searchParams.get('status');

  try {
    const rows = await rosterPages((first, last) => {
      let query = supabase
        .from('shifts')
        .select(`
          *,
          departments ( id, name, requires_supervisor, color ),
          assigned_staff:staff!assigned_staff_id ( id, name, age_group, role_type, birthday )
        `)
        .gte('date', retentionCutoff(nowDate))
        .order('date').order('start_time').order('id');
      if (date) query = query.eq('date', date);
      if (status) query = query.eq('status', status);
      return query.range(first, last);
    });

    const data = status === 'open' ? rows.filter(s => canOfferShift(s, nowDate, nowTime)) : rows;
    // Only open shifts can have a live race. Bound URL length even for
    // large rosters, and never present an unknown race as available.
    const ids = data.filter(s => s.status === 'open').map(s => s.id);
    const active = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 100) {
      const races = await supabase.from('shift_claim_races').select('id, shift_id')
        .eq('status', 'active').in('shift_id', ids.slice(i, i + 100));
      if (races.error) throw new Error('Could not check active claims.');
      for (const race of races.data) active.set(race.shift_id, race.id);
    }
    return NextResponse.json(data.map(s => ({ ...s, active_race_id: active.get(s.id) ?? null })),
      { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load shifts.' }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const user = await requireUser();
  if (!user) return unauthorized();

  const body = await req.json();
  const { date, start_time, end_time, department_id, required_role, notes } = body;

  if (!date || !start_time || !end_time || !department_id)
    return NextResponse.json({ error: 'date, start_time, end_time, department_id required' }, { status: 400 });

  if (shiftDurationMinutes(start_time, end_time) < MIN_SHIFT_MINUTES) {
    return NextResponse.json({ error: `Shifts must be at least ${MIN_SHIFT_MINUTES / 60} hours long.` }, { status: 400 });
  }

  const has_break = requiresBreak(start_time, end_time);

  const { data, error } = await supabase
    .from('shifts')
    .insert([{
      date, start_time, end_time, department_id,
      required_role: required_role ?? 'any',
      status: 'open',
      has_break,
      break_duration_minutes: has_break ? BREAK_DURATION_MINUTES : 0,
      notes: notes ?? null,
    }])
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data, { status: 201 });
}

/** Bulk deletion for replacing outdated rosters. Never run without an explicit scope. */
export async function DELETE(req: NextRequest) {
  const user = await requireUser();
  if (!user) return unauthorized();

  const body = await req.json().catch(() => null);
  const scope = body?.scope;
  if (scope !== 'all' && scope !== 'range') {
    return NextResponse.json({ error: 'Choose a date range or explicitly clear all shifts.' }, { status: 400 });
  }
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (scope === 'all' && body?.confirmation !== 'DELETE ALL SHIFTS') {
    return NextResponse.json({ error: 'Type DELETE ALL SHIFTS to confirm.' }, { status: 400 });
  }
  if (scope === 'range' && (
    typeof body?.from !== 'string' || typeof body?.to !== 'string' ||
    !datePattern.test(body.from) || !datePattern.test(body.to) || body.from > body.to ||
    !Number.isFinite(Date.parse(body.from)) || !Number.isFinite(Date.parse(body.to))
  )) {
    return NextResponse.json({ error: 'Provide a valid inclusive date range.' }, { status: 400 });
  }

  let query = supabase.from('shifts').delete({ count: 'exact' });
  query = scope === 'all'
    ? query.not('id', 'is', null)
    : query.gte('date', body.from).lte('date', body.to);
  const { error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, deleted: count ?? 0 });
}
