'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Plus, History, Users } from 'lucide-react';
import Modal from '@/components/Modal';
import ReliabilityBar from '@/components/ReliabilityBar';
import ErrorBanner from '@/components/ErrorBanner';
import StaffName from '@/components/StaffName';
import { fetchJson } from '@/lib/apiClient';
import { Staff, ReliabilityIncident, IncidentType } from '@/lib/types';
import { INCIDENT_META } from '@/lib/incidentMeta';
import { perthToday } from '@/lib/rosterStatus';
import { PageHeading, SearchBox, NameMark } from '@/components/TeamTools';
import IncidentList from '@/components/IncidentList';

export default function ReliabilityPage() {
  const [incidents, setIncidents] = useState<ReliabilityIncident[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [loadError, setLoadError] = useState('');
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState({ staff_id: '', incident_type: 'no_show' as IncidentType, date: perthToday(), late_time: '', notes: '' });
  const [filterStaff, setFilterStaff] = useState('');

  const [view, setView] = useState<'scores' | 'flagged' | 'log'>('scores');
  const [kind, setKind] = useState('');
  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  async function load() {
    setBusy(true);
    try {
      const [incidentData, staffData] = await Promise.all([
        fetchJson<ReliabilityIncident[]>('/api/reliability'),
        fetchJson<Staff[]>('/api/staff'),
      ]);
      if (!Array.isArray(staffData) || !Array.isArray(incidentData)) throw new Error('Invalid reliability data. Please retry.');
      setIncidents(incidentData.filter(Boolean));
      setStaff(staffData.filter(Boolean));
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load reliability data');
    } finally { setBusy(false); }
  }

  useEffect(() => { load(); }, []);

  async function save() {
    if (!form.staff_id) return;
    if (form.incident_type === 'late' && !form.late_time) return;
    if (saving || !form.date) return;
    setSaving(true);
    setSaveError('');
    try {
      await fetchJson('/api/reliability', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      setModal(false);
      setFilterStaff('');
      setKind('');
      setView('log');
      await load();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Could not save this incident.');
    } finally { setSaving(false); }
  }

  const byPerson = new Map<string, Map<string, number>>();
  for (const incident of incidents) {
    const counts = byPerson.get(incident.staff_id) ?? new Map<string, number>();
    counts.set(incident.incident_type, (counts.get(incident.incident_type) ?? 0) + 1);
    byPerson.set(incident.staff_id, counts);
  }
  const stats = staff.map(person => {
    const counts = byPerson.get(person.id);
    return { person, counts, flagged: person.reliability_score < 40 || (counts?.get('no_show') ?? 0) >= 2 };
  }).sort((a, b) => a.person.reliability_score - b.person.reliability_score);
  const query = filterStaff.toLowerCase().trim();
  const people = stats.filter(({ person, flagged }) =>
    (view !== 'flagged' || flagged) && (person.name ?? '').toLowerCase().includes(query));
  const filtered = incidents.filter(i => (!query || i.staff?.name?.toLowerCase().includes(query)) &&
    (!kind || (kind === 'other' ? !Object.hasOwn(INCIDENT_META, i.incident_type) : i.incident_type === kind)));
  const columns = ['no_show', 'no_answer', 'rejected', 'late', 'covered'] as const;
  const flaggedCount = stats.filter(row => row.flagged).length;

  return (
    <div className="space-y-4 sm:space-y-5">
      <PageHeading title="Reliability">
        <button onClick={() => {
          setSaveError('');
          setForm({ staff_id: '', incident_type: 'no_show', date: perthToday(), late_time: '', notes: '' });
          setModal(true);
        }} disabled={busy || !!loadError} className="btn-primary"><Plus size={16} /> Log incident</button>
      </PageHeading>
      {loadError && <ErrorBanner message={loadError} onRetry={load} />}
      {!loadError && <>
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          {([
            { key: 'scores', label: 'Staff scores', count: stats.length, Icon: Users },
            { key: 'flagged', label: 'Flagged', count: flaggedCount, Icon: AlertTriangle },
            { key: 'log', label: 'Incident log', count: incidents.length, Icon: History },
          ] as const).map(({ key, label, count, Icon }) => (
            <button key={key} aria-pressed={view === key} onClick={() => setView(key)}
              className={`card flex flex-col sm:flex-row items-start sm:items-center p-3 sm:p-5 gap-2 sm:gap-4 text-left transition-colors ${view === key ? 'border-blue-600 ring-1 ring-blue-600' : 'hover:border-blue-300'}`}>
              <span className={`grid place-items-center h-8 w-8 sm:h-11 sm:w-11 rounded-xl ${key === 'flagged' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'}`}><Icon size={18}/></span>
              <span><span className="block text-xs sm:text-sm text-slate-600 font-medium">{label}</span>
              <span className="text-xl sm:text-2xl font-semibold tabular-nums">{busy ? '–' : count}</span></span>
            </button>
          ))}
        </div>
        <section className="card overflow-hidden">
          <div className="flex flex-wrap justify-between items-center p-4 gap-3">
            <div>
              <h2 className="font-semibold">{view === 'log' ? 'Incident history' : view === 'flagged' ? 'Flagged staff' : 'Staff scores'}</h2>
              <p className="text-xs text-slate-500 mt-1">{view === 'log' ? 'Most recent first' : view === 'flagged' ?
                'Below 40 points or at least two no-shows' : 'Lowest scores first · Select a name to see their profile'}</p>
            </div>
            <div className="flex gap-2 flex-wrap w-full sm:w-auto">
              <div className="w-full sm:w-60"><SearchBox label="Search staff" value={filterStaff} onChange={setFilterStaff}/></div>
              {view === 'log' && <select className="input sm:w-auto" aria-label="Incident type" value={kind} onChange={e => setKind(e.target.value)}>
                <option value="">All incident types</option>
                {Object.entries(INCIDENT_META).map(([key, meta]) => <option key={key} value={key}>{meta.label}</option>)}
                <option value="other">Other recorded types</option>
              </select>}
            </div>
          </div>
          {busy ? <p className="p-6 text-slate-500" role="status">Loading reliability…</p> : view === 'log' ? (
            <div className="table-scroll-y border-t border-slate-100">
              <IncidentList rows={filtered}/>
              {!filtered.length && <p className="p-6 text-center text-slate-500 text-sm">{incidents.length ? 'No matching incidents.' : 'No incidents recorded yet.'}</p>}
            </div>
          ) : !people.length ? (
            <p className="text-slate-500 text-sm text-center p-6">{view === 'flagged' && !query ? 'No staff meet the flag criteria.' : 'No matching staff.'}</p>
          ) : (
            <div className="table-scroll-y">
              <table className="team-table w-full text-sm">
                <thead className="sticky top-0 z-10 text-xs uppercase tracking-wide">
                  <tr>
                    <th className="px-3 sm:px-5 text-left">Name</th>
                    <th className="px-2 text-left">Score</th>
                    {columns.map(type => <th key={type} className={type === 'no_show' ? 'px-1' : 'hidden md:table-cell px-2'}>{type === 'no_show' ? 'No-shows' : INCIDENT_META[type].label}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {people.map(({ person, counts, flagged }) => (
                    <tr key={person.id}>
                      <td className="px-3 sm:px-5 py-3">
                        <div className="flex gap-3 items-center"><NameMark name={person.name}/>
                          <div>
                            <StaffName staffId={person.id} name={person.name} className="font-semibold text-slate-800"/>
                            {flagged && <span className="block text-xs text-amber-700">Flagged</span>}
                          </div>
                        </div>
                      </td>
                      <td className="px-2 w-20 sm:w-44"><ReliabilityBar score={person.reliability_score}/></td>
                      {columns.map(type => {
                        const value = counts?.get(type) ?? 0;
                        return <td key={type} className={`text-center px-1 ${type === 'no_show' ? '' : 'hidden md:table-cell'}`}>
                          <span className={value ? INCIDENT_META[type].badge : 'text-slate-400'}>{value}</span>
                        </td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </>}

      {modal && (
        <Modal title="Log Incident" onClose={() => { if (!saving) setModal(false); }}>
          <div className="space-y-4">
            <div>
              <label className="label">Staff Member</label>
              <select className="input" value={form.staff_id} onChange={e => setForm(f => ({ ...f, staff_id: e.target.value }))}>
                <option value="">Select staff...</option>
                {staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Incident Type</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.entries(INCIDENT_META) as [IncidentType, typeof INCIDENT_META[IncidentType]][]).map(([type, meta]) => (
                  <label key={type} className={`flex items-center gap-2 p-2.5 rounded-lg border cursor-pointer transition-colors ${form.incident_type === type ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
                    <input type="radio" name="incident_type" value={type} checked={form.incident_type === type} onChange={() => setForm(f => ({ ...f, incident_type: type }))} className="accent-blue-600" />
                    <span className={meta.badge + ' flex items-center gap-1'}>{meta.icon}{meta.label}</span>
                    <span className="text-xs text-slate-400 ml-auto">{meta.delta}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className={form.incident_type === 'late' ? 'grid grid-cols-2 gap-3' : undefined}>
              <div>
                <label className="label">Date</label>
                <input type="date" className="input" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
              </div>
              {form.incident_type === 'late' && (
                <div>
                  <label className="label">Arrived at</label>
                  <input type="time" className="input" value={form.late_time} onChange={e => setForm(f => ({ ...f, late_time: e.target.value }))} />
                </div>
              )}
            </div>
            <div>
              <label className="label">Notes (optional)</label>
              <input className="input" value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Any context..." />
            </div>
            {saveError && <p className="text-sm text-red-700" role="alert">{saveError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button disabled={saving} onClick={() => setModal(false)} className="btn-secondary">Cancel</button>
              <button onClick={save} disabled={saving || !form.date || !form.staff_id || (form.incident_type === 'late' && !form.late_time)} className="btn-primary">Log Incident</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
