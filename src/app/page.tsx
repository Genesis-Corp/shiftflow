'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Users, Building2, ShieldAlert, Clock, AlertTriangle, Award, Phone, ArrowUpRight, CalendarDays, UsersRound, FileClock, CalendarPlus, ListChecks } from 'lucide-react';
import { formatDate, weekBounds, shiftDurationMinutes, addDays, canOfferShift } from '@/lib/shiftUtils';
import { fetchJson } from '@/lib/apiClient';
import type { Shift, Department, Staff } from '@/lib/types';
import ErrorBanner from '@/components/ErrorBanner';
import RosterWeek from '@/components/RosterWeek';
import { perthTime } from '@/lib/rosterStatus';
import { useRoster } from '@/components/AutomationFlagsBanner';
import ReliabilityBar from '@/components/ReliabilityBar';
import StaffName from '@/components/StaffName';
import MessageBoard from '@/components/MessageBoard';
import RosterNotifyButton from '@/components/RosterNotifyButton';

interface Stats {
  activeStaff: number;
  departments: number;
  openShifts: number;
  todayShifts: number;
}

type AttentionReasonType = 'no_phone' | 'opted_out' | 'low_reliability' | 'overworked' | 'no_shifts';
interface AttentionReason { type: AttentionReasonType; label: string }
interface AttentionStaff { id: string; name: string; reasons: AttentionReason[] }
interface HighAchiever { id: string; name: string; score: number }

const NEEDS_ATTENTION_HOURS_CAP = 38 * 60;
const HIGH_ACHIEVER_THRESHOLD = 80;
const LOW_RELIABILITY_THRESHOLD = 50;

