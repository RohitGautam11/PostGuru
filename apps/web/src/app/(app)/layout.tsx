'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { HelpDialog, ShortcutsDialog, SignOutDialog, WhatsNewDialog } from '@/components/shell/dialogs';
import { Sidebar } from '@/components/shell/sidebar';
import { Topbar } from '@/components/shell/topbar';
import { FeedbackWidget } from '@/components/shell/feedback-widget';
import { Spinner } from '@/components/ui';
import { useMe } from '@/lib/hooks';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { isLoading, isError, error, refetch, isFetching } = useMe();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signOut, setSignOut] = useState(false);
  const [help, setHelp] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [whatsNew, setWhatsNew] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('sidebar-collapsed') === '1');
    } catch {
      /* storage unavailable */
    }
  }, []);
  useEffect(() => setMobileOpen(false), [pathname]);

  const collapse = (v: boolean) => {
    setCollapsed(v);
    try {
      localStorage.setItem('sidebar-collapsed', v ? '1' : '0');
    } catch {
      /* ignore */
    }
  };

  // A 401 means the API client is already redirecting to /login: keep the spinner.
  // Any other failure (API down, network, 5xx) shows a retry instead of spinning forever (PG-27).
  if (isError && (error as { status?: number } | null)?.status !== 401) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6" style={{ background: "#F4F6F9" }}>
        <div role="alert" className="max-w-sm rounded-2xl bg-white p-6 text-center shadow-sm">
          <p className="text-[15px] font-semibold text-[#0F172A]">We could not load your workspace</p>
          <p className="mt-1 text-[13px] text-[#64748B]">{(error as Error | null)?.message || "The server did not respond."} Check your connection and try again.</p>
          <button onClick={() => refetch()} disabled={isFetching} className="mt-4 rounded-lg bg-[#2563EB] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-60">
            {isFetching ? "Retrying…" : "Retry"}
          </button>
        </div>
      </div>
    );
  }
  if (isLoading || isError) {
    return (
      <div className="flex min-h-screen items-center justify-center" style={{ background: '#F4F6F9' }}>
        <Spinner size={28} />
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: '#F4F6F9' }}>
      <Sidebar
        collapsed={collapsed}
        onCollapse={collapse}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
        onSignOut={() => setSignOut(true)}
        onHelp={() => setHelp(true)}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar onMenu={() => setMobileOpen(true)} onSignOut={() => setSignOut(true)} onHelp={() => setHelp(true)} onShortcuts={() => setShortcuts(true)} onWhatsNew={() => setWhatsNew(true)} />
        <main className="flex-1 overflow-y-auto" id="main">
          {children}
        </main>
      </div>
      <SignOutDialog open={signOut} onClose={() => setSignOut(false)} />
      <HelpDialog open={help} onClose={() => setHelp(false)} />
      <ShortcutsDialog open={shortcuts} onClose={() => setShortcuts(false)} />
      <WhatsNewDialog open={whatsNew} onClose={() => setWhatsNew(false)} />
      <FeedbackWidget />
    </div>
  );
}
