import { evaluateResearchSufficiency, generateAndScoreVariations } from './ai.ts';
import { newId } from './crypto.ts';
import { db } from './db.ts';
import { sendDiscordNotification } from './discord.ts';
import { pollMailboxImap, sendMailViaSmtp } from './mailer.ts';
import { researchLeadWebsite } from './research.ts';
import {
  getResearchWorkerRuntimeStatus,
  runResearchWorkerCycle,
  startResearchWorker,
  triggerResearchWorker,
} from './researchWorker.ts';
import { computeNextValidSendUtc, isWithinLocalSendingWindow } from './timezone.ts';
import type {
  Campaign,
  EmailSequenceStep,
  Lead,
  LeadListCampaignEnrollResult,
  Mailbox,
  SentEmailSnapshot,
} from './types.ts';
import { broadcastToOrg } from './ws.ts';

let workerRunning = false;
let imapPollCounter = 0;
let intervalHandle: NodeJS.Timeout | null = null;

function nextUtcDayStart(dayYmd: string): Date {
  const [y, m, d] = dayYmd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1, 0, 5, 0));
}

export async function computeCapacityAwareSendSlot(params: {
  organizationId: string;
  campaign: Campaign;
  lead: Lead;
  delayDays: number;
  now: Date;
  preferredMailboxId: string | null;
  excludeEmailId?: string;
  jitterMinutes?: number;
  preloadedSlotUsage?: Array<{
    id: string;
    campaign_id: string;
    mailbox_id: string | null;
    status: string;
    approval_status: string;
    scheduled_for_utc: string;
    sent_at: string | null;
  }>;
  preloadedMailboxes?: Mailbox[];
}): Promise<{
  scheduledForUtc: string;
  mailboxId: string | null;
  queuedForFutureDay: boolean;
  capacityReason: string;
}> {
  const { organizationId, campaign, lead, delayDays, now, preferredMailboxId, excludeEmailId } = params;
  const todayUtc = now.toISOString().slice(0, 10);
  const recipientTz = lead.timezone || campaign.timezone || 'America/New_York';
  const baseTime =
    delayDays <= 0 ? now : new Date(now.getTime() + delayDays * 24 * 60 * 60 * 1000);

  const [allOrgScheduled, mailboxes] = await Promise.all([
    params.preloadedSlotUsage ? Promise.resolve(params.preloadedSlotUsage) : db.listScheduledSlotUsage(organizationId),
    params.preloadedMailboxes ? Promise.resolve(params.preloadedMailboxes) : db.listMailboxes(organizationId),
  ]);

  const eligiblePool = mailboxes.filter((m) => {
    if (!m.is_enabled) return false;
    if (m.health_status === 'disabled' || m.health_status === 'error') return false;
    if (campaign.mailbox_ids.length > 0 && !campaign.mailbox_ids.includes(m.id)) return false;
    return true;
  });

  let cursor = baseTime;
  let sawTodayFullReason = '';

  for (let dayAttempt = 0; dayAttempt < 60; dayAttempt++) {
    const slotUtc = computeNextValidSendUtc(
      cursor,
      recipientTz,
      campaign.sending_days,
      campaign.start_time,
      campaign.end_time,
      dayAttempt === 0 ? (params.jitterMinutes ?? 0) : 3
    );
    const slotDayUtc = slotUtc.slice(0, 10);

    const campUsedOnDay = allOrgScheduled.filter((s) => {
      if (excludeEmailId && s.id === excludeEmailId) return false;
      if (s.campaign_id !== campaign.id) return false;
      if (s.status === 'sent' && s.sent_at && s.sent_at.slice(0, 10) === slotDayUtc) return true;
      if (s.status === 'pending' && s.approval_status !== 'rejected' && s.scheduled_for_utc.slice(0, 10) === slotDayUtc) {
        return true;
      }
      return false;
    }).length;

    if (campUsedOnDay >= campaign.daily_limit) {
      if (!sawTodayFullReason) {
        sawTodayFullReason = `Campaign daily limit (${campaign.daily_limit}) reached on ${slotDayUtc}`;
      }
      cursor = nextUtcDayStart(slotDayUtc);
      continue;
    }

    if (eligiblePool.length > 0) {
      const mailboxRemaining = eligiblePool
        .map((m) => {
          const sentCountOnDay = slotDayUtc === todayUtc && m.last_reset_date === todayUtc ? m.sent_today : 0;
          const pendingForMailboxOnDay = allOrgScheduled.filter(
            (s) =>
              (!excludeEmailId || s.id !== excludeEmailId) &&
              s.mailbox_id === m.id &&
              s.status === 'pending' &&
              s.approval_status !== 'rejected' &&
              s.scheduled_for_utc.slice(0, 10) === slotDayUtc
          ).length;
          const remaining = Math.max(0, m.daily_limit - sentCountOnDay - pendingForMailboxOnDay);
          return { mailbox: m, remaining, used: sentCountOnDay + pendingForMailboxOnDay };
        })
        .filter((x) => x.remaining > 0);

      if (mailboxRemaining.length === 0) {
        if (!sawTodayFullReason) {
          sawTodayFullReason = `Mailbox daily limit reached on ${slotDayUtc}`;
        }
        cursor = nextUtcDayStart(slotDayUtc);
        continue;
      }

      const preferredMatch = preferredMailboxId
        ? mailboxRemaining.find((x) => x.mailbox.id === preferredMailboxId)
        : undefined;
      const chosen = preferredMatch || [...mailboxRemaining].sort((a, b) => a.used - b.used)[0];

      return {
        scheduledForUtc: slotUtc,
        mailboxId: chosen.mailbox.id,
        queuedForFutureDay: slotDayUtc > todayUtc,
        capacityReason: sawTodayFullReason,
      };
    }

    return {
      scheduledForUtc: slotUtc,
      mailboxId: preferredMailboxId,
      queuedForFutureDay: slotDayUtc > todayUtc,
      capacityReason: sawTodayFullReason || 'No active mailbox assigned yet; queued for window',
    };
  }

  const fallbackUtc = computeNextValidSendUtc(
    new Date(baseTime.getTime() + 24 * 60 * 60 * 1000),
    recipientTz,
    campaign.sending_days,
    campaign.start_time,
    campaign.end_time,
    5
  );
  return {
    scheduledForUtc: fallbackUtc,
    mailboxId: preferredMailboxId,
    queuedForFutureDay: fallbackUtc.slice(0, 10) > todayUtc,
    capacityReason: sawTodayFullReason || 'Queued for next available window',
  };
}

