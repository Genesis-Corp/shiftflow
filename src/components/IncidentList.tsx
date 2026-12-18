import type { ReliabilityIncident } from '@/lib/types';
import { incidentMeta } from '@/lib/incidentMeta';
import { formatDate, formatTimeOfDay } from '@/lib/shiftUtils';
import StaffName from './StaffName';

export default function IncidentList({ rows }: { rows: ReliabilityIncident[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map(incident => {
        const meta = incidentMeta(incident.incident_type);
        const time = incident.incident_type === 'late' && typeof incident.late_time === 'string'
          ? incident.late_time.slice(0, 5) : '';
        return (
          <li key={incident.id} className="grid grid-cols-[1fr_auto] sm:grid-cols-[9rem_1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
            <span className={meta.badge + ' justify-self-start gap-1 max-w-full break-words'}>{meta.icon}{meta.label}</span>
            <div className="row-start-2 sm:row-auto min-w-0">
              {incident.staff?.name ? <StaffName staffId={incident.staff_id} name={incident.staff.name} className="font-semibold text-slate-800" /> : 'Staff unavailable'}
              <span className="block text-xs text-slate-500">
                {incident.date ? formatDate(incident.date) : 'Date unknown'}
                {time && ' · arrived ' + formatTimeOfDay(time)}
              </span>
            </div>
            <span className={`col-start-2 row-start-1 sm:col-start-3 text-sm font-semibold tabular-nums ${incident.incident_type === 'covered' ? 'text-teal-700' : 'text-rose-700'}`}>
              {meta.delta || <span className="text-xs text-slate-500">Unmapped type</span>}
            </span>
            {incident.notes && <p className="col-span-full sm:col-start-2 text-sm text-slate-600 break-words">{incident.notes}</p>}
          </li>
        );
      })}
    </ul>
  );
}
