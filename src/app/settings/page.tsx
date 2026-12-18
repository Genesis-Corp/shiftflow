'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { UserPlus, Trash2, Mail, Loader2, ShieldCheck, Clock, History } from 'lucide-react';
import ErrorBanner from '@/components/ErrorBanner';
import WageTable from '@/components/WageTable';
import IncidentList from '@/components/IncidentList';
import { PageHeading, SearchBox } from '@/components/TeamTools';
import { fetchJson } from '@/lib/apiClient';
import { ReliabilityIncident } from '@/lib/types';


interface Manager {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
  invited: boolean;
}

export default function SettingsPage() {
  const [section, setSection] = useState('Managers');
  const [search, setSearch] = useState('');
  const [managers, setManagers] = useState<Manager[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  const [inviteMsg, setInviteMsg] = useState('');
  const [removing, setRemoving] = useState('');

  // Read-only copy of the Reliability page's incident log — no shows, sick
  // calls (logged as a no-show), lates and rejections all land here so a
  // manager can skim it without leaving Settings. Logging a new one, or
  // seeing scores, still happens on the Reliability page itself.
  const [incidents, setIncidents] = useState<ReliabilityIncident[] | null>(null);
  const [incidentsError, setIncidentsError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setManagers(await fetchJson<Manager[]>('/api/managers'));
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load managers');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchJson<ReliabilityIncident[]>('/api/reliability')
      .then(rows => {
        if (!Array.isArray(rows)) throw new Error('Invalid incident history.');
        setIncidents(rows.filter(Boolean));
      })
      .catch(err => setIncidentsError(err instanceof Error ? err.message : 'Failed to load incident log'));
  }, []);

  useEffect(() => { load(); }, [load]);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    setInviteMsg('');
    const email = inviteEmail.trim();
    try {
      await fetchJson('/api/managers/invite', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      setInviteMsg('Invite sent to ' + email + '.');
      setInviteEmail('');
      load();
    } catch (err) {
      setInviteMsg(err instanceof Error ? err.message : 'Failed to send invite');
    } finally { setInviting(false); }
  }

  async function remove(m: Manager) {
    if (!confirm(`Remove ${m.email}'s access? They'll be signed out immediately.`)) return;
    setRemoving(m.id);
    try {
      const res = await fetch('/api/managers/' + m.id, { method: 'DELETE' });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed to remove manager');
      load();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to remove manager');
    } finally { setRemoving(''); }
  }

  const rows = incidents?.filter(i => !search.trim() || i.staff?.name?.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  return (
    <div className="space-y-5">
      <PageHeading title="Settings">
        <div className="switcher">
          {['Managers', 'Wages & store', 'History'].map(tab =>
            <button key={tab} aria-pressed={section === tab} onClick={() => setSection(tab)}>{tab}</button>)}
        </div>
      </PageHeading>

      {section === 'Managers' && <>
        {loadError && <ErrorBanner message={loadError} onRetry={load} />}
        <div className="grid lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)] items-start gap-4">
          <section className="card min-w-0">
            <h2 className="section-heading"><ShieldCheck size={18} className="text-blue-700"/> Manager access
              {!loading && !loadError && <span className="badge-slate">{managers.length}</span>}
            </h2>
            {loading ? <p className="p-5 text-sm text-slate-500">Loading managers…</p> :
              <ul className="divide-y divide-slate-100">
                {managers.map(m => (
                  <li key={m.id} className="px-4 py-3 flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-sm break-words">{m.email}</p>
                      {m.invited ? <span className="badge-amber mt-1 gap-1"><Clock size={12}/> Invite pending</span> :
                        <p className="text-xs text-slate-500 mt-1">{m.last_sign_in_at ? 'Last sign-in ' + new Date(m.last_sign_in_at).toLocaleString('en-AU', { timeZone: 'Australia/Perth', dateStyle: 'medium', timeStyle: 'short' }) : 'No sign-in recorded'}</p>}
                    </div>
                    <button aria-label={'Remove access for ' + m.email} onClick={() => remove(m)} disabled={!!removing} title="Remove access" className="tool-icon hover:text-red-700 hover:bg-red-50">
                      {removing === m.id ? <Loader2 size={16} className="animate-spin"/> : <Trash2 size={16}/>}
                    </button>
                  </li>
                ))}
              </ul>}
          </section>
          <section className="card">
            <h2 className="section-heading"><UserPlus size={18} className="text-blue-700"/> Invite a manager</h2>
            <form onSubmit={invite} className="space-y-3 p-5">
              <label className="block text-sm font-medium">Email address
                <input type="email" required disabled={inviting} placeholder="name@example.com" className="input mt-1" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)}/>
              </label>
              <p className="text-sm text-slate-600">They’ll get a link to set their password and add their name and mobile number.</p>
              <button type="submit" disabled={inviting} className="btn-primary">
                {inviting ? <Loader2 size={15} className="animate-spin"/> : <Mail size={15}/>} Send invite
              </button>
              {inviteMsg && <p role="status" className="text-sm break-words">{inviteMsg}</p>}
            </form>
          </section>
        </div>
      </>}
      {section === 'History' && (
        <section className="card overflow-hidden">
          <div className="section-heading">
            <History size={18} className="text-blue-700"/><h2>Incident log</h2>
            <Link href="/reliability" className="text-sm text-blue-700 hover:underline ml-auto">View scores</Link>
            <div className="w-full sm:w-60 sm:ml-3 font-normal"><SearchBox label="Search staff" value={search} onChange={setSearch}/></div>
          </div>
          {incidentsError ? <p className="p-5 text-sm text-red-700">{incidentsError}</p> :
            rows.length ? <div className="table-scroll-y"><IncidentList rows={rows}/></div> :
              <p className="p-5 text-sm text-slate-600">{!incidents ? 'Loading history…' : incidents.length ? 'No matching incidents.' : 'No incidents recorded yet.'}</p>}
        </section>
      )}
      <div hidden={section !== 'Wages & store'} className="space-y-4">
        <nav aria-label="Store settings" className="flex flex-wrap gap-2">
          {['Base rate', 'Award', 'Overtime', 'Store', 'SMS', 'Holidays'].map((label, i) => (
            <a key={label} className="btn-secondary" href={'#store-' + i}>{label}</a>
          ))}
        </nav>
        <WageTable />
      </div>
    </div>
  );
}
