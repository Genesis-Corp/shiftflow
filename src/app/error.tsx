'use client';

import Link from 'next/link';
import { RefreshCw } from 'lucide-react';

export default function PageError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <section className="card mx-auto max-w-lg p-6 space-y-3" role="alert">
      <h1 className="text-xl font-bold">This page couldn’t load</h1>
      <p className="text-sm text-slate-600">Try reloading the page. Check any recent changes before submitting them again.</p>
      <div className="flex gap-2 flex-wrap">
        <button className="btn-primary" onClick={reset}><RefreshCw size={15}/> Try again</button>
        <Link className="btn-secondary" href="/">Back to dashboard</Link>
      </div>
    </section>
  );
}
