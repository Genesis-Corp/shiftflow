'use client';

import { useEffect, useRef, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Plus, Pencil, Trash2, Download, UserCheck, UserX, ChevronUp, ChevronDown, ChevronsUpDown,
  Camera, FileText, FileSpreadsheet, Eye, EyeOff, Star, Archive, ArchiveRestore,
} from 'lucide-react';
import Modal from '@/components/Modal';
import ReliabilityBar from '@/components/ReliabilityBar';
import ErrorBanner from '@/components/ErrorBanner';
import UploadMenu from '@/components/UploadMenu';
import DropOverlay from '@/components/DropOverlay';
import { PageHeading, SearchBox, NameMark } from '@/components/TeamTools';
import StaffName from '@/components/StaffName';
import { useFileDrop } from '@/lib/useFileDrop';
import ProgressBar, { ProgressStage } from '@/components/ProgressBar';
import { STAGES } from '@/lib/progressStages';
import { fetchJson } from '@/lib/apiClient';
import { postJson } from '@/lib/api';
import { downscalePhoto } from '@/lib/image';
import { readPdfAsBase64 } from '@/lib/pdf';
import { isAvailabilitySheet, matrixToObjects } from '@/lib/availabilitySheet';
import { todayStr, formatDate } from '@/lib/shiftUtils';
import type { SyncPlan } from '@/lib/staffSync';
import { Staff, Department, RoleType, AgeGroup, TrainingLevel, EmploymentType } from '@/lib/types';
import { ageBracketFor, seniorityFromBirthday, AgeBracket, TimeLoading } from '@/lib/wages';
import { computeRoleType } from '@/lib/roleType';
import Papa from 'papaparse';

interface WagesData {
  base_rate: { adult_hourly_rate: number } | null;
  age_brackets: AgeBracket[];
  time_loadings: TimeLoading[];
}

const ROLE_LABELS: Record<RoleType, string> = {
  department_only: 'Department Only',
  all_rounder: 'All Rounder',
  potential_all_rounder: 'Potential All Rounder',
};

const ROLE_BADGE: Record<RoleType, string> = {
  department_only: 'badge-slate',
  all_rounder: 'badge-green',
  potential_all_rounder: 'badge-blue',
};

type SortKey = 'name' | 'age_group' | 'role_type' | 'departments' | 'reliability_score' | 'active';

/** First click on a column sorts the way you'd actually want to read it:
 *  names A-Z, but reliability highest-first, not 0 first. */
const DEFAULT_SORT_DIR: Record<SortKey, 'asc' | 'desc'> = {
  name: 'asc', age_group: 'asc', role_type: 'asc',
  departments: 'desc', reliability_score: 'desc', active: 'desc',
};

/** The stored age_group column only ever gets written at import or by hand,
 *  so it goes stale the moment someone has a birthday and no one's edited
 *  their record since — recompute it live wherever we have one. */
function effectiveAgeGroup(s: Staff): AgeGroup {
  return seniorityFromBirthday(s.birthday, todayStr()) ?? s.age_group;
}

function sortValue(s: Staff, key: SortKey): string | number {
  switch (key) {
    case 'name': return s.name.toLowerCase();
    case 'age_group': return effectiveAgeGroup(s);
    case 'role_type': return s.role_type;
    case 'departments': return (s.staff_departments ?? []).length;
    case 'reliability_score': return s.reliability_score;
    case 'active': return s.active ? 1 : 0;
  }
}

function SortableHeader({ label, sortKey, active, dir, onClick, className = '' }: {
  label: string; sortKey: SortKey; active: boolean; dir: 'asc' | 'desc'; onClick: (key: SortKey) => void;
  /** Lets a column drop out on narrow screens — must match its cells'. */
  className?: string;
}) {
  return (
    <th className={`sticky top-0 z-10 bg-slate-50 text-left px-3 sm:px-4 py-2.5 text-xs font-semibold text-slate-500 uppercase tracking-wide ${className}`}>
      <button onClick={() => onClick(sortKey)} className="flex items-center gap-1 hover:text-slate-700 transition-colors">
        {label}
        {active
          ? (dir === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)
          : <ChevronsUpDown size={12} className="text-slate-300" />}
      </button>
    </th>
  );
}

function StaffPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [staff, setStaff] = useState<Staff[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [modal, setModal] = useState<'add' | 'edit' | null>(null);
  const [editing, setEditing] = useState<Staff | null>(null);
  const [status, setStatus] = useState('All');
  const [department, setDepartment] = useState('');
  const [filter, setFilter] = useState('');
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [showArchive, setShowArchive] = useState(false);

  // Availability-sheet sync: the uploaded grid, the preview of what it changes,
  // and whether staff missing from it should be removed.
  const [sheet, setSheet] = useState<string[][] | null>(null);
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [removeMissing, setRemoveMissing] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [stage, setStage] = useState<ProgressStage | null>(null);
  const [fromPhoto, setFromPhoto] = useState(false);
  const [scanSeconds, setScanSeconds] = useState<number | null>(null);

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(DEFAULT_SORT_DIR[key]);
    }
  }

  const [form, setForm] = useState({
    name: '', age_group: 'senior' as AgeGroup, phone: '',
    birthday: '', employment_type: '' as EmploymentType | '', commencement_date: '',
    selectedDepts: [] as { department_id: string; training_level: TrainingLevel; is_default: boolean }[],
  });

  const [wages, setWages] = useState<WagesData | null>(null);
  const [revealedRates, setRevealedRates] = useState<Set<string>>(new Set());

  function toggleRateRevealed(staffId: string) {
    setRevealedRates(current => {
      const next = new Set(current);
      if (next.has(staffId)) next.delete(staffId); else next.add(staffId);
      return next;
    });
  }

  /** Their current ordinary (weekday, daytime) $/hr, computed from age,
   *  employment type and the award structure — never stored per person. */
  function ordinaryRateFor(s: Staff): number | null {
    if (!wages?.base_rate || !s.employment_type || s.employment_type === 'salary') return null;
    const category = s.employment_type === 'casual' ? 'casual' : 'ft_pt';
    const bracket = ageBracketFor(s.birthday, todayStr(), s.commencement_date, wages.age_brackets);
    if (!bracket) return null;
    const ordinary = wages.time_loadings.find(l =>
      l.employment_category === category && !l.is_public_holiday && l.days.includes(1)
    );
    if (!ordinary) return null;
    const rate = wages.base_rate.adult_hourly_rate * (bracket.percentage / 100) * (ordinary.percentage / 100);
    return Math.round(rate * 100) / 100;
  }

  /** Why ordinaryRateFor came back null — surfaced so a blank rate reads as
   *  a data gap to fix, not a mystery. Null for salaried staff (not a gap). */
  function rateGapReason(s: Staff): string | null {
    if (!s.employment_type || s.employment_type === 'salary') return null;
    if (!wages?.base_rate) return 'no base rate set — see Settings';
    if (!s.birthday) return 'no birthday on file';
    const category = s.employment_type === 'casual' ? 'casual' : 'ft_pt';
    const bracket = ageBracketFor(s.birthday, todayStr(), s.commencement_date, wages.age_brackets);
    if (!bracket) return 'no matching age bracket';
    const ordinary = wages.time_loadings.find(l =>
      l.employment_category === category && !l.is_public_holiday && l.days.includes(1)
    );
    if (!ordinary) return 'award structure incomplete — see Settings';
    return null;
  }

  async function load() {
    setLoading(true);
    try {
      const [staffData, deptData, wagesData] = await Promise.all([
        fetchJson<Staff[]>('/api/staff'),
        fetchJson<Department[]>('/api/departments'),
        fetchJson<WagesData>('/api/wages').catch(() => null),
      ]);
      setStaff(staffData);
      setDepartments(deptData);
      setWages(wagesData);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load staff');
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  // Deep link from the Departments page ("?edit=<staff_id>") — open that
  // person's edit card the moment their record is in, then drop the param
  // so a refresh doesn't reopen it.
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (autoOpenedRef.current || loading) return;
    const editId = searchParams.get('edit');
    if (!editId) return;
    const target = staff.find(s => s.id === editId);
    if (!target) return;
    autoOpenedRef.current = true;
    openEdit(target);
    router.replace('/staff');
  }, [staff, loading, searchParams, router]);

  function openAdd() {
    setEditing(null);
    setForm({
      name: '', age_group: 'senior', phone: '',
      birthday: '', employment_type: '', commencement_date: '', selectedDepts: [],
    });
    setModal('add');
  }

  function openEdit(s: Staff) {
    setEditing(s);
    const depts = (s.staff_departments ?? []).map(d => ({
      department_id: d.department_id,
      training_level: (d.training_level ?? 'trained') as TrainingLevel,
      is_default: !!d.is_default,
    }));
    setForm({
      name: s.name, age_group: effectiveAgeGroup(s), phone: s.phone ?? '',
      birthday: s.birthday ?? '', employment_type: s.employment_type ?? '',
      commencement_date: s.commencement_date ?? '',
      selectedDepts: depts,
    });
    setModal('edit');
  }

  function toggleDept(dept_id: string) {
    setForm(f => {
      const exists = f.selectedDepts.find(d => d.department_id === dept_id);
      if (exists) {
        const left = f.selectedDepts.filter(d => d.department_id !== dept_id);
        // The default department was just removed — the next one picked up the role.
        if (exists.is_default && left.length) left[0] = { ...left[0], is_default: true };
        return { ...f, selectedDepts: left };
      }
      // Supervisor-required (senior-only) departments aren't offered to juniors.
      const dept = departments.find(d => d.id === dept_id);
      if (dept?.requires_supervisor && f.age_group === 'junior') return f;
      // First department picked becomes the default automatically.
      const is_default = f.selectedDepts.length === 0;
      return { ...f, selectedDepts: [...f.selectedDepts, { department_id: dept_id, training_level: 'trained', is_default }] };
    });
  }

  /** Switching to junior drops any supervisor-required departments already
   *  selected — those are senior-only, so a junior can't stay assigned to
   *  one just because it was picked before the age group changed. */
  function setAgeGroup(age_group: AgeGroup) {
    setForm(f => {
      if (age_group !== 'junior') return { ...f, age_group };
      const seniorOnlyIds = new Set(departments.filter(d => d.requires_supervisor).map(d => d.id));
      const left = f.selectedDepts.filter(d => !seniorOnlyIds.has(d.department_id));
      if (left.length && !left.some(d => d.is_default)) left[0] = { ...left[0], is_default: true };
      return { ...f, age_group, selectedDepts: left };
    });
  }

  function setDefaultDept(dept_id: string) {
    setForm(f => ({
      ...f,
      selectedDepts: f.selectedDepts.map(d => ({ ...d, is_default: d.department_id === dept_id })),
    }));
  }

  function setTrainingLevel(dept_id: string, level: TrainingLevel) {
    setForm(f => ({
      ...f,
      selectedDepts: f.selectedDepts.map(d => d.department_id === dept_id ? { ...d, training_level: level } : d),
    }));
  }

  async function save() {
    if (!form.name.trim()) return;
    const payload = {
      name: form.name, age_group: form.age_group, phone: form.phone,
      birthday: form.birthday || null,
      employment_type: form.employment_type || null,
      commencement_date: form.commencement_date || null,
    };
    let staffId: string;
    if (modal === 'add') {
      const res = await fetch('/api/staff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await res.json();
      staffId = data.id;
    } else if (editing) {
      await fetch(`/api/staff/${editing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      staffId = editing.id;
    } else return;

    await fetch(`/api/staff/${staffId}/departments`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ departments: form.selectedDepts }) });
    setModal(null);
    load();
  }

  async function toggleActive(s: Staff) {
    await fetch(`/api/staff/${s.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active: !s.active }) });
    load();
  }

  /** Left the store — kept, not deleted, so a future roster or CSV upload
   *  that still lists them matches this record instead of duplicating it. */
  async function archiveStaff(s: Staff) {
    if (!confirm(`Archive ${s.name}? They'll come off the active staff list, but everything about them — departments, availability, shift and reliability history — is kept, and reinstating them is one click from the Archive.`)) return;
    await fetch(`/api/staff/${s.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: true }),
    });
    load();
  }

  async function reinstateStaff(s: Staff) {
    await fetch(`/api/staff/${s.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: false }),
    });
    load();
  }

  /** Permanently gone — only offered from within the Archive, for a record
   *  that genuinely shouldn't exist (a duplicate, a mistaken add), since a
   *  real hard delete is exactly what re-creates staff who left as
   *  "new hires" the next time an old roster or CSV still lists them. */
  async function permanentlyDelete(s: Staff) {
    if (!confirm(`Permanently delete ${s.name}? Unlike archiving, this cannot be undone — their history goes with it.`)) return;
    await fetch(`/api/staff/${s.id}`, { method: 'DELETE' });
    load();
  }

  async function handleExport() {
    const res = await fetch('/api/export?type=staff');
    const { rows, filename } = await res.json();
    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  }

  /**
   * One entry point for everything the sheet can arrive as. Whichever button
   * was used, a photo or PDF is transcribed and a CSV is parsed — picking a
   * photo here used to fall through to the plain staff importer, which
   * quietly did nothing.
   */
  function handleFilePicked(file: File) {
    const name = file.name.toLowerCase();
    if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/.test(name)) {
      readPhoto(file);
      return;
    }
    if (/\.(xlsx|xlsm|xls|ods|numbers)$/.test(name)) {
      alert(
        `"${file.name}" is a spreadsheet file, which the app cannot open directly.\n\n` +
        'In Excel or Google Sheets choose File → Download / Save As → CSV, then upload that. ' +
        'Or photograph the printed sheet with Capture.'
      );
      return;
    }
    if (file.type === 'application/pdf' || /\.pdf$/.test(name)) {
      readPdfFile(file);
      return;
    }

    readCsv(file);
  }

  /** Parse a CSV: sync it when it is the availability sheet, import it otherwise. */
  function readCsv(file: File) {
    setScanSeconds(null);
    setStage(STAGES.parsing);
    Papa.parse<string[]>(file, {
      skipEmptyLines: 'greedy',
      complete: async (results) => {
        const rows = results.data;

        if (isAvailabilitySheet(rows)) {
          setStage(STAGES.comparing);
          const preview = await postJson<SyncPlan>('/api/sync-staff-sheet', { rows, mode: 'preview' }, { timeoutMs: 60_000 });
          setStage(null);
          if (!preview.ok || !preview.data) { alert(preview.error ?? 'Could not read that sheet.'); return; }
          setSheet(rows);
          setRemoveMissing(true);
          setFromPhoto(false);
          setPlan(preview.data);
          return;
        }

        // Not the availability sheet — try the plain staff CSV format.
        const imported = await postJson<{ created?: number; updated?: number; errors?: string[] }>(
          '/api/import',
          { rows: matrixToObjects(rows) },
          { timeoutMs: 60_000 }
        );
        const data = imported.data ?? {};
        setStage(null);

        if (!imported.ok) {
          alert(imported.error ?? `Could not import "${file.name}".`);
          return;
        }

        const created = data.created ?? 0;
        const updated = data.updated ?? 0;

        if (!created && !updated) {
          alert(
            `Nothing was imported from "${file.name}".\n\n` +
            (data.errors?.length
              ? data.errors.join('\n')
              : 'It does not look like a recognized staff sheet — that needs either the days-of-the-week ' +
                'availability format, or columns for name, birth date and employment type.\n\n' +
                'If this is a photo of the sheet, use Capture instead.')
          );
          return;
        }

        alert(
          `${created ? `Added ${created} new staff. ` : ''}${updated ? `Updated ${updated} existing staff. ` : ''}` +
          (data.errors?.length ? `\n\nErrors:\n${data.errors.join('\n')}` : '')
        );
        load();
      },
      error: (err: Error) => {
        setStage(null);
        alert(`"${file.name}" could not be read: ${err.message}`);
      },
    });
  }

  /**
   * Turn a photo of the sheet into the same grid a CSV produces, then run the
   * identical preview — which is where a misread time or digit gets caught.
   */
  async function readPhoto(file: File) {
    try {
      setStage(STAGES.preparing);
      const { base64, mediaType } = await downscalePhoto(file);

      setStage(STAGES.reading);
      const scan = await postJson<{ rows: string[][]; seconds?: number }>(
        '/api/scan-sheet',
        { image: base64, mediaType },
        { timeoutMs: 70_000 } // the server gives up first, at its own budget
      );
      if (!scan.ok || !scan.data) { alert(scan.error ?? 'Could not read that photo.'); return; }

      setStage(STAGES.comparing);
      const preview = await postJson<SyncPlan>('/api/sync-staff-sheet', { rows: scan.data.rows, mode: 'preview' }, { timeoutMs: 60_000 });
      if (!preview.ok || !preview.data) { alert(preview.error ?? 'Could not read that photo as an availability sheet.'); return; }

      setSheet(scan.data.rows);
      setRemoveMissing(true);
      setFromPhoto(true);
      setScanSeconds(scan.data.seconds ?? null);
      setPlan(preview.data);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not read that photo.');
    } finally {
      setStage(null);
    }
  }

  /** Same flow as readPhoto, for a PDF export of the sheet instead of a photo. */
  async function readPdfFile(file: File) {
    try {
      setStage(STAGES.preparingPdf);
      const pdf = await readPdfAsBase64(file);

      setStage(STAGES.readingPdf);
      const scan = await postJson<{ rows: string[][]; seconds?: number }>(
        '/api/scan-sheet',
        { pdf },
        { timeoutMs: 70_000 }
      );
      if (!scan.ok || !scan.data) { alert(scan.error ?? 'Could not read that PDF.'); return; }

      setStage(STAGES.comparing);
      const preview = await postJson<SyncPlan>('/api/sync-staff-sheet', { rows: scan.data.rows, mode: 'preview' }, { timeoutMs: 60_000 });
      if (!preview.ok || !preview.data) { alert(preview.error ?? 'Could not read that PDF as an availability sheet.'); return; }

      setSheet(scan.data.rows);
      setRemoveMissing(true);
      setFromPhoto(false);
      setScanSeconds(scan.data.seconds ?? null);
      setPlan(preview.data);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Could not read that PDF.');
    } finally {
      setStage(null);
    }
  }

  /**
   * The sheet as it was read, as a CSV. For a photo or PDF this is the
   * converted spreadsheet — worth keeping, and openable in Excel or Google
   * Sheets to fix anything the read got wrong before re-uploading it.
   */
  function downloadSheetCsv() {
    if (!sheet) return;
    const csv = Papa.unparse(sheet);
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `availability-sheet-${todayStr()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function closeSync() {
    setPlan(null);
    setSheet(null);
    setFromPhoto(false);
  }

  async function applySync() {
    if (!sheet) return;
    setSyncing(true);
    setStage(STAGES.applying);
    const applied = await postJson<SyncPlan>(
      '/api/sync-staff-sheet',
      { rows: sheet, mode: 'apply', deleteMissing: removeMissing },
      { timeoutMs: 60_000 }
    );
    setSyncing(false);
    setStage(null);
    closeSync();

    if (!applied.ok || !applied.data) {
      alert(applied.error ?? 'The changes could not be applied.');
      load();
      return;
    }

    const result = applied.data;
    const a = result.applied;
    alert([
      a
        ? `Sheet synced — ${a.staff_created} added, ${a.staff_updated} detail change(s), ${a.staff_deleted} archived, ${a.availability_written} availability day(s) set, ${a.availability_cleared} cleared.`
        : 'Nothing was applied.',
      result.errors?.length ? `\n\nErrors:\n${result.errors.join('\n')}` : '',
    ].join(''));
    load();
  }

  const busy = stage !== null || syncing;
  const sheetRowCount = sheet ? sheet.length - 1 : 0;
  const archivedStaff = staff.filter(s => s.archived);
  const directory = staff.filter(s => !s.archived);
  const activeCount = directory.filter(s => s.active).length;
  const search = filter.trim().toLowerCase();
  const phone = search.replace(/\D/g, '');
  const filtered = directory
    .filter(s => status === 'All' || s.active === (status === 'Active'))
    .filter(s => !department || (department === 'none' ? !s.staff_departments?.length
      : s.staff_departments?.some(d => d.department_id === department)))
    .filter(s => s.name.toLowerCase().includes(search) || (phone && s.phone?.replace(/\D/g, '').includes(phone)));

  const sorted = sortKey
    ? [...filtered].sort((a, b) => {
        const av = sortValue(a, sortKey), bv = sortValue(b, sortKey);
        const cmp = typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv));
        return sortDir === 'asc' ? cmp : -cmp;
      })
    : filtered;

  const { dragging, dropHandlers } = useFileDrop(files => {
    for (const file of files) handleFilePicked(file);
  }, busy);

  return (
    <div className="space-y-4" {...dropHandlers}>
      <DropOverlay active={dragging} label="Drop a staff photo, PDF or CSV to import" />
      {stage && <ProgressBar stage={stage} />}
      <PageHeading title="Staff">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto">
            <button onClick={() => setShowArchive(true)} className="btn-secondary justify-center">
              <Archive size={14} /> Archive{archivedStaff.length > 0 && ` (${archivedStaff.length})`}
            </button>
            <button onClick={handleExport} className="btn-secondary justify-center"><Download size={14} /> Export CSV</button>
            <UploadMenu
              disabled={busy}
              options={[
                {
                  key: 'capture',
                  label: 'Capture',
                  icon: <Camera size={14} />,
                  accept: 'image/*',
                  capture: 'environment',
                  onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) handleFilePicked(file); },
                },
                {
                  key: 'upload',
                  label: 'Upload',
                  icon: <FileText size={14} />,
                  accept: 'image/*,.csv,text/csv',
                  onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) handleFilePicked(file); },
                },
                {
                  key: 'pdf',
                  label: 'Upload PDF',
                  icon: <FileSpreadsheet size={14} />,
                  accept: 'application/pdf',
                  onChange: e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) handleFilePicked(file); },
                },
              ]}
            />
            <button onClick={openAdd} className="btn-primary justify-center"><Plus size={16} /> Add staff</button>
        </div>
      </PageHeading>

      {loadError && <ErrorBanner message={loadError} onRetry={load} />}

      {loading ? <p className="text-slate-400">Loading...</p> : loadError ? null : (
        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
            <div className="switcher">
              {(['All', 'Active', 'Inactive'] as const).map((tab, i) => (
                <button key={tab} aria-pressed={status === tab} onClick={() => setStatus(tab)}>
                  {tab} <span className="tabular-nums">{[directory.length, activeCount, directory.length - activeCount][i]}</span>
                </button>
              ))}
            </div>
            <div className="w-full sm:w-56 sm:ml-auto"><SearchBox label="Name or mobile" value={filter} onChange={setFilter}/></div>
            <select className="input sm:w-48" aria-label="Department" value={department} onChange={e => setDepartment(e.target.value)}>
              <option value="">All departments</option>
              {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              <option value="none">Unassigned</option>
            </select>
          </div>
          {/* Columns drop off narrow screens in reverse order of how often a
              manager needs them, so a phone shows a readable four-column
              table rather than seven squashed ones. Everything hidden here
              is still on the staff member's own popup and edit form. */}
          <div className="table-scroll-y">
          <table className="team-table w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <SortableHeader label="Name" sortKey="name" active={sortKey === 'name'} dir={sortDir} onClick={toggleSort} />
                <SortableHeader label="Type" sortKey="age_group" active={sortKey === 'age_group'} dir={sortDir} onClick={toggleSort} />
                <SortableHeader label="Role" sortKey="role_type" active={sortKey === 'role_type'} dir={sortDir} onClick={toggleSort} className="hidden md:table-cell" />
                <SortableHeader label="Departments" sortKey="departments" active={sortKey === 'departments'} dir={sortDir} onClick={toggleSort} className="hidden lg:table-cell" />
                <SortableHeader label="Reliability" sortKey="reliability_score" active={sortKey === 'reliability_score'} dir={sortDir} onClick={toggleSort} className="hidden sm:table-cell" />
                <SortableHeader label="Status" sortKey="active" active={sortKey === 'active'} dir={sortDir} onClick={toggleSort} className="hidden sm:table-cell" />
                <th className="sticky top-0 z-10 bg-slate-50 text-left px-3 sm:px-4 py-2.5 text-xs font-semibold text-slate-500 uppercase tracking-wide"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map(s => (
                <tr key={s.id} className={`hover:bg-slate-50 transition-colors ${!s.active ? 'opacity-50' : ''}`}>
                  <td className="px-4 py-3 font-medium text-slate-800">
                    <div className="flex items-center gap-3">
                      <NameMark name={s.name}/>
                      <div>
                    <StaffName staffId={s.id} name={s.name} />
                    {!s.active && <span className="sm:hidden block text-xs text-red-700">Inactive</span>}
                    {ordinaryRateFor(s) !== null ? (
                      <button
                        onClick={() => toggleRateRevealed(s.id)}
                        className="mt-0.5 flex items-center gap-1 text-xs font-normal text-slate-500 hover:text-blue-700"
                      >
                        {revealedRates.has(s.id) ? (
                          <><EyeOff size={11} /> ${ordinaryRateFor(s)!.toFixed(2)}/hr ordinary</>
                        ) : (
                          <><Eye size={11} /> Reveal rate</>
                        )}
                      </button>
                    ) : rateGapReason(s) && (
                      <p className="mt-0.5 text-xs text-amber-500">{rateGapReason(s)}</p>
                    )}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 sm:px-4 py-3">
                    <span className={effectiveAgeGroup(s) === 'senior' ? 'badge-blue' : 'badge-amber'}>
                      {effectiveAgeGroup(s) === 'senior' ? 'Senior' : 'Junior'}
                    </span>
                  </td>
                  <td className="px-3 sm:px-4 py-3 hidden md:table-cell">
                    <span className={ROLE_BADGE[s.role_type]}>{ROLE_LABELS[s.role_type]}</span>
                  </td>
                  <td className="px-3 sm:px-4 py-3 hidden lg:table-cell">
                    <div className="flex flex-wrap gap-1">
                      {(s.staff_departments ?? []).map(d => (
                        <span key={d.department_id} className="badge-slate text-xs">
                          {d.is_default && <Star size={10} className="mr-1 fill-amber-400 text-amber-400" />}
                          {d.departments?.name}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-3 sm:px-4 py-3 min-w-[140px] hidden sm:table-cell">
                    <ReliabilityBar score={s.reliability_score} />
                  </td>
                  <td className="px-3 sm:px-4 py-3 hidden sm:table-cell">
                    <button onClick={() => toggleActive(s)} className={`badge ${s.active ? 'badge-green cursor-pointer' : 'badge-red cursor-pointer'}`}>
                      {s.active ? <><UserCheck size={11} className="mr-1" />Active</> : <><UserX size={11} className="mr-1" />Inactive</>}
                    </button>
                  </td>
                  <td className="px-1 sm:px-4 py-3 w-24">
                    <div className="flex justify-end">
                      <button onClick={() => openEdit(s)} className="tool-icon" aria-label={'Edit ' + s.name}><Pencil size={16} /></button>
                      <button onClick={() => archiveStaff(s)} aria-label={'Archive ' + s.name} title="Archive" className="tool-icon hover:text-red-700 hover:bg-red-50"><Archive size={16} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {sorted.length === 0 && <p className="text-center text-slate-400 py-8">No staff found.</p>}
        </div>
      )}

      {showArchive && (
        <Modal title="Archive" onClose={() => setShowArchive(false)} size="lg">
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              Staff who&apos;ve left the store. They&apos;re kept out of the active list and out of claim races, but
              their departments, availability and history are all still here — reinstating puts them straight back.
            </p>
            {archivedStaff.length === 0 ? (
              <p className="text-sm text-slate-400 py-6 text-center">Nobody&apos;s archived.</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {archivedStaff.map(s => (
                  <li key={s.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <StaffName staffId={s.id} name={s.name} className="font-medium text-slate-700" />
                      <p className="text-xs text-slate-400">
                        Archived {s.archived_at ? formatDate(s.archived_at.slice(0, 10)) : ''}
                      </p>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      <button onClick={() => reinstateStaff(s)} className="btn-secondary text-xs px-2 py-1.5">
                        <ArchiveRestore size={13} /> Reinstate
                      </button>
                      <button
                        onClick={() => permanentlyDelete(s)}
                        title="Permanently delete"
                        className="btn-ghost p-1.5 text-red-500 hover:bg-red-50"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}

      {modal && (
        <Modal title={modal === 'add' ? 'Add Staff Member' : `Edit ${editing?.name}`} onClose={() => setModal(null)} size="lg">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="label">Full Name</label>
                <input className="input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Sarah Jones" autoFocus />
              </div>
              <div>
                <label className="label">Age Group</label>
                <select className="input" value={form.age_group} onChange={e => setAgeGroup(e.target.value as AgeGroup)}>
                  <option value="senior">Senior (18+)</option>
                  <option value="junior">Junior (Under 18)</option>
                </select>
              </div>
              <div>
                <label className="label">Role Type</label>
                <div className="flex items-center h-[38px]">
                  <span className={ROLE_BADGE[computeRoleType(form.selectedDepts)]}>
                    {ROLE_LABELS[computeRoleType(form.selectedDepts)]}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">Computed from trained departments below</p>
              </div>
              <div className="col-span-2">
                <label className="label">Phone (optional)</label>
                <input className="input" value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} placeholder="+44 7700 000000" />
              </div>
              <div>
                <label className="label">Birthday (optional)</label>
                <input type="date" className="input" value={form.birthday} onChange={e => setForm(f => ({ ...f, birthday: e.target.value }))} />
              </div>
              <div>
                <label className="label">Employment Type (optional)</label>
                <select className="input" value={form.employment_type} onChange={e => setForm(f => ({ ...f, employment_type: e.target.value as EmploymentType | '' }))}>
                  <option value="">—</option>
                  <option value="casual">Casual</option>
                  <option value="part_time">Part-time</option>
                  <option value="full_time">Full-time</option>
                  <option value="salary">Salary</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="label">Commencement Date (optional)</label>
                <input
                  type="date" className="input" value={form.commencement_date}
                  onChange={e => setForm(f => ({ ...f, commencement_date: e.target.value }))}
                />
                <p className="text-xs text-slate-400 mt-1">
                  Only matters between ages 20 and 21, where pay steps up from 90% to 100% of the adult rate at 6
                  months&apos; service. Pay is otherwise computed automatically from birthday, employment type and
                  the Award Base Rate on the Managers page.
                </p>
              </div>
            </div>

            <div>
              <label className="label">Trained Departments</label>
              <div className="grid grid-cols-2 gap-2">
                {departments.map(d => {
                  const assigned = form.selectedDepts.find(sd => sd.department_id === d.id);
                  const seniorOnlyLocked = d.requires_supervisor && form.age_group === 'junior' && !assigned;
                  return (
                    <div
                      key={d.id}
                      className={`rounded-lg border p-2.5 transition-colors ${
                        seniorOnlyLocked
                          ? 'cursor-not-allowed opacity-50 border-slate-200'
                          : `cursor-pointer ${assigned ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`
                      }`}
                      onClick={() => !seniorOnlyLocked && toggleDept(d.id)}
                      title={seniorOnlyLocked ? 'Senior only — requires a supervisor' : undefined}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-slate-700">
                          {d.name}
                          {seniorOnlyLocked && <span className="ml-1.5 text-xs font-normal text-slate-400">(Senior only)</span>}
                        </span>
                        <input type="checkbox" checked={!!assigned} disabled={seniorOnlyLocked} readOnly className="accent-blue-600" />
                      </div>
                      {assigned && (
                        <div className="flex items-center gap-2 mt-2">
                          <select className="input text-xs py-1 flex-1" value={assigned.training_level} onClick={e => e.stopPropagation()} onChange={e => setTrainingLevel(d.id, e.target.value as TrainingLevel)}>
                            <option value="supervised">Supervised</option>
                            <option value="trained">Trained</option>
                            <option value="advanced">Advanced</option>
                          </select>
                          <button
                            type="button"
                            onClick={e => { e.stopPropagation(); setDefaultDept(d.id); }}
                            title={assigned.is_default ? 'Default department' : 'Set as default department'}
                            className={`p-1 rounded ${assigned.is_default ? 'text-amber-500' : 'text-slate-300 hover:text-slate-400'}`}
                          >
                            <Star size={14} fill={assigned.is_default ? 'currentColor' : 'none'} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setModal(null)} className="btn-secondary">Cancel</button>
              <button onClick={save} className="btn-primary">Save</button>
            </div>
          </div>
        </Modal>
      )}

      {plan && (
        <Modal title={fromPhoto ? 'Sync from Photo' : 'Sync Availability Sheet'} onClose={closeSync} size="lg">
          <div className="space-y-4 text-sm">
            {fromPhoto && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs text-amber-800">
                  Read from a photo. Check the names, mobile numbers and times below against the sheet before applying —
                  anything that could not be read clearly was left unchanged.
                </p>
              </div>
            )}

            {plan.layout && <p className="text-xs text-slate-400">Columns read — {plan.layout}</p>}

            <div className="flex flex-wrap gap-1.5">
              <span className="badge-green">{plan.creates.length} new</span>
              <span className="badge-blue">{plan.updates.length} changed</span>
              <span className="badge-slate">{plan.unchanged.length} unchanged</span>
              {plan.deletes.length > 0 && <span className="badge-amber">{plan.deletes.length} no longer listed</span>}
            </div>

            {plan.errors.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-1">
                {plan.errors.map((err, i) => <p key={i} className="text-xs text-red-700">{err}</p>)}
              </div>
            )}

            {plan.creates.length > 0 && (
              <section>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">New staff</h3>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {plan.creates.map(c => (
                    <li key={c.name} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-700">{c.name}</span>
                      <span className="text-xs text-slate-400">
                        {c.phone ?? 'no mobile'} · {c.age_group === 'junior' ? 'Junior' : 'Senior'} · {c.available_days} day{c.available_days === 1 ? '' : 's'} available
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {plan.updates.length > 0 && (
              <section>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Changes</h3>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {plan.updates.map(u => (
                    <li key={u.id} className="px-3 py-2">
                      <p className="font-medium text-slate-700">{u.name}</p>
                      <ul className="mt-0.5 space-y-0.5">
                        {u.changes.map((c, i) => (
                          <li key={i} className="text-xs text-slate-500">
                            {c.field}: <span className="text-slate-400 line-through">{c.from ?? 'not set'}</span>
                            {' → '}
                            <span className="text-slate-700">{c.to ?? 'unavailable'}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {plan.deletes.length > 0 && (
              <section>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Not on this sheet</h3>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
                  <p className="text-xs text-amber-800">
                    {plan.deletes.map(d => d.name).join(', ')}
                  </p>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input type="checkbox" checked={removeMissing} onChange={e => setRemoveMissing(e.target.checked)} className="mt-0.5 accent-amber-600" />
                    <span className="text-xs text-amber-800">
                      Archive these {plan.deletes.length} staff member(s) — they&apos;ll come off the active list, but
                      nothing is deleted. Reinstating them from the Archive brings back everything instantly, and
                      they&apos;re reinstated automatically if they reappear on a later sheet.
                    </span>
                  </label>
                </div>
              </section>
            )}

            {plan.warnings.length > 0 && (
              <section>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Needs a look</h3>
                <ul className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1">
                  {plan.warnings.map((w, i) => <li key={i} className="text-xs text-amber-800">{w}</li>)}
                </ul>
              </section>
            )}

            {plan.unchanged.length > 0 && (
              <details className="rounded-lg border border-slate-200">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-slate-500 uppercase tracking-wide">
                  {plan.unchanged.length} already up to date
                </summary>
                <p className="border-t border-slate-100 px-3 py-2 text-xs text-slate-500">{plan.unchanged.join(', ')}</p>
              </details>
            )}

            {sheet && (
              <details className="rounded-lg border border-slate-200">
                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-semibold text-slate-500 uppercase tracking-wide">
                  {sheetRowCount} row{sheetRowCount === 1 ? '' : 's'} read from the {fromPhoto ? 'photo' : 'file'}
                  {scanSeconds !== null && ` in ${scanSeconds}s`}
                  <span className="ml-1 font-normal normal-case text-slate-400">— open to check</span>
                </summary>
                <div className="border-t border-slate-100 p-3 space-y-3">
                  <button onClick={downloadSheetCsv} className="btn-secondary text-xs">
                    <FileSpreadsheet size={13} /> Download as CSV
                  </button>
                  <div className="overflow-x-auto">
                    <table className="text-xs whitespace-nowrap">
                      <thead>
                        <tr className="text-slate-400">
                          {['First', 'Last', 'Mobile', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(h => (
                            <th key={h} className="px-2 py-1 text-left font-semibold">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {sheet.slice(1).map((row, i) => (
                          <tr key={i} className="text-slate-600">
                            {Array.from({ length: 10 }, (_, col) => (
                              <td key={col} className="px-2 py-1">{row[col] ?? ''}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </details>
            )}

            {plan.creates.length === 0 && plan.updates.length === 0 && plan.deletes.length === 0 && (
              <p className="text-slate-500">Everything already matches this sheet — nothing to change.</p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={closeSync} className="btn-secondary">Cancel</button>
              <button
                onClick={applySync}
                disabled={syncing || (plan.creates.length === 0 && plan.updates.length === 0 && (plan.deletes.length === 0 || !removeMissing))}
                className="btn-primary"
              >
                {syncing ? 'Applying...' : 'Apply to Staff List'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function StaffPage() {
  return (
    <Suspense fallback={null}>
      <StaffPageInner />
    </Suspense>
  );
}
