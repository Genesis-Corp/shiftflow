'use client';

import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import { LogOut, Settings, Zap } from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/browser';

const links = [
  { href: '/',             label: 'Dashboard' },
  { href: '/cover-shift',  label: 'Cover Shift' },
  { href: '/shifts',       label: 'Shifts' },
  { href: '/availability', label: 'Availability' },
  { href: '/staff',        label: 'Staff' },
  { href: '/departments',  label: 'Departments' },
  { href: '/reliability',  label: 'Reliability' },
];

/**
 * The top bar. Below lg it's just the logo — mobile navigation lives in
 * MobileTabBar instead (a bottom bar reaches a thumb far more easily than
 * anything up here), so there's no burger to duplicate that with.
 */
export default function Navbar({ userEmail, userName }: { userEmail: string | null; userName?: string | null }) {
  const pathname = usePathname();
  const router = useRouter();
  const onLoginPage = pathname === '/login';

  async function logOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    const supabase = createSupabaseBrowserClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  }

  const showNav = !onLoginPage && !!userEmail;

  return (
    <nav className="bg-[#11243d] text-white shadow-sm sticky top-0 z-40">
      <div className="mx-auto max-w-[1480px] px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-1 h-14 lg:h-16">
          <Link href="/" className="flex items-center gap-2 text-xl font-bold tracking-tight lg:mr-3 xl:mr-6">
            <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-blue-600"><Zap size={19} fill="white" /></span>
            ShiftFlow
          </Link>

          {/* Full row from lg up — seven links plus the account controls need
              around 900px before they start colliding. Below that, the
              bottom tab bar takes over and this row just disappears. */}
          {!onLoginPage && (
            <div className="hidden lg:flex items-center gap-1">
              {links.map(({ href, label }) => (
                <Link
                  aria-current={pathname === href ? 'page' : undefined}
                  key={href}
                  href={href}
                  className={`px-2 xl:px-3 py-2 rounded-lg text-[13px] xl:text-sm font-medium whitespace-nowrap transition-colors ${
                    pathname === href
                      ? 'bg-white/15 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {label}
                </Link>
              ))}
            </div>
          )}

          {showNav && (
            <div className="ml-auto hidden lg:flex items-center gap-2 flex-shrink-0">
              <span className="hidden xl:block text-sm text-slate-200 truncate max-w-[9rem]" title={userEmail}>
                {userName ?? userEmail}
              </span>
              <Link
                href="/settings"
                title="Settings"
                className={`p-1.5 rounded-md transition-colors ${
                  pathname === '/settings' ? 'bg-white/15 text-white' : 'text-slate-300 hover:text-white hover:bg-white/10'
                }`}
              >
                <Settings size={15} />
              </Link>
              <button
                onClick={logOut}
                title="Log out"
                className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
              >
                <LogOut size={15} />
              </button>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}