const ATTENTION_FILTERS: { value: AttentionReasonType | 'all'; label: string }[] = [
  { value: 'all', label: 'All reasons' },
  { value: 'no_phone', label: 'No phone number' },
  { value: 'opted_out', label: 'Opted out of SMS' },
  { value: 'low_reliability', label: 'Low reliability' },
  { value: 'overworked', label: 'Overworked (38h+)' },
  { value: 'no_shifts', label: 'No shifts this week' },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [openShifts, setOpenShifts] = useState<Shift[]>([]);
  const [needsAttention, setNeedsAttention] = useState<AttentionStaff[]>([]);
  const [highAchievers, setHighAchievers] = useState<HighAchiever[]>([]);
  const [attentionFilter, setAttentionFilter] = useState<AttentionReasonType | 'all'>('all');
  const { today, revision, refresh, days } = useRoster();
  const weekBlocked = !days || Object.values(days).some(d => d.latest.roster_date <= weekBounds(today).weekEnd && d.latest.flags.length);
  const [focus, setFocus] = useState('');
  const selected = focus > today && focus <= addDays(today, 6) ? focus : today;
  const [roster, setRoster] = useState<Shift[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' } as const;
    setLoading(true);
    async function load() {
      const [staff, depts, shifts] = await Promise.all([
        fetchJson<Staff[]>('/api/staff', options),
        fetchJson<Department[]>('/api/departments', options),
        fetchJson<Shift[]>('/api/shifts', options),
      ]);
      if (controller.signal.aborted) return;
      setRoster(shifts);
      setError('');
      const time = perthTime();
      const open = shifts.filter(s => s.status === 'open' && canOfferShift(s, today, time));
      const todayCount = shifts.filter(s => s.date === today && s.status !== 'cancelled').length;

      setStats({
        activeStaff: (staff ?? []).filter((s: { active: boolean }) => s.active).length,
        departments: depts?.length ?? 0,
        openShifts: open.length,
        todayShifts: todayCount,
      });
      setOpenShifts(open.slice(0, 5));

      // This Sun–Sat week's rostered minutes per staff member, same window
      // the 38-hour weekly cap uses when finding cover for a shift.
      const { weekStart, weekEnd } = weekBounds(today);
      const weeklyMinutes = new Map<string, number>();
      for (const s of (shifts ?? []) as { status: string; assigned_staff_id?: string; date: string; start_time: string; end_time: string }[]) {
        if (s.status === 'cancelled' || !s.assigned_staff_id) continue;
        if (s.date < weekStart || s.date > weekEnd) continue;
        weeklyMinutes.set(
          s.assigned_staff_id,
          (weeklyMinutes.get(s.assigned_staff_id) ?? 0) + shiftDurationMinutes(s.start_time, s.end_time)
        );
      }

      // Missing days make a zero-hour staff warning unreliable.
      const weekComplete = !weekBlocked && Array.from({ length: 7 }, (_, i) => addDays(weekStart, i))
        .every(date => shifts.some(s => s.date === date && s.status === 'covered'));
      const attention: AttentionStaff[] = [];
      const achievers: HighAchiever[] = [];
      for (const s of (staff ?? []) as { id: string; name: string; active: boolean; phone?: string; phone_e164?: string; reliability_score: number; sms_opt_out?: boolean }[]) {
        if (!s.active) continue;
        const minutes = weeklyMinutes.get(s.id) ?? 0;
        const score = s.reliability_score ?? 50;
        const reasons: AttentionReason[] = [];
        if (!s.phone && !s.phone_e164) reasons.push({ type: 'no_phone', label: 'No phone number on file' });
        // Surfaced here rather than penalised on reliability — that score
        // tracks shift attendance, not texting preferences, and STOP has to
        // stay a free, no-consequence opt-out or the business risks the
        // whole SMS number getting suspended for spam-law non-compliance.
        // This is the honest lever: a manager sees it and follows up in
        // person, rather than it sitting invisible in the database.
        if (s.sms_opt_out) reasons.push({ type: 'opted_out', label: 'Opted out of SMS — won’t be offered shifts by text' });
        if (score < LOW_RELIABILITY_THRESHOLD) reasons.push({ type: 'low_reliability', label: 'Low reliability' });
        if (minutes > NEEDS_ATTENTION_HOURS_CAP) reasons.push({ type: 'overworked', label: `${(minutes / 60).toFixed(1)}h rostered this week` });
        if (minutes === 0 && weekComplete) reasons.push({ type: 'no_shifts', label: 'No shifts rostered this week' });
        if (reasons.length) attention.push({ id: s.id, name: s.name, reasons });
        if (score > HIGH_ACHIEVER_THRESHOLD) achievers.push({ id: s.id, name: s.name, score });
      }
      setNeedsAttention(attention);
      setHighAchievers(achievers.sort((a, b) => b.score - a.score));
    }
    load().catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load the dashboard.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [today, revision, weekBlocked]);

  const cards = [
    { href: '/shifts?date=' + today, icon: CalendarDays, label: 'Shifts today', value: stats?.todayShifts, color: 'text-blue-700 bg-blue-50' },
    { href: '/cover-shift', icon: ShieldAlert, label: 'Needs cover', value: stats?.openShifts, color: 'text-orange-700 bg-orange-50' },
    { href: '/staff', icon: Users, label: 'Active staff', value: stats?.activeStaff, color: 'text-teal-700 bg-teal-50' },
    { href: '/departments', icon: Building2, label: 'Departments', value: stats?.departments, color: 'text-indigo-700 bg-indigo-50' },
  ];
  const dayShifts = (roster ?? []).filter(s => s.date === selected && s.status !== 'cancelled');
  const counts = new Map<string, number>();
  for (const s of dayShifts) {
    const name = s.departments?.name ?? 'Unassigned';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const groupCounts = [...counts].sort((a,b) => b[1] - a[1]);
  const peak = groupCounts[0]?.[1] || 1;

  return (
    <div className="space-y-4 sm:space-y-5">
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="eyebrow">{formatDate(today)} · Perth</p>
          <h1 className="page-title">Store overview</h1>
        </div>
        <RosterNotifyButton />
      </header>
      {error && <ErrorBanner message={error} onRetry={refresh} />}
      {error && roster && <p className="text-sm text-amber-800">Showing the last saved view. Refresh before acting on it.</p>}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-4">
        {cards.map(({ href, icon: Icon, label, value, color }) => (
          <Link key={href} href={href} className="card flex items-center gap-2.5 sm:gap-4 p-3 sm:p-4 hover:border-blue-300 transition-colors">
            <div className={`grid place-items-center h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl ${color}`}><Icon size={20} /></div>
            <div>
              <p className="text-xs sm:text-sm font-medium text-slate-600">{label}</p>
              <p className="text-2xl leading-tight font-semibold tracking-tight text-slate-900 tabular-nums">{value ?? '–'}</p>
            </div>
            <ArrowUpRight size={16} className="ml-auto hidden sm:block text-slate-400" />
          </Link>
        ))}
      </div>
      <RosterWeek shifts={roster} selected={selected} onSelect={setFocus} loading={loading} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
        <section className="card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2 mb-4">
            <h2 className="flex gap-2 items-center font-semibold"><UsersRound size={17} className="text-blue-600" /> Shifts by department</h2>
            <span className="text-xs text-slate-500">{formatDate(selected)}</span>
          </div>
          <div className="space-y-3 max-h-60 overflow-y-auto pr-2">
            {groupCounts.map(([name, n]) => (
              <div key={name} className="grid grid-cols-[40%_1fr_2rem] items-center gap-2 text-sm">
                <span className="text-slate-700">{name}</span>
                <div className="rounded-lg h-2 bg-slate-100"><div className="rounded-lg h-full bg-blue-500" style={{width: (n / peak * 100) + '%'}} /></div>
                <span className="text-right tabular-nums font-semibold">{n}</span>
              </div>
            ))}
            {!groupCounts.length && <p className="text-slate-600 text-sm">{!roster ? (loading ? 'Loading…' : 'Roster unavailable') : 'No active shifts saved for this date.'}</p>}
          </div>
        </section>
        <section className="card p-4 sm:p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="flex items-center gap-2 font-semibold"><Clock size={17} className="text-orange-600" /> Open for cover</h2>
            <Link href="/cover-shift" className="text-sm font-medium text-blue-700">Find cover</Link>
          </div>
          {openShifts.length === 0 && <p className="text-slate-600 text-sm">{!roster ? (loading ? 'Loading…' : 'Roster unavailable') : 'No shifts currently eligible for cover.'}</p>}
          <div className="divide-y divide-slate-100">
            {openShifts.map(s => (
              <Link key={s.id} href={'/cover-shift?shift=' + s.id} className="flex items-center justify-between gap-3 py-3 text-sm hover:text-blue-700">
                <div className="min-w-0"><p className="font-medium">{s.departments?.name}</p>
                  <p className="text-xs text-slate-500">{s.date === today ? 'Today' : formatDate(s.date)}</p>
                </div>
                <div className="flex gap-2 items-center tabular-nums whitespace-nowrap">{s.start_time.slice(0,5)} – {s.end_time.slice(0,5)} <ArrowUpRight size={15} /></div>
              </Link>
            ))}
          </div>
        </section>
      </div>
      <nav className="card grid grid-cols-2 md:grid-cols-4 gap-1 p-2" aria-label="Quick actions">
        {[
          { href: '/cover-shift', icon: ShieldAlert, label: 'Find cover' },
          { href: '/shifts?add=1', icon: CalendarPlus, label: 'Add shift' },
          { href: '/availability', icon: ListChecks, label: 'Availability' },
          { href: '/reliability', icon: FileClock, label: 'Log incident' },
        ].map(({ href, icon: Icon, label }) => (
          <Link key={href} href={href} className="btn-ghost px-3 py-3 text-sm"><Icon size={16} className="text-blue-600"/>{label}</Link>
        ))}
      </nav>

      <MessageBoard />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card p-4">
          <div className="flex items-center justify-between gap-2 mb-3 flex-wrap">
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} className="text-amber-500" />
              <h2 className="font-semibold text-slate-800">Needs Attention</h2>
            </div>
            <select
              value={attentionFilter}
              onChange={e => setAttentionFilter(e.target.value as AttentionReasonType | 'all')}
              className="input py-1 w-auto text-xs sm:text-xs"
              aria-label="Filter by"
            >
              {ATTENTION_FILTERS.map(f => (
                <option key={f.value} value={f.value}>{f.value === 'all' ? 'Filter By: All reasons' : `Filter By: ${f.label}`}</option>
              ))}
            </select>
          </div>
          {(() => {
            const filtered = attentionFilter === 'all'
              ? needsAttention
              : needsAttention.filter(s => s.reasons.some(r => r.type === attentionFilter));
            if (filtered.length === 0) {
              return (
                <p className="text-slate-400 text-sm">
                  {needsAttention.length === 0 ? 'Nothing needs attention right now.' : 'Nobody matches that filter.'}
                </p>
              );
            }
            return (
              <div className="space-y-2 max-h-96 overflow-auto">
                {filtered.map(s => (
                  <div key={s.id} className="flex items-start justify-between gap-2 py-2 border-b border-slate-100 last:border-0">
                    <StaffName staffId={s.id} name={s.name} className="text-sm font-medium text-slate-700" />
                    <div className="flex flex-wrap gap-1 justify-end">
                      {s.reasons
                        .filter(r => attentionFilter === 'all' || r.type === attentionFilter)
                        .map(r => (
                          <span key={r.type} className="badge-amber text-[11px]">
                            {r.type === 'no_phone' && <Phone size={10} className="mr-1" />}
                            {r.label}
                          </span>
                        ))}
                    </div>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="card p-4">
          <div className="flex items-center gap-2 mb-3">
            <Award size={16} className="text-blue-500" />
            <h2 className="font-semibold text-slate-800">High Achievers</h2>
          </div>
          {highAchievers.length === 0 ? (
            <p className="text-slate-400 text-sm">Nobody above {HIGH_ACHIEVER_THRESHOLD} reliability yet.</p>
          ) : (
            <div className="space-y-2 max-h-96 overflow-auto">
              {highAchievers.map(s => (
                <div key={s.id} className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 last:border-0">
                  <StaffName staffId={s.id} name={s.name} className="text-sm font-medium text-slate-700 flex-shrink-0" />
                  <div className="w-28"><ReliabilityBar score={s.score} showLabel={false} /></div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
