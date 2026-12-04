import { generateAndScoreVariations } from './ai.ts';
import { newId } from './crypto.ts';
import { db } from './db.ts';
import { sendDiscordNotification } from './discord.ts';
import { pollMailboxImap, sendMailViaSmtp } from './mailer.ts';
import { researchLeadWebsite } from './research.ts';
import { computeNextValidSendUtc, isWithinLocalSendingWindow } from './timezone.ts';
import type { Campaign, Lead, Mailbox } from './types.ts';
import { broadcastToOrg } from './ws.ts';

let workerRunning = false;
let imapPollCounter = 0;
let intervalHandle: NodeJS.Timeout | null = null;

async function generateStepForCampaignLead(
  organizationId: string,
  campaignId: string,
  campaignLeadId: string,
  stepNumber: number,
  scheduleSendAfter = true
): Promise<void> {
  const campaign = await db.getCampaign(organizationId, campaignId);
  if (!campaign) return;
  const campLead = await db.getCampaignLead(organizationId, campaignLeadId);
  if (!campLead) return;
  if (['replied', 'bounced', 'unsubscribed', 'suppressed', 'paused'].includes(campLead.status)) return;

  const lead = await db.getLead(organizationId, campLead.lead_id);
  if (!lead) return;

  const suppressed = await db.isSuppressed(organizationId, lead.email, campaignId);
  if (suppressed) {
    await db.updateCampaignLead(organizationId, campaignLeadId, { status: 'suppressed' });
    return;
  }

  // If lead has a website and hasn't been researched yet, research first
  if (lead.website && lead.research_status === 'pending') {
    try {
      await researchLeadWebsite(organizationId, lead.id);
    } catch {
      // Proceed even if Crawl4AI failed or is unconfigured; copywriter guards against missing facts
    }
  }

  const research = await db.getLeadResearch(organizationId, lead.id);
  const sequences = await db.listCampaignSequences(organizationId, campaignId);
  const stepCfg = sequences.find((s) => s.step_number === stepNumber);
  if (!stepCfg) return;

  await db.updateCampaignLead(organizationId, campaignLeadId, { status: 'copy_generating' });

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

  const generated = await generateAndScoreVariations(organizationId, {
    lead,
    research,
    campaign,
    step: stepCfg,
    previousEmails,
  });

  const savedVars = await db.saveEmailVariations(organizationId, campaignLeadId, stepNumber, generated);
  const stepVars = savedVars.filter((v) => v.step_number === stepNumber);
  let winner = stepVars.find((v) => v.is_selected) || stepVars[0];

  if (campaign.ab_testing_mode === 'ab_split_rotate' && stepVars.length > 0) {
    const allCampLeads = await db.listCampaignLeads(organizationId, campaignId);
    const pos = Math.max(0, allCampLeads.findIndex((c) => c.id === campaignLeadId));
    const splitTarget = stepVars[pos % stepVars.length];
    if (splitTarget) {
      await db.selectVariation(organizationId, splitTarget.id);
      winner = splitTarget;
    }
  }

  if (scheduleSendAfter && winner && campaign.status === 'active') {
    const baseTime =
      stepNumber === 1
        ? new Date()
        : new Date(Date.now() + Math.max(1, stepCfg.delay_days) * 24 * 60 * 60 * 1000);

    const targetTz = lead.timezone || campaign.timezone || 'America/New_York';
    const scheduledForUtc = computeNextValidSendUtc(
      baseTime,
      targetTz,
      campaign.sending_days,
      campaign.start_time,
      campaign.end_time,
      Math.floor(Math.random() * 12)
    );

    const created = await db.createScheduledEmail({
      organization_id: organizationId,
      campaign_id: campaignId,
      campaign_lead_id: campaignLeadId,
      lead_id: lead.id,
      mailbox_id: campLead.assigned_mailbox_id,
      step_number: stepNumber,
      variant_code: winner.variant_code || 'A',
      framework_name: winner.angle_name || '',
      subject: winner.subject,
      body: winner.body,
      scheduled_for_utc: scheduledForUtc,
      status: 'pending',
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
      status: 'scheduled',
      next_send_at: scheduledForUtc,
    });

    if (created) {
      broadcastToOrg(organizationId, 'email:scheduled', {
        campaignId,
        leadId: lead.id,
        stepNumber,
        variant_code: winner.variant_code,
        scheduledForUtc,
      });
    }
  } else {
    await db.updateCampaignLead(organizationId, campaignLeadId, {
      status: 'queued',
    });
  }
}

