'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, ShieldCheck, ChevronRight, Users, Star, Ban } from 'lucide-react';
import Modal from '@/components/Modal';
import ErrorBanner from '@/components/ErrorBanner';
import ReliabilityBar from '@/components/ReliabilityBar';
import { PageHeading, SearchBox } from '@/components/TeamTools';
import StaffName from '@/components/StaffName';
import { fetchJson } from '@/lib/apiClient';
import { Department, Staff, AvailabilityTemplate } from '@/lib/types';
import { DAY_SHORT } from '@/lib/shiftUtils';
import { PRESET_DEPARTMENT_COLORS, normalizeDeptColor, autoDeptColor } from '@/lib/deptColors';

export default function DepartmentsPage() {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [availability, setAvailability] = useState<AvailabilityTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [modal, setModal] = useState<'add' | 'edit' | null>(null);
  const [editing, setEditing] = useState<Department | null>(null);
  const [form, setForm] = useState<{ name: string; requires_supervisor: boolean; excluded_from_claim_race: boolean; color: string }>({
    name: '', requires_supervisor: false, excluded_from_claim_race: false, color: PRESET_DEPARTMENT_COLORS[0],
  });
  // Which department's staff list is open, shown as a modal rather than
  // expanding inline — a department with a lot of staff (e.g. Checkout)
  // used to push its card taller than its neighbours in the same grid row,
  // which read as the whole row having silently shifted.
  const [viewingDeptId, setViewingDeptId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const [deptData, staffData, availData] = await Promise.all([
        fetchJson<Department[]>('/api/departments'),
        fetchJson<Staff[]>('/api/staff'),
        fetchJson<AvailabilityTemplate[]>('/api/availability'),
      ]);
      setDepartments(deptData);
      setStaff(staffData);
      setAvailability(availData);
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load departments');
    }
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  // Which days (0=Sun..6=Sat) each staff member is available, per their
  // availability template — a day with no row, or one marked unavailable,
  // reads the same as the Availability page itself: not available.
  const availableDaysByStaff = useMemo(() => {
    const map = new Map<string, Set<number>>();
    for (const a of availability) {
      if (!a.available) continue;
      if (!map.has(a.staff_id)) map.set(a.staff_id, new Set());
      map.get(a.staff_id)!.add(a.day_of_week);
    }
    return map;
  }, [availability]);

  // Who's assigned to each department, sorted by name — looked up once per
  // load rather than filtered fresh on every render/expand.
  const staffByDept = useMemo(() => {
    const map = new Map<string, Staff[]>();
    for (const s of staff) {
      for (const sd of s.staff_departments ?? []) {
        map.set(sd.department_id, [...(map.get(sd.department_id) ?? []), s]);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [staff]);

  function openAdd() {
    const used = new Set(departments.map(d => normalizeDeptColor(d.color)));
    const next = PRESET_DEPARTMENT_COLORS.find(c => !used.has(c)) ?? autoDeptColor(departments.length);
    setForm({ name: '', requires_supervisor: false, excluded_from_claim_race: false, color: next });
    setModal('add');
  }

  function openEdit(d: Department) {
    setEditing(d);
    setForm({
      name: d.name, requires_supervisor: d.requires_supervisor,
      excluded_from_claim_race: d.excluded_from_claim_race, color: normalizeDeptColor(d.color),
    });
    setModal('edit');
  }

  async function save() {
    if (!form.name.trim()) return;
    if (modal === 'add') {
      await fetch('/api/departments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
    } else if (editing) {
      await fetch(`/api/departments/${editing.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
    }
    setModal(null);
    load();
  }

  async function remove(d: Department) {
    if (!confirm(`Delete department "${d.name}"? This will remove all staff assignments for this department.`)) return;
    await fetch(`/api/departments/${d.id}`, { method: 'DELETE' });
    load();
  }

  const viewingDept = departments.find(d => d.id === viewingDeptId) ?? null;
  const viewingAssigned = viewingDeptId ? staffByDept.get(viewingDeptId) ?? [] : [];

  async function setDefault(d: Department) {
    await fetch(`/api/departments/${d.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_default: !d.is_default }),
    });
    load();
  }

  const [query, setQuery] = useState('');
  const [rule, setRule] = useState('');
  const matches = departments.filter(d => d.name.toLowerCase().includes(query.trim().toLowerCase()) &&
    (!rule || (rule === 'supervisor' ? d.requires_supervisor : d.excluded_from_claim_race)));

  return (
    <div className="space-y-4">
      <PageHeading title="Departments">
        <button onClick={openAdd} className="btn-primary"><Plus size={16} /> Add department</button>
      </PageHeading>
      {loadError && <ErrorBanner message={loadError} onRetry={load} />}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-64"><SearchBox label="Find a department" value={query} onChange={setQuery}/></div>
        <select className="input sm:w-auto" value={rule} onChange={e => setRule(e.target.value)} aria-label="Department rules">
          <option value="">All departments</option>
          <option value="supervisor">Supervisor required</option>
          <option value="excluded">Excluded from claim race</option>
        </select>
        {!loading && !loadError && <span className="text-sm text-slate-600 sm:ml-auto">{matches.length} of {departments.length} departments</span>}
      </div>
      {loading ? <p role="status" className="text-slate-500">Loading departments…</p> :
        loadError ? null : matches.length === 0 ? (
          <p className="card p-8 text-center text-slate-600">{departments.length ? 'No departments match these filters.' : 'Add your first department to get started.'}</p>
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {matches.map(d => {
            const assigned = staffByDept.get(d.id) ?? [];
            const active = assigned.filter(s => s.active && !s.archived);
            return (
              <section key={d.id} className="card overflow-hidden flex flex-col" style={{ borderTop: '4px solid ' + normalizeDeptColor(d.color) }}>
                <div className="p-4 flex-1">
                  <button className="flex items-center justify-between w-full text-left gap-2 font-semibold text-lg hover:text-blue-700" onClick={() => setViewingDeptId(d.id)}>
                    {d.name} <ChevronRight size={17} className="text-slate-500 shrink-0"/>
                  </button>
                  <div className="flex gap-1 flex-wrap mt-2">
                    <span className="badge-blue">{active.length} active</span>
                    {d.requires_supervisor && <span className="badge-amber gap-1"><ShieldCheck size={12}/> Supervisor required</span>}
                    {d.excluded_from_claim_race && <span className="badge-slate gap-1"><Ban size={12}/> Excluded from claim race</span>}
                    {d.is_default && <span className="badge-amber gap-1"><Star size={12}/> Default</span>}
                  </div>
                </div>
                <div className="px-4 pb-4">
                  <p className="text-xs font-medium text-slate-600 mb-2">Weekly availability · active staff</p>
                  <div className="grid grid-cols-7 gap-1">
                    {[1, 2, 3, 4, 5, 6, 0].map(day => {
                      const count = active.filter(person => availableDaysByStaff.get(person.id)?.has(day)).length;
                      return <div key={day} className={'text-center py-1.5 rounded-lg ' + (count ? 'bg-blue-50 text-blue-950' : 'bg-slate-50 text-slate-500')}>
                        <p className="text-[11px]">{DAY_SHORT[day]}</p>
                        <p className="text-sm font-semibold tabular-nums">{count}</p>
                      </div>;
                    })}
                  </div>
                </div>
                <div className="border-t border-slate-100 flex items-center px-3 py-1">
                  <button className="flex items-center gap-1.5 text-sm text-blue-700 font-semibold mr-auto p-2" onClick={() => setViewingDeptId(d.id)}>
                    <Users size={15}/> {assigned.length} staff
                  </button>
                  <button aria-pressed={!!d.is_default} aria-label={'Default department for new staff, ' + d.name} title="Default department for new staff" onClick={() => setDefault(d)} className="tool-icon">
                    <Star size={16} className={d.is_default ? 'text-amber-500 fill-current' : ''}/>
                  </button>
                  <button aria-label={'Edit ' + d.name} onClick={() => openEdit(d)} className="tool-icon"><Pencil size={16}/></button>
                  <button aria-label={'Delete ' + d.name} onClick={() => remove(d)} className="tool-icon hover:text-red-700 hover:bg-red-50"><Trash2 size={16}/></button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {modal && (
        <Modal title={modal === 'add' ? 'Add Department' : 'Edit Department'} onClose={() => setModal(null)}>
          <div className="space-y-4">
            <div>
              <label className="label">Department Name</label>
              <input className="input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Bakery, Produce, Checkout..." autoFocus />
            </div>
            <div>
              <label className="label">Color</label>
              <div className="flex flex-wrap items-center gap-2">
                {PRESET_DEPARTMENT_COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setForm(f => ({ ...f, color: c }))}
                    title={c}
                    style={{ backgroundColor: c }}
                    className={`w-7 h-7 rounded-full ${
                      normalizeDeptColor(form.color) === c ? 'ring-2 ring-offset-2 ring-slate-400' : ''
                    }`}
                  />
                ))}
                <label
                  title="Pick a custom color"
                  className="w-7 h-7 rounded-full border-2 border-dashed border-slate-300 flex items-center justify-center cursor-pointer overflow-hidden relative"
                  style={{ backgroundColor: PRESET_DEPARTMENT_COLORS.includes(normalizeDeptColor(form.color)) ? undefined : normalizeDeptColor(form.color) }}
                >
                  {PRESET_DEPARTMENT_COLORS.includes(normalizeDeptColor(form.color)) && (
                    <Plus size={14} className="text-slate-400" />
                  )}
                  <input
                    type="color"
                    value={normalizeDeptColor(form.color)}
                    onChange={e => setForm(f => ({ ...f, color: e.target.value }))}
                    className="absolute inset-0 opacity-0 cursor-pointer"
                  />
                </label>
                <input
                  type="text"
                  value={normalizeDeptColor(form.color)}
                  onChange={e => setForm(f => ({ ...f, color: e.target.value }))}
                  className="input w-24 font-mono text-xs py-1.5"
                  placeholder="#3b82f6"
                  maxLength={7}
                />
              </div>
            </div>
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={form.requires_supervisor} onChange={e => setForm(f => ({ ...f, requires_supervisor: e.target.checked }))} className="w-4 h-4 accent-blue-600" />
              <div>
                <p className="text-sm font-medium text-slate-700">Requires Supervisor</p>
                <p className="text-xs text-slate-400">Juniors cannot work here alone without a senior on shift</p>
              </div>
            </label>
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={form.excluded_from_claim_race} onChange={e => setForm(f => ({ ...f, excluded_from_claim_race: e.target.checked }))} className="w-4 h-4 accent-blue-600" />
              <div>
                <p className="text-sm font-medium text-slate-700">Excluded from Claim Race</p>
                <p className="text-xs text-slate-400">Won&apos;t appear in the Department picker when a manager starts a claim race on Cover Shift</p>
              </div>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setModal(null)} className="btn-secondary">Cancel</button>
              <button onClick={save} className="btn-primary">Save</button>
            </div>
          </div>
        </Modal>
      )}

      {viewingDept && (
        <Modal title={viewingDept.name} onClose={() => setViewingDeptId(null)} size="lg">
          {viewingAssigned.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-6">No staff assigned to this department.</p>
          ) : (
            <div className="-m-4 divide-y divide-slate-100">
              {viewingAssigned.map(s => {
                const availableDays = availableDaysByStaff.get(s.id);
                return (
                  <div key={s.id} className={`px-4 py-2.5 space-y-1.5 ${!s.active ? 'opacity-50' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <StaffName staffId={s.id} name={s.name} className="text-sm text-slate-700 truncate" />
                      <div className="w-16 shrink-0"><ReliabilityBar score={s.reliability_score} showLabel={false} /></div>
                    </div>
                    <div className="flex items-center justify-between w-52">
                      {DAY_SHORT.map((day, i) => {
                        const available = availableDays?.has(i) ?? false;
                        return (
                          <div key={day} className="flex flex-col items-center gap-0.5" title={`${day}: ${available ? 'Available' : 'Not available'}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${available ? 'bg-green-500' : 'bg-red-400'}`} />
                            <span className="text-[9px] leading-none text-slate-400">{day}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
