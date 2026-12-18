import { Search, X } from 'lucide-react';
import { ReactNode } from 'react';
import { formatDate } from '@/lib/shiftUtils';
import { useRoster } from './AutomationFlagsBanner';

export function PageHeading({ title, children }: { title: string; children?: ReactNode }) {
  const { today } = useRoster();
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="eyebrow">{formatDate(today)} · Perth</p>
        <h1 className="page-title">{title}</h1>
      </div>
      {children}
    </header>
  );
}

export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (q: string) => void }) {
  return (
    <div className="relative min-w-0 w-full">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
      <input className="input pl-9 pr-10" aria-label={label} placeholder={label} value={value} onChange={e => onChange(e.target.value)} />
      {value && <button type="button" aria-label="Clear search" onClick={() => onChange('')} className="absolute right-1 top-1/2 -translate-y-1/2 p-2 text-slate-600"><X size={16}/></button>}
    </div>
  );
}

export function NameMark({ name }: { name: string }) {
  const words = (name ?? '').trim().split(/\s+/);
  const initials = (words[0][0] || '') + (words.length > 1 ? words[words.length - 1][0] : '');
  return <span aria-hidden className="hidden sm:grid place-items-center shrink-0 w-9 h-9 text-xs font-bold rounded-full bg-blue-50 text-blue-800">{initials.toUpperCase()}</span>;
}
