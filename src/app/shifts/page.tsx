'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, Pencil, Trash2, Coffee, Download, List, GanttChartSquare,
  History, ChevronLeft, ChevronRight, Camera, FileText, FileSpreadsheet, Thermometer, Clock, Filter, X,
} from 'lucide-react';
import RosterWeek from '@/components/RosterWeek';
import { useRoster } from '@/components/AutomationFlagsBanner';
import { perthToday } from '@/lib/rosterStatus';
import Modal from '@/components/Modal';
import ErrorBanner from '@/components/ErrorBanner';
import UploadMenu from '@/components/UploadMenu';
import DropOverlay from '@/components/DropOverlay';
import StaffName from '@/components/StaffName';
import { INCIDENT_META } from '@/lib/incidentMeta';
import { fetchJson } from '@/lib/apiClient';
import { postJson } from '@/lib/api';
import { Shift, Department, Staff, SchoolHoliday, ReliabilityIncident } from '@/lib/types';
import {
  formatDate, formatDuration, requiresBreak, BREAK_DURATION_MINUTES,
  TIMELINE_START_HOUR, TIMELINE_END_HOUR, timelineBarPosition, formatHour12, addDays, isBirthday,
  shiftDurationMinutes, MIN_SHIFT_MINUTES, DAYS, dayOfWeekFromDate, seniorCoversWholeShift,
  isSchoolTermWeekday, timeToMinutes, JUNIOR_SCHOOL_CUTOFF,
} from '@/lib/shiftUtils';
import { seniorityFromBirthday } from '@/lib/wages';
import { normalizeDeptColor, deptTextColor } from '@/lib/deptColors';
import { downscalePhoto } from '@/lib/image';
import { readPdfAsBase64 } from '@/lib/pdf';
import ProgressBar, { ProgressStage } from '@/components/ProgressBar';
import { STAGES } from '@/lib/progressStages';
import { RosterEntry, RosterJob, matchDepartment, groupRosterEntries } from '@/lib/roster';
import RosterQueue from '@/components/RosterQueue';
import type { RosterPlan } from '@/app/api/import-roster/route';
import { useFileDrop } from '@/lib/useFileDrop';
import Papa from 'papaparse';

/** A roster job in flight, tagged with the source file so it can be re-read
 *  and with which kind of source it is — a PDF is read whole, a photo is
 *  downscaled first. */
type QueuedRosterJob = RosterJob & { file: File; kind: 'image' | 'pdf' };

const STATUS_BADGE: Record<string, string> = {
  open: 'badge-red',
  covered: 'badge-green',
  cancelled: 'badge-slate',
};

interface DayGroup { date: string; shifts: Shift[] }
interface DeptGroup { department_id: string; name: string; color: string | null | undefined; shifts: Shift[] }

/** Shifts arrive sorted by date, start_time (the API orders both), so a
 *  filtered subset stays in that order — this is a single grouping pass,
 *  no re-sorting needed. */
function groupByDate(list: Shift[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const s of list) {
    const last = groups[groups.length - 1];
    if (last && last.date === s.date) last.shifts.push(s);
    else groups.push({ date: s.date, shifts: [s] });
  }
  return groups;
}

function assignedName(s: Shift): string | null {
  return (s as { assigned_staff?: { name: string } }).assigned_staff?.name ?? null;
}

function assignedBirthday(s: Shift): string | null | undefined {
  return (s as { assigned_staff?: { birthday?: string | null } }).assigned_staff?.birthday;
}

/** One day's shifts, split into a colored section per department and sorted
 *  by assigned staff name within each — unassigned shifts sort last. */
function groupByDepartment(shifts: Shift[]): DeptGroup[] {
  const map = new Map<string, DeptGroup>();
  for (const s of shifts) {
    const id = s.department_id;
    if (!map.has(id)) {
      map.set(id, { department_id: id, name: s.departments?.name ?? 'Unknown', color: s.departments?.color, shifts: [] });
    }
    map.get(id)!.shifts.push(s);
  }
  const groups = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  for (const g of groups) {
    g.shifts.sort((a, b) => (assignedName(a) ?? '￿').localeCompare(assignedName(b) ?? '￿'));
  }
  return groups;
}

interface StaffDayShifts {
  staff_id: string;
  name: string;
  shifts: Shift[];
}

/** Everyone actually rostered (covered, assigned) this day, one entry per
 *  person — someone split across two departments gets one entry holding
 *  both shifts, not two. This is what "called in sick" acts on, so a split
 *  shift is one thing to call in sick from, not two. */