function selectEligibleMailbox(
  mailboxes: Mailbox[],
  campaign: Campaign,
  preferredMailboxId: string | null,
  rotationSeed: number
): { mailbox: Mailbox | null; needsResetIds: string[] } {
  const todayUtc = new Date().toISOString().slice(0, 10);
  const needsResetIds: string[] = [];

  const pool = mailboxes.filter((m) => {
    if (!m.is_enabled) return false;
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

  const available = normalized.filter((m) => m.sent_today < m.daily_limit && m.health_status !== 'disabled');
  if (available.length === 0) return { mailbox: null, needsResetIds };

  if (preferredMailboxId) {
    const preferred = available.find((m) => m.id === preferredMailboxId);
    if (preferred) return { mailbox: preferred, needsResetIds };
  }

  // Round-robin / lowest usage today for even warmup & deliverability
  const sorted = [...available].sort((a, b) => a.sent_today - b.sent_today);
  return { mailbox: sorted[rotationSeed % Math.min(sorted.length, 3)], needsResetIds };
}

async function processDueJobs(): Promise<number> {
  const nowUtc = new Date().toISOString();
  const jobs = await db.listDueJobs(nowUtc, 10);
  let processed = 0;

  for (const job of jobs) {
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
        await generateStepForCampaignLead(job.organization_id, campaignId, campaignLeadId, stepNumber, scheduleSend);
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
        run_at: shouldRetry ? new Date(Date.now() + backoffMs).toISOString() : job.run_at,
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

async function processDueEmails(): Promise<number> {
  const now = new Date();
  const due = await db.listDueScheduledEmails(now.toISOString());
  let sentCount = 0;

  for (let i = 0; i < due.length; i++) {
    const emailRow = due[i];
    const claimed = await db.claimScheduledEmail(emailRow.id);
    if (!claimed) continue;

    try {
      const campaign = await db.getCampaign(emailRow.organization_id, emailRow.campaign_id);
      if (!campaign || campaign.status !== 'active') {
        await db.updateScheduledEmail(emailRow.id, {
          status: campaign?.status === 'stopped' ? 'cancelled' : 'pending',
          scheduled_for_utc: new Date(Date.now() + 15 * 60_000).toISOString(),
        });
        continue;
      }

      const lead = await db.getLead(emailRow.organization_id, emailRow.lead_id);
      const campLead = await db.getCampaignLead(emailRow.organization_id, emailRow.campaign_lead_id);

      if (
        !lead ||
        !campLead ||
        ['replied', 'interested', 'bounced', 'unsubscribed', 'suppressed'].includes(lead.outreach_status) ||
        ['replied', 'bounced', 'unsubscribed', 'suppressed', 'paused'].includes(campLead.status)
      ) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Lead no longer eligible for sequence.' });
        continue;
      }

      // Check suppression list
      if (await db.isSuppressed(emailRow.organization_id, lead.email, campaign.id)) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Recipient suppressed.' });
        await db.updateCampaignLead(emailRow.organization_id, campLead.id, { status: 'suppressed' });
        await db.updateLead(emailRow.organization_id, lead.id, { outreach_status: 'suppressed' });
        continue;
      }

      // Check duplicate sending (already sent this step)
      const allScheduled = await db.listScheduledEmails(emailRow.organization_id, campaign.id);
      const alreadySentStep = allScheduled.some(
        (s) => s.id !== emailRow.id && s.campaign_lead_id === campLead.id && s.step_number === emailRow.step_number && s.status === 'sent'
      );
      if (alreadySentStep) {
        await db.updateScheduledEmail(emailRow.id, { status: 'cancelled', last_error: 'Duplicate step blocked.' });
        continue;
      }

      // Check campaign daily limit
      const todayPrefix = now.toISOString().slice(0, 10);
      const sentTodayInCampaign = allScheduled.filter(
        (s) => s.status === 'sent' && s.sent_at && s.sent_at.startsWith(todayPrefix)
      ).length;
      if (sentTodayInCampaign >= campaign.daily_limit) {
        const tomorrow = new Date(Date.now() + 12 * 60 * 60_000);
        const nextSlot = computeNextValidSendUtc(
          tomorrow,
          lead.timezone || campaign.timezone,
          campaign.sending_days,
          campaign.start_time,
          campaign.end_time,
          5
        );
        await db.updateScheduledEmail(emailRow.id, { status: 'pending', scheduled_for_utc: nextSlot });
        continue;
      }

      // Verify recipient local IANA timezone & business hours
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

      // Select eligible SpaceMail mailbox
      const mailboxes = await db.listMailboxes(emailRow.organization_id);
      const { mailbox, needsResetIds } = selectEligibleMailbox(
        mailboxes,
        campaign,
        emailRow.mailbox_id || campLead.assigned_mailbox_id,
        i
      );

      for (const resetId of needsResetIds) {
        await db.updateMailbox(emailRow.organization_id, resetId, {
          sent_today: 0,
          last_reset_date: todayPrefix,
        });
      }

      if (!mailbox) {
        // Defer 30 minutes until mailbox quota or health recovers
        await db.updateScheduledEmail(emailRow.id, {
          status: 'pending',
          scheduled_for_utc: new Date(Date.now() + 30 * 60_000).toISOString(),
          last_error: 'No eligible enabled mailbox with remaining daily quota.',
        });
        continue;
      }

      // Find previous outbound message_id for clean threading on follow-ups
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

      // Send actual email over SpaceMail SMTP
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

      const sentAt = new Date().toISOString();
      await db.updateScheduledEmail(emailRow.id, {
        status: 'sent',
        mailbox_id: mailbox.id,
        message_id: sendRes.messageId,
        sent_at: sentAt,
        last_error: '',
      });

      await db.updateMailbox(emailRow.organization_id, mailbox.id, {
        sent_today: (mailbox.last_reset_date === todayPrefix ? mailbox.sent_today : 0) + 1,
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
        // Enqueue AI generation + scheduling for the next follow-up step
        await db.enqueueJob(emailRow.organization_id, 'generate_sequence', {
          campaignId: campaign.id,
          campaignLeadId: campLead.id,
          stepNumber: emailRow.step_number + 1,
          scheduleSend: true,
        });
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
        summary: `Sent Step ${emailRow.step_number} to ${lead.email} via ${mailbox.email}`,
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
      const nextUtc = new Date(Date.now() + backoffMs).toISOString();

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
  const anyActive = leads.some((l) => ['queued', 'copy_generating', 'scheduled', 'in_sequence'].includes(l.status));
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

export async function runWorkerTick(includeImap = false): Promise<{
  jobsProcessed: number;
  emailsSent: number;
  imapIngested: number;
}> {
  if (workerRunning) {
    return { jobsProcessed: 0, emailsSent: 0, imapIngested: 0 };
  }
  workerRunning = true;
  try {
    const jobsProcessed = await processDueJobs();
    const emailsSent = await processDueEmails();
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
  if (intervalHandle) return;

  // Immediate startup tick (non-blocking)
  setTimeout(() => {
    runWorkerTick(false).catch(() => {});
  }, 2000);

  // Persistent 15-second scheduler loop; polls IMAP every 4th tick (~60s)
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

export async function launchCampaignLeads(organizationId: string, campaignId: string): Promise<number> {
  const campLeads = await db.listCampaignLeads(organizationId, campaignId);
  let queued = 0;
  for (const cl of campLeads) {
    if (cl.status === 'queued' || cl.status === 'paused') {
      await db.updateCampaignLead(organizationId, cl.id, { status: 'queued' });
      await db.enqueueJob(organizationId, 'generate_sequence', {
        campaignId,
        campaignLeadId: cl.id,
        stepNumber: cl.current_step || 1,
        scheduleSend: true,
      });
      queued++;
    }
  }
  triggerAsyncWorkerTick();
  return queued;
}

export type { Lead };
