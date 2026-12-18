'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarDays, CheckCircle2, FileSpreadsheet, Info, RefreshCw } from 'lucide-react';
import { useRoster } from './AutomationFlagsBanner';
import Modal from './Modal';
import { addDays, DAY_SHORT, dayOfWeekFromDate, formatDate } from '@/lib/shiftUtils';
import { fetchJson } from '@/lib/apiClient';
import { perthToday } from '@/lib/rosterStatus';
import type { Shift } from '@/lib/types';
import type { AutomationFlag } from '@/lib/automationFlags';

const time = (stamp: string) => new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Perth', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short',
}).format(new Date(stamp)) + ' AWST';

interface Receipt { flags: AutomationFlag[]; can_apply: boolean; proposed_shifts: number; shifts_created: number }

function RecoverDay({ date, close }: { date: string; close: () => void }) {
  const { refresh } = useRoster();
  const [preview, setPreview] = useState<Receipt | null>(null);
  const [csv, setCsv] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  async function submit(file?: File) {
    const dryRun = Boolean(file);
    setBusy(true);
    setError('');
    setPreview(null);
    try {
      if (file && file.size > 2_000_000) throw new Error('Choose a CSV under 2 MB.');
      const source = file ? await file.text() : csv;
      const result = await fetchJson<Receipt>('/api/shifts/recover', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, csv: source, dryRun }),
      });
      if (dryRun || !result.can_apply || result.flags.length) {
        setPreview(result);
        setCsv(source);
      } else {
        setDone(result.shifts_created);
        refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read this report.');
      if (!dryRun) refresh();
    } finally { setBusy(false); }
  }

  return (
    <Modal title={'Recover ' + formatDate(date)} onClose={() => { if (!busy) close(); }}>
      {done !== null ? <div role="status"><p className="mb-4">{done} shifts imported from Humanforce.</p><button className="btn-primary" onClick={close}>Done</button></div> :
        <div className="space-y-4 text-sm text-slate-700">
          <p>Export the full <strong>Daily Staff Coverage By Role</strong> report from Humanforce for {formatDate(date)}. Include every department and remove any filters.</p>
          <label className="block rounded-xl border border-dashed border-blue-300 bg-blue-50 p-4">
            <span className="block mb-2 font-semibold text-blue-900">Preview a Humanforce CSV</span>
            <input type="file" accept=".csv,text/csv" disabled={busy} className="w-full" onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void submit(file);
            }} />
          </label>
          <p className="text-xs text-slate-500">Only empty dates can be filled. Existing shifts are protected. No messages will be sent.</p>
          {busy && <p role="status">Checking the roster…</p>}
          {error && <p className="text-red-700" role="alert">{error}</p>}
          {preview && (!preview.can_apply || preview.flags.length > 0 ?
            <div className="space-y-1 text-amber-900" role="alert"><strong>Resolve these issues before importing</strong>
              {preview.flags.map((f,i) => <p key={i}>{f.department && f.department + ' · '}{f.message}</p>)}
            </div> :
            <div className="flex flex-wrap items-center justify-between gap-3">
              <strong>{preview.proposed_shifts} shifts to add</strong>
              <button disabled={busy || !preview.proposed_shifts} className="btn-primary" onClick={() => submit()}>Confirm import</button>
            </div>)}
        </div>}
    </Modal>
  );
}