function groupByStaff(shifts: Shift[]): StaffDayShifts[] {
  const map = new Map<string, StaffDayShifts>();
  for (const s of shifts) {
    if (s.status !== 'covered' || !s.assigned_staff_id) continue;
    const name = assignedName(s);
    if (!name) continue;
    if (!map.has(s.assigned_staff_id)) {
      map.set(s.assigned_staff_id, { staff_id: s.assigned_staff_id, name, shifts: [] });
    }
    map.get(s.assigned_staff_id)!.shifts.push(s);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function ShiftDayGroup({
  group, onAdjust, onEdit, onRemove, onCalledInSick, onLate, lateByShift,
}: {
  group: DayGroup;
  onAdjust: (s: Shift) => void; onEdit: (s: Shift) => void; onRemove: (s: Shift) => void;
  onCalledInSick: (g: StaffDayShifts) => void;
  onLate: (s: Shift) => void;
  lateByShift: Map<string, string>;
}) {
  // Only people with more than one shift today need the merged line and
  // button below — everyone else is a single row in the department tables
  // and keeps their own "called in sick" button there, same as always.
  const splitShiftStaff = groupByStaff(group.shifts).filter(g => g.shifts.length > 1);
  const splitShiftIds = new Set(splitShiftStaff.map(g => g.staff_id));
  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-3 bg-[#162c46] text-white flex items-center gap-2">
        <span className="font-semibold text-sm">{formatDate(group.date)}</span>
        <span className="badge bg-white/15 text-white">{group.shifts.length} shifts</span>
      </div>
      {splitShiftStaff.length > 0 && (
        <div className="px-4 py-2.5 bg-amber-50/60 border-b border-amber-100 space-y-1.5">
          <p className="text-xs font-semibold text-amber-700 uppercase tracking-wide">Split shifts today</p>
          {splitShiftStaff.map(g => (
            <div key={g.staff_id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="text-sm text-slate-700">
                <StaffName staffId={g.staff_id} name={g.name} className="font-medium" />
                <span className="text-xs text-slate-500 ml-2">
                  {g.shifts.map(s => `${s.departments?.name ?? 'Unknown'} ${s.start_time.slice(0, 5)}–${s.end_time.slice(0, 5)}`).join(' · ')}
                </span>
              </p>
              <button
                onClick={() => onCalledInSick(g)}
                title="Called in sick — reopen every shift today, logged as one incident"
                className="btn-ghost px-2 py-1 text-amber-600 flex items-center gap-1 text-xs shrink-0"
              >
                <Thermometer size={13} /> Called in sick
              </button>
            </div>
          ))}
        </div>
      )}
      {groupByDepartment(group.shifts).map(dg => (
        <div key={dg.department_id} className="border-l-4" style={{ borderLeftColor: normalizeDeptColor(dg.color) }}>
          <div className="px-4 py-2 bg-slate-50/60 border-b border-slate-100 flex items-center gap-2">
            <span
              className="badge"
              style={{ backgroundColor: normalizeDeptColor(dg.color), color: deptTextColor(dg.color) }}
            >
              {dg.name}
            </span>
          </div>
          <div className="table-scroll">
          <table className="w-full text-sm roster-table">
            <thead className="border-b border-slate-100">
              <tr>
                {[
                  { label: 'Time', cls: '' },
                  { label: 'Duration', cls: 'hidden md:table-cell' },
                  { label: 'Role', cls: 'hidden lg:table-cell' },
                  { label: 'Break', cls: 'hidden lg:table-cell' },
                  { label: 'Status', cls: '' },
                  { label: 'Assigned', cls: '' },
                  { label: '', cls: '' },
                ].map(({ label, cls }) => (
                  <th key={label} className={`text-left px-3 sm:px-4 py-2 text-xs font-semibold text-slate-400 uppercase tracking-wide ${cls}`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dg.shifts.map(s => {
                const name = assignedName(s);
                const isBday = isBirthday(assignedBirthday(s), group.date);
                const lateTime = lateByShift.get(s.id);
                return (
                  <tr key={s.id} className="hover:bg-slate-50 transition-colors">
                    {/* Seconds were never meaningful here and cost a third of
                        the column's width on a phone. A logged late arrival
                        replaces the rostered start with when they actually
                        showed up, flagged red — the rostered time is no
                        longer what happened. */}
                    <td className={`px-3 sm:px-4 py-3 font-mono whitespace-nowrap ${lateTime ? 'text-red-600' : 'text-slate-800'}`}>
                      {lateTime && <span title="Logged late arrival">⚠️ </span>}
                      {(lateTime ?? s.start_time).slice(0, 5)} – {s.end_time.slice(0, 5)}
                    </td>
                    <td className="px-3 sm:px-4 py-3 text-slate-500 hidden md:table-cell">{formatDuration(s.start_time, s.end_time)}</td>
                    <td className="px-3 sm:px-4 py-3 hidden lg:table-cell">
                      <span className="badge-slate capitalize">{s.required_role}</span>
                    </td>
                    <td className="px-3 sm:px-4 py-3 hidden lg:table-cell">
                      {s.has_break ? <span className="badge-amber"><Coffee size={11} className="mr-1" />{s.break_duration_minutes}m</span> : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-3 sm:px-4 py-3">
                      <span className={STATUS_BADGE[s.status] ?? 'badge-slate'}>{s.status}</span>
                    </td>
                    <td className="px-3 sm:px-4 py-3 text-slate-500 text-xs">
                      {name && s.assigned_staff_id
                        ? <StaffName staffId={s.assigned_staff_id} name={name} />
                        : '—'}
                      {isBday && <span title="Birthday today" className="ml-1">🎁</span>}
                    </td>
                    <td className="px-3 sm:px-4 py-3">
                      <div className="flex gap-0.5 sm:gap-1 roster-row-actions">
                        {s.assigned_staff_id && name && !splitShiftIds.has(s.assigned_staff_id) && (
                          <button
                            onClick={() => onCalledInSick({ staff_id: s.assigned_staff_id!, name, shifts: [s] })}
                            title="Called in sick — reopen this shift"
                            className="btn-ghost p-1.5 text-amber-700"
                          >
                            <Thermometer size={13} />
                          </button>
                        )}
                        {s.assigned_staff_id && name && (
                          <button
                            onClick={() => onLate(s)}
                            title="Log a late arrival — docks reliability by the configured %"
                            className="btn-ghost p-1.5 text-amber-600"
                          >
                            <Clock size={13} />
                          </button>
                        )}
                        <button onClick={() => onAdjust(s)} title="Adjust times" className="btn-ghost p-1.5 text-blue-500"><Coffee size={13} /></button>
                        <button onClick={() => onEdit(s)} className="btn-ghost p-1.5"><Pencil size={14} /></button>
                        <button onClick={() => onRemove(s)} className="btn-ghost p-1.5 text-red-500 hover:bg-red-50"><Trash2 size={14} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ShiftsPage() {
  const { today, revision } = useRoster();
  const [focus, setFocus] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const request = useRef(0);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [clearOpen, setClearOpen] = useState(false);
  const [clearScope, setClearScope] = useState<'range' | 'all'>('range');
  const [clearFrom, setClearFrom] = useState(perthToday());
  const [clearTo, setClearTo] = useState(perthToday());
  const [clearPhrase, setClearPhrase] = useState('');
  const [clearBusy, setClearBusy] = useState(false);
  const [clearError, setClearError] = useState('');
  const [modal, setModal] = useState<'add' | 'edit' | 'adjust' | null>(null);
  const [editing, setEditing] = useState<Shift | null>(null);
  const [view, setView] = useState<'list' | 'timeline' | 'past'>('list');

  // Filter By — applies to the List and Past views, which span many shifts
  // across many days; Timeline already looks at one day/department at a
  // time via its own controls, so it isn't filtered a second way here.
  const [filterStaffId, setFilterStaffId] = useState('');
  const [filterDeptId, setFilterDeptId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterDay, setFilterDay] = useState('');
  const filtersActive = !!(filterStaffId || filterDeptId || filterStatus || filterDay);
  function clearFilters() {
    setFilterStaffId(''); setFilterDeptId(''); setFilterStatus(''); setFilterDay('');
  }

  // Timeline is the one view that looks at a single day, so it gets its own
  // date + department, steppable without touching the network — everything
  // it needs is already in `shifts` once loaded.
  const [timelineDate, setTimelineDate] = useState(perthToday());
  const [timelineDept, setTimelineDept] = useState('');

  const [form, setForm] = useState({
    date: '', start_time: '09:00', end_time: '17:00',
    department_id: '', required_role: 'any', notes: '',
  });

  const [adjustForm, setAdjustForm] = useState({ start_time: '', end_time: '' });

  // Set while the "log a late arrival" modal is open for a shift — a
  // separate small modal rather than reusing `editing`/`modal`, since it
  // only ever needs the one arrival-time field and shouldn't share state
  // with the full edit form.
  const [lateShift, setLateShift] = useState<Shift | null>(null);
  const [lateTime, setLateTime] = useState('');
  const [lateSaving, setLateSaving] = useState(false);
  /** Who a shift being edited is assigned to — '' means unassigned. Kept
   *  separate from `form` since it only applies in edit mode and drives the
   *  shift's status (covered/open) alongside assigned_staff_id on save. */
  const [editAssignedStaffId, setEditAssignedStaffId] = useState('');
  const [saveError, setSaveError] = useState('');

  // Roster photos/PDFs waiting to become shifts.
  const [stage, setStage] = useState<ProgressStage | null>(null);
  const [jobs, setJobs] = useState<RosterJob[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueMinimized, setQueueMinimized] = useState(false);
  const [applying, setApplying] = useState<string | null>(null);
  const batchSaving = useRef(false);
  const [saveProgress, setSaveProgress] = useState<{ total: number; completed: number; status: 'saving' | 'done' | 'failed' } | null>(null);
  /** Sources are read one at a time; this stops a second reader starting. */
  const reading = useRef(false);

  // School holiday ranges and public holiday dates — juniors are treated as
  // unavailable before 3pm on any weekday that's neither, same rule Cover
  // Shift applies server-side (see eligibility.ts). Optional: a failed fetch
  // just leaves the restriction unapplied rather than breaking the page.
  const [schoolHolidays, setSchoolHolidays] = useState<SchoolHoliday[]>([]);
  const [publicHolidayDates, setPublicHolidayDates] = useState<Set<string>>(new Set());

  // shift_id -> the time they actually arrived, for every shift with a
  // logged late arrival — drives the ⚠️ + red actual-arrival display on
  // that shift's row instead of its rostered start time.
  const [lateByShift, setLateByShift] = useState<Map<string, string>>(new Map());

  // Refresh the saved roster on resume or date rollover. List/Past/Timeline are all just different slices
  // of the same array — no per-view refetch, and stepping the timeline's day
  // is instant instead of a round trip.
  async function load() {
    const token = ++request.current;
    setLoading(true);
    try {
      const [shiftsData, deptData, staffData, schoolHolidaysData, wagesData, lateIncidents] = await Promise.all([
        fetchJson<Shift[]>('/api/shifts'),
        fetchJson<Department[]>('/api/departments'),
        fetchJson<Staff[]>('/api/staff'),
        fetchJson<SchoolHoliday[]>('/api/school-holidays').catch(() => []),
        fetchJson<{ public_holidays: { date: string }[] }>('/api/wages').catch(() => null),
        fetchJson<ReliabilityIncident[]>('/api/reliability?incident_type=late').catch(() => []),
      ]);
      if (request.current !== token) return;
      setLoaded(true);
      setShifts(shiftsData);
      setDepartments(deptData);
      setStaff(staffData.filter(s => s.active && !s.archived).sort((a, b) => a.name.localeCompare(b.name)));
      setSchoolHolidays(schoolHolidaysData);
      setPublicHolidayDates(new Set((wagesData?.public_holidays ?? []).map(h => h.date)));
      setLateByShift(new Map(
        lateIncidents.filter((i): i is ReliabilityIncident & { shift_id: string; late_time: string } => !!i.shift_id && !!i.late_time)
          .map(i => [i.shift_id, i.late_time] as [string, string])
      ));
      setLoadError('');
    } catch (err) {
      if (request.current !== token) return;
      setLoadError(err instanceof Error ? err.message : 'Failed to load shifts');
    }
    setLoading(false);
  }

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [today, revision]);

  const lastToday = useRef(today);
  useEffect(() => {
    const previous = lastToday.current;
    lastToday.current = today;
    setTimelineDate(value => value === previous ? today : value);
    setFocus(value => value && value < today ? today : value);
  }, [today]);

  const initialAction = useRef(false);
  useEffect(() => {
    if (!loaded || initialAction.current) return;
    initialAction.current = true;
    const params = new URLSearchParams(window.location.search);
    const date = params.get('date');
    if (date && Array.from({ length: 7 }, (_, i) => addDays(today, i)).includes(date)) {
      setFocus(date);
      setTimelineDate(date);
    }
    if (params.get('add') === '1') openAdd();
  }, [loaded, today]);

  function chooseDay(date: string) {
    setFocus(date);
    setTimelineDate(date);
    if (view !== 'timeline') {
      setView('list');
      setFilterDay('');
    }
  }

  /**
   * Queue up whatever was picked. Each source is one day in one department, so
   * each becomes its own job with its own date, department and confirmation —
   * and each is read in its own request, which is what keeps a batch of them
   * clear of the hosting platform's per-request time limit.
   */
  function queueRosterFiles(files: File[]) {
    if (!files.length) return;

    if (!departments.length) {
      alert('Add a department before importing a roster — every shift belongs to one.');
      return;
    }

    setJobs(current => [
      ...current,
      ...files.map<QueuedRosterJob>((file, i) => ({
        id: `${Date.now()}-${i}-${file.name}`,
        name: file.name,
        status: 'pending',
        entries: [],
        warnings: [],
        date: today,
        department_id: departments[0].id,
        logNoShows: false,
        file,
        kind: file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'image',
      })),
    ]);
    setSaveProgress(null);
    setQueueOpen(true);
    setQueueMinimized(false);
  }

  /** Work through the queue one source at a time. */
  useEffect(() => {
    if (reading.current) return;
    const next = jobs.find(j => j.status === 'pending') as QueuedRosterJob | undefined;
    if (!next?.file) return;

    reading.current = true;
    void readJob(next).finally(() => {
      reading.current = false;
      setJobs(current => [...current]); // nudge the queue on to the next source
    });
  }, [jobs]); // eslint-disable-line react-hooks/exhaustive-deps

  async function readJob(job: QueuedRosterJob) {
    const update = (patch: Partial<RosterJob>) =>
      setJobs(current => current.map(j => (j.id === job.id ? { ...j, ...patch } : j)));

    update({ status: 'reading' });
    const position = jobs.filter(j => j.status === 'applied' || j.status === 'ready' || j.status === 'failed').length + 1;
    const label = jobs.length > 1 ? `Reading roster ${position} of ${jobs.length}…` : STAGES.readingRoster.label;

    try {
      let scan;
      if (job.kind === 'pdf') {
        setStage({ ...STAGES.preparingPdf });
        const pdf = await readPdfAsBase64(job.file);
        setStage({ ...STAGES.readingRoster, label });
        scan = await postJson<{
          department: string | null;
          date: string | null;
          entries: RosterEntry[];
          warnings: string[];
          seconds?: number;
        }>('/api/scan-roster', { pdf }, { timeoutMs: 70_000 });
      } else {
        setStage({ ...STAGES.preparing });
        const { base64, mediaType } = await downscalePhoto(job.file);
        setStage({ ...STAGES.readingRoster, label });
        scan = await postJson<{
          department: string | null;
          date: string | null;
          entries: RosterEntry[];
          warnings: string[];
          seconds?: number;
        }>('/api/scan-roster', { image: base64, mediaType }, { timeoutMs: 70_000 });
      }

      if (!scan.ok || !scan.data) {
        update({ status: 'failed', error: scan.error ?? 'Could not be read.' });
        return;
      }
      const data = scan.data;

      // Neither the day nor the department is reliably printed on a source, so
      // each is taken from it when it is there and left to be checked when it
      // is not. A whole-store report lists more than one department in the
      // same source — each row then carries its own, and the single job
      // splits into one per department found so each can be checked and
      // added on its own.
      const docHeading = data.department ?? null;
      const date = data.date ?? job.date;
      const groups = groupRosterEntries(data.entries, docHeading);

      if (groups.length <= 1) {
        const heading = groups[0]?.label ?? docHeading;
        const matched = matchDepartment(heading ?? undefined, departments);
        const departmentId = matched?.id ?? job.department_id;

        update({
          status: 'reading',
          entries: data.entries,
          warnings: data.warnings,
          seconds: data.seconds,
          heading: heading ? { text: heading, matched: Boolean(matched) } : null,
          date,
          department_id: departmentId,
        });

        await previewJob({ ...job, entries: data.entries, date, department_id: departmentId });
        return;
      }

      const splitJobs: QueuedRosterJob[] = groups.map((group, i) => {
        const matched = matchDepartment(group.label ?? undefined, departments);
        return {
          ...job,
          id: i === 0 ? job.id : `${job.id}-${i}`,
          name: group.label ? `${job.name} — ${group.label}` : job.name,
          status: 'reading',
          entries: group.entries,
          warnings: data.warnings,
          seconds: data.seconds,
          heading: group.label ? { text: group.label, matched: Boolean(matched) } : null,
          date,
          department_id: matched?.id ?? departments[0].id,
        };
      });

      setJobs(current => {
        const idx = current.findIndex(j => j.id === job.id);
        if (idx === -1) return [...current, ...splitJobs];
        return [...current.slice(0, idx), ...splitJobs, ...current.slice(idx + 1)];
      });

      for (const splitJob of splitJobs) {
        await previewJob(splitJob);
      }
    } catch (err) {
      update({ status: 'failed', error: err instanceof Error ? err.message : 'Could not be read.' });
    } finally {
      setStage(null);
    }
  }

  async function previewJob(job: RosterJob) {
    const preview = await postJson<RosterPlan>(
      '/api/import-roster',
      { date: job.date, department_id: job.department_id, entries: job.entries, mode: 'preview' },
      { timeoutMs: 60_000 }
    );
    setJobs(current =>
      current.map(j =>
        j.id === job.id
          ? { ...j, status: preview.ok && preview.data ? 'ready' : 'failed', plan: preview.data ?? undefined, error: preview.ok ? undefined : preview.error ?? 'Could not preview this roster.' }
          : j
      )
    );
  }

  /** The date and department decide what counts as a duplicate, so re-check on a change. */
  async function changeJobTarget(id: string, date: string, department_id: string) {
    const job = jobs.find(j => j.id === id);
    if (!job) return;
    setJobs(current => current.map(j => (j.id === id ? { ...j, date, department_id } : j)));
    await previewJob({ ...job, date, department_id });
  }

  function toggleJobNoShows(id: string, value: boolean) {
    setJobs(current => current.map(j => (j.id === id ? { ...j, logNoShows: value } : j)));
  }

  function removeJob(id: string) {
    setJobs(current => {
      const left = current.filter(j => j.id !== id);
      if (!left.length) setQueueOpen(false);
      return left;
    });
  }

  async function applyJob(id: string): Promise<boolean> {
    const job = jobs.find(j => j.id === id);
    if (!job) return false;

    setApplying(id);
    const applied = await postJson<RosterPlan>(
      '/api/import-roster',
      { date: job.date, department_id: job.department_id, entries: job.entries, mode: 'apply', logNoShows: job.logNoShows },
      { timeoutMs: 60_000 }
    );
    setApplying(null);

    if (!applied.ok || !applied.data) {
      setJobs(current => current.map(j => (j.id === id ? { ...j, error: applied.error ?? 'Could not be added.' } : j)));
      return false;
    }

    setJobs(current =>
      current.map(j => (j.id === id ? { ...j, status: 'applied', applied: applied.data!.applied ?? { shifts_created: 0, incidents_logged: 0 } } : j))
    );
    await load();
    return true;
  }

  /** Add every roster that has been read and checked, in order. */
  async function applyAllJobs() {
    if (batchSaving.current || applying !== null) return;
    const pending = jobs.filter(j => j.status === 'ready');
    if (!pending.length) return;
    batchSaving.current = true;
    let completed = 0;
    setSaveProgress({ total: pending.length, completed: 0, status: 'saving' });
    try {
      for (const job of pending) {
        const ok = await applyJob(job.id);
        if (!ok) {
          setSaveProgress({ total: pending.length, completed, status: 'failed' });
          return;
        }
        completed++;
        setSaveProgress({ total: pending.length, completed, status: completed === pending.length ? 'done' : 'saving' });
      }
    } catch {
      setSaveProgress({ total: pending.length, completed, status: 'failed' });
    } finally {
      batchSaving.current = false;
    }
  }

  // Departments excluded from the claim race never get covered that way, so
  // they're kept out of shift creation too — a shift with no route to
  // getting covered just sits open. The shift's own current department stays
  // selectable while editing, even if it's since been excluded, so an
  // existing shift never ends up with an invalid/blank department.
  const creatableDepartments = useMemo(
    () => departments.filter(d => !d.excluded_from_claim_race || d.id === form.department_id),
    [departments, form.department_id]
  );

  function openAdd() {
    const firstCreatable = departments.find(d => !d.excluded_from_claim_race) ?? departments[0];
    setForm({ date: view === 'timeline' ? timelineDate : focus ?? today, start_time: '09:00', end_time: '17:00', department_id: firstCreatable?.id ?? '', required_role: 'any', notes: '' });
    setEditAssignedStaffId('');
    setSaveError('');
    setModal('add');
  }

  function openEdit(s: Shift) {
    setEditing(s);
    setForm({ date: s.date, start_time: s.start_time, end_time: s.end_time, department_id: s.department_id, required_role: s.required_role, notes: s.notes ?? '' });
    setEditAssignedStaffId(s.assigned_staff_id ?? '');
    setSaveError('');
    setModal('edit');
  }

  function openAdjust(s: Shift) {
    setEditing(s);
    setAdjustForm({ start_time: s.start_time, end_time: s.end_time });
    setSaveError('');
    setModal('adjust');
  }

  const breakPreview = requiresBreak(form.start_time, form.end_time);
  const underMinimum = shiftDurationMinutes(form.start_time, form.end_time) < MIN_SHIFT_MINUTES;
  const adjustUnderMinimum = shiftDurationMinutes(adjustForm.start_time, adjustForm.end_time) < MIN_SHIFT_MINUTES;

  // Requires Supervisor departments only offer/allow a junior when another
  // senior is already rostered covering the department for this shift's
  // whole window — same rule the automated Cover Shift race uses, applied
  // here too so manual assignment can't bypass it.
  const requiresSupervisorDept = departments.find(d => d.id === form.department_id)?.requires_supervisor ?? false;
  const hasSeniorCoverage = useMemo(() => {
    if (!requiresSupervisorDept || !form.department_id || !form.date) return true;
    const staffById = new Map(staff.map(s => [s.id, s]));
    const isSenior = (staffId: string) => {
      const st = staffById.get(staffId);
      return !!st && (seniorityFromBirthday(st.birthday, form.date) ?? st.age_group) === 'senior';
    };
    return seniorCoversWholeShift(shifts, isSenior, {
      date: form.date, start_time: form.start_time, end_time: form.end_time,
      department_id: form.department_id, excludeShiftId: editing?.id ?? null,
    });
  }, [requiresSupervisorDept, form.department_id, form.date, form.start_time, form.end_time, shifts, staff, editing]);

  // Juniors are treated as in school, and so unavailable, before 3pm on a
  // school-term weekday — same rule Cover Shift applies server-side.
  const termRestricted = useMemo(() => {
    if (!form.date) return false;
    return isSchoolTermWeekday(form.date, schoolHolidays, publicHolidayDates.has(form.date))
      && timeToMinutes(form.start_time) < timeToMinutes(JUNIOR_SCHOOL_CUTOFF);
  }, [form.date, form.start_time, schoolHolidays, publicHolidayDates]);

  const juniorRestricted = (requiresSupervisorDept && !hasSeniorCoverage) || termRestricted;
  function isSeniorStaff(s: Staff): boolean {
    return (seniorityFromBirthday(s.birthday, form.date) ?? s.age_group) === 'senior';
  }

  // Guards against a stale selection left over from before the department
  // or times changed underneath it — the <select> only stops a *new* pick
  // of a blocked junior, not one already sitting in state.
  const assignedStaffBlocked = (() => {
    if (modal !== 'edit' || !juniorRestricted || !editAssignedStaffId) return false;
    const assignee = staff.find(s => s.id === editAssignedStaffId);
    return !!assignee && !isSeniorStaff(assignee);
  })();

  async function save() {
    if (!form.date || !form.department_id || underMinimum) return;
    if (assignedStaffBlocked) {
      setSaveError(
        termRestricted
          ? 'Juniors are treated as in school (and unavailable) before 3pm on a school day — only a senior can be assigned to this shift.'
          : 'This department requires a supervisor and no other senior is covering the whole shift — only a senior can be assigned.'
      );
      return;
    }
    setSaveError('');
    const res = modal === 'add'
      ? await fetch('/api/shifts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      : editing
      ? await fetch(`/api/shifts/${editing.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...form,
            assigned_staff_id: editAssignedStaffId || null,
            // A cancelled shift stays cancelled from this form — assigning
            // someone to it is done by reopening it first, not implicitly
            // here. Otherwise the assignment always decides open vs covered,
            // whether or not it actually changed.
            ...(editing.status !== 'cancelled' ? { status: editAssignedStaffId ? 'covered' : 'open' } : {}),
          }),
        })
      : null;
    if (!res) return;
    if (!res.ok) { setSaveError((await res.json()).error ?? 'Could not save that shift.'); return; }
    setModal(null); load();
  }

  async function saveAdjust() {
    if (!editing || adjustUnderMinimum) return;
    setSaveError('');
    const res = await fetch(`/api/shifts/${editing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(adjustForm) });
    if (!res.ok) { setSaveError((await res.json()).error ?? 'Could not adjust that shift.'); return; }
    setModal(null); load();
  }

  async function clearSavedShifts() {
    if (clearBusy || (clearScope === 'all' && clearPhrase !== 'DELETE ALL SHIFTS')) return;
    if (clearScope === 'range' && (!clearFrom || !clearTo || clearFrom > clearTo)) {
      setClearError('Choose a valid start and end date.');
      return;
    }
    const description = clearScope === 'all' ? 'ALL saved shifts' : 'shifts from ' + clearFrom + ' through ' + clearTo;
    if (!window.confirm('Permanently delete ' + description + '? This cannot be undone.')) return;
    setClearBusy(true);
    setClearError('');
    try {
      const result = await fetchJson<{ deleted: number }>('/api/shifts', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clearScope === 'all'
          ? { scope: 'all', confirmation: clearPhrase }
          : { scope: 'range', from: clearFrom, to: clearTo }),
      });
      setClearOpen(false);
      setClearPhrase('');
      await load();
      window.alert(result.deleted + ' saved shift(s) deleted.');
    } catch (error) {
      setClearError(error instanceof Error ? error.message : 'Could not clear shifts.');
    } finally {
      setClearBusy(false);
    }
  }

  async function remove(s: Shift) {
    if (!confirm('Delete this shift?')) return;
    try {
      await fetchJson(`/api/shifts/${s.id}`, { method: 'DELETE' });
      await load();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not delete shift.');
    }
  }

  function openLate(s: Shift) {
    setLateShift(s);
    setLateTime('');
    setSaveError('');
  }

  /** Logs a 'late' reliability incident against this shift's assigned
   *  staff member — the same incident type and % delta the Reliability
   *  page's manual log form already uses, just reachable straight from the
   *  shift they were late to instead of hunting for them in that list. */
  async function saveLate() {
    if (!lateShift || !lateTime || !lateShift.assigned_staff_id) return;
    setLateSaving(true); setSaveError('');
    const res = await fetch('/api/reliability', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        staff_id: lateShift.assigned_staff_id,
        incident_type: 'late',
        shift_id: lateShift.id,
        date: lateShift.date,
        late_time: lateTime,
      }),
    });
    setLateSaving(false);
    if (!res.ok) { setSaveError((await res.json()).error ?? 'Could not log the late arrival.'); return; }
    setLateShift(null);
    load();
  }

  /** Reopens every shift in the group so each shows up on Cover Shift like
   *  any other open shift — the same state a lost claim race leaves it in —
   *  and logs exactly one no-show incident for the day, however many
   *  departments' worth of shifts that covers. A split shift is one absence,
   *  not two: without this, a manager who separately marks each department
   *  shift as sick ends up docking the same person's reliability score
   *  twice for the one day off. */
  async function calledInSick(group: { staff_id: string; name: string; shifts: Shift[] }) {
    const shiftWord = group.shifts.length > 1 ? `all ${group.shifts.length} shifts` : 'this shift';
    if (!confirm(`Mark ${group.name} as called in sick and reopen ${shiftWord} on ${formatDate(group.shifts[0].date)}? Logged as one no-show.`)) return;
    await Promise.all(group.shifts.map(s => fetch(`/api/shifts/${s.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'open', assigned_staff_id: null, excluded_staff_id: group.staff_id }),
    })));
    await fetch('/api/reliability', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        staff_id: group.staff_id,
        incident_type: 'no_show',
        date: group.shifts[0].date,
        notes: group.shifts.length > 1
          ? `Called in sick — ${group.shifts.length} shifts reopened (${group.shifts.map(s => s.departments?.name ?? 'Unknown').join(', ')})`
          : 'Called in sick',
      }),
    });
    load();
  }

  async function handleImportCsv(file: File) {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (result) => {
        const res = await fetch('/api/import-shifts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rows: result.data }),
        });
        const { created, skipped, errors } = await res.json();
        const msg = [`Imported ${created} shift${created !== 1 ? 's' : ''}.`];
        if (skipped) msg.push(`${skipped} skipped.`);
        if (errors?.length) msg.push(`Errors:\n${errors.join('\n')}`);
        alert(msg.join(' '));
        load();
      },
    });
  }

  async function handleExport() {
    const res = await fetch('/api/export?type=shifts');
    const { rows, filename } = await res.json();
    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  }

  // List: today onward. Past: everything before today, most recent day
  // first (reverse the day GROUPS, not the shifts inside each — morning
  // still comes before afternoon when you look at a past day).
  const filteredShifts = useMemo(() => shifts.filter(s =>
    (!filterStaffId || s.assigned_staff_id === filterStaffId) &&
    (!filterDeptId || s.department_id === filterDeptId) &&
    (!filterStatus || s.status === filterStatus) &&
    (!filterDay || String(dayOfWeekFromDate(s.date)) === filterDay)
  ), [shifts, filterStaffId, filterDeptId, filterStatus, filterDay]);

  const futureGroups = useMemo(
    () => groupByDate(filteredShifts.filter(s => focus ? s.date === focus : s.date >= today)),
    [filteredShifts, today, focus]
  );
  const pastGroups = useMemo(
    () => [...groupByDate(filteredShifts.filter(s => s.date < today))].reverse(),
    [filteredShifts, today]
  );

  const timelineHours = useMemo(
    () => Array.from(
      { length: TIMELINE_END_HOUR - TIMELINE_START_HOUR },
      (_, i) => TIMELINE_START_HOUR + i
    ),
    []
  );

  // Timeline rows are staff, not departments — an open shift has nobody to
  // hang a row off, so it gets a dedicated "Unassigned" row up top instead
  // of disappearing.
  const timelineShifts = useMemo(
    () => shifts.filter(s => s.date === timelineDate && (!timelineDept || s.department_id === timelineDept)),
    [shifts, timelineDate, timelineDept]
  );
  const { unassigned, staffRows } = useMemo(() => {
    const byStaff = new Map<string, { staffId: string; name: string; birthday?: string | null; shifts: Shift[] }>();
    const open: Shift[] = [];
    for (const s of timelineShifts) {
      const assignedName = (s as { assigned_staff?: { name: string } }).assigned_staff?.name;
      const birthday = (s as { assigned_staff?: { birthday?: string | null } }).assigned_staff?.birthday;
      if (s.assigned_staff_id && assignedName) {
        if (!byStaff.has(s.assigned_staff_id)) byStaff.set(s.assigned_staff_id, { staffId: s.assigned_staff_id, name: assignedName, birthday, shifts: [] });
        byStaff.get(s.assigned_staff_id)!.shifts.push(s);
      } else {
        open.push(s);
      }
    }
    return {
      unassigned: open,
      staffRows: Array.from(byStaff.values()).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }, [timelineShifts]);

  /** Each bar fills with its own department's color, so someone working two
   *  departments the same day shows both colors on their one row. Open
   *  shifts still stand out with a red ring, cancelled ones are faded. */
  function timelineBar(s: Shift) {
    const pos = timelineBarPosition(s.start_time, s.end_time);
    if (!pos) return null;
    const deptName = s.departments?.name ?? departments.find(d => d.id === s.department_id)?.name;
    const isCancelled = s.status === 'cancelled';
    const isOpen = s.status === 'open';
    const fill = isCancelled ? '#cbd5e1' : normalizeDeptColor(s.departments?.color);
    // The bar itself stays positioned on its rostered slot — only the label
    // swaps to when they actually arrived, same as the List view's Time
    // column, so the grid still reflects the roster while the text flags
    // reality.
    const lateTime = lateByShift.get(s.id);
    const textColor = lateTime ? '#dc2626' : isCancelled ? '#334155' : deptTextColor(s.departments?.color);
    return (
      <div
        key={s.id}
        title={`${s.start_time}–${s.end_time} · ${s.status}${deptName ? ` · ${deptName}` : ''}${lateTime ? ` · logged late, arrived ${lateTime.slice(0, 5)}` : ''}`}
        onClick={() => openEdit(s)}
        className={`absolute inset-y-0.5 rounded flex items-center px-1.5 overflow-hidden cursor-pointer ${
          isOpen ? 'ring-2 ring-red-500 ring-offset-1' : ''
        } ${isCancelled ? 'opacity-60' : ''}`}
        style={{ left: `${pos.leftPct}%`, width: `${pos.widthPct}%`, backgroundColor: fill }}
      >
        <span
          className={`text-[11px] font-medium whitespace-nowrap ${isCancelled ? 'line-through' : ''}`}
          style={{ color: textColor }}
        >
          {lateTime && '⚠️ '}
          {(lateTime ?? s.start_time).slice(0, 5)}–{s.end_time.slice(0, 5)}{deptName ? ` · ${deptName}` : ''}
        </span>
      </div>
    );
  }

  const busy = stage !== null || applying !== null;

  const { dragging, dropHandlers } = useFileDrop(files => {
    const csvFiles = files.filter(f => f.name.toLowerCase().endsWith('.csv'));
    const rosterFiles = files.filter(f => !f.name.toLowerCase().endsWith('.csv'));
    if (rosterFiles.length) queueRosterFiles(rosterFiles);
    for (const csvFile of csvFiles) void handleImportCsv(csvFile);
  }, busy);

  return (
    <div className="space-y-4" {...dropHandlers}>
      <DropOverlay active={dragging} label="Drop a roster photo, PDF or CSV to import" />
      {stage && <ProgressBar stage={stage} />}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="eyebrow">{formatDate(today)} · Perth</p>
          <h1 className="page-title">Shifts</h1>
        </div>
        <div className="flex gap-2 flex-wrap items-center roster-actions">
          <button onClick={openAdd} className="btn-primary"><Plus size={16} /> Add shift</button>
          <UploadMenu
            disabled={busy}
            options={[
              {
                key: 'capture',
                label: 'Capture',
                icon: <Camera size={14} />,
                accept: 'image/*',
                capture: 'environment',
                onChange: e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; queueRosterFiles(files); },
              },
              {
                key: 'photos',
                label: 'Upload Rosters',
                icon: <FileText size={14} />,
                accept: 'image/*',
                multiple: true,
                onChange: e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; queueRosterFiles(files); },
              },
              {
                key: 'pdf',
                label: 'Upload PDF',
                icon: <FileText size={14} />,
                accept: 'application/pdf',
                multiple: true,
                onChange: e => { const files = Array.from(e.target.files ?? []); e.target.value = ''; queueRosterFiles(files); },
              },
              {
                key: 'csv',
                label: 'Import CSV',
                icon: <FileSpreadsheet size={14} />,
                accept: '.csv',
                onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void handleImportCsv(file); },
              },
            ]}
          />
          <button title="Clear saved shifts" onClick={() => { setClearError(''); setClearOpen(true); }} disabled={busy || clearBusy || shifts.length === 0} className="btn-ghost text-red-700 disabled:opacity-50"><Trash2 size={14} /> Clear</button>
          <button onClick={handleExport} className="btn-secondary"><Download size={14} /> Export</button>
        </div>
      </header>

      <RosterWeek shifts={loaded ? shifts : null} selected={view === 'timeline' && timelineDate >= today && timelineDate <= addDays(today, 6) ? timelineDate : focus ?? today}
        onSelect={chooseDay} loading={loading} onShifts />
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2 flex-wrap items-center">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 roster-tabs">
            <button
              onClick={() => { setView('list'); setFocus(null); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                view === 'list' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <List size={14} /> List
            </button>
            <button
              onClick={() => { setTimelineDate(focus ?? today); setView('timeline'); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                view === 'timeline' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <GanttChartSquare size={14} /> Timeline
            </button>
            <button
              onClick={() => { setView('past'); setFocus(null); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                view === 'past' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <History size={14} /> Past
            </button>
          </div>

          {view === 'timeline' && (
            <>
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white">
                <button onClick={() => setTimelineDate(d => addDays(d, -1))} className="p-2 text-slate-500 hover:bg-slate-50 rounded-l-lg" title="Previous day">
                  <ChevronLeft size={16} />
                </button>
                <input
                  type="date" value={timelineDate} aria-label="Timeline date" onChange={e => { if (e.target.value) setTimelineDate(e.target.value); }}
                  className="border-x border-slate-200 px-2 py-1.5 text-base sm:text-sm focus:outline-none"
                />
                <button onClick={() => setTimelineDate(d => addDays(d, 1))} className="p-2 text-slate-500 hover:bg-slate-50 rounded-r-lg" title="Next day">
                  <ChevronRight size={16} />
                </button>
              </div>
              <select className="input w-auto" value={timelineDept} onChange={e => setTimelineDept(e.target.value)}>
                <option value="">All Departments</option>
                {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </>
          )}

          {view === 'list' && focus && (
            <button className="btn-secondary text-xs" onClick={() => setFocus(null)}>
              {formatDate(focus)} <X size={14} /> All upcoming
            </button>
          )}
        </div>
      </div>

      {view !== 'timeline' && (
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 roster-filters">
          <span className="hidden sm:flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide">
            <Filter size={12} /> Filter
          </span>
          <select className="input w-auto" aria-label="Filter by person" value={filterStaffId} onChange={e => setFilterStaffId(e.target.value)}>
            <option value="">All Staff</option>
            {staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select className="input w-auto" aria-label="Filter by department" value={filterDeptId} onChange={e => setFilterDeptId(e.target.value)}>
            <option value="">All depts</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <select className="input w-auto" aria-label="Filter by status" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="open">Open</option>
            <option value="covered">Covered</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select className="input w-auto" aria-label="Filter by weekday" value={filterDay} onChange={e => { setFilterDay(e.target.value); setFocus(null); }}>
            <option value="">All Days</option>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
          {filtersActive && (
            <button onClick={clearFilters} className="btn-ghost text-xs px-2 py-1.5 text-slate-400 flex items-center gap-1">
              <X size={12} /> Clear
            </button>
          )}
        </div>
      )}

      {loadError && <ErrorBanner message={loadError} onRetry={load} />}

      {loading && !loaded ? <p className="text-slate-500">Loading shifts…</p> : loadError && !loaded ? null : view === 'list' ? (
        <div className="space-y-4">
          {futureGroups.length === 0 && (
            <div className="card"><p className="text-center text-slate-400 py-8">{filtersActive ? 'No shifts match these filters.' : focus ? 'No saved shifts for ' + formatDate(focus) + '.' : 'No upcoming shifts.'}</p></div>
          )}
          {futureGroups.map(g => (
            <ShiftDayGroup key={g.date} group={g} onAdjust={openAdjust} onEdit={openEdit} onRemove={remove} onCalledInSick={calledInSick} onLate={openLate} lateByShift={lateByShift} />
          ))}
        </div>
      ) : view === 'past' ? (
        <div className="space-y-4">
          {pastGroups.length === 0 && (
            <div className="card"><p className="text-center text-slate-400 py-8">No past shifts.</p></div>
          )}
          {pastGroups.map(g => (
            <ShiftDayGroup key={g.date} group={g} onAdjust={openAdjust} onEdit={openEdit} onRemove={remove} onCalledInSick={calledInSick} onLate={openLate} lateByShift={lateByShift} />
          ))}
        </div>
      ) : (
        <div className="card p-4">
          <h2 className="font-semibold text-slate-800 mb-4">
            {formatDate(timelineDate)}{timelineDept && ` · ${departments.find(d => d.id === timelineDept)?.name}`}
          </h2>
          {timelineShifts.length === 0 ? (
            <p className="text-slate-400 text-center py-8">{timelineDept ? 'No shifts match this department.' : 'No saved shifts for this date.'}</p>
          ) : (
            <div className="overflow-x-auto">
              <div className="min-w-[620px] sm:min-w-[900px]">
                <div className="flex pl-24 sm:pl-36">
                  {timelineHours.map(h => (
                    <div key={h} className="flex-1 text-[11px] text-slate-400 font-medium border-l border-slate-100 pl-1">
                      {formatHour12(h)}
                    </div>
                  ))}
                </div>

                <div className="mt-1 overflow-hidden rounded-md border border-slate-200/80 divide-y divide-slate-200/70">
                  {unassigned.length > 0 && (
                    <div className="flex items-center">
                      <div className="w-24 sm:w-36 flex-shrink-0 px-2 py-2 text-sm font-medium text-amber-700 italic truncate bg-amber-50/40 border-r border-slate-200/80">
                        Unassigned
                      </div>
                      <div className="relative flex-1 h-9 bg-amber-50/30">
                        <div className="absolute inset-0 flex pointer-events-none">
                          {timelineHours.map(h => (
                            <div key={h} className="flex-1 border-l border-slate-200/80 first:border-l-0" />
                          ))}
                        </div>
                        {unassigned.map(timelineBar)}
                      </div>
                    </div>
                  )}

                  {staffRows.map(({ staffId, name, birthday, shifts: rowShifts }) => (
                    <div key={staffId} className="flex items-center">
                      <div className="w-24 sm:w-36 flex-shrink-0 px-2 py-2 text-sm font-medium text-slate-700 truncate bg-slate-50/50 border-r border-slate-200/80">
                        <StaffName staffId={staffId} name={name} />{isBirthday(birthday, timelineDate) && <span title="Birthday today" className="ml-1">🎁</span>}
                      </div>
                      <div className="relative flex-1 h-9 bg-white">
                        <div className="absolute inset-0 flex pointer-events-none">
                          {timelineHours.map(h => (
                            <div key={h} className="flex-1 border-l border-slate-200/80 first:border-l-0" />
                          ))}
                        </div>
                        {rowShifts.map(timelineBar)}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 mt-4 text-xs text-slate-500">
                  {departments.map(d => (
                    <span key={d.id} className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: normalizeDeptColor(d.color) }} /> {d.name}
                    </span>
                  ))}
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm ring-2 ring-red-500" /> Open</span>
                  <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-slate-300 opacity-60" /> Cancelled</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {clearOpen && (
        <Modal title="Clear saved shifts" onClose={() => { if (!clearBusy) setClearOpen(false); }}>
          <div className="space-y-4">
            <p className="text-sm text-slate-600">Remove outdated shifts before uploading replacements. Staff and departments are not deleted. This action cannot be undone.</p>
            <select className="input w-full" aria-label="Deletion scope" value={clearScope} onChange={e => { setClearScope(e.target.value as 'range' | 'all'); setClearError(''); }} disabled={clearBusy}>
              <option value="range">Shifts within a date range</option>
              <option value="all">All saved shifts (including history)</option>
            </select>
            {clearScope === 'range' ? (
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm">From (inclusive)<input type="date" className="input w-full mt-1" value={clearFrom} onChange={e => setClearFrom(e.target.value)} disabled={clearBusy} /></label>
                <label className="text-sm">To (inclusive)<input type="date" className="input w-full mt-1" value={clearTo} onChange={e => setClearTo(e.target.value)} disabled={clearBusy} /></label>
              </div>
            ) : (
              <label className="block text-sm text-red-700">Type <strong>DELETE ALL SHIFTS</strong> to confirm deletion of all shifts, including past records.
                <input className="input w-full mt-2" value={clearPhrase} onChange={e => setClearPhrase(e.target.value)} disabled={clearBusy} placeholder="DELETE ALL SHIFTS" autoComplete="off" />
              </label>
            )}
            {clearError && <p role="alert" className="text-sm text-red-700">{clearError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" disabled={clearBusy} onClick={() => setClearOpen(false)}>Cancel</button>
              <button type="button" className="btn-primary bg-red-700 hover:bg-red-800 disabled:opacity-50" disabled={clearBusy || (clearScope === 'all' ? clearPhrase !== 'DELETE ALL SHIFTS' : !clearFrom || !clearTo || clearFrom > clearTo)} onClick={clearSavedShifts}>{clearBusy ? 'Deleting…' : 'Delete shifts'}</button>
            </div>
          </div>
        </Modal>
      )}

      {(modal === 'add' || modal === 'edit') && (
        <Modal title={modal === 'add' ? 'Create Shift' : 'Edit Shift'} onClose={() => setModal(null)}>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="label">Date</label>
                <input type="date" className="input" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
              </div>
              <div>
                <label className="label">Start Time</label>
                <input type="time" className="input" value={form.start_time} onChange={e => setForm(f => ({ ...f, start_time: e.target.value }))} />
              </div>
              <div>
                <label className="label">End Time</label>
                <input type="time" className="input" value={form.end_time} onChange={e => setForm(f => ({ ...f, end_time: e.target.value }))} />
              </div>
            </div>

            {underMinimum ? (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700 flex gap-2">
                <Coffee size={15} className="mt-0.5 flex-shrink-0" />
                <span>Shifts must be at least <strong>{MIN_SHIFT_MINUTES / 60} hours</strong> long.</span>
              </div>
            ) : breakPreview && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-700 flex gap-2">
                <Coffee size={15} className="mt-0.5 flex-shrink-0" />
                <span>This shift is over 5.5 hours — a <strong>{BREAK_DURATION_MINUTES}-minute break</strong> will be added automatically.</span>
              </div>
            )}

            <div>
              <label className="label">Department</label>
              <select className="input" value={form.department_id} onChange={e => setForm(f => ({ ...f, department_id: e.target.value }))}>
                <option value="">Select department...</option>
                {creatableDepartments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Required Role</label>
              <select className="input" value={form.required_role} onChange={e => setForm(f => ({ ...f, required_role: e.target.value }))}>
                <option value="any">Any</option>
                <option value="senior">Senior only</option>
                <option value="junior">Junior only</option>
              </select>
            </div>
            {modal === 'edit' && (
              <div>
                <label className="label">Assigned Staff</label>
                <select className="input" value={editAssignedStaffId} onChange={e => setEditAssignedStaffId(e.target.value)}>
                  <option value="">— Unassigned —</option>
                  {[...staff]
                    .sort((a, b) => {
                      const aTrained = (a.staff_departments ?? []).some(d => d.department_id === form.department_id);
                      const bTrained = (b.staff_departments ?? []).some(d => d.department_id === form.department_id);
                      if (aTrained !== bTrained) return aTrained ? -1 : 1;
                      return a.name.localeCompare(b.name);
                    })
                    .map(s => {
                      const blocked = juniorRestricted && !isSeniorStaff(s);
                      return (
                        <option key={s.id} value={s.id} disabled={blocked}>
                          {s.name}{blocked ? ' (senior only)' : ''}
                        </option>
                      );
                    })}
                </select>
                <p className="text-xs text-slate-400 mt-1">
                  Picking someone marks this shift covered; clearing it reopens it — same as it already would elsewhere.
                </p>
                {requiresSupervisorDept && !hasSeniorCoverage && (
                  <p className="text-xs text-amber-600 mt-1">
                    This department requires a supervisor. No other senior is rostered here covering the whole shift, so only seniors can be assigned right now.
                  </p>
                )}
                {termRestricted && (
                  <p className="text-xs text-amber-600 mt-1">
                    This is a school day before 3pm — juniors are treated as unavailable, so only seniors can be assigned right now.
                  </p>
                )}
              </div>
            )}
            <div>
              <label className="label">Notes (optional)</label>
              <input className="input" value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Any notes..." />
            </div>
            {saveError && <p className="text-sm text-red-600">{saveError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setModal(null)} className="btn-secondary">Cancel</button>
              <button onClick={save} disabled={underMinimum || assignedStaffBlocked} className="btn-primary">Save Shift</button>
            </div>
          </div>
        </Modal>
      )}

      {modal === 'adjust' && editing && (
        <Modal title={`Adjust: ${editing.departments?.name} ${editing.date}`} onClose={() => setModal(null)}>
          <div className="space-y-4">
            <p className="text-sm text-slate-500">Current: <strong>{editing.start_time} – {editing.end_time}</strong> ({formatDuration(editing.start_time, editing.end_time)})</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">New Start Time</label>
                <input type="time" className="input" value={adjustForm.start_time} onChange={e => setAdjustForm(f => ({ ...f, start_time: e.target.value }))} />
              </div>
              <div>
                <label className="label">New End Time</label>
                <input type="time" className="input" value={adjustForm.end_time} onChange={e => setAdjustForm(f => ({ ...f, end_time: e.target.value }))} />
              </div>
            </div>
            {adjustUnderMinimum ? (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700 flex gap-2">
                <Coffee size={15} className="mt-0.5" />
                <span>Shifts must be at least <strong>{MIN_SHIFT_MINUTES / 60} hours</strong> long.</span>
              </div>
            ) : requiresBreak(adjustForm.start_time, adjustForm.end_time) && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-700 flex gap-2">
                <Coffee size={15} className="mt-0.5" />
                <span>New duration exceeds 5.5h — break will be applied.</span>
              </div>
            )}
            {saveError && <p className="text-sm text-red-600">{saveError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setModal(null)} className="btn-secondary">Cancel</button>
              <button onClick={saveAdjust} disabled={adjustUnderMinimum} className="btn-primary">Apply Adjustment</button>
            </div>
          </div>
        </Modal>
      )}

      {lateShift && (
        <Modal title={`Late: ${lateShift.departments?.name} ${lateShift.date}`} onClose={() => setLateShift(null)}>
          <div className="space-y-4">
            <p className="text-sm text-slate-500">
              Rostered start <strong>{lateShift.start_time.slice(0, 5)}</strong> for{' '}
              <StaffName staffId={lateShift.assigned_staff_id!} name={assignedName(lateShift) ?? ''} className="font-medium text-slate-700" />.
              {' '}Logging this drops their reliability score by <strong>{INCIDENT_META.late.delta}</strong>.
            </p>
            <div>
              <label className="label">Arrived At</label>
              <input type="time" className="input" value={lateTime} onChange={e => setLateTime(e.target.value)} />
            </div>
            {saveError && <p className="text-sm text-red-600">{saveError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setLateShift(null)} className="btn-secondary">Cancel</button>
              <button onClick={saveLate} disabled={!lateTime || lateSaving} className="btn-primary">
                {lateSaving ? 'Saving…' : 'Log Late Arrival'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {queueOpen && queueMinimized && jobs.length > 0 && (() => {
        const readingCount = jobs.filter(j => j.status === 'pending' || j.status === 'reading').length;
        const readyCount = jobs.filter(j => j.status === 'ready').length;
        const completeCount = jobs.filter(j => j.status === 'ready' || j.status === 'failed' || j.status === 'applied').length;
        const saving = saveProgress?.status === 'saving';
        const percent = saveProgress
          ? Math.round(saveProgress.completed / saveProgress.total * 100)
          : Math.round(completeCount / jobs.length * 100);
        const message = saving ? 'Saving rosters' : saveProgress?.status === 'done' ? 'Rosters saved' :
          saveProgress?.status === 'failed' ? 'Save stopped — review needed' :
          readingCount ? 'Processing rosters' : readyCount ? 'Ready to add shifts' : 'Review roster results';
        return (
          <button
            type="button"
            className="fixed bottom-20 right-4 sm:bottom-5 z-40 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-blue-200 bg-white p-3 shadow-xl text-left"
            onClick={() => setQueueMinimized(false)}
            aria-label={`Restore roster uploads: ${message}, ${percent}%`}
          >
            <div className="flex items-center justify-between gap-3 text-sm font-semibold text-slate-800">
              <span className="flex items-center gap-2"><FileText size={16} className="text-blue-600" />{message}</span>
              <span className="tabular-nums text-blue-700">{percent}%</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-blue-100">
              <div className={`h-full rounded-full transition-[width] duration-300 ${saveProgress?.status === 'done' ? 'bg-green-600' : 'bg-blue-600'}`} style={{ width: `${percent}%` }} />
            </div>
            <p className="mt-1 text-xs text-slate-500">{saving ? `${saveProgress?.completed} of ${saveProgress?.total} saved` : `${readyCount} ready · ${readingCount} processing`} · Tap to expand</p>
          </button>
        );
      })()}
      {queueOpen && !queueMinimized && jobs.length > 0 && (
        <RosterQueue
          jobs={jobs}
          departments={departments}
          applying={applying}
          saveProgress={saveProgress}
          onClose={() => setQueueOpen(false)}
          onMinimize={() => setQueueMinimized(true)}
          onChangeTarget={changeJobTarget}
          onToggleNoShows={toggleJobNoShows}
          onApply={applyJob}
          onApplyAll={applyAllJobs}
          onRemove={removeJob}
        />
      )}
    </div>
  );
}
