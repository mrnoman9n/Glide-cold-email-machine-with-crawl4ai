import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Activity, Brain, Info, Plus, ShieldBan, Sparkles, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type {
  GeminiUsageResponse,
  LearningInsight,
  OverviewResponse,
  SuppressionRecord,
  VariantPerformance,
} from '../types.ts';

export function AnalyticsPage({ data }: { data: OverviewResponse | null }) {
  const [optimizing, setOptimizing] = useState(false);
  const [insights, setInsights] = useState<{
    headline: string;
    insights: Array<{ area: string; finding: string; recommendation: string }>;
  } | null>(null);
  const [learnedRules, setLearnedRules] = useState<LearningInsight[]>([]);
  const [variantStats, setVariantStats] = useState<VariantPerformance[]>([]);
  const [geminiUsage, setGeminiUsage] = useState<GeminiUsageResponse | null>(null);
  const [runningAutoLearn, setRunningAutoLearn] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const loadAnalyticsPanels = async () => {
    try {
      const [learnRes, usageRes] = await Promise.all([
        apiFetch<{ insights: LearningInsight[]; variantStats: VariantPerformance[] }>('/api/learning'),
        apiFetch<GeminiUsageResponse>('/api/gemini-usage'),
      ]);
      setLearnedRules(learnRes.insights);
      setVariantStats(learnRes.variantStats);
      setGeminiUsage(usageRes);
    } catch {
      // handled on demand
    }
  };

  useEffect(() => {
    loadAnalyticsPanels();
  }, [data]);

  const runAnalysis = async () => {
    setOptimizing(true);
    setErrMsg('');
    try {
      const res = await apiFetch<{
        headline: string;
        insights: Array<{ area: string; finding: string; recommendation: string }>;
      }>('/api/analytics/optimize', { method: 'POST' });
      setInsights(res);
      await loadAnalyticsPanels();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Optimization analysis failed.');
    } finally {
      setOptimizing(false);
    }
  };

  const runAutoLearn = async () => {
    setRunningAutoLearn(true);
    setErrMsg('');
    try {
      const res = await apiFetch<{
        createdCount: number;
        insights: LearningInsight[];
        variantStats: VariantPerformance[];
      }>('/api/learning/run', { method: 'POST' });
      setLearnedRules(res.insights);
      setVariantStats(res.variantStats);
      await loadAnalyticsPanels();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Auto-learning cycle failed.');
    } finally {
      setRunningAutoLearn(false);
    }
  };

  const toggleRule = async (rule: LearningInsight) => {
    setErrMsg('');
    try {
      const res = await apiFetch<{ insight: LearningInsight }>(`/api/learning/${rule.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !rule.is_active }),
      });
      setLearnedRules((prev) => prev.map((r) => (r.id === rule.id ? res.insight : r)));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to update learning rule.');
    }
  };

  const deleteRule = async (id: string) => {
    setErrMsg('');
    try {
      await apiFetch(`/api/learning/${id}`, { method: 'DELETE' });
      setLearnedRules((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to delete learning rule.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Analytics, API Telemetry & Optimization</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Real delivery, reply, A/B copy performance, multi-provider AI API telemetry, and AI Optimization diagnostics.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={runAutoLearn}
            disabled={runningAutoLearn}
            className="px-3.5 py-2 text-xs font-medium bg-[#0B101E] hover:bg-slate-800 border border-slate-700/80 disabled:opacity-50 text-slate-200 rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Brain className="w-3.5 h-3.5 text-blue-400" />
            <span>{runningAutoLearn ? 'Learning from Data...' : 'Run Auto-Learn Cycle'}</span>
          </button>
          <button
            onClick={runAnalysis}
            disabled={optimizing}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{optimizing ? 'Running Optimization Agent...' : 'Run Optimization Analysis'}</span>
          </button>
        </div>
      </div>

      {(insights || errMsg) && (
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-3">
          <h2 className="text-sm font-semibold text-white">{insights?.headline || 'Optimization Diagnostics'}</h2>
          {errMsg ? (
            <p className="text-xs text-rose-400">{errMsg}</p>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {insights?.insights.map((ins, i) => (
                <div key={i} className="py-3 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div className="text-blue-400 font-medium">{ins.area}</div>
                  <div className="text-slate-300 leading-relaxed">{ins.finding}</div>
                  <div className="text-slate-400 leading-relaxed">{ins.recommendation}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Universal AI API Usage & Rate-Limit Dashboard */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">AI Provider & API Key Usage Dashboard</h2>
          </div>
          <span className="text-[11px] font-mono text-slate-400">
            Source: Local App Telemetry (Last 7 days: {geminiUsage?.summary.total7d ?? 0} requests)
          </span>
        </div>

        {/* Honest Telemetry vs Provider Quota Notice */}
        <div className="flex items-start gap-2.5 text-xs bg-[#060913] border border-slate-800/80 rounded-lg p-3.5 text-slate-300">
          <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-medium text-white">Local Tracked Usage vs Provider Quota: </span>
            {geminiUsage?.quotaInfo.explanation ||
              'Counts reflect requests tracked by GLIDE AI across all configured providers.'}
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Requests Today</div>
            <div className="text-lg font-mono tabular-nums font-semibold text-white mt-1">
              {geminiUsage?.summary.requestsToday ?? 0}
            </div>
          </div>
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Successful Today</div>
            <div className="text-lg font-mono tabular-nums font-semibold text-emerald-400 mt-1">
              {geminiUsage?.summary.successToday ?? 0}
            </div>
          </div>
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Failed Today</div>
            <div className="text-lg font-mono tabular-nums font-semibold text-rose-400 mt-1">
              {geminiUsage?.summary.failedToday ?? 0}
            </div>
          </div>
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">429 Rate Limits</div>
            <div className="text-lg font-mono tabular-nums font-semibold text-amber-400 mt-1">
              {geminiUsage?.summary.rateLimits429Today ?? 0}
            </div>
          </div>
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Avg Latency</div>
            <div className="text-lg font-mono tabular-nums font-semibold text-slate-200 mt-1">
              {geminiUsage?.summary.avgLatencyMsToday ?? 0}ms
            </div>
          </div>
          <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Remaining Quota</div>
            <div className="text-xs font-mono font-medium text-slate-400 mt-2">
              Not exposed by API
            </div>
          </div>
        </div>

        {/* Breakdowns: By Agent, By Model, By Google Cloud Project */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
          <div className="border border-slate-800/70 rounded-lg p-3.5 bg-[#060913]/60">
            <div className="font-semibold text-slate-200 mb-2.5">Requests by AI Agent</div>
            {!geminiUsage?.byAgent.length ? (
              <div className="text-slate-500 py-4 text-center">No agent calls recorded yet.</div>
            ) : (
              <div className="divide-y divide-slate-800/60">
                {geminiUsage.byAgent.map((a) => (
                  <div key={a.agent_slug} className="py-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-slate-300 capitalize">{a.agent_slug.replace(/_/g, ' ')}</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {a.requests_today} today · <span className="text-slate-400">{a.total_7d} 7d</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-slate-800/70 rounded-lg p-3.5 bg-[#060913]/60">
            <div className="font-semibold text-slate-200 mb-2.5">Requests by Model</div>
            {!geminiUsage?.byModel.length ? (
              <div className="text-slate-500 py-4 text-center">No model usage recorded yet.</div>
            ) : (
              <div className="divide-y divide-slate-800/60">
                {geminiUsage.byModel.map((m) => (
                  <div key={m.model} className="py-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-blue-400 truncate">{m.model}</span>
                    <span className="font-mono tabular-nums text-slate-200 shrink-0">
                      {m.requests_today} today · <span className="text-amber-400">{m.rate_limits_today} 429</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="border border-slate-800/70 rounded-lg p-3.5 bg-[#060913]/60">
            <div className="font-semibold text-slate-200 mb-2.5">Requests by Google Cloud Project</div>
            {!geminiUsage?.byProject.length ? (
              <div className="text-slate-500 py-4 text-center">No project usage recorded yet.</div>
            ) : (
              <div className="divide-y divide-slate-800/60">
                {geminiUsage.byProject.map((p) => (
                  <div key={p.project} className="py-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-slate-300 truncate">{p.project}</span>
                    <span className="font-mono tabular-nums text-slate-200 shrink-0">
                      {p.requests_today} today · <span className="text-rose-400">{p.failed_today} err</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Per-Key Usage Table */}
        <div className="overflow-x-auto border border-slate-800/70 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800/80 text-slate-400 bg-[#060913]/70">
                <th className="py-2.5 px-3 font-medium">API Key</th>
                <th className="py-2.5 px-3 font-medium">Project</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Today</th>
                <th className="py-2.5 px-3 font-medium text-right">Total</th>
                <th className="py-2.5 px-3 font-medium text-right">Success</th>
                <th className="py-2.5 px-3 font-medium text-right">Errors</th>
                <th className="py-2.5 px-3 font-medium text-right">429s</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {!geminiUsage?.byKey.length ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-slate-500">
                    No AI API keys configured yet.
                  </td>
                </tr>
              ) : (
                geminiUsage.byKey.map((k) => (
                  <tr key={k.id}>
                    <td className="py-2.5 px-3">
                      <span className="font-medium text-slate-200">{k.name}</span>
                      {k.provider && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-[10px] font-mono uppercase text-blue-300">
                          {k.provider}
                        </span>
                      )}
                      <span className="font-mono text-slate-500 ml-2">{k.key_hint}</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-400">{k.google_cloud_project}</td>
                    <td className="py-2.5 px-3 capitalize text-slate-300">
                      {k.status.replace('_', ' ')}
                      {k.active_cooldowns.length > 0 && (
                        <span className="text-amber-400 ml-1.5 font-mono text-[11px]">
                          ({k.active_cooldowns.length} cooldown)
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-200">{k.requests_today}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300">{k.total_requests}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-400">{k.success_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-400">{k.error_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-400">{k.rate_limit_count}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Reply Classification Distribution */}
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-white mb-4">AI Reply Classification Breakdown</h2>
          {!data?.classificationBreakdown.length ? (
            <div className="py-16 text-center text-xs text-slate-500">
              No inbound replies classified yet.
            </div>
          ) : (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.classificationBreakdown}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.1)" vertical={false} />
                  <XAxis dataKey="name" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F1629',
                      borderColor: 'rgba(148,163,184,0.2)',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="value" fill="#3B82F6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Mailbox Performance */}
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
          <h2 className="text-sm font-semibold text-white mb-4">SpaceMail Mailbox Performance</h2>
          {!data?.mailboxBreakdown.length ? (
            <div className="py-16 text-center text-xs text-slate-500">
              No mailboxes connected yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800/80 text-slate-400">
                    <th className="py-2 font-medium">Mailbox</th>
                    <th className="py-2 font-medium">Health</th>
                    <th className="py-2 font-medium text-right">Today</th>
                    <th className="py-2 font-medium text-right">Total</th>
                    <th className="py-2 font-medium text-right">Bounces</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {data.mailboxBreakdown.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2.5 font-mono text-slate-200">{m.email}</td>
                      <td className="py-2.5 capitalize text-slate-400">{m.health_status}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {m.sent_today}/{m.daily_limit}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">{m.total_sent}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-rose-400">{m.bounces}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* A/B Copywriting Variant Performance */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-sm font-semibold text-white">A/B Testing Performance (Variant A vs B vs C)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Requires 30+ sent emails per variant for statistically significant comparison.
            </p>
          </div>
          <span className="text-xs text-slate-400">
            Fed directly into Copywriter + QC Auto-Decision Engine
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800/80 text-slate-400">
                <th className="py-2.5 font-medium">Variant</th>
                <th className="py-2.5 font-medium">Copywriting Framework</th>
                <th className="py-2.5 font-medium text-right">Sent</th>
                <th className="py-2.5 font-medium text-right">Delivered</th>
                <th className="py-2.5 font-medium text-right">Replies</th>
                <th className="py-2.5 font-medium text-right">Positive</th>
                <th className="py-2.5 font-medium text-right">Negative</th>
                <th className="py-2.5 font-medium text-right">Bounces</th>
                <th className="py-2.5 font-medium text-right">Sample</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(variantStats.length > 0 ? variantStats : data?.variantPerformance || []).map((v) => (
                <tr key={v.variant_code}>
                  <td className="py-2.5 font-mono font-semibold text-blue-400">Variant {v.variant_code}</td>
                  <td className="py-2.5 text-slate-200">{v.framework_name}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">{v.sent}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-300">{v.delivered ?? v.sent}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-blue-400">
                    {v.replies} ({v.reply_rate}%)
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-emerald-400">
                    {v.positive_replies} ({v.positive_rate}%)
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-amber-400">
                    {v.negative_replies ?? 0}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-rose-400">
                    {v.bounces} ({v.bounce_rate ?? 0}%)
                  </td>
                  <td className="py-2.5 text-right text-[11px] whitespace-nowrap">
                    {v.is_statistically_significant ? (
                      <span className="text-emerald-400">Significant</span>
                    ) : (
                      <span className="text-slate-500">Low sample (&lt;{v.min_sample_size ?? 30})</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Auto-Learning Rules & Mistakes Avoided */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white">Auto-Learning Memory & Mistakes Avoided</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Active rules automatically guide future emails generated by the Copywriter and Quality Control agents.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {learnedRules.filter((r) => r.is_active).length} active / {learnedRules.length} total
          </span>
        </div>

        {learnedRules.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No auto-learned rules saved yet. Click "Run Auto-Learn Cycle" or collect replies/bounces to train automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {learnedRules.map((rule) => (
              <div key={rule.id} className="py-3 flex flex-wrap items-start justify-between gap-4 text-xs">
                <div className="space-y-1 max-w-3xl">
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-semibold uppercase text-[11px] ${
                        rule.insight_type === 'mistake_to_avoid'
                          ? 'text-rose-400'
                          : rule.insight_type === 'winning_pattern'
                          ? 'text-emerald-400'
                          : 'text-blue-400'
                      }`}
                    >
                      {rule.insight_type.replace(/_/g, ' ')}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-400">Scope: {rule.framework_code}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="font-mono text-slate-400">{rule.confidence}% conf</span>
                  </div>
                  <div className="text-slate-100 font-medium">{rule.title}</div>
                  <p className="text-slate-300 leading-relaxed">{rule.rule_text}</p>
                  {rule.evidence_summary && (
                    <p className="text-slate-500 leading-relaxed">Evidence: {rule.evidence_summary}</p>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    onClick={() => toggleRule(rule)}
                    className={`font-medium ${rule.is_active ? 'text-emerald-400' : 'text-slate-500 hover:text-slate-300'}`}
                  >
                    {rule.is_active ? 'Active' : 'Paused'}
                  </button>
                  <button onClick={() => deleteRule(rule.id)} className="text-slate-500 hover:text-rose-400">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Campaign Performance Table */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5">
        <h2 className="text-sm font-semibold text-white mb-4">Campaign Breakdown</h2>
        {!data?.campaignBreakdown.length ? (
          <div className="py-10 text-center text-xs text-slate-500">No campaign metrics recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-2.5 font-medium">Campaign</th>
                  <th className="py-2.5 font-medium">Status</th>
                  <th className="py-2.5 font-medium text-right">Leads</th>
                  <th className="py-2.5 font-medium text-right">Sent</th>
                  <th className="py-2.5 font-medium text-right">Opens</th>
                  <th className="py-2.5 font-medium text-right">Replies</th>
                  <th className="py-2.5 font-medium text-right">Positive</th>
                  <th className="py-2.5 font-medium text-right">Bounces</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {data.campaignBreakdown.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2.5 text-slate-200 font-medium">{c.name}</td>
                    <td className="py-2.5 capitalize text-slate-400">{c.status}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{c.leadsCount}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{c.sent}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{c.opens}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-blue-400">{c.replies}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-emerald-400">{c.positiveReplies}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-rose-400">{c.bounces}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function SuppressionPage() {
  const [records, setRecords] = useState<SuppressionRecord[]>([]);
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState<'do_not_contact' | 'unsubscribe' | 'bounce' | 'manual'>('do_not_contact');
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ records: SuppressionRecord[] }>('/api/suppression');
      setRecords(res.records);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to load suppression list.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setErrMsg('');
    try {
      await apiFetch('/api/suppression', {
        method: 'POST',
        body: JSON.stringify({ email, scope: 'global', reason, notes }),
      });
      setEmail('');
      setNotes('');
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to add suppression record.');
    }
  };

  const handleDelete = async (id: string) => {
    setErrMsg('');
    try {
      await apiFetch(`/api/suppression/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Failed to remove suppression record.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white tracking-tight">Suppression & Compliance</h1>
        <p className="text-sm text-slate-400 mt-0.5">
          Centralized do-not-contact, bounce, and one-click unsubscribe ledger honoring CAN-SPAM, UK GDPR, and PECR.
        </p>
      </div>

      {errMsg && (
        <div className="text-xs px-4 py-2.5 rounded-lg border border-rose-500/30 bg-rose-950/30 text-rose-200">
          {errMsg}
        </div>
      )}

      <form
        onSubmit={handleAdd}
        className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 grid grid-cols-1 md:grid-cols-4 gap-3 text-xs"
      >
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email or domain contact to suppress..."
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
        />
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as typeof reason)}
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
        >
          <option value="do_not_contact">Do Not Contact</option>
          <option value="unsubscribe">Unsubscribe</option>
          <option value="bounce">Hard Bounce</option>
          <option value="manual">Manual Suppression</option>
        </select>
        <input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Compliance audit note (optional)"
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
        />
        <button
          type="submit"
          className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg inline-flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add Global Suppression</span>
        </button>
      </form>

      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-400">Loading suppression records...</div>
        ) : records.length === 0 ? (
          <div className="py-14 text-center space-y-2">
            <ShieldBan className="w-5 h-5 text-slate-500 mx-auto" />
            <p className="text-xs text-slate-400">
              No suppressed addresses recorded yet. Unsubscribes and bounces are added automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 font-medium">Email</th>
                  <th className="py-3 px-3 font-medium">Scope</th>
                  <th className="py-3 px-3 font-medium">Reason</th>
                  <th className="py-3 px-3 font-medium">Source</th>
                  <th className="py-3 px-3 font-medium">Notes</th>
                  <th className="py-3 px-4 font-medium text-right">Recorded</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {records.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-mono text-white">{r.email}</td>
                    <td className="py-3 px-3 capitalize text-slate-400">{r.scope}</td>
                    <td className="py-3 px-3 capitalize text-rose-400">{r.reason.replace(/_/g, ' ')}</td>
                    <td className="py-3 px-3 text-slate-400">{r.source}</td>
                    <td className="py-3 px-3 text-slate-400 max-w-xs truncate">{r.notes || '—'}</td>
                    <td className="py-3 px-4 text-right font-mono text-slate-500">
                      <span className="mr-3">{new Date(r.created_at).toLocaleDateString()}</span>
                      <button onClick={() => handleDelete(r.id)} className="text-slate-500 hover:text-rose-400">
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
