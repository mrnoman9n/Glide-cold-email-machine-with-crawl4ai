import os from 'node:os';
import {
  checkResearchRateBudget,
  classifyAiError,
  getResearchAgentConfigSummary,
  getResearchRateLimitStatus,
} from './ai.ts';
import { db } from './db.ts';
import { researchLeadWebsiteWithMeta } from './research.ts';
import type { ResearchDashboardStats, ResearchJob } from './types.ts';
import { broadcastToOrg } from './ws.ts';

const WORKER_INSTANCE_ID = `research-worker-${os.hostname()}-${process.pid}`;
const ACTIVE_POLL_MS = 2_500;
const STALE_SWEEP_MS = 30_000;
const BACKFILL_SWEEP_MS = 60_000;

let loopTimer: NodeJS.Timeout | null = null;
let isRunningLoop = false;
let wakeRequested = false;
let started = false;
let lastStaleSweepAt = 0;
let lastBackfillAt = 0;
const activeJobsById = new Map<string, Promise<void>>();

export async function buildResearchDashboardData(organizationId: string): Promise<ResearchDashboardStats> {
  const [snapshot, rateStatus, agentCfg, settings] = await Promise.all([
    db.getResearchQueueSnapshot(organizationId),
    getResearchRateLimitStatus(organizationId),
    getResearchAgentConfigSummary(organizationId),
    db.getSettings(organizationId),
  ]);

  const totalQueued = snapshot.waiting + snapshot.processing + snapshot.retrying + snapshot.paused;
  const leadsPerMinute =
    snapshot.completedLast5Min > 0
      ? Number((snapshot.completedLast5Min / 5).toFixed(2))
      : snapshot.avgDurationMs > 0
      ? Number((60_000 / Math.max(1000, snapshot.avgDurationMs + (settings.research_request_delay_ms || 0))).toFixed(2))
      : 0;

  const perLeadMs =
    snapshot.avgDurationMs > 0
      ? snapshot.avgDurationMs + Math.max(0, settings.research_request_delay_ms || 0)
      : leadsPerMinute > 0
      ? Math.round(60_000 / leadsPerMinute)
      : 8_000;

  const concurrency = Math.max(1, Math.min(5, settings.research_concurrency || 1));
  const remainingWork = snapshot.waiting + snapshot.processing + snapshot.retrying;
  const estimatedRemainingMs =
    remainingWork > 0 ? Math.round((remainingWork * perLeadMs) / Math.max(1, concurrency)) : 0;

  return {
    waiting: snapshot.waiting,
    processing: snapshot.processing,
    completed: snapshot.completed,
    retrying: snapshot.retrying,
    failed: snapshot.failed,
    paused: snapshot.paused,
    totalQueued,
    avgDurationMs: snapshot.avgDurationMs,
    estimatedRemainingMs,
    leadsPerMinute,
    workerRunning: activeJobsById.size > 0 || started,
    isPaused: Boolean(settings.research_worker_paused),
    concurrency,
    activeProvider: agentCfg.provider,
    activeModel: agentCfg.model,
    cooldown: rateStatus,
    recentJobs: snapshot.recentJobs,
  };
}

async function emitResearchStats(organizationId: string): Promise<void> {
  try {
    const stats = await buildResearchDashboardData(organizationId);
    broadcastToOrg(organizationId, 'research:stats_updated', stats);
  } catch {
    // Non-fatal WS broadcast helper
  }
}

