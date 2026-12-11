import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatTimeOnly12h } from '../lib/datetime.ts';
import type { ResearchDashboardStats } from '../types.ts';

interface ResearchDashboardPanelProps {
  externalStats?: ResearchDashboardStats | null;
  onActionComplete?: () => void;
  onStatsLoaded?: (stats: ResearchDashboardStats) => void;
}

function formatDurationMs(ms: number): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export function ResearchDashboardPanel({ externalStats, onActionComplete, onStatsLoaded }: ResearchDashboardPanelProps) {
  const [stats, setStats] = useState<ResearchDashboardStats | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const res = await apiFetch<ResearchDashboardStats>('/api/research/dashboard');
      setStats(res);
      onStatsLoaded?.(res);
    } catch {
      // Non-fatal
    }
  }, [onStatsLoaded]);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  useEffect(() => {
    if (externalStats) {
      setStats(externalStats);
    }
  }, [externalStats]);

  const runAction = async (key: string, path: string, body?: unknown, label?: string) => {
    setActing(key);
    setActionMsg(null);
    try {
      const res = await apiFetch<{ stats?: ResearchDashboardStats; enqueued?: number; retriedCount?: number; clearedCount?: number }>(
        path,
        {
          method: 'POST',
          body: body ? JSON.stringify(body) : undefined,
        }
      );
      if (res.stats) {
        setStats(res.stats);
        onStatsLoaded?.(res.stats);
      } else {
        await loadStats();
      }
      if (label) setActionMsg(label);
      onActionComplete?.();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Queue action failed.');
    } finally {
      setActing(null);
    }
  };

  if (!stats) {
    return (
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-3 text-xs text-slate-400 flex items-center gap-2">
        <Activity className="w-3.5 h-3.5 text-blue-400" />
        <span>Loading autonomous research engine status...</span>
      </div>
    );
  }

  const totalActiveOrDone = stats.totalQueued + stats.completed + stats.failed;
  const pctDone =
    stats.completionPct !== undefined
      ? stats.completionPct
      : totalActiveOrDone > 0
      ? Math.round((stats.completed / totalActiveOrDone) * 100)
      : 0;
  const activeWorkers = stats.activeWorkers ?? stats.processing;

  const statusLabel = stats.isPaused
    ? 'Paused'
    : stats.cooldown.inCooldown
    ? 'Rate Cooldown'
    : stats.processing > 0
    ? 'Processing'
    : stats.waiting + stats.retrying > 0
    ? 'Queued'
    : 'Idle';

  const statusBadgeClass = stats.isPaused
    ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
    : stats.cooldown.inCooldown
    ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
    : stats.processing > 0
    ? 'bg-blue-950/60 border-blue-500/40 text-blue-300'
    : 'bg-emerald-950/50 border-emerald-500/30 text-emerald-300';

  return (
    <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-4 space-y-3 text-xs">
      {/* Compact Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Activity className="w-4 h-4 text-blue-400" />
            <span>Autonomous Research Engine</span>
          </div>
          <span className={`px-2 py-0.5 rounded border text-[11px] font-medium ${statusBadgeClass}`}>
            {statusLabel}
          </span>
          <span className="font-mono text-[11px] text-slate-400">
            {stats.activeProvider} · {stats.activeModel} · {stats.researchDepth || 'standard'} depth · {activeWorkers}/{stats.concurrency} active workers
          </span>
          {stats.cooldown.inCooldown && stats.cooldown.cooldownUntil && (
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-300 font-mono">
              <Clock className="w-3 h-3" />
              Resumes {formatTimeOnly12h(stats.cooldown.cooldownUntil)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stats.isPaused ? (
            <button
              onClick={() => runAction('resume', '/api/research/resume', undefined, 'Research queue resumed.')}
              disabled={acting !== null}
              className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium rounded-md inline-flex items-center gap-1.5"
            >
              <Play className="w-3 h-3" />
              <span>Resume</span>
            </button>
          ) : (
            <button
              onClick={() => runAction('pause', '/api/research/pause', undefined, 'Research queue paused.')}
              disabled={acting !== null}
              className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-medium rounded-md inline-flex items-center gap-1.5"
            >
              <Pause className="w-3 h-3" />
              <span>Pause</span>
            </button>
          )}

          {stats.failed > 0 && (
            <>
              <button
                onClick={() => runAction('retry', '/api/research/retry-failed', undefined, 'Failed research jobs re-queued.')}
                disabled={acting !== null}
                className="px-2.5 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 font-medium rounded-md inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Retry Failed ({stats.failed})</span>
              </button>
              <button
                onClick={() => runAction('clear', '/api/research/clear-failed', undefined, 'Cleared failed job records.')}
                disabled={acting !== null}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-medium rounded-md inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear Failed</span>
              </button>
            </>
          )}

          <button
            onClick={() => runAction('backfill', '/api/research/backfill', undefined, 'Backfill scan completed.')}
            disabled={acting !== null}
            className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-medium rounded-md inline-flex items-center gap-1.5"
            title="Discover and enqueue any unresearched leads with websites"
          >
            <RefreshCw className={`w-3 h-3 ${acting === 'backfill' ? 'animate-spin' : ''}`} />
            <span>Backfill</span>
          </button>

          <button
            onClick={() => setExpanded((v) => !v)}
            className="px-2.5 py-1.5 bg-[#060913] border border-slate-800 hover:border-slate-700 text-slate-300 rounded-md inline-flex items-center gap-1"
          >
            <span>{expanded ? 'Hide Queue' : 'Queue Details'}</span>
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 pt-1">
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Queued</div>
          <div className="font-mono text-sm font-semibold text-white tabular-nums">{stats.waiting + stats.paused}</div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Processing</div>
          <div className="font-mono text-sm font-semibold text-blue-400 tabular-nums">{stats.processing}</div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Retrying</div>
          <div className="font-mono text-sm font-semibold text-amber-400 tabular-nums">{stats.retrying}</div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Completed / Avg Conf</div>
          <div className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
            {stats.completed}
            {totalActiveOrDone > 0 && (
              <span className="text-[10px] text-slate-400 font-normal ml-1">
                ({stats.completionRate ?? pctDone}%)
              </span>
            )}
            {typeof stats.avgConfidenceScore === 'number' && stats.avgConfidenceScore > 0 && (
              <span className="text-[10px] text-blue-300 font-normal ml-1.5">
                · {stats.avgConfidenceScore}%
              </span>
            )}
          </div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Failed{(stats.partial || 0) > 0 ? ' / Partial' : ''}</div>
          <div className="font-mono text-sm font-semibold tabular-nums">
            <span className="text-rose-400">{stats.failed}</span>
            {(stats.partial || 0) > 0 && (
              <span className="text-amber-300 text-xs font-normal ml-1">/ {stats.partial}</span>
            )}
          </div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Speed / Avg</div>
          <div className="font-mono text-xs font-medium text-slate-200 tabular-nums">
            {stats.leadsPerMinute}/min · {formatDurationMs(stats.avgDurationMs)}
          </div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">Est. Remaining</div>
          <div className="font-mono text-xs font-medium text-slate-200 tabular-nums">
            {stats.waiting + stats.processing + stats.retrying > 0 ? formatDurationMs(stats.estimatedRemainingMs) : 'Done'}
          </div>
        </div>
        <div className="bg-[#060913] border border-slate-800/70 rounded-md px-3 py-2">
          <div className="text-[11px] text-slate-500">60s Budget / Errors</div>
          <div className="font-mono text-[11px] text-slate-300 tabular-nums">
            {stats.cooldown.tpmUsed60s}/{stats.cooldown.tpmLimit}
            {(stats.apiErrorCountToday || 0) > 0 && (
              <span className="text-amber-400 ml-1">
                · {stats.apiErrorCountToday} err ({stats.rateLimitErrorCountToday || 0} 429)
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Progress Bar when active */}
      {totalActiveOrDone > 0 && (stats.totalQueued > 0 || stats.processing > 0) && (
        <div className="space-y-1">
          <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(2, pctDone))}%` }}
            />
          </div>
        </div>
      )}

      {stats.cooldown.inCooldown && stats.cooldown.cooldownReason && (
        <div className="flex items-center gap-2 text-[11px] text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{stats.cooldown.cooldownReason}</span>
        </div>
      )}

      {actionMsg && (
        <div className="text-[11px] text-blue-300 bg-blue-950/30 border border-blue-500/30 rounded px-3 py-1.5">
          {actionMsg}
        </div>
      )}

      {/* Expanded Queue Jobs View */}
      {expanded && (
        <div className="pt-2 border-t border-slate-800/70 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              OTPM: {stats.cooldown.otpmUsed60s}/{stats.cooldown.otpmLimit} · Keys ready:{' '}
              {stats.cooldown.activeKeysAvailable}/{stats.cooldown.totalConfiguredKeys}
              {(stats.apiErrorCountToday || 0) > 0 &&
                ` · Today errors: ${stats.apiErrorCountToday} (${stats.rateLimitErrorCountToday || 0} rate-limits)`}
            </span>
            <button onClick={loadStats} className="text-blue-400 hover:text-blue-300">
              Refresh
            </button>
          </div>
          {stats.providerStatuses && stats.providerStatuses.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {stats.providerStatuses.map((ps) => (
                <div
                  key={`${ps.provider}:${ps.model}`}
                  className={`px-2 py-1 rounded border font-mono text-[10px] ${
                    ps.inCooldown
                      ? 'bg-amber-950/40 border-amber-500/40 text-amber-300'
                      : 'bg-[#060913] border-slate-800 text-slate-300'
                  }`}
                >
                  {ps.provider}/{ps.model}: {ps.tpmUsed60s}/{ps.tpmLimit} TPM
                  {ps.inCooldown && ps.cooldownUntil
                    ? ` (cooldown until ${formatTimeOnly12h(ps.cooldownUntil)})`
                    : ''}
                </div>
              ))}
            </div>
          )}
          {stats.recentJobs.length === 0 ? (
            <div className="py-4 text-center text-slate-500">No research jobs queued yet.</div>
          ) : (
            <div className="max-h-60 overflow-y-auto border border-slate-800/70 rounded bg-[#060913]">
              <table className="w-full text-left text-[11px]">
                <thead className="border-b border-slate-800/80 text-slate-400 sticky top-0 bg-[#060913]">
                  <tr>
                    <th className="py-2 px-3 font-medium">Lead</th>
                    <th className="py-2 px-2 font-medium">Status & Stage</th>
                    <th className="py-2 px-2 font-medium">Provider / Model</th>
                    <th className="py-2 px-2 font-medium">Attempts</th>
                    <th className="py-2 px-2 font-medium">Duration</th>
                    <th className="py-2 px-3 font-medium">Error / Next Retry</th>
                    <th className="py-2 px-3 font-medium text-right">Boost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {stats.recentJobs.map((j) => (
                    <tr key={j.id}>
                      <td className="py-2 px-3">
                        <div className="text-slate-200 truncate max-w-[180px]">
                          {j.company_name || j.lead_email || j.lead_id}
                        </div>
                        {j.website && (
                          <div className="text-slate-500 font-mono truncate max-w-[180px]">{j.website}</div>
                        )}
                      </td>
                      <td className="py-2 px-2 capitalize font-medium">
                        <span
                          className={
                            j.status === 'completed'
                              ? 'text-emerald-400'
                              : j.status === 'failed'
                              ? 'text-rose-400'
                              : j.status === 'processing'
                              ? 'text-blue-400'
                              : j.status === 'retrying' || j.status === 'paused'
                              ? 'text-amber-400'
                              : 'text-slate-300'
                          }
                        >
                          {j.status}
                        </span>
                        {(j.stage || j.progress_pct !== undefined) && (
                          <div className="text-[10px] font-mono text-slate-500">
                            {(j.stage || '').replace(/_/g, ' ')}
                            {typeof j.progress_pct === 'number' ? ` · ${j.progress_pct}%` : ''}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2 font-mono text-slate-400">
                        <div className="truncate max-w-[150px]">
                          {j.provider_used || j.provider_attempted || '—'}
                          {(j.model_used || j.model_attempted) ? ` · ${j.model_used || j.model_attempted}` : ''}
                        </div>
                        {j.last_attempt_at && (
                          <div className="text-[10px] text-slate-500">
                            {formatTimeOnly12h(j.last_attempt_at)}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2 font-mono text-slate-400">
                        {j.attempts}/{j.max_attempts}
                      </td>
                      <td className="py-2 px-2 font-mono text-slate-400">
                        {j.duration_ms ? formatDurationMs(j.duration_ms) : '—'}
                      </td>
                      <td className="py-2 px-3 text-slate-400 max-w-[240px] truncate" title={j.last_error}>
                        {j.last_error
                          ? j.last_error
                          : j.next_retry_at
                          ? `Retry at ${formatTimeOnly12h(j.next_retry_at)}`
                          : '—'}
                      </td>
                      <td className="py-2 px-3 text-right">
                        {(j.status === 'waiting' || j.status === 'retrying' || j.status === 'failed') && (
                          <button
                            onClick={() =>
                              runAction(
                                `prio-${j.id}`,
                                '/api/research/prioritize',
                                { leadIds: [j.lead_id], priority: 100 },
                                'Prioritized lead to top of queue.'
                              )
                            }
                            disabled={acting !== null}
                            className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                          >
                            <ArrowUpCircle className="w-3 h-3" />
                            <span>Boost</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
