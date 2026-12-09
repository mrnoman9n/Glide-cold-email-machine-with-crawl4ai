import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  History,
  Inbox,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Play,
  Send,
  Settings,
  ShieldBan,
  Users,
  X,
} from 'lucide-react';
import { AgentStudioPage } from './components/AgentStudioPage.tsx';
import { AnalyticsPage, SuppressionPage } from './components/AnalyticsSuppressionPage.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { CampaignsPage } from './components/CampaignsPage.tsx';
import { EmailHistoryPage } from './components/EmailHistoryPage.tsx';
import { InboxPage } from './components/InboxPage.tsx';
import { KnowledgeBasePage } from './components/KnowledgeBasePage.tsx';
import { LeadsPage } from './components/LeadsPage.tsx';
import { MailboxesPage } from './components/MailboxesPage.tsx';
import { OverviewPage } from './components/OverviewPage.tsx';
import { SettingsPage } from './components/SettingsPage.tsx';
import { ApiError, apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api.ts';
import { useRealtimeSocket, type RealtimeEvent } from './lib/ws.ts';
import type { OverviewResponse, PageKey, SafeUser } from './types.ts';

const NAV_SECTIONS: Array<{
  title: string;
  items: Array<{ key: PageKey; label: string; icon: React.ComponentType<{ className?: string }> }>;
}> = [
  {
    title: 'Outreach',
    items: [
      { key: 'overview', label: 'Overview', icon: LayoutDashboard },
      { key: 'leads', label: 'Leads', icon: Users },
      { key: 'campaigns', label: 'Campaigns', icon: Send },
      { key: 'history', label: 'Email History', icon: History },
      { key: 'inbox', label: 'Unified Inbox', icon: Inbox },
    ],
  },
  {
    title: 'AI & Strategy',
    items: [
      { key: 'knowledge', label: 'Knowledge Base', icon: BookOpen },
      { key: 'agents', label: 'AI Agent Studio', icon: Bot },
      { key: 'analytics', label: 'Analytics', icon: BarChart3 },
    ],
  },
  {
    title: 'Infrastructure',
    items: [
      { key: 'mailboxes', label: 'Mailboxes', icon: Mail },
      { key: 'suppression', label: 'Suppression', icon: ShieldBan },
      { key: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

const NAV_ITEMS = NAV_SECTIONS.flatMap((s) => s.items);

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SafeUser | null>(null);
  const [authBooting, setAuthBooting] = useState(true);
  const [activePage, setActivePage] = useState<PageKey>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [lastRealtimeEvent, setLastRealtimeEvent] = useState<RealtimeEvent | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [runningTick, setRunningTick] = useState(false);

  const authenticated = Boolean(user);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setToken(null);
      setUser(null);
      setOverview(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await apiFetch<{ user: SafeUser }>('/api/auth/me');
          if (!cancelled && res.user) {
            setUser(res.user);
            try {
              const wsRes = await apiFetch<{ token: string }>('/api/auth/ws-token');
              if (!cancelled && wsRes.token) {
                setAuthToken(wsRes.token);
                setToken(wsRes.token);
              }
            } catch {
              // Non-fatal: polling fallback remains active if WS token unavailable
            }
          }
          break;
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            break;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 350));
          }
        }
      }
      if (!cancelled) {
        setAuthBooting(false);
      }
    };
    restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshWsToken = useCallback(async () => {
    if (!authenticated) return;
    try {
      const wsRes = await apiFetch<{ token: string }>('/api/auth/ws-token');
      if (wsRes.token) {
        setAuthToken(wsRes.token);
        setToken(wsRes.token);
      }
    } catch {
      // Non-fatal: active polling handles sync when WS cannot upgrade
    }
  }, [authenticated]);

  const loadOverview = useCallback(async () => {
    if (!authenticated) return;
    setOverviewLoading(true);
    try {
      const data = await apiFetch<OverviewResponse>('/api/analytics/overview');
      setOverview(data);
    } catch {
      // handled gracefully
    } finally {
      setOverviewLoading(false);
    }
  }, [authenticated]);

  useEffect(() => {
    if (authenticated) {
      loadOverview();
    }
  }, [authenticated, refreshSignal, loadOverview]);

  const handleRealtimeEvent = useCallback(
    (evt: RealtimeEvent) => {
      if (evt.event === 'ws:connected' || evt.event === 'ws:unauthenticated' || evt.event === 'ws:error') {
        return;
      }
      setLastRealtimeEvent(evt);

      // Avoid blasting coarse Overview reloads on high-frequency background worker ticks
      const isFineGrainedResearchEvent =
        evt.event === 'research:stats_updated' ||
        evt.event === 'research:job_updated' ||
        evt.event === 'lead_list:assignment_progress' ||
        evt.event === 'job:updated' ||
        evt.event === 'activity:logged';

      if (!isFineGrainedResearchEvent) {
        setRefreshSignal((s) => s + 1);
      }

      if (evt.event === 'reply:received') {
        const p = evt.payload as { classification?: string };
        setToast(`New reply received (${p.classification || 'Classified'})`);
        setTimeout(() => setToast(null), 5000);
      } else if (evt.event === 'email:sent') {
        setToast('Scheduled email sent via SpaceMail SMTP');
        setTimeout(() => setToast(null), 4000);
      }
    },
    []
  );

  const { status: wsStatus } = useRealtimeSocket(token, handleRealtimeEvent, authenticated, refreshWsToken);

  const handleAuthenticated = (newToken: string, loggedUser: SafeUser) => {
    setAuthToken(newToken);
    setToken(newToken);
    setUser(loggedUser);
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setToken(null);
    setUser(null);
    setOverview(null);
  };

  const handleRunWorkerTick = async () => {
    setRunningTick(true);
    try {
      const res = await apiFetch<{ jobsProcessed: number; emailsSent: number }>('/api/worker/tick', {
        method: 'POST',
      });
      setToast(`Worker processed ${res.jobsProcessed} job(s), sent ${res.emailsSent} email(s).`);
      setTimeout(() => setToast(null), 4000);
      setRefreshSignal((s) => s + 1);
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Worker tick failed.');
      setTimeout(() => setToast(null), 5000);
    } finally {
      setRunningTick(false);
    }
  };

  if (authBooting) {
    return (
      <div className="min-h-screen bg-[#060913] text-slate-300 flex items-center justify-center text-xs font-mono">
        Restoring workspace session...
      </div>
    );
  }

  if (!user) {
    return <AuthGate onAuthenticated={handleAuthenticated} />;
  }

  const currentNav = NAV_ITEMS.find((n) => n.key === activePage);

  const getBadgeCount = (key: PageKey): number => {
    if (!overview) return 0;
    if (key === 'leads') return overview.kpis.totalLeads;
    if (key === 'campaigns') return overview.kpis.activeCampaigns;
    if (key === 'inbox') return overview.kpis.interestedProspects;
    return 0;
  };

  return (
    <div className="min-h-screen bg-[#060913] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-[248px] md:flex-col md:fixed md:inset-y-0 bg-[#080C18] border-r border-slate-800/80">
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-800/80">
          <span className="text-base font-semibold tracking-tight text-white whitespace-nowrap shrink-0">GLIDE AI</span>
        </div>

        <nav className="flex-1 px-3 py-3 space-y-4 overflow-y-auto">
          {NAV_SECTIONS.map((section) => (
            <div key={section.title} className="space-y-0.5">
              <div className="px-3 pb-1 text-[11px] font-medium text-slate-500">
                {section.title}
              </div>
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.key;
                const count = getBadgeCount(item.key);
                return (
                  <button
                    key={item.key}
                    onClick={() => setActivePage(item.key)}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 ${
                      active
                        ? 'bg-blue-600/15 text-blue-400'
                        : 'text-slate-400 hover:text-slate-100 hover:bg-slate-900/60'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {count > 0 && (
                      <span className="font-mono tabular-nums text-[11px] text-slate-500">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-800/80 space-y-3 text-xs">
          <div>
            <div className="text-slate-200 font-medium truncate">{user.full_name}</div>
            <div className="text-slate-500 truncate">{user.organization_name} · {user.role}</div>
          </div>
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-2 text-slate-400 hover:text-white py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 rounded"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-64 bg-[#080C18] border-r border-slate-800 flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="text-base font-semibold text-white">GLIDE AI</span>
              <button onClick={() => setMobileMenuOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-4 overflow-y-auto">
              {NAV_SECTIONS.map((section) => (
                <div key={section.title} className="space-y-0.5">
                  <div className="px-3 pb-1 text-[11px] font-medium text-slate-500">{section.title}</div>
                  {section.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.key}
                        onClick={() => {
                          setActivePage(item.key);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-3 px-3 py-2 text-xs font-medium rounded-lg ${
                          activePage === item.key ? 'bg-blue-600/15 text-blue-400' : 'text-slate-400'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>
          <div className="flex-1 bg-black/60" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 md:pl-[248px] flex flex-col min-w-0">
        <header className="h-14 px-4 sm:px-6 border-b border-slate-800/80 bg-[#060913]/90 backdrop-blur sticky top-0 z-30 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-1.5 text-slate-400 hover:text-white"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-xs text-slate-400 flex items-center gap-2 truncate">
              <span className="truncate">{user.organization_name}</span>
              <span aria-hidden="true">/</span>
              <span className="text-slate-100 font-medium truncate">{currentNav?.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500 whitespace-nowrap">
              {wsStatus === 'connected' ? 'Live Sync' : wsStatus === 'connecting' ? 'Reconnecting' : 'Polling Sync'}
            </span>
            {activePage !== 'leads' && (
              <button
                onClick={() => setActivePage('leads')}
                className="hidden sm:inline-flex px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <span>Add Leads</span>
              </button>
            )}
            <button
              onClick={handleRunWorkerTick}
              disabled={runningTick}
              className="px-2.5 sm:px-3 py-1.5 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Play className="w-3 h-3 text-blue-400" />
              <span>{runningTick ? 'Running...' : 'Process Queue'}</span>
            </button>
          </div>
        </header>

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-[#0F1629] border border-blue-500/40 text-xs text-slate-100 px-4 py-2.5 rounded-lg shadow-lg max-w-[calc(100vw-2.5rem)]">
            {toast}
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activePage === 'overview' && (
            <OverviewPage
              data={overview}
              loading={overviewLoading}
              onRefresh={loadOverview}
              onNavigate={setActivePage}
            />
          )}
          {activePage === 'leads' && <LeadsPage lastEvent={lastRealtimeEvent} wsStatus={wsStatus} />}
          {activePage === 'campaigns' && <CampaignsPage refreshSignal={refreshSignal} />}
          {activePage === 'history' && <EmailHistoryPage refreshSignal={refreshSignal} />}
          {activePage === 'inbox' && <InboxPage refreshSignal={refreshSignal} />}
          {activePage === 'mailboxes' && <MailboxesPage refreshSignal={refreshSignal} />}
          {activePage === 'knowledge' && <KnowledgeBasePage />}
          {activePage === 'agents' && <AgentStudioPage />}
          {activePage === 'analytics' && <AnalyticsPage data={overview} />}
          {activePage === 'suppression' && <SuppressionPage />}
          {activePage === 'settings' && <SettingsPage />}
        </main>
      </div>
    </div>
  );
}
