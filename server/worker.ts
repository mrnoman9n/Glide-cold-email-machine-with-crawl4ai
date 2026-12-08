import { generateAndScoreVariations } from './ai.ts';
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
import type { Campaign, EmailSequenceStep, Lead, Mailbox, SentEmailSnapshot } from './types.ts';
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
    delayDays <= 0 ? now : new Date(now.getTime() + Math.max(1, delayDays) * 24 * 60 * 60 * 1000);

  const [allOrgScheduled, mailboxes] = await Promise.all([
    db.listScheduledEmails(organizationId),
    db.listMailboxes(organizationId),
  ]);

  const eligiblePool = mailboxes.filter((m) => {
    if (!m.is_enabled) return false;
    if (m.health_status === 'disabled' || m.health_status === 'error') return false;
    if (campaign.mailbox_ids.length > 0 && !campaign.mailbox_ids.includes(m.id)) return false;
    return true;
  });

  let cursor = baseTime;
  let sawTodayFullReason = '';

  for (let dayAttempt = 0; dayAttempt < 14; dayAttempt++) {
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
  now: Date = new Date()
): Promise<void> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign || campaign.status === 'paused' || campaign.status === 'stopped') return;
  const campLead = await db.getCampaignLead(organizationId, campaignLeadId);
  if (!campLead) return;
  if (['replied', 'bounced', 'unsubscribed', 'suppressed', 'paused', 'needs_attention'].includes(campLead.status)) {
    return;
  }

  const lead = await db.getLead(organizationId, campLead.lead_id);
  if (!lead) return;

  const suppressed = await db.isSuppressed(organizationId, lead.email, campaignId);
  if (suppressed) {
    await db.updateCampaignLead(organizationId, campaignLeadId, { status: 'suppressed' });
    return;
  }

  // Automatic research if pending/failed; NEVER re-crawl if already completed or actively researching
  if (lead.website && (lead.research_status === 'pending' || lead.research_status === 'failed')) {
    try {
      await researchLeadWebsite(organizationId, lead.id);
    } catch {
      // Proceed cleanly even if website research fails or is offline; copywriter respects missing verified facts
    }
  }

  const research = await db.getLeadResearch(organizationId, lead.id);
  const sequences = await db.listCampaignSequences(organizationId, campaignId);
  const stepCfg: EmailSequenceStep | undefined = sequences.find((s) => s.step_number === stepNumber);
  if (!stepCfg) return;

  await db.updateCampaignLead(organizationId, campaignLeadId, {
    status: 'copy_generating',
    attention_reason: '',
  });

  const existingVars = await db.listEmailVariations(organizationId, campaignLeadId);
  const previousEmails: Array<{ step_number: number; subject: string; body: string }> = [];
  for (let s = 1; s < stepNumber; s++) {
    const selectedPrev = existingVars.find((v) => v.step_number === s && v.is_selected);
    if (selectedPrev) {
      previousEmails.push({
        step_number: s,
        subject: selectedPrev.subject,
        body: selectedPrev.body,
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
      lead,
      research,
      campaign,
      step: stepCfg,
      previousEmails,
      previousCritique,
    });

    const savedAll = await db.saveEmailVariations(organizationId, campaignLeadId, stepNumber, generated);
    savedStepVars = savedAll.filter((v) => v.step_number === stepNumber);
    winner = savedStepVars.find((v) => v.is_selected) || savedStepVars[0];

    if (campaign.ab_testing_mode === 'ab_split_rotate' && savedStepVars.length > 0) {
      const allCampLeads = await db.listCampaignLeads(organizationId, campaignId);
      const pos = Math.max(0, allCampLeads.findIndex((c) => c.id === campaignLeadId));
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
    const delayDays = stepNumber === 1 ? 0 : Math.max(1, stepCfg.delay_days);
    const slot = await computeCapacityAwareSendSlot({
      organizationId,
      campaign,
      lead,
      delayDays,
      now,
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
  const jobs = await db.listDueJobs(nowUtc, 20);
  let processed = 0;

  // Order jobs: research_lead first, then generate_sequence sorted by campaign priority DESC
  const campaignPriorityCache = new Map<string, number>();
  const getPriority = async (orgId: string, campaignId: string) => {
    if (!campaignId) return 5;
    if (campaignPriorityCache.has(campaignId)) return campaignPriorityCache.get(campaignId)!;
    const c = await db.getCampaign(orgId, campaignId);
    const p = c?.priority ?? 5;
    campaignPriorityCache.set(campaignId, p);
    return p;
  };

  const jobsWithPriority = await Promise.all(
    jobs.map(async (job) => {
      const p =
        job.job_type === 'research_lead'
          ? 20
          : job.job_type === 'generate_sequence'
          ? await getPriority(job.organization_id, String(job.payload.campaignId || ''))
          : 1;
      return { job, priority: p };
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
      } else if (job.job_type === 'generate_sequence') {
        const campaignId = String(job.payload.campaignId || '');
        const campaignLeadId = String(job.payload.campaignLeadId || '');
        const stepNumber = Number(job.payload.stepNumber || 1);
        const scheduleSend = job.payload.scheduleSend !== false;
        await generateStepForCampaignLead(job.organization_id, campaignId, campaignLeadId, stepNumber, scheduleSend, now);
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
      // Check 1: Campaign exists and is active
      const campaign = await db.getCampaign(emailRow.organization_id, emailRow.campaign_id);
      if (!campaign || campaign.status !== 'active') {
        await db.updateScheduledEmail(emailRow.id, {
          status: campaign?.status === 'stopped' ? 'cancelled' : 'pending',
          scheduled_for_utc: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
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
        await db.updateScheduledEmail(emailRow.id, {
          status: 'pending',
          scheduled_for_utc: new Date(now.getTime() + 15 * 60_000).toISOString(),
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
        trackOpens: campaign.track_opens,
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
        event_type: 'sent',
        metadata: {
          step_number: emailRow.step_number,
          variant_code: emailRow.variant_code,
          subject: emailRow.subject,
        },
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

async function checkCampaignCompletion(organizationId: string, campaign: Campaign): Promise<void> {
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

export async function runWorkerTick(
  includeImap = false,
  now: Date = new Date()
): Promise<{
  jobsProcessed: number;
  emailsSent: number;
  imapIngested: number;
}> {
  if (workerRunning) {
    return { jobsProcessed: 0, emailsSent: 0, imapIngested: 0 };
  }
  workerRunning = true;
  try {
    await resetRolledOverMailboxes(now);
    const researchStatus = getResearchWorkerRuntimeStatus();
    const researchDispatched = researchStatus.started
      ? (triggerResearchWorker(), 0)
      : await runResearchWorkerCycle({
          skipBackfill: true,
          waitForCompletion: true,
        }).catch(() => 0);
    const jobsProcessed = (await processDueJobs(now)) + researchDispatched;
    const emailsSent = await processDueEmails(now);
    let imapIngested = 0;
    if (includeImap) {
      imapIngested = await pollImapAcrossOrgs();
    }
    return { jobsProcessed, emailsSent, imapIngested };
  } finally {
    workerRunning = false;
  }
}

export async function startAutonomousWorker(): Promise<void> {
  await db.resetStaleRunningJobs();
  await startResearchWorker();
  if (intervalHandle) return;

  setTimeout(() => {
    runWorkerTick(false).catch(() => {});
  }, 2000);

  intervalHandle = setInterval(() => {
    imapPollCounter++;
    const shouldPollImap = imapPollCounter % 4 === 0;
    runWorkerTick(shouldPollImap).catch(() => {});
  }, 15_000);
}

export function triggerAsyncWorkerTick(): void {
  setTimeout(() => {
    runWorkerTick(false).catch(() => {});
  }, 50);
}

export async function enqueueLeadResearchIfNeeded(
  organizationId: string,
  leadId: string,
  priority = 50
): Promise<boolean> {
  const lead = await db.getLead(organizationId, leadId);
  if (!lead || !lead.website?.trim()) return false;
  if (lead.research_status !== 'pending' && lead.research_status !== 'failed') return false;
  const res = await db.enqueueResearchJob(organizationId, {
    leadId,
    priority,
    researchVersion: lead.research_version ?? 1,
    force: lead.research_status === 'failed',
  });
  if (res.created) {
    triggerResearchWorker();
  }
  return Boolean(res.created || res.job);
}

export async function launchCampaignLeads(organizationId: string, campaignId: string): Promise<number> {
  const [campLeads, scheduled] = await Promise.all([
    db.listCampaignLeads(organizationId, campaignId),
    db.listScheduledEmails(organizationId, campaignId),
  ]);
  let queued = 0;
  for (const cl of campLeads) {
    if (cl.status === 'queued' || cl.status === 'paused' || cl.status === 'waiting_eligibility') {
      await enqueueLeadResearchIfNeeded(organizationId, cl.lead_id);
      await db.updateCampaignLead(organizationId, cl.id, { status: 'queued' });
      await db.enqueueJob(organizationId, 'generate_sequence', {
        campaignId,
        campaignLeadId: cl.id,
        stepNumber: cl.current_step || 1,
        scheduleSend: true,
      });
      queued++;
    } else if (cl.status === 'in_sequence' && cl.current_step < 4) {
      const nextStep = cl.current_step + 1;
      const hasNextStepEmail = scheduled.some(
        (s) => s.campaign_lead_id === cl.id && s.step_number === nextStep && (s.status === 'pending' || s.status === 'sent')
      );
      if (!hasNextStepEmail) {
        await db.enqueueJob(organizationId, 'generate_sequence', {
          campaignId,
          campaignLeadId: cl.id,
          stepNumber: nextStep,
          scheduleSend: true,
        });
        queued++;
      }
    }
  }
  triggerAsyncWorkerTick();
  return queued;
}

export type { Lead };
