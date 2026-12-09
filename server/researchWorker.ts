import os from 'node:os';
import {
  classifyAiError,
  getProviderRateStatuses,
  getResearchAgentConfigSummary,
  getResearchRateLimitStatus,
  releaseResearchTokenReservation,
  reserveResearchTokenBudget,
  runWithResearchReservation,
} from './ai.ts';
import { db } from './db.ts';
import { CrawlError, getCrawl4AIConfig, getRecentCrawlSuccessRatePct, researchLeadWebsiteWithMeta } from './research.ts';
import type { ResearchDashboardStats, ResearchJob } from './types.ts';
import { broadcastToOrg } from './ws.ts';

const WORKER_INSTANCE_ID = `research-worker-${os.hostname()}-${process.pid}`;
const ACTIVE_POLL_MS = 2_000;
const STALE_SWEEP_MS = 30_000;
const BACKFILL_SWEEP_MS = 60_000;

let loopTimer: NodeJS.Timeout | null = null;
let wakeTimer: NodeJS.Timeout | null = null;
let wakeTargetAt = 0;
let isRunningLoop = false;
let wakeRequested = false;
let started = false;
let lastStaleSweepAt = 0;
let lastBackfillAt = 0;
let activeCyclePromise: Promise<number> | null = null;
const activeJobsById = new Map<string, Promise<void>>();
const activeJobOrgById = new Map<string, string>();
const lastRateLogByOrg = new Map<string, number>();

function scheduleWakeAfter(delayMs: number): void {
  if (!started) return;
  const clamped = Math.max(25, Math.min(ACTIVE_POLL_MS, Math.round(delayMs)));
  const targetAt = Date.now() + clamped;
  if (wakeTimer && wakeTargetAt <= targetAt + 20) {
    return;
  }
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
  wakeTargetAt = targetAt;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    wakeTargetAt = 0;
    pumpLoop().catch(() => {});
  }, clamped);
}