export default function RosterWeek({ shifts, selected, onSelect, loading, onShifts }: {
  shifts: Shift[] | null; selected: string; onSelect: (date: string) => void; loading: boolean; onShifts?: boolean;
}) {
  const { days, today, unavailable, refresh } = useRoster();
  const [recover, setRecover] = useState('');
  const dates = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const tally = new Map<string, number>();
  for (const shift of shifts ?? []) {
    if (shift.status !== 'cancelled') tally.set(shift.date, (tally.get(shift.date) ?? 0) + 1);
  }
  const info = days?.[selected];
  const blocked = !!info?.latest.flags.length;
  const count = tally.get(selected) ?? 0;
  const empty = shifts && !shifts.some(s => s.date === selected);
  const fresh = info?.lastSuccess && perthToday(new Date(info.lastSuccess)) === today;
  const warn = blocked || unavailable || (!!shifts && (!count || (selected === today && !fresh)));
  const Icon = warn ? AlertTriangle : fresh ? CheckCircle2 : Info;
  const title = unavailable ? 'Sync status unavailable' : !days ? 'Checking Humanforce…' :
    blocked ? 'Import needs review' : !shifts ? (loading ? 'Loading shifts…' : 'Shifts unavailable') : !count ? 'No active shifts saved' :
    fresh ? 'Synced today' : info?.lastSuccess ? 'No new sync today' : 'No confirmed import';
  const last = info?.lastSuccess;
  return (
    <section className="card overflow-hidden" aria-label="Roster coverage">
      <div className="flex items-center justify-between gap-2 px-3 sm:px-5 pt-3 sm:pt-4">
        <h2 className="flex items-center gap-2 font-semibold text-slate-900">
          <CalendarDays size={17} className="text-blue-600" /> Shifts over 7 days
        </h2>
        <button className="btn-ghost px-2 py-1.5 text-xs" onClick={refresh} disabled={loading} title="Reload saved shifts and Humanforce status">
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''}/> Refresh
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2.5 px-2 sm:px-5 pt-2 pb-4">
        {dates.map(date => {
          const n = tally.get(date) ?? 0;
          const active = date === selected;
          const flag = !!days?.[date]?.latest.flags.length;
          const missing = !!shifts && !n;
          return (
            <button key={date} aria-pressed={active}
              aria-label={formatDate(date) + (shifts ? ', ' + n + ' active shifts' : '') + (flag ? ', review required' : '')}
              onClick={() => onSelect(date)}
              className={`day-choice ${active ? 'day-selected' : ''} ${missing || flag ? 'day-alert' : ''}`}>
              <span className="flex justify-center gap-1.5 text-[10px] font-semibold sm:text-xs">
                {date === today ? 'Today' : DAY_SHORT[dayOfWeekFromDate(date)]}
                <span className="hidden sm:inline">{Number(date.slice(-2))}</span>
              </span>
              <span className="block font-semibold text-lg sm:text-2xl tracking-tight tabular-nums mt-1">
                {shifts ? n : '–'}<span className="hidden sm:inline text-xs font-medium tracking-normal"> {n === 1 ? 'shift' : 'shifts'}</span>
              </span>
              {(flag || missing) && <span className="absolute -top-1 -right-0.5 w-2.5 h-2.5 bg-amber-400 border-2 border-white rounded-full" />}
            </button>
          );
        })}
      </div>
      <div className={`flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-3 border-t ${warn && shifts ? 'bg-amber-50 border-amber-100' : 'bg-slate-50 border-slate-100'}`}>
        <div className="flex items-start gap-2 min-w-0 text-sm">
          <Icon size={17} className={`mt-0.5 shrink-0 ${warn ? 'text-amber-700' : fresh ? 'text-emerald-600' : 'text-slate-500'}`} />
          <div aria-live="polite">
            <p className="font-semibold text-slate-800">{formatDate(selected)} · {title}</p>
            <p className="text-xs text-slate-600 mt-0.5">
              {blocked && <>Checked {time(info.latest.created_at)} · </>}
              {last ? 'Last Humanforce import ' + time(last) :
                unavailable || !days ? 'Refresh to check the import history.' : 'Humanforce · No successful import recorded for this date'}
            </p>
            {blocked && <details className="mt-1 text-xs text-amber-900">
              <summary className="cursor-pointer font-semibold">Review issues ({info.latest.flags.length})</summary>
              {info.latest.flags.map((f,i) => <p key={i} className="mt-1">{f.department && f.department + ' · '}{f.message}</p>)}
            </details>}
          </div>
        </div>
        {empty ? <button className="btn-secondary text-xs" onClick={() => setRecover(selected)}><FileSpreadsheet size={15} /> Recover from CSV</button> :
          !onShifts && <Link className="btn-ghost text-blue-700 px-2" href={'/shifts?date=' + selected}>View roster <ArrowRight size={15} /></Link>}
      </div>
      {recover && <RecoverDay date={recover} close={() => setRecover('')} />}
    </section>
  );
}
