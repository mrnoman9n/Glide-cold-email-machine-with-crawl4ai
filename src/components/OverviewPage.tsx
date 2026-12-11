import React, { useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, Check, RefreshCw, Sparkles, TrendingUp } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatTimeOnly12h } from '../lib/datetime.ts';
import type { OverviewResponse, PageKey } from '../types.ts';

interface OverviewPageProps {
  data: OverviewResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (page: PageKey) => void;
}

export function OverviewPage({ data, loading, onRefresh, onNavigate }: OverviewPageProps) {
  const [optimizing, setOptimizing] = useState(false);
  const [showGuide, setShowGuide] = useState(true);
  const [aiInsights, setAiInsights] = useState<{
    headline: string;
    insights: Array<{ area: string; finding: string; recommendation: string }>;
  } | null>(null);
  const [insightError, setInsightError] = useState('');

  const runOptimizer = async () => {
    setOptimizing(true);
    setInsightError('');
    try {
      const res = await apiFetch<{
        headline: string;
        insights: Array<{ area: string; finding: string; recommendation: string }>;
      }>('/api/analytics/optimize', { method: 'POST' });
      setAiInsights(res);
    } catch (err) {
      setInsightError(err instanceof Error ? err.message : 'Unable to generate insights.');
    } finally {
      setOptimizing(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="h-24 bg-[#0B101E] border border-slate-800/70 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-[#0B101E] border border-slate-800/70 rounded-lg animate-pulse" />
      </div>
    );
  }

  const k = data?.kpis;

  const kpiItems = [
    { label: 'Total Leads', value: k?.totalLeads ?? 0, sub: `${k?.researchedLeads ?? 0} researched` },
    { label: 'Total Campaigns', value: k?.totalCampaigns ?? 0, sub: `${k?.activeCampaigns ?? 0} active` },
    { label: 'Emails Sent', value: k?.emailsSent ?? 0, sub: `${k?.emailsDelivered ?? 0} delivered` },
    { label: 'Scheduled Queue', value: k?.scheduledEmails ?? 0, sub: `${k?.activeMailboxes ?? 0}/${k?.totalMailboxes ?? 0} mailboxes active` },
    { label: 'Open Rate', value: `${k?.openRate ?? 0}%`, sub: 'When tracking enabled' },
    { label: 'Reply Rate', value: `${k?.replyRate ?? 0}%`, sub: `${k?.interestedProspects ?? 0} interested` },
    { label: 'Positive Reply Rate', value: `${k?.positiveReplyRate ?? 0}%`, sub: `${k?.meetingsRequested ?? 0} meeting requests` },
    { label: 'Bounce Rate', value: `${k?.bounceRate ?? 0}%`, sub: `${k?.deliveryFailures ?? 0} send failures` },
  ];

  const workflowSteps: Array<{
    num: string;
    title: string;
    hint: string;
    done: boolean;
    target: PageKey;
    actionLabel: string;
  }> = [
    {
      num: '01',
      title: 'Connect Mailbox',
      hint: 'Add SpaceMail SMTP & IMAP credentials.',
      done: (k?.totalMailboxes ?? 0) > 0,
      target: 'mailboxes',
      actionLabel: 'Open Mailboxes',
    },
    {
      num: '02',
      title: 'Add & Research Leads',
      hint: 'Import prospects and crawl sites automatically.',
      done: (k?.totalLeads ?? 0) > 0,
      target: 'leads',
      actionLabel: 'Open Leads',
    },
    {
      num: '03',
      title: 'Create A/B Campaign',
      hint: 'Enroll leads and pick AI Auto-Decide or Split.',
      done: (k?.totalCampaigns ?? 0) > 0,
      target: 'campaigns',
      actionLabel: 'Open Campaigns',
    },
    {
      num: '04',
      title: 'Autonomous Copy & Send',
      hint: 'AI scores variations, approves compliant winners, and sends on schedule.',
      done: (k?.emailsSent ?? 0) > 0 || (k?.scheduledEmails ?? 0) > 0,
      target: 'history',
      actionLabel: 'Inspect Email History',
    },
    {
      num: '05',
      title: 'Track Replies & Discord',
      hint: 'Classify replies and get instant Discord alerts.',
      done: (k?.interestedProspects ?? 0) > 0,
      target: 'inbox',
      actionLabel: 'Open Inbox',
    },
  ];

  const firstPendingIndex = workflowSteps.findIndex((s) => !s.done);
  const completedCount = workflowSteps.filter((s) => s.done).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Outreach Overview</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Live database metrics across prospect research, sending queues, and SpaceMail replies.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowGuide((v) => !v)}
            className="px-3 py-2 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            {showGuide ? 'Hide Guide' : 'Show Workflow Guide'}
          </button>
          <button
            onClick={runOptimizer}
            disabled={optimizing}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            <span>{optimizing ? 'Analyzing...' : 'Generate AI Insights'}</span>
          </button>
          <button
            onClick={onRefresh}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Guided 5-Step Outreach Workflow */}
      {showGuide && (
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">Quick-Start Outreach Workflow</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Follow these 5 steps in order to launch autonomous prospect research and cold email outreach.
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {completedCount} / {workflowSteps.length} completed
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/70">
            {workflowSteps.map((step, idx) => {
              const isNext = idx === firstPendingIndex;
              return (
                <div
                  key={step.num}
                  className={`p-4 flex flex-col justify-between gap-3 ${
                    isNext ? 'bg-blue-950/15' : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-mono tabular-nums text-slate-500">{step.num}.</span>
                      {step.done ? (
                        <span className="text-emerald-400 font-medium inline-flex items-center gap-1">
                          <Check className="w-3 h-3" />
                          Done
                        </span>
                      ) : isNext ? (
                        <span className="text-blue-400 font-medium">Next Step</span>
                      ) : (
                        <span className="text-slate-500">Pending</span>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-white">{step.title}</div>
                    <p className="text-xs text-slate-400 mt-1 leading-relaxed">{step.hint}</p>
                  </div>
                  <button
                    onClick={() => onNavigate(step.target)}
                    className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap w-fit ${
                      isNext ? 'text-blue-400 hover:text-blue-300' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{step.actionLabel}</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {kpiItems.map((item) => (
          <div
            key={item.label}
            className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-4"
          >
            <div className="text-xs text-slate-400">{item.label}</div>
            <div className="mt-2 text-2xl font-semibold text-white font-mono tabular-nums">
              {item.value}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">{item.sub}</div>
          </div>
        ))}
      </div>

      {/* Chart + System Health */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-sm font-semibold text-white">14-Day Sending & Reply Velocity</h2>
              <p className="text-xs text-slate-400 mt-0.5">Actual logged email events in UTC</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-400">
              <span className="text-blue-400">Sent</span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">Replies</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-300">Opens</span>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data?.dailyChart || []}>
                <defs>
                  <linearGradient id="sentGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#3B82F6" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="replyGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10B981" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.1)" vertical={false} />
                <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0F1629',
                    borderColor: 'rgba(148,163,184,0.2)',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#f8fafc',
                  }}
                />
                <Area type="monotone" dataKey="sent" stroke="#3B82F6" strokeWidth={2} fill="url(#sentGrad)" />
                <Area type="monotone" dataKey="opens" stroke="#94A3B8" strokeWidth={1.5} fill="none" />
                <Area type="monotone" dataKey="replies" stroke="#10B981" strokeWidth={2} fill="url(#replyGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* System Health */}
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-semibold text-white">Infrastructure Health</h2>
            <p className="text-xs text-slate-400 mt-0.5">Autonomous backend status</p>
            <div className="mt-5 divide-y divide-slate-800/70 text-xs">
              <div className="py-2.5 flex items-center justify-between">
                <span className="text-slate-400">Database Engine</span>
                <span className="font-mono text-slate-200">
                  {data?.systemHealth.databaseDriver === 'supabase' ? 'Supabase PostgreSQL' : 'Local SQLite'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between">
                <span className="text-slate-400">Gemini AI Server</span>
                <span className={data?.systemHealth.geminiConfigured ? 'text-emerald-400' : 'text-amber-400'}>
                  {data?.systemHealth.geminiConfigured ? 'Ready' : 'Key Missing'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between">
                <span className="text-slate-400">WebSocket Clients</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {data?.systemHealth.wsClients ?? 0} connected
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between">
                <span className="text-slate-400">Background Queue</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {data?.systemHealth.pendingJobs ?? 0} pending · {data?.systemHealth.failedJobs ?? 0} failed
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between">
                <span className="text-slate-400">Active Mailboxes</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {k?.activeMailboxes ?? 0} / {k?.totalMailboxes ?? 0}
                </span>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800/70 flex items-center gap-3">
            <button
              onClick={() => onNavigate('leads')}
              className="text-xs text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap"
            >
              Add Leads
            </button>
            <span className="text-slate-700" aria-hidden="true">·</span>
            <button
              onClick={() => onNavigate('mailboxes')}
              className="text-xs text-blue-400 hover:text-blue-300 font-medium whitespace-nowrap"
            >
              Connect Mailbox
            </button>
            <span className="text-slate-700" aria-hidden="true">·</span>
            <button
              onClick={() => onNavigate('settings')}
              className="text-xs text-slate-300 hover:text-white font-medium whitespace-nowrap"
            >
              Settings
            </button>
          </div>
        </div>
      </div>

      {/* AI Optimization Insights */}
      {(aiInsights || insightError) && (
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <div className="flex items-center gap-2 mb-3">
            <TrendingUp className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">
              {aiInsights?.headline || 'Optimization Agent Analysis'}
            </h2>
          </div>
          {insightError ? (
            <p className="text-xs text-rose-400">{insightError}</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {aiInsights?.insights.map((ins, i) => (
                <div key={i} className="py-3 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div className="font-medium text-blue-400">{ins.area}</div>
                  <div className="text-slate-300 leading-relaxed">{ins.finding}</div>
                  <div className="text-slate-400 leading-relaxed">{ins.recommendation}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Campaign Breakdown & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-white">Campaign Performance</h2>
            <button
              onClick={() => onNavigate('campaigns')}
              className="text-xs text-blue-400 hover:text-blue-300"
            >
              View all
            </button>
          </div>
          {!data?.campaignBreakdown.length ? (
            <div className="py-10 text-center">
              <p className="text-xs text-slate-400">No campaigns created yet.</p>
              <button
                onClick={() => onNavigate('campaigns')}
                className="mt-3 px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
              >
                Create First Campaign
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800/80 text-slate-400">
                    <th className="py-2 font-medium">Campaign</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Sent</th>
                    <th className="py-2 font-medium text-right">Replies</th>
                    <th className="py-2 font-medium text-right">Reply %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {data.campaignBreakdown.slice(0, 6).map((c) => (
                    <tr key={c.id} className="hover:bg-slate-900/50">
                      <td className="py-2.5 text-slate-200 font-medium">{c.name}</td>
                      <td className="py-2.5 text-slate-400 capitalize">{c.status}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">{c.sent}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-emerald-400">{c.replies}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">{c.replyRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-white mb-4">Recent Live Activity</h2>
          {!data?.recentActivity.length ? (
            <p className="py-10 text-center text-xs text-slate-400">
              System events, research completions, and emails will appear here in real time.
            </p>
          ) : (
            <div className="divide-y divide-slate-800/60 max-h-72 overflow-y-auto">
              {data.recentActivity.map((act) => (
                <div key={act.id} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                  <div>
                    <div className={act.level === 'error' ? 'text-rose-400' : 'text-slate-200'}>
                      {act.summary}
                    </div>
                    <div className="text-slate-500 mt-0.5 capitalize">{act.entity_type} · {act.action.replace(/_/g, ' ')}</div>
                  </div>
                  <div className="text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
                    {formatTimeOnly12h(act.created_at)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
