'use client';

import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { AlertTriangle, X } from 'lucide-react';
import { formatDate } from '@/lib/shiftUtils';
import { openReviews, perthToday, RosterStatus } from '@/lib/rosterStatus';
import { fetchJson } from '@/lib/apiClient';

const Status = createContext<{
  days: RosterStatus | null; today: string; unavailable: boolean; revision: number; refresh: () => void;
}>({ days: null, today: perthToday(), unavailable: false, revision: 0, refresh: () => {} });

export const useRoster = () => useContext(Status);

export default function RosterProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [days, setDays] = useState<RosterStatus | null>(null);
  const [today, setToday] = useState(perthToday);
  const [revision, setRevision] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [dismissError, setDismissError] = useState(false);
  const [pending, setPending] = useState(false);
  const last = useRef(0);
  const skip = ['/login', '/accept-invite', '/auth/callback'].includes(pathname);
  const refresh = useCallback(() => {
    last.current = Date.now();
    setToday(perthToday());
    setRevision(v => v + 1);
  }, []);

  useEffect(() => {
    if (skip) { setDays(null); return; }
    const controller = new AbortController();
    last.current = Date.now();
    setToday(perthToday());
    fetchJson<RosterStatus>('/api/automation/flags?view=status', { cache: 'no-store', signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setDays(data); setUnavailable(false); } })
      .catch(() => { if (!controller.signal.aborted) { setDays(null); setUnavailable(true); } });
    return () => controller.abort();
  }, [pathname, revision, skip]);

  useEffect(() => {
    if (skip) return;
    const check = (interval: number) => {
      if (!document.hidden && (Date.now() - last.current >= interval || today !== perthToday())) refresh();
    };
    const wake = () => check(15000);
    const timer = setInterval(() => check(300000), 30000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', refresh);
    };
  }, [refresh, today, skip]);

  const reviews = openReviews(days ?? {});
  async function dismiss(ids: string[]) {
    setPending(true);
    setDismissError(false);
    try {
      await fetchJson('/api/automation/flags', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }) });
      refresh();
    } catch { setDismissError(true); }
    finally { setPending(false); }
  }

  return (
    <Status.Provider value={{ days, today, unavailable, revision, refresh }}>
      {!skip && reviews.length > 0 && (
        <div className="mx-auto max-w-[1480px] px-4 sm:px-6 lg:px-8 pt-3">
          <details className="rounded-xl border border-amber-200 bg-amber-50 px-4 text-sm text-amber-950">
            <summary className="cursor-pointer py-3 font-semibold">
              <AlertTriangle size={15} className="mx-1 inline" /> Humanforce needs review on {reviews.length === 1 ? formatDate(reviews[0].roster_date) : reviews.length + ' dates'}
            </summary>
            <div className="max-h-64 overflow-y-auto divide-y divide-amber-200">
              {reviews.map(run => (
                <div key={run.id} className="flex justify-between items-start py-3 gap-2">
                  <div>
                    <strong>{formatDate(run.roster_date)}</strong> · Roster unchanged
                    <ul className="mt-1 space-y-1">
                      {run.flags.map((flag, i) => <li key={i}>{flag.department && <b>{flag.department} · </b>}{flag.message}</li>)}
                    </ul>
                  </div>
                  <button aria-label={'Dismiss alert for ' + formatDate(run.roster_date)} disabled={pending} className="btn-ghost p-2" onClick={() => dismiss([run.id])}><X size={16} /></button>
                </div>
              ))}
            </div>
            {dismissError && <p role="alert">Could not dismiss. Please try again.</p>}
            {reviews.length > 1 && <button onClick={() => dismiss(reviews.map(r => r.id))} disabled={pending} className="py-2 underline">Dismiss these alerts</button>}
          </details>
        </div>
      )}
      {children}
    </Status.Provider>
  );
}