export async function buildResearchDashboardData(organizationId: string): Promise<ResearchDashboardStats> {
  const [snapshot, rateStatus, agentCfg, settings, errorCounts, providerStatuses, crawlCfg] = await Promise.all([
    db.getResearchQueueSnapshot(organizationId),
    getResearchRateLimitStatus(organizationId),
    getResearchAgentConfigSummary(organizationId),
    db.getSettings(organizationId),
    db.getRecentApiErrorCounts(organizationId),
    getProviderRateStatuses(organizationId),
    getCrawl4AIConfig(organizationId),
  ]);

  const totalQueued = snapshot.waiting + snapshot.processing + snapshot.retrying + snapshot.paused;
  const totalTracked = totalQueued + snapshot.completed + snapshot.failed;
  const completionPct = totalTracked > 0 ? Math.round((snapshot.completed / totalTracked) * 100) : 0;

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

  const concurrency = Math.max(1, Math.min(10, settings.research_concurrency || 1));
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
    partial: snapshot.partial,
    totalQueued,
    activeWorkers: Math.max(snapshot.processing, activeJobsById.size),
    completionPct,
    completionRate: completionPct,
    avgConfidenceScore: snapshot.avgConfidenceScore ?? 0,
    researchDepth: settings.research_depth || 'standard',
    avgDurationMs: snapshot.avgDurationMs,
    estimatedRemainingMs,
    leadsPerMinute,
    workerRunning: activeJobsById.size > 0 || started,
    isPaused: Boolean(settings.research_worker_paused),
    concurrency,
    activeProvider: agentCfg.provider,
    activeModel: agentCfg.model,
    apiErrorCountToday: errorCounts.apiErrorsToday,
    rateLimitErrorCountToday: errorCounts.rateLimitsToday,
    providerStatuses,
    cooldown: rateStatus,
    crawlHealth: {
      primaryUrl: crawlCfg.baseUrl,
      fallbackUrl: crawlCfg.fallbackUrl,
      recentSuccessRatePct: getRecentCrawlSuccessRatePct(),
    },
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

async function processSingleResearchJob(job: ResearchJob, reservationId?: string): Promise<void> {
  const startedAtMs = Date.now();
  let lastAttemptedProvider = job.provider_attempted || '';
  let lastAttemptedModel = job.model_attempted || '';
  let lastKeyIdUsed = job.key_id_used || '';
  let lastKeyNameUsed = job.key_name_used || '';
  let lastCrawlEndpointUsed = job.crawl_endpoint_used || '';
  let lastCrawlStatus = job.crawl_status || '';
  let lastCrawlError = job.crawl_error || '';
  const settings = await db.getSettings(job.organization_id);
  const researchDepth = settings.research_depth || 'standard';

  console.log(
    `[ResearchWorker] Research started job=${job.id} lead=${job.lead_id} attempt=${job.attempts + 1}/${job.max_attempts} priority=${job.priority} depth=${researchDepth}`
  );

  const leaseHeartbeat = setInterval(() => {
    db.renewResearchJobLease(job.id, WORKER_INSTANCE_ID, 120_000).catch(() => {});
  }, 30_000);

  broadcastToOrg(job.organization_id, 'lead:updated', {
    leadId: job.lead_id,
    research_status: 'researching',
  });
  broadcastToOrg(job.organization_id, 'research:job_updated', {
    id: job.id,
    lead_id: job.lead_id,
    status: 'processing',
    stage: 'crawling',
    progress_pct: 10,
    attempts: job.attempts,
    priority: job.priority,
  });

  let cachedCrawl: { sourceUrls: string[]; rawCombinedMarkdown: string } | null = null;
  if (job.cached_crawl_json) {
    try {
      const parsed = JSON.parse(job.cached_crawl_json) as {
        sourceUrls?: string[];
        rawCombinedMarkdown?: string;
      };
      if (Array.isArray(parsed?.sourceUrls) && parsed.sourceUrls.length > 0 && parsed.rawCombinedMarkdown) {
        cachedCrawl = {
          sourceUrls: parsed.sourceUrls,
          rawCombinedMarkdown: parsed.rawCombinedMarkdown,
        };
      }
    } catch {
      cachedCrawl = null;
    }
  }

  try {
    const isFinalAttempt = job.attempts + 1 >= job.max_attempts;
    const {
      research,
      providerUsed,
      modelUsed,
      keyIdUsed,
      keyNameUsed,
      crawlEndpointUsed,
      crawlStatus,
      crawlError,
    } = await researchLeadWebsiteWithMeta(
      job.organization_id,
      job.lead_id,
      {
        managedByQueue: true,
        cachedCrawl,
        contextBudgetOverride: job.context_budget_override ?? undefined,
        researchDepth,
        allowPartialFallback: isFinalAttempt,
        onCrawlSuccess: async (crawl) => {
          if (crawl.crawlEndpointUsed) lastCrawlEndpointUsed = crawl.crawlEndpointUsed;
          if (crawl.crawlStatus) lastCrawlStatus = crawl.crawlStatus;
          if (crawl.crawlError !== undefined) lastCrawlError = crawl.crawlError;
          await db
            .updateResearchJobProgress(job.id, {
              leadId: job.lead_id,
              cachedCrawlJson: JSON.stringify({
                sourceUrls: crawl.sourceUrls,
                rawCombinedMarkdown: crawl.rawCombinedMarkdown,
              }),
              crawlEndpointUsed: crawl.crawlEndpointUsed,
              crawlStatus: crawl.crawlStatus,
              crawlError: crawl.crawlError,
            })
            .catch(() => {});
        },
        onProviderAttempt: async (provider, model, keyId, keyName) => {
          lastAttemptedProvider = provider;
          lastAttemptedModel = model;
          if (keyId) lastKeyIdUsed = keyId;
          if (keyName) lastKeyNameUsed = keyName;
          console.log(
            `[ResearchWorker] AI provider selected job=${job.id} lead=${job.lead_id} provider=${provider} model=${model} key=${keyName || keyId || 'n/a'}`
          );
          await db
            .updateResearchJobProgress(job.id, {
              leadId: job.lead_id,
              providerAttempted: provider,
              modelAttempted: model,
              keyIdUsed: keyId,
              keyNameUsed: keyName,
            })
            .catch(() => {});
        },
        onStage: async (stage, progressPct, meta) => {
          if (meta?.providerAttempted) lastAttemptedProvider = meta.providerAttempted;
          if (meta?.modelAttempted) lastAttemptedModel = meta.modelAttempted;
          if (meta?.keyIdUsed) lastKeyIdUsed = meta.keyIdUsed;
          if (meta?.keyNameUsed) lastKeyNameUsed = meta.keyNameUsed;
          if (meta?.crawlEndpointUsed) lastCrawlEndpointUsed = meta.crawlEndpointUsed;
          if (meta?.crawlStatus) lastCrawlStatus = meta.crawlStatus;
          if (meta?.crawlError !== undefined) lastCrawlError = meta.crawlError;
          await db
            .updateResearchJobProgress(job.id, {
              leadId: job.lead_id,
              stage,
              progressPct,
              providerAttempted: meta?.providerAttempted,
              modelAttempted: meta?.modelAttempted,
              keyIdUsed: meta?.keyIdUsed,
              keyNameUsed: meta?.keyNameUsed,
              crawlEndpointUsed: meta?.crawlEndpointUsed,
              crawlStatus: meta?.crawlStatus,
              crawlError: meta?.crawlError,
            })
            .catch(() => {});
          broadcastToOrg(job.organization_id, 'research:job_updated', {
            id: job.id,
            lead_id: job.lead_id,
            status: 'processing',
            stage,
            progress_pct: progressPct,
            provider_attempted: lastAttemptedProvider,
            model_attempted: lastAttemptedModel,
            key_id_used: lastKeyIdUsed,
            key_name_used: lastKeyNameUsed,
            crawl_endpoint_used: lastCrawlEndpointUsed,
            crawl_status: lastCrawlStatus,
            crawl_error: lastCrawlError,
          });
        },
      }
    );
    const durationMs = Math.max(1, Date.now() - startedAtMs);
    const isPartial = Boolean(research.is_partial);
    const finalKeyId = keyIdUsed || lastKeyIdUsed;
    const finalKeyName = keyNameUsed || lastKeyNameUsed;
    const finalCrawlEndpoint = crawlEndpointUsed || lastCrawlEndpointUsed;
    const finalCrawlStatus = crawlStatus || lastCrawlStatus;

    await db.completeResearchJob(job.id, {
      leadId: job.lead_id,
      durationMs,
      providerUsed,
      modelUsed,
      keyIdUsed: finalKeyId,
      keyNameUsed: finalKeyName,
      crawlEndpointUsed: finalCrawlEndpoint,
      crawlStatus: finalCrawlStatus,
      isPartial,
    });
    console.log(
      `[ResearchWorker] Completed job=${job.id} lead=${job.lead_id} durationMs=${durationMs} confidence=${research.confidence_score}% partial=${isPartial} provider=${providerUsed}/${modelUsed} key=${finalKeyName || finalKeyId || 'n/a'} crawl=${finalCrawlStatus}`
    );
    broadcastToOrg(job.organization_id, 'lead:updated', {
      leadId: job.lead_id,
      research_status: 'completed',
      research_error: '',
      research_provider_attempted: providerUsed,
      research_model_attempted: modelUsed,
      research_key_name: finalKeyName,
      research_crawl_endpoint: finalCrawlEndpoint,
      research_crawl_status: finalCrawlStatus,
    });
    broadcastToOrg(job.organization_id, 'research:job_updated', {
      id: job.id,
      lead_id: job.lead_id,
      status: 'completed',
      stage: isPartial ? 'completed_partial' : 'completed',
      progress_pct: 100,
      duration_ms: durationMs,
      provider_used: providerUsed,
      model_used: modelUsed,
      provider_attempted: providerUsed,
      model_attempted: modelUsed,
      key_id_used: finalKeyId,
      key_name_used: finalKeyName,
      crawl_endpoint_used: finalCrawlEndpoint,
      crawl_status: finalCrawlStatus,
      crawl_error: '',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const classified = classifyAiError(err);
    const isCrawlTransient = err instanceof CrawlError ? err.isTransient : false;
    const isPermanentConfigOrUrlErr =
      (err instanceof CrawlError && !err.isTransient) ||
      /no website URL|Lead not found|Invalid URL|Disallowed private|could not be decrypted|ENCRYPTION_KEY/i.test(msg);
    const isRetryable =
      !isPermanentConfigOrUrlErr &&
      (isCrawlTransient ||
        classified.isTransient ||
        classified.status === 'rate_limited' ||
        classified.isJsonValidation ||
        /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|network/i.test(msg));

    if (isRetryable) {
      const explicitRetryMs = classified.retryAfterMs || 0;
      const isTestMode = process.env.GLIDE_TEST_MODE === '1';
      const baseBackoffMs = isTestMode
        ? Math.max(150, explicitRetryMs || 250)
        : Math.max(explicitRetryMs, Math.min(8 * 60_000, 12_000 * Math.pow(2, Math.min(4, job.attempts))));
      const jitterMs = isTestMode ? Math.floor(Math.random() * 150) : Math.floor(Math.random() * 4000);
      const totalRetryDelayMs = baseBackoffMs + jitterMs;
      const nextRetryAt = new Date(Date.now() + totalRetryDelayMs).toISOString();

      // Shrink context budget progressively on 413 / TPM / request too large errors
      const isPayloadTooLarge =
        classified.httpStatus === 413 ||
        /\b413\b|request too large|tokens per minute|\bTPM\b/i.test(msg);
      let nextContextBudget = job.context_budget_override ?? null;
      if (isPayloadTooLarge) {
        const curBudget = job.context_budget_override || 2800;
        nextContextBudget = curBudget > 1900 ? 1800 : curBudget > 1300 ? 1200 : 850;
      }

      const { finalStatus, attempts } = await db.rescheduleResearchJob(job.id, {
        nextRetryAt,
        error: msg,
        incrementAttempt: true,
        stage: 'retry_scheduled',
        progressPct: job.progress_pct || 25,
        providerAttempted: lastAttemptedProvider,
        modelAttempted: lastAttemptedModel,
        keyIdUsed: lastKeyIdUsed,
        keyNameUsed: lastKeyNameUsed,
        crawlEndpointUsed: lastCrawlEndpointUsed,
        crawlStatus: lastCrawlStatus,
        crawlError: lastCrawlError,
        contextBudgetOverride: nextContextBudget,
      });

      if (finalStatus === 'failed') {
        console.warn(
          `[ResearchWorker] Failed permanently job=${job.id} lead=${job.lead_id} attempts=${attempts}/${job.max_attempts} reason=${msg}`
        );
        await db.updateLead(job.organization_id, job.lead_id, {
          research_status: 'failed',
          research_error: msg.slice(0, 500),
        });
        broadcastToOrg(job.organization_id, 'lead:updated', {
          leadId: job.lead_id,
          research_status: 'failed',
          research_error: msg.slice(0, 240),
        });
      } else {
        console.warn(
          `[ResearchWorker] Retry scheduled job=${job.id} lead=${job.lead_id} attempt=${attempts}/${job.max_attempts} waitMs=${totalRetryDelayMs} reason=${msg}`
        );
        await db.updateLead(job.organization_id, job.lead_id, {
          research_status: 'pending',
          research_error: msg.slice(0, 500),
        });
        broadcastToOrg(job.organization_id, 'lead:updated', {
          leadId: job.lead_id,
          research_status: 'pending',
          research_error: msg.slice(0, 240),
        });
        scheduleWakeAfter(totalRetryDelayMs + 50);
      }

      broadcastToOrg(job.organization_id, 'research:job_updated', {
        id: job.id,
        lead_id: job.lead_id,
        status: finalStatus,
        stage: finalStatus === 'failed' ? 'failed' : 'retry_scheduled',
        attempts,
        next_retry_at: finalStatus === 'retrying' ? nextRetryAt : null,
        last_error: msg,
        provider_attempted: lastAttemptedProvider,
        model_attempted: lastAttemptedModel,
        key_id_used: lastKeyIdUsed,
        key_name_used: lastKeyNameUsed,
        crawl_endpoint_used: lastCrawlEndpointUsed,
        crawl_status: lastCrawlStatus,
        crawl_error: lastCrawlError,
      });
    } else {
      console.warn(`[ResearchWorker] Permanent failure job=${job.id} lead=${job.lead_id} reason=${msg}`);
      await db.failResearchJob(job.id, msg, {
        leadId: job.lead_id,
        providerAttempted: lastAttemptedProvider,
        modelAttempted: lastAttemptedModel,
        keyIdUsed: lastKeyIdUsed,
        keyNameUsed: lastKeyNameUsed,
        crawlEndpointUsed: lastCrawlEndpointUsed,
        crawlStatus: lastCrawlStatus,
        crawlError: lastCrawlError,
      });
      await db.updateLead(job.organization_id, job.lead_id, {
        research_status: 'failed',
        research_error: msg.slice(0, 500),
      });
      broadcastToOrg(job.organization_id, 'lead:updated', {
        leadId: job.lead_id,
        research_status: 'failed',
        research_error: msg.slice(0, 240),
      });
      broadcastToOrg(job.organization_id, 'research:job_updated', {
        id: job.id,
        lead_id: job.lead_id,
        status: 'failed',
        stage: 'failed',
        last_error: msg,
        provider_attempted: lastAttemptedProvider,
        model_attempted: lastAttemptedModel,
        key_id_used: lastKeyIdUsed,
        key_name_used: lastKeyNameUsed,
        crawl_endpoint_used: lastCrawlEndpointUsed,
        crawl_status: lastCrawlStatus,
        crawl_error: lastCrawlError,
      });
    }
  } finally {
    releaseResearchTokenReservation(reservationId);
    clearInterval(leaseHeartbeat);
    await emitResearchStats(job.organization_id);
  }
}

async function executeResearchWorkerCycle(options?: {
  organizationId?: string;
  skipBackfill?: boolean;
  waitForCompletion?: boolean;
}): Promise<number> {
  const now = Date.now();
  if (now - lastStaleSweepAt >= STALE_SWEEP_MS) {
    lastStaleSweepAt = now;
    const recovered = await db.recoverStaleResearchJobs(false).catch(() => 0);
    if (recovered > 0) {
      console.log(`[ResearchWorker] Recovered ${recovered} stale/expired research job(s)`);
    }
  }

  const orgIds = options?.organizationId
    ? [options.organizationId]
    : await db.listOrganizationIds();

  if (!options?.skipBackfill && now - lastBackfillAt >= BACKFILL_SWEEP_MS) {
    lastBackfillAt = now;
    let morePending = false;
    for (const orgId of orgIds) {
      const bfRes = await db.runResearchBackfill(orgId, 200).catch(() => ({ enqueued: 0, eligibleFound: 0 }));
      if (bfRes.enqueued > 0) {
        console.log(
          `[ResearchWorker] Backfill detected org=${orgId} eligible=${bfRes.eligibleFound} enqueued=${bfRes.enqueued}`
        );
      }
      if (bfRes.enqueued >= 200) morePending = true;
    }
    if (morePending) {
      lastBackfillAt = 0;
    }
  }

  let dispatched = 0;
  let soonestWakeMs: number | null = null;

  for (const orgId of orgIds) {
    const settings = await db.getSettings(orgId);
    if (settings.research_worker_paused) continue;

    const concurrency = Math.max(1, Math.min(10, settings.research_concurrency || 1));
    const snapshot = await db.getResearchQueueSnapshot(orgId);
    if (snapshot.waiting + snapshot.retrying === 0) continue;

    let activeLocalForOrg = 0;
    for (const jobOrg of activeJobOrgById.values()) {
      if (jobOrg === orgId) activeLocalForOrg++;
    }
    const currentOrgProcessing = Math.max(snapshot.processing, activeLocalForOrg);
    const freeSlots = Math.max(0, concurrency - currentOrgProcessing);
    if (freeSlots === 0) continue;

    const researchDepth = settings.research_depth || 'standard';
    const depthFactor = researchDepth === 'deep' ? 1.3 : researchDepth === 'fast' ? 0.75 : 1;
    const estimatedInputTokens = Math.max(
      700,
      Math.round((settings.research_input_token_budget || 2800) * depthFactor)
    );

    for (let slot = 0; slot < freeSlots; slot++) {
      const budget = await reserveResearchTokenBudget(orgId, estimatedInputTokens);
      if (!budget.allowed) {
        const nowLog = Date.now();
        if (nowLog - (lastRateLogByOrg.get(orgId) || 0) >= 10_000) {
          lastRateLogByOrg.set(orgId, nowLog);
          console.log(
            `[ResearchWorker] Rate-budget pacing org=${orgId} waitMs=${budget.waitMs} reason=${budget.reason}`
          );
        }
        if (budget.waitMs > 0) {
          soonestWakeMs = soonestWakeMs === null ? budget.waitMs : Math.min(soonestWakeMs, budget.waitMs);
        }
        if (budget.inCooldown) {
          await emitResearchStats(orgId);
        }
        break;
      }

      const job = await db.claimNextResearchJob(WORKER_INSTANCE_ID, 120_000, orgId);
      if (!job) {
        releaseResearchTokenReservation(budget.reservationId);
        // Check if retrying jobs exist with a soon next_retry_at so we wake promptly
        const nextRetryJob = snapshot.recentJobs.find(
          (rj) => rj.status === 'retrying' && rj.next_retry_at
        );
        if (nextRetryJob?.next_retry_at) {
          const retryMs = new Date(nextRetryJob.next_retry_at).getTime() - Date.now();
          if (retryMs > 0) {
            soonestWakeMs = soonestWakeMs === null ? retryMs : Math.min(soonestWakeMs, retryMs);
          }
        }
        break;
      }

      console.log(
        `[ResearchWorker] Job picked up job=${job.id} lead=${job.lead_id} slot=${slot + 1}/${concurrency} priority=${job.priority} worker=${WORKER_INSTANCE_ID}`
      );

      dispatched++;
      activeJobOrgById.set(job.id, orgId);
      const promise = runWithResearchReservation(budget.reservationId, () =>
        processSingleResearchJob(job, budget.reservationId)
      ).finally(() => {
        activeJobsById.delete(job.id);
        activeJobOrgById.delete(job.id);
        // Immediately schedule next pass so queued leads keep draining continuously
        if (started) scheduleWakeAfter(25);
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

  if (soonestWakeMs !== null && started) {
    scheduleWakeAfter(soonestWakeMs + 40);
  }

  return dispatched;
}

export async function runResearchWorkerCycle(options?: {
  organizationId?: string;
  skipBackfill?: boolean;
  waitForCompletion?: boolean;
}): Promise<number> {
  if (activeCyclePromise) {
    const prev = await activeCyclePromise.catch(() => 0);
    if (options?.waitForCompletion && activeJobsById.size > 0) {
      await Promise.allSettled(Array.from(activeJobsById.values()));
    }
    if (!options?.waitForCompletion) {
      return prev;
    }
  }

  const runPromise = executeResearchWorkerCycle(options);
  activeCyclePromise = runPromise;
  try {
    return await runPromise;
  } finally {
    if (activeCyclePromise === runPromise) {
      activeCyclePromise = null;
    }
  }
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
      scheduleWakeAfter(40);
    }
  }
}

export async function startResearchWorker(): Promise<void> {
  const recovered = await db.recoverStaleResearchJobs(true).catch(() => 0);
  if (recovered > 0) {
    console.log(`[ResearchWorker] Startup recovery restored ${recovered} interrupted research job(s)`);
  }

  // Initial safe backfill across organizations on server startup
  const orgIds = await db.listOrganizationIds();
  let totalEnqueued = 0;
  for (const orgId of orgIds) {
    const bf = await db.runResearchBackfill(orgId, 500).catch(() => ({ enqueued: 0, eligibleFound: 0 }));
    totalEnqueued += bf.enqueued;
  }
  lastBackfillAt = Date.now();
  lastStaleSweepAt = Date.now();

  if (started) {
    triggerResearchWorker();
    return;
  }
  started = true;
  console.log(
    `[ResearchWorker] Started worker=${WORKER_INSTANCE_ID} pollMs=${ACTIVE_POLL_MS} orgs=${orgIds.length} backfilled=${totalEnqueued}`
  );

  scheduleWakeAfter(150);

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
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
    wakeTargetAt = 0;
  }
  console.log(`[ResearchWorker] Stopped worker=${WORKER_INSTANCE_ID} activeTasks=${activeJobsById.size}`);
}

export function triggerResearchWorker(): void {
  if (!started) {
    setTimeout(() => {
      runResearchWorkerCycle({ skipBackfill: true }).catch(() => {});
    }, 30);
    return;
  }
  scheduleWakeAfter(30);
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