export async function generateStepForCampaignLead(
  organizationId: string,
  campaignId: string,
  campaignLeadId: string,
  stepNumber: number,
  scheduleSendAfter = true,
  now: Date = new Date(),
  preloaded?: { campaign?: Campaign; campLead?: Awaited<ReturnType<typeof db.getCampaignLead>> }
): Promise<void> {
  const campaign = preloaded?.campaign || (await db.getCampaign(organizationId, campaignId));
  if (!campaign || campaign.status !== 'active') return;
  const campLead = preloaded?.campLead ?? (await db.getCampaignLead(organizationId, campaignLeadId));
  if (!campLead) return;
  if (['replied', 'bounced', 'unsubscribed', 'suppressed', 'paused', 'needs_attention', 'completed'].includes(campLead.status)) {
    return;
  }

  const [lead, existingLeadEmails] = await Promise.all([
    db.getLead(organizationId, campLead.lead_id),
    db.listScheduledEmailsForCampaignLead(organizationId, campaignLeadId),
  ]);
  if (!lead) return;

  const suppressed = await db.isSuppressed(organizationId, lead.email, campaignId);
  if (suppressed || ['bounced', 'unsubscribed', 'suppressed'].includes(lead.outreach_status)) {
    const mappedStatus =
      lead.outreach_status === 'bounced' || lead.outreach_status === 'unsubscribed'
        ? lead.outreach_status
        : 'suppressed';
    await db.updateCampaignLead(organizationId, campaignLeadId, { status: mappedStatus });
    await checkCampaignCompletion(organizationId, campaign);
    return;
  }

  // Never regenerate or overwrite an already sent, processing, or approved step email
  const existingStepEmail = existingLeadEmails.find(
    (s) =>
      s.step_number === stepNumber &&
      (s.status === 'sent' || s.status === 'pending' || s.status === 'processing')
  );
  if (
    existingStepEmail &&
    (existingStepEmail.status === 'sent' ||
      existingStepEmail.status === 'processing' ||
      existingStepEmail.approval_status === 'approved')
  ) {
    if (scheduleSendAfter) {
      if (existingStepEmail.status === 'sent') {
        await db.updateCampaignLead(organizationId, campaignLeadId, {
          current_step: stepNumber,
          status: stepNumber >= 4 ? 'completed' : 'in_sequence',
          last_sent_at: existingStepEmail.sent_at || campLead.last_sent_at,
          next_send_at: stepNumber >= 4 ? null : campLead.next_send_at,
        });
        if (stepNumber >= 4) {
          await checkCampaignCompletion(organizationId, campaign);
        }
      } else {
        await db.updateCampaignLead(organizationId, campaignLeadId, {
          current_step: stepNumber,
          status: existingStepEmail.approval_status === 'pending_review' ? 'waiting_eligibility' : 'scheduled',
          assigned_mailbox_id: existingStepEmail.mailbox_id || campLead.assigned_mailbox_id,
          next_send_at: existingStepEmail.scheduled_for_utc,
          attention_reason: '',
        });
      }
    }
    return;
  }
  if (existingStepEmail && scheduleSendAfter) {
    await db.updateCampaignLead(organizationId, campaignLeadId, {
      current_step: stepNumber,
      status: existingStepEmail.approval_status === 'pending_review' ? 'waiting_eligibility' : 'scheduled',
      assigned_mailbox_id: existingStepEmail.mailbox_id || campLead.assigned_mailbox_id,
      next_send_at: existingStepEmail.scheduled_for_utc,
      attention_reason: '',
    });
    return;
  }

  // Flag missing database first_name explicitly instead of inventing or guessing a name
  if (!(lead.first_name || '').trim()) {
    const missingNameLog = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'lead',
      entity_id: lead.id,
      action: 'missing_first_name',
      summary: `Step ${stepNumber} copy generated without personalized greeting because first_name is missing for ${lead.email}.`,
      level: 'warning',
    });
    broadcastToOrg(organizationId, 'activity:logged', missingNameLog);
  }

  // Automatic research if pending/failed; NEVER re-crawl if already completed
  if (
    lead.website &&
    ['pending', 'failed'].includes(lead.research_status)
  ) {
    try {
      await researchLeadWebsite(organizationId, lead.id);
    } catch {
      // Handled deterministically by the Research Dependency Gate below
    }
  }

  const [freshLead, research, sequences, existingVars, recentCampaignEmails] = await Promise.all([
    db.getLead(organizationId, lead.id),
    db.getLeadResearch(organizationId, lead.id),
    db.listCampaignSequences(organizationId, campaignId),
    db.listEmailVariations(organizationId, campaignLeadId),
    db.listRecentCampaignOutboundBodies(organizationId, campaignId, lead.id, 8),
  ]);
  const activeLead = freshLead || lead;
  const stepCfg: EmailSequenceStep | undefined = sequences.find((s) => s.step_number === stepNumber);
  if (!stepCfg) return;

  // Research Dependency Gate: block fake website personalization when a website lead lacks sufficient verified intelligence
  const sufficiency = evaluateResearchSufficiency(activeLead, research);
  if (!sufficiency.can_personalize_safely) {
    const reason = `insufficient_research (${sufficiency.status}): ${sufficiency.reasons.join('; ') || 'Insufficient verified website intelligence to personalize safely.'}`;
    await db.updateCampaignLead(organizationId, campaignLeadId, {
      status: 'needs_attention',
      attention_reason: reason.slice(0, 500),
    });
    const gateLog = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'campaign_lead',
      entity_id: campaignLeadId,
      action: 'insufficient_research_blocked',
      summary: `Blocked Step ${stepNumber} generation for ${activeLead.email}: ${reason.slice(0, 200)}`,
      level: 'warning',
    });
    broadcastToOrg(organizationId, 'campaign_lead:attention', {
      campaignId,
      campaignLeadId,
      leadId: activeLead.id,
      reason,
    });
    broadcastToOrg(organizationId, 'activity:logged', gateLog);
    return;
  }

  await db.updateCampaignLead(organizationId, campaignLeadId, {
    status: 'copy_generating',
    attention_reason: '',
  });

  const previousEmails: Array<{
    step_number: number;
    subject: string;
    body: string;
    chosen_strategy?: string;
    angle_name?: string;
  }> = [];
  for (let s = 1; s < stepNumber; s++) {
    const selectedPrev = existingVars.find((v) => v.step_number === s && v.is_selected);
    if (selectedPrev) {
      previousEmails.push({
        step_number: s,
        subject: selectedPrev.subject,
        body: selectedPrev.body,
        chosen_strategy: selectedPrev.chosen_strategy,
        angle_name: selectedPrev.angle_name,
      });
    }
  }

  const maxRegen = Math.max(0, Math.min(5, campaign.max_regeneration_attempts ?? 2));
  const minThreshold = Math.max(1, Math.min(100, campaign.min_quality_score ?? 75));

  let previousCritique: string | undefined;
  let savedStepVars: Awaited<ReturnType<typeof db.saveEmailVariations>> = [];
  let winner: (typeof savedStepVars)[number] | undefined;
  let attemptsUsed = 0;
  let passedQualityGate = false;

  for (let attempt = 0; attempt <= maxRegen; attempt++) {
    attemptsUsed = attempt;
    const generated = await generateAndScoreVariations(organizationId, {
      lead: activeLead,
      research,
      campaign,
      step: stepCfg,
      previousEmails,
      previousCritique,
      recentCampaignEmails,
      attemptNumber: attempt,
    });

    const savedAll = await db.saveEmailVariations(organizationId, campaignLeadId, stepNumber, generated);
    savedStepVars = savedAll.filter((v) => v.step_number === stepNumber);
    winner = savedStepVars.find((v) => v.is_selected) || savedStepVars[0];

    if (campaign.ab_testing_mode === 'ab_split_rotate' && savedStepVars.length > 0) {
      const allCampLeadIds = await db.listCampaignLeadIds(organizationId, campaignId);
      const pos = Math.max(0, allCampLeadIds.indexOf(campaignLeadId));
      const splitTarget = savedStepVars[pos % savedStepVars.length];
      if (splitTarget && splitTarget.evaluation_breakdown?.compliance_passed !== false) {
        await db.selectVariation(organizationId, splitTarget.id);
        winner = splitTarget;
      }
    }

    const complianceOk = winner?.evaluation_breakdown?.compliance_passed !== false;
    const scoreOk = Boolean(winner && winner.score >= minThreshold);

    if (winner && complianceOk && scoreOk) {
      passedQualityGate = true;
      break;
    }

    const issuesList = winner?.evaluation_breakdown?.issues || [];
    previousCritique = [
      winner
        ? `Best score was ${winner.score}/100 (minimum required: ${minThreshold}/100, compliance_passed=${complianceOk}).`
        : 'No valid variation produced.',
      winner?.evaluation_notes ? `QC Notes: ${winner.evaluation_notes}` : '',
      issuesList.length > 0 ? `Issues flagged: ${issuesList.join('; ')}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    if (attempt < maxRegen) {
      await db.updateCampaignLead(organizationId, campaignLeadId, {
        regeneration_count: attempt + 1,
      });
      await db.logActivity({
        organization_id: organizationId,
        actor_id: null,
        entity_type: 'campaign_lead',
        entity_id: campaignLeadId,
        action: 'quality_retry',
        summary: `Step ${stepNumber} variations scored ${winner?.score ?? 0}/${minThreshold} for ${lead.email}; regenerating (attempt ${attempt + 1}/${maxRegen}).`,
        level: 'warning',
      });
    }
  }

  if (!passedQualityGate || !winner) {
    const reason =
      previousCritique ||
      `All generated email variations failed minimum quality threshold (${minThreshold}/100) after ${attemptsUsed} regeneration attempts.`;
    await db.updateCampaignLead(organizationId, campaignLeadId, {
      status: 'needs_attention',
      regeneration_count: attemptsUsed,
      attention_reason: reason.slice(0, 500),
    });

    const attnLog = await db.logActivity({
      organization_id: organizationId,
      actor_id: null,
      entity_type: 'campaign_lead',
      entity_id: campaignLeadId,
      action: 'quality_gate_failed',
      summary: `${lead.email} marked needs_attention: ${reason.slice(0, 180)}`,
      level: 'warning',
    });

    broadcastToOrg(organizationId, 'campaign_lead:attention', {
      campaignId,
      campaignLeadId,
      leadId: lead.id,
      reason,
    });
    broadcastToOrg(organizationId, 'activity:logged', attnLog);

    await sendDiscordNotification(organizationId, {
      type: 'quality_attention',
      title: `Lead Needs Attention: ${lead.company_name || lead.email}`,
      message: `Step ${stepNumber} blocked by AI Quality Control after ${attemptsUsed} retries: ${reason.slice(0, 220)}`,
    }).catch(() => {});
    return;
  }

  if (scheduleSendAfter && campaign.status === 'active') {
    const isAutonomousApprove = campaign.autonomous_approval !== false;
    const rawDelayDays = stepNumber === 1 ? 0 : Math.max(0, Number(stepCfg.delay_days ?? 0));
    const anchorBase = (() => {
      if (stepNumber <= 1 || rawDelayDays <= 0 || !campLead.last_sent_at) return now;
      const lastSentMs = Date.parse(campLead.last_sent_at);
      if (!Number.isFinite(lastSentMs)) return now;
      const targetMs = lastSentMs + rawDelayDays * 24 * 60 * 60 * 1000;
      return new Date(Math.max(targetMs, now.getTime()));
    })();
    const slot = await computeCapacityAwareSendSlot({
      organizationId,
      campaign,
      lead,
      delayDays: stepNumber > 1 && !campLead.last_sent_at ? rawDelayDays : 0,
      now: anchorBase,
      preferredMailboxId: campLead.assigned_mailbox_id,
      jitterMinutes: process.env.GLIDE_TEST_MODE === '1' ? 0 : Math.floor(Math.random() * 10),
    });

    const approvalTime = isAutonomousApprove ? now.toISOString() : null;
    const created = await db.createScheduledEmail({
      organization_id: organizationId,
      campaign_id: campaignId,
      campaign_lead_id: campaignLeadId,
      lead_id: lead.id,
      mailbox_id: slot.mailboxId,
      step_number: stepNumber,
      variant_code: winner.variant_code || 'A',
      framework_name: winner.angle_name || '',
      subject: winner.subject,
      body: winner.body,
      scheduled_for_utc: slot.scheduledForUtc,
      status: 'pending',
      approval_status: isAutonomousApprove ? 'approved' : 'pending_review',
      approved_by: isAutonomousApprove ? 'ai_autonomous' : null,
      approved_at: approvalTime,
      quality_score: winner.score,
      selection_reason: winner.selection_reason || winner.evaluation_notes,
      sent_snapshot: null,
      idempotency_key: `${campaignLeadId}:step:${stepNumber}`,
      unsubscribe_token: newId(),
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });

    await db.updateCampaignLead(organizationId, campaignLeadId, {
      current_step: stepNumber,
      status: isAutonomousApprove ? 'scheduled' : 'waiting_eligibility',
      assigned_mailbox_id: slot.mailboxId || campLead.assigned_mailbox_id,
      next_send_at: slot.scheduledForUtc,
      attention_reason: '',
      regeneration_count: attemptsUsed,
    });

    if (created) {
      const actionSummary = isAutonomousApprove
        ? slot.queuedForFutureDay
          ? `AI approved Variant ${winner.variant_code} (${winner.score}/100) for ${lead.email}; queued for ${slot.scheduledForUtc.slice(0, 10)} (${slot.capacityReason || 'next eligible window'})`
          : `AI approved Variant ${winner.variant_code} (${winner.score}/100) for ${lead.email}; scheduled for ${slot.scheduledForUtc}`
        : `Generated Variant ${winner.variant_code} (${winner.score}/100) for ${lead.email}; awaiting optional manual review`;

      const schedLog = await db.logActivity({
        organization_id: organizationId,
        actor_id: null,
        entity_type: 'email',
        entity_id: created.id,
        action: isAutonomousApprove ? 'email_auto_approved' : 'email_pending_review',
        summary: actionSummary,
        level: 'info',
      });

      broadcastToOrg(organizationId, 'email:scheduled', {
        campaignId,
        leadId: lead.id,
        stepNumber,
        variant_code: winner.variant_code,
        scheduledForUtc: slot.scheduledForUtc,
        approval_status: created.approval_status,
      });
      broadcastToOrg(organizationId, 'activity:logged', schedLog);
    }
  } else {
    await db.updateCampaignLead(organizationId, campaignLeadId, {
      status: 'waiting_eligibility',
      regeneration_count: attemptsUsed,
    });
  }
}

export function selectEligibleMailbox(
  mailboxes: Mailbox[],
  campaign: Campaign,
  preferredMailboxId: string | null,
  rotationSeed: number,
  now: Date = new Date()
): { mailbox: Mailbox | null; needsResetIds: string[] } {
  const todayUtc = now.toISOString().slice(0, 10);
  const needsResetIds: string[] = [];

  const pool = mailboxes.filter((m) => {
    if (!m.is_enabled) return false;
    if (m.health_status === 'disabled' || m.health_status === 'error') return false;
    if (campaign.mailbox_ids.length > 0 && !campaign.mailbox_ids.includes(m.id)) return false;
    return true;
  });

  const normalized = pool.map((m) => {
    if (m.last_reset_date !== todayUtc) {
      needsResetIds.push(m.id);
      return { ...m, sent_today: 0, last_reset_date: todayUtc };
    }
    return m;
  });

  const available = normalized.filter((m) => m.sent_today < m.daily_limit);
  if (available.length === 0) return { mailbox: null, needsResetIds };

  if (preferredMailboxId) {
    const preferred = available.find((m) => m.id === preferredMailboxId);
    if (preferred) return { mailbox: preferred, needsResetIds };
  }

  const sorted = [...available].sort((a, b) => a.sent_today - b.sent_today);
  return { mailbox: sorted[rotationSeed % Math.min(sorted.length, 3)], needsResetIds };
}

async function resetRolledOverMailboxes(now: Date): Promise<void> {
  const todayUtc = now.toISOString().slice(0, 10);
  const orgIds = await db.listOrganizationIds();
  for (const orgId of orgIds) {
    const mailboxes = await db.listMailboxes(orgId);
    for (const mb of mailboxes) {
      if (mb.last_reset_date !== todayUtc && mb.sent_today > 0) {
        await db.updateMailbox(orgId, mb.id, {
          sent_today: 0,
          last_reset_date: todayUtc,
        });
      }
    }
  }
}

export async function processDueJobs(now: Date = new Date()): Promise<number> {
  const nowUtc = now.toISOString();
  const jobs = await db.listDueJobs(nowUtc, 40);
  let processed = 0;

  // Order jobs: research_lead first, then generate_sequence sorted by campaign priority DESC + follow-up boost
  const campaignCache = new Map<string, Campaign | null>();
  const getCachedCampaign = async (orgId: string, campaignId: string): Promise<Campaign | null> => {
    if (!campaignId) return null;
    const cacheKey = `${orgId}:${campaignId}`;
    if (campaignCache.has(cacheKey)) return campaignCache.get(cacheKey)!;
    const c = await db.getCampaign(orgId, campaignId);
    campaignCache.set(cacheKey, c);
    return c;
  };

  const jobsWithPriority = await Promise.all(
    jobs.map(async (job) => {
      if (job.job_type === 'research_lead') return { job, priority: 30 };
      if (job.job_type === 'assign_leads_to_list') return { job, priority: 25 };
      if (job.job_type === 'generate_sequence') {
        const c = await getCachedCampaign(job.organization_id, String(job.payload.campaignId || ''));
        const basePriority = c?.priority ?? 5;
        const stepNum = Number(job.payload.stepNumber || 1);
        const followUpBoost = stepNum > 1 ? 0.5 + stepNum * 0.05 : 0;
        return { job, priority: basePriority + followUpBoost };
      }
      return { job, priority: 1 };
    })
  );
  jobsWithPriority.sort((a, b) => b.priority - a.priority);

  for (const { job } of jobsWithPriority) {
    const claimed = await db.claimBackgroundJob(job.id);
    if (!claimed) continue;
    broadcastToOrg(job.organization_id, 'job:updated', { id: job.id, job_type: job.job_type, status: 'running' });

    try {
      if (job.job_type === 'research_lead') {
        const leadId = String(job.payload.leadId || '');
        if (leadId) {
          await researchLeadWebsite(job.organization_id, leadId);
        }
      } else if (job.job_type === 'assign_leads_to_list') {
        const listIds = Array.isArray(job.payload.listIds)
          ? job.payload.listIds.map(String).filter(Boolean)
          : typeof job.payload.listId === 'string' && job.payload.listId
          ? [job.payload.listId]
          : [];
        const selectAllMatching = Boolean(job.payload.selectAllMatching);
        const filter =
          job.payload.filter && typeof job.payload.filter === 'object'
            ? (job.payload.filter as Record<string, string>)
            : {};
        let targetLeadIds = Array.isArray(job.payload.leadIds)
          ? job.payload.leadIds.map(String).filter(Boolean)
          : [];
        if (selectAllMatching && targetLeadIds.length === 0) {
          targetLeadIds = await db.listMatchingLeadIds(job.organization_id, {
            search: filter.search || '',
            statusFilter: (filter.statusFilter as 'all') || 'all',
            tag: filter.tag || '',
            listId: filter.listId || '',
          });
        }

        let totalAdded = 0;
        let totalSkipped = 0;
        for (const listId of listIds) {
          const res = await db.addLeadsToList(job.organization_id, listId, targetLeadIds, (prog) => {
            broadcastToOrg(job.organization_id, 'lead_list:assignment_progress', {
              jobId: job.id,
              listId,
              processed: prog.processed,
              total: prog.total,
              added: prog.added,
              skipped: prog.skipped,
            });
          });
          totalAdded += res.added;
          totalSkipped += res.skipped;
        }
        const assignLog = await db.logActivity({
          organization_id: job.organization_id,
          actor_id: null,
          entity_type: 'lead_list',
          entity_id: listIds[0] || 'bulk',
          action: 'lead_list_assigned',
          summary: `Assigned ${totalAdded} lead membership(s) across ${listIds.length} list(s) (${totalSkipped} skipped/duplicate).`,
          level: 'info',
        });
        broadcastToOrg(job.organization_id, 'lead_list:updated', {
          jobId: job.id,
          listIds,
          added: totalAdded,
          skipped: totalSkipped,
        });
        broadcastToOrg(job.organization_id, 'activity:logged', assignLog);
      } else if (job.job_type === 'generate_sequence') {
        const campaignId = String(job.payload.campaignId || '');
        const campaignLeadId = String(job.payload.campaignLeadId || '');
        const stepNumber = Number(job.payload.stepNumber || 1);
        const scheduleSend = job.payload.scheduleSend !== false;

        const [targetCampaign, targetCampLead] = await Promise.all([
          getCachedCampaign(job.organization_id, campaignId),
          db.getCampaignLead(job.organization_id, campaignLeadId),
        ]);

        if (!targetCampaign || targetCampaign.status !== 'active') {
          if (targetCampaign?.status === 'paused' && targetCampLead?.status === 'copy_generating') {
            await db.updateCampaignLead(job.organization_id, campaignLeadId, { status: 'queued' });
          }
          await db.updateJob(job.id, {
            status: 'completed',
            locked_at: null,
            last_error: `Skipped generate_sequence: campaign is ${targetCampaign?.status || 'deleted'}`,
          });
          broadcastToOrg(job.organization_id, 'job:updated', { id: job.id, job_type: job.job_type, status: 'completed' });
          continue;
        }

        if (targetCampLead) {
          const targetLead = await db.getLead(job.organization_id, targetCampLead.lead_id);
          const createdAgeMs = Math.max(0, now.getTime() - (Date.parse(job.created_at) || now.getTime()));
          if (
            targetLead?.website?.trim() &&
            targetLead.research_status === 'researching' &&
            createdAgeMs < 180_000 &&
            process.env.GLIDE_TEST_MODE !== '1'
          ) {
            await db.deferJobRunAt(
              job.id,
              new Date(now.getTime() + 15_000).toISOString(),
              'Waiting for active website research to complete before generating copy.'
            );
            continue;
          }
        }

        await generateStepForCampaignLead(
          job.organization_id,
          campaignId,
          campaignLeadId,
          stepNumber,
          scheduleSend,
          now,
          { campaign: targetCampaign, campLead: targetCampLead }
        );
      } else if (job.job_type === 'poll_imap') {
        const mailboxId = String(job.payload.mailboxId || '');
        const mb = await db.getMailbox(job.organization_id, mailboxId);
        if (mb && mb.is_enabled) {
          await pollMailboxImap(job.organization_id, mb);
        }
      }

      await db.updateJob(job.id, { status: 'completed', locked_at: null, last_error: '' });
      broadcastToOrg(job.organization_id, 'job:updated', { id: job.id, job_type: job.job_type, status: 'completed' });
      processed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextAttempts = job.attempts + 1;
      const shouldRetry = nextAttempts < job.max_attempts;
      const backoffMs = Math.pow(2, nextAttempts) * 60_000;
      await db.updateJob(job.id, {
        status: shouldRetry ? 'pending' : 'failed',
        attempts: nextAttempts,
        run_at: shouldRetry ? new Date(now.getTime() + backoffMs).toISOString() : job.run_at,
        locked_at: null,
        last_error: msg,
      });
      broadcastToOrg(job.organization_id, 'job:updated', {
        id: job.id,
        job_type: job.job_type,
        status: shouldRetry ? 'pending' : 'failed',
        last_error: msg,
      });
    }
  }

  return processed;
}

export async function processDueEmails(now: Date = new Date()): Promise<number> {
  const due = await db.listDueScheduledEmails(now.toISOString());
  let sentCount = 0;
  const todayPrefix = now.toISOString().slice(0, 10);

  for (let i = 0; i < due.length; i++) {
    const emailRow = due[i];
    const claimed = await db.claimScheduledEmail(emailRow.id);
    if (!claimed) continue;

    try {
      // Check 1: Campaign exists and is active (preserve original scheduled_for_utc if paused!)
      const campaign = await db.getCampaign(emailRow.organization_id, emailRow.campaign_id);
      if (!campaign || campaign.status !== 'active') {
        if (!campaign || campaign.status === 'stopped') {
          await db.updateScheduledEmail(emailRow.id, {
            status: 'cancelled',
            last_error: 'Campaign stopped.',
          });
        } else {
          await db.updateScheduledEmail(emailRow.id, {
            status: 'pending',
          });
        }
        continue;
      }

      // Check 2: Lead & CampaignLead eligible and not exited or needs_attention
      const lead = await db.getLead(emailRow.organization_id, emailRow.lead_id);
      const campLead = await db.getCampaignLead(emailRow.organization_id, emailRow.campaign_lead_id);
      if (
        !lead ||
        !campLead ||
        ['replied', 'interested', 'bounced', 'unsubscribed', 'suppressed'].includes(lead.outreach_status) ||
        ['replied', 'bounced', 'unsubscribed', 'suppressed', 'paused', 'needs_attention'].includes(campLead.status)
      ) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Lead no longer eligible for sequence.' });
        continue;
      }

      // Check 3: Approval & auto-send gate
      if (emailRow.approval_status !== 'approved' || (!campaign.auto_send && emailRow.approved_by !== 'manual')) {
        const holdUntil = new Date(now.getTime() + 15 * 60_000).toISOString();
        await db.updateScheduledEmail(emailRow.id, {
          status: 'pending',
          scheduled_for_utc: holdUntil,
        });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          next_send_at: holdUntil,
        });
        continue;
      }

      // Check 4: Global/campaign suppression check
      if (await db.isSuppressed(emailRow.organization_id, lead.email, campaign.id)) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Recipient suppressed.' });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, { status: 'suppressed' });
        await db.updateLead(emailRow.organization_id, lead.id, { outreach_status: 'suppressed' });
        continue;
      }

      // Check 5: Duplicate step protection
      const allScheduled = await db.listScheduledEmails(emailRow.organization_id, campaign.id);
      const alreadySentStep = allScheduled.some(
        (s) => s.id !== emailRow.id && s.campaign_lead_id === campLead.id && s.step_number === emailRow.step_number && s.status === 'sent'
      );
      if (alreadySentStep) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Duplicate step blocked.' });
        continue;
      }

      // Check 6: Campaign daily limit enforcement
      const sentTodayInCampaign = allScheduled.filter(
        (s) => s.status === 'sent' && s.sent_at && s.sent_at.startsWith(todayPrefix)
      ).length;
      if (sentTodayInCampaign >= campaign.daily_limit) {
        const tomorrowSlot = await computeCapacityAwareSendSlot({
          organizationId: emailRow.organization_id,
          campaign,
          lead,
          delayDays: 1,
          now,
          preferredMailboxId: emailRow.mailbox_id || campLead.assigned_mailbox_id,
          excludeEmailId: emailRow.id,
        });
        await db.updateScheduledEmail(emailRow.id, {
          status: 'pending',
          mailbox_id: tomorrowSlot.mailboxId,
          scheduled_for_utc: tomorrowSlot.scheduledForUtc,
          last_error: `Rescheduled: campaign daily limit (${campaign.daily_limit}) reached today.`,
        });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          assigned_mailbox_id: tomorrowSlot.mailboxId,
          next_send_at: tomorrowSlot.scheduledForUtc,
        });
        continue;
      }

      // Check 7: Recipient IANA timezone & business sending window
      const recipientTz = lead.timezone || campaign.timezone || 'America/New_York';
      if (!isWithinLocalSendingWindow(now, recipientTz, campaign.sending_days, campaign.start_time, campaign.end_time)) {
        const nextSlot = computeNextValidSendUtc(
          now,
          recipientTz,
          campaign.sending_days,
          campaign.start_time,
          campaign.end_time,
          3
        );
        await db.updateScheduledEmail(emailRow.id, { status: 'pending', scheduled_for_utc: nextSlot });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          next_send_at: nextSlot,
        });
        continue;
      }

      // Check 8: Eligible, enabled, healthy mailbox with remaining daily quota
      const mailboxes = await db.listMailboxes(emailRow.organization_id);
      const { mailbox, needsResetIds } = selectEligibleMailbox(
        mailboxes,
        campaign,
        emailRow.mailbox_id || campLead.assigned_mailbox_id,
        i,
        now
      );

      for (const resetId of needsResetIds) {
        await db.updateMailbox(emailRow.organization_id, resetId, {
          sent_today: 0,
          last_reset_date: todayPrefix,
        });
      }

      if (!mailbox) {
        const nextCapSlot = await computeCapacityAwareSendSlot({
          organizationId: emailRow.organization_id,
          campaign,
          lead,
          delayDays: 1,
          now,
          preferredMailboxId: null,
          excludeEmailId: emailRow.id,
        });
        await db.updateScheduledEmail(emailRow.id, {
          status: 'pending',
          mailbox_id: nextCapSlot.mailboxId,
          scheduled_for_utc: nextCapSlot.scheduledForUtc,
          last_error: 'Rescheduled: all eligible mailboxes reached daily capacity today.',
        });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          assigned_mailbox_id: nextCapSlot.mailboxId,
          next_send_at: nextCapSlot.scheduledForUtc,
        });
        continue;
      }

      // Threading lookup
      const conv = await db.findOrCreateConversation(emailRow.organization_id, {
        prospect_email: lead.email,
        prospect_name: `${lead.first_name} ${lead.last_name}`.trim() || lead.company_name || lead.email,
        lead_id: lead.id,
        campaign_id: campaign.id,
        mailbox_id: mailbox.id,
        subject: emailRow.subject,
      });
      const existingMsgs = await db.listMessages(emailRow.organization_id, conv.id);
      const lastOutbound = [...existingMsgs].reverse().find((m) => m.direction === 'outbound');

      // Check 9: Deliver via SpaceMail SMTP (or dry-run sink in test harness)
      const sendRes = await sendMailViaSmtp({
        mailbox,
        toEmail: lead.email,
        subject: emailRow.subject,
        bodyText: emailRow.body,
        unsubscribeToken: emailRow.unsubscribe_token,
        scheduledEmailId: emailRow.id,
        organizationId: emailRow.organization_id,
        campaignId: campaign.id,
        leadId: lead.id,
        trackOpens: campaign.track_opens,
        trackClicks: true,
        inReplyTo: lastOutbound?.message_id,
      });

      const sentAt = now.toISOString();
      const snapshot: SentEmailSnapshot = {
        subject: emailRow.subject,
        body: emailRow.body,
        mailbox_email: mailbox.email,
        sent_at: sentAt,
        variant_code: emailRow.variant_code,
        message_id: sendRes.messageId,
      };

      await db.updateScheduledEmail(emailRow.id, {
        status: 'sent',
        mailbox_id: mailbox.id,
        message_id: sendRes.messageId,
        sent_at: sentAt,
        sent_snapshot: snapshot,
        last_error: '',
      });

      const prevSentToday = mailbox.last_reset_date === todayPrefix ? mailbox.sent_today : 0;
      await db.updateMailbox(emailRow.organization_id, mailbox.id, {
        sent_today: prevSentToday + 1,
        total_sent: mailbox.total_sent + 1,
        last_reset_date: todayPrefix,
        health_status: 'healthy',
        last_checked_at: sentAt,
        last_error: '',
      });

      await db.recordEmailEvent({
        organization_id: emailRow.organization_id,
        scheduled_email_id: emailRow.id,
        campaign_id: campaign.id,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'accepted',
        email_step: emailRow.step_number,
        idempotency_key: `accepted:${emailRow.id}`,
        occurred_at: sentAt,
        metadata: {
          smtp_accepted: true,
          delivery_confirmed: false,
          step_number: emailRow.step_number,
          variant_code: emailRow.variant_code,
          subject: emailRow.subject,
          message_id: sendRes.messageId,
        },
      });
      broadcastToOrg(emailRow.organization_id, 'email:accepted', {
        campaignId: campaign.id,
        leadId: lead.id,
        scheduledEmailId: emailRow.id,
        stepNumber: emailRow.step_number,
      });
      broadcastToOrg(emailRow.organization_id, 'analytics:updated', {
        event: 'accepted',
        campaignId: campaign.id,
        leadId: lead.id,
      });

      await db.addMessage({
        organization_id: emailRow.organization_id,
        conversation_id: conv.id,
        direction: 'outbound',
        from_email: mailbox.email,
        to_email: lead.email,
        subject: emailRow.subject,
        body_text: emailRow.body,
        body_html: '',
        message_id: sendRes.messageId,
        in_reply_to: lastOutbound?.message_id || '',
        received_at: sentAt,
      });
      await db.updateConversation(emailRow.organization_id, conv.id, {
        campaign_id: campaign.id,
        mailbox_id: mailbox.id,
        scheduled_email_id: emailRow.id,
        last_message_at: sentAt,
      });

      await db.updateLead(emailRow.organization_id, lead.id, {
        outreach_status: emailRow.step_number >= 4 ? 'completed' : 'in_sequence',
      });

      if (emailRow.step_number < 4) {
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          assigned_mailbox_id: mailbox.id,
          current_step: emailRow.step_number,
          status: 'in_sequence',
          last_sent_at: sentAt,
        });
        await db.enqueueJob(
          emailRow.organization_id,
          'generate_sequence',
          {
            campaignId: campaign.id,
            campaignLeadId: campLead.id,
            stepNumber: emailRow.step_number + 1,
            scheduleSend: true,
          },
          now.toISOString()
        );
      } else {
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, {
          assigned_mailbox_id: mailbox.id,
          current_step: 4,
          status: 'completed',
          last_sent_at: sentAt,
          next_send_at: null,
        });
        await checkCampaignCompletion(emailRow.organization_id, campaign);
      }

      const log = await db.logActivity({
        organization_id: emailRow.organization_id,
        actor_id: null,
        entity_type: 'email',
        entity_id: emailRow.id,
        action: 'email_sent',
        summary: `Sent Step ${emailRow.step_number} (Variant ${emailRow.variant_code}) to ${lead.email} via ${mailbox.email}`,
        level: 'info',
      });

      broadcastToOrg(emailRow.organization_id, 'email:sent', {
        scheduledEmailId: emailRow.id,
        campaignId: campaign.id,
        leadId: lead.id,
        mailboxId: mailbox.id,
        stepNumber: emailRow.step_number,
      });
      broadcastToOrg(emailRow.organization_id, 'mailbox:updated', { mailboxId: mailbox.id });
      broadcastToOrg(emailRow.organization_id, 'activity:logged', log);
      sentCount++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const nextRetry = emailRow.retry_count + 1;
      const shouldRetry = nextRetry < 3;
      const backoffMs = Math.pow(2, nextRetry) * 5 * 60_000;
      const nextUtc = new Date(now.getTime() + backoffMs).toISOString();

      await db.updateScheduledEmail(emailRow.id, {
        status: shouldRetry ? 'pending' : 'failed',
        retry_count: nextRetry,
        scheduled_for_utc: shouldRetry ? nextUtc : emailRow.scheduled_for_utc,
        next_retry_at: shouldRetry ? nextUtc : null,
        last_error: msg,
      });

      if (emailRow.campaign_lead_id) {
        if (shouldRetry) {
          await db.updateCampaignLead(emailRow.organization_id, emailRow.campaign_lead_id, {
            next_send_at: nextUtc,
          });
        } else {
          await db.updateCampaignLead(emailRow.organization_id, emailRow.campaign_lead_id, {
            status: 'needs_attention',
            attention_reason: `Email delivery failed after 3 attempts: ${msg}`.slice(0, 240),
            next_send_at: null,
          });
          await checkCampaignCompletion(emailRow.organization_id, emailRow.campaign_id);
        }
      }

      await db.recordEmailEvent({
        organization_id: emailRow.organization_id,
        scheduled_email_id: emailRow.id,
        campaign_id: emailRow.campaign_id,
        lead_id: emailRow.lead_id,
        mailbox_id: emailRow.mailbox_id,
        event_type: 'failed',
        metadata: { error: msg, retry_count: nextRetry },
      });

      const log = await db.logActivity({
        organization_id: emailRow.organization_id,
        actor_id: null,
        entity_type: 'email',
        entity_id: emailRow.id,
        action: 'email_failed',
        summary: `Send failed for Step ${emailRow.step_number}: ${msg}`,
        level: 'error',
      });

      broadcastToOrg(emailRow.organization_id, 'email:failed', {
        scheduledEmailId: emailRow.id,
        error: msg,
      });
      broadcastToOrg(emailRow.organization_id, 'activity:logged', log);

      await sendDiscordNotification(emailRow.organization_id, {
        type: 'sending_error',
        title: 'Email Sending Failure',
        message: `Step ${emailRow.step_number} failed (attempt ${nextRetry}/3): ${msg}`,
      }).catch(() => {});
    }
  }

  return sentCount;
}

export async function checkCampaignCompletion(organizationId: string, campaignOrId: Campaign | string): Promise<void> {
  const campaign =
    typeof campaignOrId === 'string'
      ? await db.getCampaign(organizationId, campaignOrId)
      : campaignOrId;
  if (!campaign) return;
  const leads = await db.listCampaignLeads(organizationId, campaign.id);
  if (leads.length === 0) return;
  const anyActive = leads.some((l) =>
    ['queued', 'waiting_eligibility', 'copy_generating', 'scheduled', 'in_sequence'].includes(l.status)
  );
  if (!anyActive && campaign.status === 'active') {
    await db.updateCampaign(organizationId, campaign.id, { status: 'completed' });
    broadcastToOrg(organizationId, 'campaign:updated', { campaignId: campaign.id, status: 'completed' });
    await sendDiscordNotification(organizationId, {
      type: 'campaign_completed',
      title: `Campaign Completed: ${campaign.name}`,
      message: `All ${leads.length} enrolled leads have completed or exited the 4-step outreach sequence.`,
    }).catch(() => {});
  }
}

async function pollImapAcrossOrgs(): Promise<number> {
  let totalIngested = 0;
  const orgIds = await db.listOrganizationIds();
  for (const orgId of orgIds) {
    const mailboxes = await db.listMailboxes(orgId);
    for (const mb of mailboxes) {
      if (!mb.is_enabled) continue;
      try {
        const res = await pollMailboxImap(orgId, mb);
        totalIngested += res.ingested;
      } catch {
        // Error already logged & notified inside pollMailboxImap
      }
    }
  }
  return totalIngested;
}

export async function recalculatePendingCampaignSchedules(
  organizationId: string,
  campaignId: string,
  now: Date = new Date(),
  forceAllPending = false
): Promise<number> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign || campaign.status === 'stopped' || campaign.archived_at) return 0;

  const [scheduled, campLeads, mailboxes, slotUsage] = await Promise.all([
    db.listScheduledEmails(organizationId, campaignId),
    db.listCampaignLeads(organizationId, campaignId),
    db.listMailboxes(organizationId),
    db.listScheduledSlotUsage(organizationId),
  ]);

  const leadIds = Array.from(new Set(scheduled.filter((s) => s.status === 'pending').map((s) => s.lead_id)));
  const leads = await db.listLeadsByIds(organizationId, leadIds);
  const leadMap = new Map(leads.map((l) => [l.id, l]));
  const clMap = new Map(campLeads.map((cl) => [cl.id, cl]));
  const slotById = new Map(slotUsage.map((s) => [s.id, s]));
  const eligibleMailboxIds = new Set(
    mailboxes
      .filter(
        (m) =>
          m.is_enabled &&
          m.health_status !== 'disabled' &&
          m.health_status !== 'error' &&
          (campaign.mailbox_ids.length === 0 || campaign.mailbox_ids.includes(m.id))
      )
      .map((m) => m.id)
  );

  let updatedCount = 0;
  for (const se of scheduled) {
    if (se.status !== 'pending') continue;
    const lead = leadMap.get(se.lead_id);
    const cl = clMap.get(se.campaign_lead_id);
    if (!lead || !cl) continue;

    const scheduledTime = new Date(se.scheduled_for_utc);
    const isOverdue = !Number.isFinite(scheduledTime.getTime()) || scheduledTime.getTime() < now.getTime();
    const hasInvalidMailbox = Boolean(se.mailbox_id && eligibleMailboxIds.size > 0 && !eligibleMailboxIds.has(se.mailbox_id));
    const needsWindowCheck =
      forceAllPending ||
      !isWithinLocalSendingWindow(
        scheduledTime,
        lead.timezone || campaign.timezone || 'America/New_York',
        campaign.sending_days,
        campaign.start_time,
        campaign.end_time
      );

    if (!isOverdue && !hasInvalidMailbox && !needsWindowCheck) continue;

    const anchorBase = isOverdue ? now : scheduledTime;
    const slot = await computeCapacityAwareSendSlot({
      organizationId,
      campaign,
      lead,
      delayDays: 0,
      now: anchorBase,
      preferredMailboxId: hasInvalidMailbox ? null : se.mailbox_id || cl.assigned_mailbox_id,
      excludeEmailId: se.id,
      jitterMinutes: process.env.GLIDE_TEST_MODE === '1' ? 0 : Math.floor(Math.random() * 8),
      preloadedSlotUsage: slotUsage,
      preloadedMailboxes: mailboxes,
    });

    const existingSlotEntry = slotById.get(se.id);
    if (existingSlotEntry) {
      existingSlotEntry.scheduled_for_utc = slot.scheduledForUtc;
      existingSlotEntry.mailbox_id = slot.mailboxId;
    }

    await db.updateScheduledEmail(se.id, {
      scheduled_for_utc: slot.scheduledForUtc,
      mailbox_id: slot.mailboxId,
    });
    if (cl.current_step === se.step_number && ['scheduled', 'waiting_eligibility', 'paused'].includes(cl.status)) {
      await db.updateCampaignLead(organizationId, cl.id, {
        next_send_at: slot.scheduledForUtc,
        assigned_mailbox_id: slot.mailboxId || cl.assigned_mailbox_id,
      });
    }
    updatedCount++;
  }
  return updatedCount;
}

export async function launchCampaignLeads(
  organizationId: string,
  campaignId: string,
  now: Date = new Date()
): Promise<number> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign || campaign.status !== 'active') return 0;

  await recalculatePendingCampaignSchedules(organizationId, campaignId, now, false);

  const [campLeads, scheduled, activeJobs] = await Promise.all([
    db.listCampaignLeads(organizationId, campaignId),
    db.listScheduledEmails(organizationId, campaignId),
    db.listActiveJobsForCampaign(organizationId, campaignId),
  ]);

  const leadIds = Array.from(new Set(campLeads.map((cl) => cl.lead_id).filter(Boolean)));
  const leads = await db.listLeadsSlimByIds(organizationId, leadIds);

  // Index scheduled emails by campaign_lead_id and active generate_sequence jobs in O(N)
  const scheduledByCl = new Map<string, typeof scheduled>();
  for (const se of scheduled) {
    const list = scheduledByCl.get(se.campaign_lead_id) || [];
    list.push(se);
    scheduledByCl.set(se.campaign_lead_id, list);
  }
  const activeGenKeys = new Set<string>();
  for (const j of activeJobs) {
    if (j.job_type === 'generate_sequence') {
      activeGenKeys.add(`${String(j.payload.campaignLeadId || '')}:${Number(j.payload.stepNumber || 1)}`);
    }
  }

  // Group bulk updates cleanly so 2,492+ leads require O(1) batched DB updates instead of 8,000 serial requests
  const exitUpdates = new Map<'bounced' | 'unsubscribed' | 'replied' | 'suppressed', string[]>();
  const completedIds: string[] = [];
  const restoreEmailUpdates: Array<{
    id: string;
    current_step: number;
    status: 'waiting_eligibility' | 'scheduled';
    assigned_mailbox_id: string | null;
    next_send_at: string;
  }> = [];
  const queueIdsByStep = new Map<number, string[]>();
  const jobsToEnqueue: Array<Record<string, unknown>> = [];
  const researchCandidateMap = new Map<string, { id: string; research_status: Lead['research_status'] }>();

  for (const cl of campLeads) {
    if (['replied', 'bounced', 'unsubscribed', 'suppressed', 'completed', 'needs_attention'].includes(cl.status)) {
      continue;
    }

    const lead = leads.get(cl.lead_id);
    if (!lead || ['replied', 'interested', 'bounced', 'unsubscribed', 'suppressed'].includes(lead.outreach_status)) {
      const exitStatus =
        lead?.outreach_status === 'bounced' || lead?.outreach_status === 'unsubscribed'
          ? lead.outreach_status
          : lead?.outreach_status === 'replied' || lead?.outreach_status === 'interested'
          ? 'replied'
          : 'suppressed';
      const ids = exitUpdates.get(exitStatus) || [];
      ids.push(cl.id);
      exitUpdates.set(exitStatus, ids);
      continue;
    }

    const clEmails = scheduledByCl.get(cl.id) || [];
    let targetStep = Math.max(1, Math.min(4, cl.current_step || 1));

    // Advance past any already-sent step up to step 4
    while (
      targetStep <= 4 &&
      clEmails.some((s) => s.step_number === targetStep && s.status === 'sent')
    ) {
      if (targetStep >= 4) {
        completedIds.push(cl.id);
        targetStep = 5;
        break;
      }
      targetStep++;
    }
    if (targetStep > 4) continue;

    // If a non-cancelled pending/processing email already exists for targetStep, restore status without duplicating
    const existingActiveEmail = clEmails.find(
      (s) => s.step_number === targetStep && (s.status === 'pending' || s.status === 'processing')
    );
    if (existingActiveEmail) {
      const targetClStatus =
        existingActiveEmail.approval_status === 'pending_review' ? 'waiting_eligibility' : 'scheduled';
      if (
        cl.status !== targetClStatus ||
        cl.current_step !== targetStep ||
        cl.next_send_at !== existingActiveEmail.scheduled_for_utc
      ) {
        restoreEmailUpdates.push({
          id: cl.id,
          current_step: targetStep,
          status: targetClStatus,
          assigned_mailbox_id: existingActiveEmail.mailbox_id || cl.assigned_mailbox_id,
          next_send_at: existingActiveEmail.scheduled_for_utc,
        });
      }
      continue;
    }

    if (['queued', 'paused', 'waiting_eligibility', 'scheduled', 'in_sequence', 'copy_generating'].includes(cl.status)) {
      if (lead.website?.trim() && (lead.research_status === 'pending' || lead.research_status === 'failed')) {
        researchCandidateMap.set(lead.id, { id: lead.id, research_status: lead.research_status });
      }
      if (cl.status !== 'queued' || cl.current_step !== targetStep) {
        const list = queueIdsByStep.get(targetStep) || [];
        list.push(cl.id);
        queueIdsByStep.set(targetStep, list);
      }
      const key = `${cl.id}:${targetStep}`;
      if (!activeGenKeys.has(key)) {
        activeGenKeys.add(key);
        jobsToEnqueue.push({
          campaignId,
          campaignLeadId: cl.id,
          stepNumber: targetStep,
          scheduleSend: true,
        });
      }
    }
  }

  // Flush bulk campaign_lead status updates in parallel batches
  const updateTasks: Promise<unknown>[] = [];
  for (const [status, ids] of exitUpdates.entries()) {
    updateTasks.push(db.bulkUpdateCampaignLeads(organizationId, ids, { status, next_send_at: null }));
  }
  if (completedIds.length > 0) {
    updateTasks.push(
      db.bulkUpdateCampaignLeads(organizationId, completedIds, {
        current_step: 4,
        status: 'completed',
        next_send_at: null,
      })
    );
  }
  for (const [step, ids] of queueIdsByStep.entries()) {
    updateTasks.push(
      db.bulkUpdateCampaignLeads(organizationId, ids, {
        current_step: step,
        status: 'queued',
      })
    );
  }
  // Pending-email restores usually apply to a small active subset; process in concurrency-bounded batches
  if (restoreEmailUpdates.length > 0) {
    updateTasks.push(
      (async () => {
        for (let i = 0; i < restoreEmailUpdates.length; i += 10) {
          await Promise.all(
            restoreEmailUpdates.slice(i, i + 10).map((u) =>
              db.updateCampaignLead(organizationId, u.id, {
                current_step: u.current_step,
                status: u.status,
                assigned_mailbox_id: u.assigned_mailbox_id,
                next_send_at: u.next_send_at,
              })
            )
          );
        }
      })()
    );
  }

  // Enqueue missing generate_sequence jobs in chunked batches of 500
  if (jobsToEnqueue.length > 0) {
    updateTasks.push(db.bulkEnqueueJobs(organizationId, 'generate_sequence', jobsToEnqueue, now.toISOString()));
  }

  await Promise.all(updateTasks);

  // Batch-enqueue research jobs ONLY for eligible leads whose research_status is pending/failed
  const researchList = Array.from(researchCandidateMap.values());
  if (researchList.length > 0) {
    let anyResearchQueued = false;
    for (let i = 0; i < researchList.length; i += 10) {
      const results = await Promise.all(
        researchList.slice(i, i + 10).map((r) =>
          db.enqueueResearchJob(organizationId, {
            leadId: r.id,
            priority: 50,
            force: r.research_status === 'failed',
          })
        )
      );
      if (results.some((res) => res.created || res.reason === 'reset_to_waiting')) {
        anyResearchQueued = true;
      }
    }
    if (anyResearchQueued) {
      triggerResearchWorker();
    }
  }

  await checkCampaignCompletion(organizationId, campaign);
  triggerAsyncWorkerTick();
  return jobsToEnqueue.length;
}

export async function reconcileActiveCampaignQueues(): Promise<number> {
  const orgIds = await db.listOrganizationIds();
  let recovered = 0;
  for (const orgId of orgIds) {
    const campaigns = await db.listCampaigns(orgId);
    for (const c of campaigns) {
      if (c.status === 'active' && !c.archived_at) {
        const queued = await launchCampaignLeads(orgId, c.id).catch(() => 0);
        recovered += queued;
      }
    }
  }
  return recovered;
}

export async function pauseCampaignExecution(organizationId: string, campaignId: string): Promise<Campaign | null> {
  const existing = await db.getCampaign(organizationId, campaignId);
  if (!existing) return null;
  if (existing.status === 'stopped') {
    throw new Error('Stopped campaigns cannot be paused. Duplicate this campaign to run it again.');
  }
  const [updated] = await Promise.all([
    db.updateCampaign(organizationId, campaignId, { status: 'paused' }),
    db.cancelPendingJobsForCampaign(organizationId, campaignId),
  ]);

  // Bulk reset any in-flight copy_generating leads back to queued so resume picks them up cleanly
  const campLeads = await db.listCampaignLeads(organizationId, campaignId);
  const copyGenIds = campLeads.filter((cl) => cl.status === 'copy_generating').map((cl) => cl.id);
  if (copyGenIds.length > 0) {
    await db.bulkUpdateCampaignLeads(organizationId, copyGenIds, { status: 'queued' });
  }
  return updated;
}

export async function stopCampaignExecution(organizationId: string, campaignId: string): Promise<Campaign | null> {
  const existing = await db.getCampaign(organizationId, campaignId);
  if (!existing) return null;
  const [updated] = await Promise.all([
    db.updateCampaign(organizationId, campaignId, { status: 'stopped' }),
    db.cancelPendingEmailsForCampaign(organizationId, campaignId),
    db.cancelPendingJobsForCampaign(organizationId, campaignId),
  ]);

  const campLeads = await db.listCampaignLeads(organizationId, campaignId);
  const activeCl = campLeads.filter((cl) =>
    ['queued', 'waiting_eligibility', 'copy_generating', 'scheduled', 'in_sequence'].includes(cl.status)
  );
  const withoutReasonIds = activeCl.filter((cl) => !cl.attention_reason).map((cl) => cl.id);
  const withReasonIds = activeCl.filter((cl) => Boolean(cl.attention_reason)).map((cl) => cl.id);

  await Promise.all([
    withoutReasonIds.length > 0
      ? db.bulkUpdateCampaignLeads(organizationId, withoutReasonIds, {
          status: 'paused',
          next_send_at: null,
          attention_reason: 'Halted because campaign was stopped.',
        })
      : Promise.resolve(),
    withReasonIds.length > 0
      ? db.bulkUpdateCampaignLeads(organizationId, withReasonIds, {
          status: 'paused',
          next_send_at: null,
        })
      : Promise.resolve(),
  ]);
  return updated;
}

export async function retryCampaignLeadExecution(
  organizationId: string,
  campaignId: string,
  campaignLeadId: string,
  now: Date = new Date()
): Promise<{ stepNumber: number; researchQueued: boolean }> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  const campLead = await db.getCampaignLead(organizationId, campaignLeadId);
  if (!campaign || !campLead || campLead.campaign_id !== campaignId) {
    throw new Error('Campaign or enrolled lead not found.');
  }
  if (campaign.status === 'stopped') {
    throw new Error('Cannot retry leads on a stopped campaign. Duplicate the campaign instead.');
  }
  if (['replied', 'bounced', 'unsubscribed', 'suppressed', 'completed'].includes(campLead.status)) {
    throw new Error(`Cannot retry a lead with terminal status "${campLead.status}".`);
  }

  const scheduled = await db.listScheduledEmails(organizationId, campaignId);
  const clEmails = scheduled.filter((s) => s.campaign_lead_id === campaignLeadId);
  let targetStep = Math.max(1, Math.min(4, campLead.current_step || 1));
  while (targetStep < 4 && clEmails.some((s) => s.step_number === targetStep && s.status === 'sent')) {
    targetStep++;
  }

  // If a pending email already exists for targetStep (for example, failed manual send doesn't match 'pending'), cancel failed? Failed is already 'failed'.
  // Re-trigger research if failed or pending
  const researchQueued = await enqueueLeadResearchIfNeeded(organizationId, campLead.lead_id, 60);

  await db.updateCampaignLead(organizationId, campaignLeadId, {
    status: 'queued',
    current_step: targetStep,
    attention_reason: '',
  });

  const alreadyQueued = await db.hasPendingJobForCampaignLead(
    organizationId,
    'generate_sequence',
    campaignId,
    campaignLeadId,
    targetStep
  );
  if (!alreadyQueued && campaign.status === 'active') {
    await db.enqueueJob(
      organizationId,
      'generate_sequence',
      {
        campaignId,
        campaignLeadId,
        stepNumber: targetStep,
        scheduleSend: true,
      },
      now.toISOString()
    );
  }

  triggerAsyncWorkerTick();
  return { stepNumber: targetStep, researchQueued };
}

export async function retryAllFailedInCampaign(
  organizationId: string,
  campaignId: string,
  now: Date = new Date()
): Promise<{
  retriedEmails: number;
  retriedLeads: number;
  skipped: number;
  errors: string[];
}> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign) {
    throw new Error('Campaign not found.');
  }
  if (campaign.archived_at) {
    throw new Error('Archived campaigns must be restored before retrying failed operations.');
  }
  if (campaign.status === 'stopped') {
    throw new Error('Cannot retry failed operations on a stopped campaign. Duplicate the campaign instead.');
  }

  const [scheduled, campLeads, mailboxes, slotUsage] = await Promise.all([
    db.listScheduledEmails(organizationId, campaignId),
    db.listCampaignLeads(organizationId, campaignId),
    db.listMailboxes(organizationId),
    db.listScheduledSlotUsage(organizationId),
  ]);

  const clMap = new Map(campLeads.map((cl) => [cl.id, cl]));
  const slotById = new Map(slotUsage.map((s) => [s.id, s]));
  const failedEmails = scheduled.filter((s) => s.status === 'failed');
  const attentionLeads = campLeads.filter((cl) => cl.status === 'needs_attention');

  const leadIds = Array.from(
    new Set([...failedEmails.map((e) => e.lead_id), ...attentionLeads.map((cl) => cl.lead_id)].filter(Boolean))
  );
  const leads = await db.listLeadsByIds(organizationId, leadIds);
  const leadMap = new Map(leads.map((l) => [l.id, l]));

  let retriedEmails = 0;
  let retriedLeads = 0;
  let skipped = 0;
  const errors: string[] = [];
  const handledClIds = new Set<string>();

  for (const emailRow of failedEmails) {
    const cl = clMap.get(emailRow.campaign_lead_id);
    const lead = leadMap.get(emailRow.lead_id);
    if (!cl || !lead) {
      skipped++;
      continue;
    }
    if (['replied', 'bounced', 'unsubscribed', 'suppressed'].includes(cl.status)) {
      skipped++;
      continue;
    }
    const alreadyActive = scheduled.some(
      (s) =>
        s.campaign_lead_id === cl.id &&
        s.step_number === emailRow.step_number &&
        (s.status === 'pending' || s.status === 'processing' || s.status === 'sent')
    );
    if (alreadyActive) {
      skipped++;
      continue;
    }

    try {
      const slot = await computeCapacityAwareSendSlot({
        organizationId,
        campaign,
        lead,
        delayDays: 0,
        now,
        preferredMailboxId: emailRow.mailbox_id || cl.assigned_mailbox_id,
        excludeEmailId: emailRow.id,
        jitterMinutes: process.env.GLIDE_TEST_MODE === '1' ? 0 : Math.floor(Math.random() * 5),
        preloadedSlotUsage: slotUsage,
        preloadedMailboxes: mailboxes,
      });

      const slotEntry = slotById.get(emailRow.id);
      if (slotEntry) {
        slotEntry.status = 'pending';
        slotEntry.scheduled_for_utc = slot.scheduledForUtc;
        slotEntry.mailbox_id = slot.mailboxId;
      } else {
        slotUsage.push({
          id: emailRow.id,
          campaign_id: campaignId,
          mailbox_id: slot.mailboxId,
          status: 'pending',
          approval_status: emailRow.approval_status,
          scheduled_for_utc: slot.scheduledForUtc,
          sent_at: null,
        });
      }

      await db.updateScheduledEmail(emailRow.id, {
        status: 'pending',
        retry_count: 0,
        next_retry_at: null,
        last_error: '',
        scheduled_for_utc: slot.scheduledForUtc,
        mailbox_id: slot.mailboxId,
      });
      await db.updateCampaignLead(organizationId, cl.id, {
        status: emailRow.approval_status === 'pending_review' ? 'waiting_eligibility' : 'scheduled',
        next_send_at: slot.scheduledForUtc,
        assigned_mailbox_id: slot.mailboxId || cl.assigned_mailbox_id,
        attention_reason: '',
      });
      handledClIds.add(cl.id);
      retriedEmails++;
    } catch (err) {
      errors.push(`${lead.email}: ${err instanceof Error ? err.message : 'Retry failed'}`);
    }
  }

  for (const cl of attentionLeads) {
    if (handledClIds.has(cl.id)) continue;
    const lead = leadMap.get(cl.lead_id);
    if (!lead || ['replied', 'bounced', 'unsubscribed', 'suppressed'].includes(lead.outreach_status)) {
      skipped++;
      continue;
    }
    try {
      await retryCampaignLeadExecution(organizationId, campaignId, cl.id, now);
      retriedLeads++;
    } catch (err) {
      errors.push(`${lead.email}: ${err instanceof Error ? err.message : 'Lead retry failed'}`);
    }
  }

  if (campaign.status === 'active' && (retriedEmails > 0 || retriedLeads > 0)) {
    triggerAsyncWorkerTick();
  }

  return { retriedEmails, retriedLeads, skipped, errors };
}

export async function enrollLeadsIntoCampaignWithDedup(
  organizationId: string,
  campaignId: string,
  rawLeadIds: string[]
): Promise<LeadListCampaignEnrollResult> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign) {
    throw new Error('Campaign not found.');
  }

  const cleanIds = Array.from(new Set(rawLeadIds.map(String).filter(Boolean)));
  if (cleanIds.length === 0) {
    return {
      added: 0,
      alreadyEnrolled: 0,
      duplicateProspects: 0,
      suppressed: 0,
      ineligible: 0,
      researchQueued: 0,
      totalTargeted: 0,
    };
  }

  const [existingCampaignLeads, suppressionRecords, targetLeads] = await Promise.all([
    db.listCampaignLeads(organizationId, campaignId),
    db.listSuppressionRecords(organizationId),
    db.listLeadsByIds(organizationId, cleanIds),
  ]);

  const existingLeadIds = existingCampaignLeads.map((cl) => cl.lead_id);
  const existingEnrolledLeads =
    existingLeadIds.length > 0 ? await db.listLeadsByIds(organizationId, existingLeadIds) : [];

  const alreadyEnrolledLeadIdSet = new Set<string>(existingLeadIds);
  const enrolledEmailSet = new Set<string>(
    existingEnrolledLeads.map((l) => l.email.trim().toLowerCase()).filter(Boolean)
  );
  const suppressedEmailSet = new Set<string>(
    suppressionRecords
      .filter((r) => r.scope === 'global' || (r.scope === 'campaign' && r.campaign_id === campaignId))
      .map((r) => r.email.trim().toLowerCase())
      .filter(Boolean)
  );
  const leadsById = new Map<string, Lead>(targetLeads.map((l) => [l.id, l]));

  let alreadyEnrolled = 0;
  let duplicateProspects = 0;
  let suppressed = 0;
  let ineligible = 0;
  const eligibleLeads: Lead[] = [];

  for (const leadId of cleanIds) {
    const lead = leadsById.get(leadId);
    if (!lead) {
      ineligible++;
      continue;
    }
    if (alreadyEnrolledLeadIdSet.has(lead.id)) {
      alreadyEnrolled++;
      continue;
    }
    const normEmail = lead.email.trim().toLowerCase();
    if ((normEmail && suppressedEmailSet.has(normEmail)) || lead.outreach_status === 'suppressed') {
      suppressed++;
      continue;
    }
    if (lead.outreach_status === 'bounced' || lead.outreach_status === 'unsubscribed') {
      ineligible++;
      continue;
    }
    if (normEmail && enrolledEmailSet.has(normEmail)) {
      duplicateProspects++;
      continue;
    }
    eligibleLeads.push(lead);
    alreadyEnrolledLeadIdSet.add(lead.id);
    if (normEmail) {
      enrolledEmailSet.add(normEmail);
    }
  }

  const createdCampaignLeads =
    eligibleLeads.length > 0
      ? await db.bulkAddLeadsToCampaign(
          organizationId,
          campaignId,
          eligibleLeads.map((l) => l.id)
        )
      : [];

  const added = createdCampaignLeads.length;

  if (campaign.status === 'active' && createdCampaignLeads.length > 0) {
    await db.bulkEnqueueJobs(
      organizationId,
      'generate_sequence',
      createdCampaignLeads.map((cl) => ({
        campaignId,
        campaignLeadId: cl.id,
        stepNumber: 1,
        scheduleSend: true,
      }))
    );
  }

  let researchQueued = 0;
  const researchCandidates = eligibleLeads.filter(
    (l) => Boolean(l.website?.trim()) && (l.research_status === 'pending' || l.research_status === 'failed')
  );
  for (let i = 0; i < researchCandidates.length; i += 20) {
    const chunk = researchCandidates.slice(i, i + 20);
    const results = await Promise.all(
      chunk.map((lead) =>
        db.enqueueResearchJob(organizationId, {
          leadId: lead.id,
          priority: 50,
          researchVersion: lead.research_version ?? 1,
          force: lead.research_status === 'failed',
        })
      )
    );
    for (const r of results) {
      if (r.created || r.job) researchQueued++;
    }
  }

  if (researchQueued > 0) {
    triggerResearchWorker();
  }
  if ((campaign.status === 'active' && added > 0) || researchQueued > 0) {
    triggerAsyncWorkerTick();
  }

  return {
    added,
    alreadyEnrolled,
    duplicateProspects,
    suppressed,
    ineligible,
    researchQueued,
    totalTargeted: cleanIds.length,
  };
}

export async function enqueueLeadResearchIfNeeded(
  organizationId: string,
  leadId: string,
  priority = 50
): Promise<boolean> {
  const lead = await db.getLead(organizationId, leadId);
  if (!lead || !lead.website?.trim()) return false;
  if (lead.research_status === 'completed') {
    const existingReport = await db.getLeadResearch(organizationId, lead.id);
    if (existingReport) return false;
  }
  const res = await db.enqueueResearchJob(organizationId, {
    leadId,
    priority,
    researchVersion: lead.research_version ?? 1,
    force: lead.research_status === 'failed',
  });
  if (res.created || res.reason === 'reset_to_waiting') {
    triggerResearchWorker();
    return true;
  }
  return Boolean(res.job);
}

export async function runWorkerTick(
  includeImap = true,
  now: Date = new Date()
): Promise<{
  jobsProcessed: number;
  emailsSent: number;
  imapIngested: number;
  researchDispatched: number;
}> {
  if (workerRunning) {
    return { jobsProcessed: 0, emailsSent: 0, imapIngested: 0, researchDispatched: 0 };
  }
  workerRunning = true;
  let jobsProcessed = 0;
  let emailsSent = 0;
  let imapIngested = 0;
  let researchDispatched = 0;
  try {
    await db.resetStaleRunningJobs();
    await resetRolledOverMailboxes(now);

    researchDispatched = await runResearchWorkerCycle({
      waitForCompletion: process.env.GLIDE_TEST_MODE === '1',
    }).catch(() => 0);

    jobsProcessed = await processDueJobs(now);
    emailsSent = await processDueEmails(now);

    if (includeImap) {
      imapPollCounter++;
      if (imapPollCounter % 4 === 1) {
        imapIngested = await pollImapAcrossOrgs();
      }
    }
  } finally {
    workerRunning = false;
  }
  return { jobsProcessed, emailsSent, imapIngested, researchDispatched };
}

export function triggerAsyncWorkerTick(): void {
  setTimeout(() => {
    runWorkerTick(false).catch(() => {});
  }, 50);
}

export async function startAutonomousWorker(): Promise<void> {
  await startResearchWorker();
  if (intervalHandle) return;
  intervalHandle = setInterval(() => {
    runWorkerTick(true).catch(() => {});
  }, 15_000);
  if (process.env.GLIDE_TEST_MODE !== '1') {
    setTimeout(() => {
      reconcileActiveCampaignQueues().catch(() => {});
    }, 5_000);
  }
  runWorkerTick(false).catch(() => {});
}

export type { Lead };