async function processSingleResearchJob(job: ResearchJob): Promise<void> {
  const startedAtMs = Date.now();
  const leaseHeartbeat = setInterval(() => {
    db.renewResearchJobLease(job.id, WORKER_INSTANCE_ID, 120_000).catch(() => {});
  }, 30_000);

  broadcastToOrg(job.organization_id, 'research:job_updated', {
    id: job.id,
    lead_id: job.lead_id,
    status: 'processing',
    attempts: job.attempts,
    priority: job.priority,
  });

  try {
    const { providerUsed, modelUsed } = await researchLeadWebsiteWithMeta(job.organization_id, job.lead_id, {
      managedByQueue: true,
    });
    const durationMs = Math.max(1, Date.now() - startedAtMs);
    await db.completeResearchJob(job.id, {
      durationMs,
      providerUsed,
      modelUsed,
    });
    broadcastToOrg(job.organization_id, 'research:job_updated', {
      id: job.id,
      lead_id: job.lead_id,
      status: 'completed',
      duration_ms: durationMs,
      provider_used: providerUsed,
      model_used: modelUsed,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const classified = classifyAiError(err);
    const isRetryable =
      classified.isTransient ||
      classified.status === 'rate_limited' ||
      classified.isJsonValidation ||
      /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|network/i.test(msg);

    if (isRetryable) {
      const explicitRetryMs = classified.retryAfterMs || 0;
      const isTestMode = process.env.GLIDE_TEST_MODE === '1';
      const baseBackoffMs = isTestMode
        ? Math.max(150, explicitRetryMs || 250)
        : Math.max(explicitRetryMs, Math.min(8 * 60_000, 12_000 * Math.pow(2, Math.min(4, job.attempts))));
      const jitterMs = isTestMode ? Math.floor(Math.random() * 150) : Math.floor(Math.random() * 4000);
      const nextRetryAt = new Date(Date.now() + baseBackoffMs + jitterMs).toISOString();

      const { finalStatus, attempts } = await db.rescheduleResearchJob(job.id, {
        nextRetryAt,
        error: msg,
        incrementAttempt: true,
      });

      if (finalStatus === 'failed') {
        await db.updateLead(job.organization_id, job.lead_id, {
          research_status: 'failed',
          research_error: msg.slice(0, 500),
        });
        broadcastToOrg(job.organization_id, 'lead:updated', {
          leadId: job.lead_id,
          research_status: 'failed',
          research_error: msg.slice(0, 240),
        });
      }

      broadcastToOrg(job.organization_id, 'research:job_updated', {
        id: job.id,
        lead_id: job.lead_id,
        status: finalStatus,
        attempts,
        next_retry_at: finalStatus === 'retrying' ? nextRetryAt : null,
        last_error: msg,
      });
    } else {
      await db.failResearchJob(job.id, msg);
      await db.updateLead(job.organization_id, job.lead_id, {
        research_status: 'failed',
        research_error: msg.slice(0, 500),
      });
      broadcastToOrg(job.organization_id, 'research:job_updated', {
        id: job.id,
        lead_id: job.lead_id,
        status: 'failed',
        last_error: msg,
      });
    }
  } finally {
    clearInterval(leaseHeartbeat);
    await emitResearchStats(job.organization_id);
  }
}

export async function runResearchWorkerCycle(options?: {
  organizationId?: string;
  skipBackfill?: boolean;
  waitForCompletion?: boolean;
}): Promise<number> {
  const now = Date.now();
  if (now - lastStaleSweepAt >= STALE_SWEEP_MS) {
    lastStaleSweepAt = now;
    await db.recoverStaleResearchJobs(false).catch(() => 0);
  }

  const orgIds = options?.organizationId
    ? [options.organizationId]
    : await db.listOrganizationIds();

  if (!options?.skipBackfill && now - lastBackfillAt >= BACKFILL_SWEEP_MS) {
    lastBackfillAt = now;
    let morePending = false;
    for (const orgId of orgIds) {
      const bfRes = await db.runResearchBackfill(orgId, 200).catch(() => ({ enqueued: 0, eligibleFound: 0 }));
      if (bfRes.enqueued >= 200) morePending = true;
    }
    if (morePending) {
      lastBackfillAt = 0;
    }
  }

  let dispatched = 0;

  for (const orgId of orgIds) {
    const settings = await db.getSettings(orgId);
    if (settings.research_worker_paused) continue;

    const concurrency = Math.max(1, Math.min(5, settings.research_concurrency || 1));
    const snapshot = await db.getResearchQueueSnapshot(orgId);
    if (snapshot.waiting + snapshot.retrying === 0) continue;

    const currentOrgProcessing = snapshot.processing;
    const freeSlots = Math.max(0, concurrency - currentOrgProcessing);
    if (freeSlots === 0) continue;

    for (let slot = 0; slot < freeSlots; slot++) {
      const budget = await checkResearchRateBudget(orgId, settings.research_input_token_budget || 2800);
      if (!budget.allowed) {
        if (budget.inCooldown) {
          await emitResearchStats(orgId);
        }
        break;
      }

      const job = await db.claimNextResearchJob(WORKER_INSTANCE_ID, 120_000, orgId);
      if (!job) break;

      dispatched++;
      const promise = processSingleResearchJob(job).finally(() => {
        activeJobsById.delete(job.id);
        // Immediately schedule next pass so queued leads keep draining continuously
        if (started) triggerResearchWorker();
      });
      activeJobsById.set(job.id, promise);

      if (options?.waitForCompletion) {
        await promise;
      }
    }
  }

  if (options?.waitForCompletion && activeJobsById.size > 0) {
    await Promise.allSettled(Array.from(activeJobsById.values()));
  }

  return dispatched;
}

async function pumpLoop(): Promise<void> {
  if (!started) return;
  if (isRunningLoop) {
    wakeRequested = true;
    return;
  }
  isRunningLoop = true;
  try {
    await runResearchWorkerCycle();
  } catch (err) {
    console.warn('[ResearchWorker] cycle warning:', err instanceof Error ? err.message : String(err));
  } finally {
    isRunningLoop = false;
    if (wakeRequested && started) {
      wakeRequested = false;
      setTimeout(() => {
        pumpLoop().catch(() => {});
      }, 150);
    }
  }
}

export async function startResearchWorker(): Promise<void> {
  await db.recoverStaleResearchJobs(true).catch(() => 0);

  // Initial safe backfill across organizations on server startup
  const orgIds = await db.listOrganizationIds();
  for (const orgId of orgIds) {
    await db.runResearchBackfill(orgId, 500).catch(() => ({ enqueued: 0, eligibleFound: 0 }));
  }
  lastBackfillAt = Date.now();
  lastStaleSweepAt = Date.now();

  if (started) return;
  started = true;

  setTimeout(() => {
    pumpLoop().catch(() => {});
  }, 750);

  loopTimer = setInterval(() => {
    pumpLoop().catch(() => {});
  }, ACTIVE_POLL_MS);
}

export function stopResearchWorker(): void {
  started = false;
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
}

export function triggerResearchWorker(): void {
  if (!started) {
    setTimeout(() => {
      runResearchWorkerCycle({ skipBackfill: true }).catch(() => {});
    }, 50);
    return;
  }
  setTimeout(() => {
    pumpLoop().catch(() => {});
  }, 50);
}

export function getResearchWorkerRuntimeStatus(): {
  started: boolean;
  activeTasks: number;
  workerId: string;
} {
  return {
    started,
    activeTasks: activeJobsById.size,
    workerId: WORKER_INSTANCE_ID,
  };
}
