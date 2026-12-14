import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { classifyInboundReply, runAutoLearnCycle } from './ai.ts';
import {
  decryptSecret,
  hashToken,
  newId,
  signTrackingToken,
  validateSafeRedirectUrl,
} from './crypto.ts';
import { db } from './db.ts';
import { sendDiscordNotification } from './discord.ts';
import type { Mailbox } from './types.ts';
import { checkCampaignCompletion } from './worker.ts';
import { broadcastToOrg } from './ws.ts';

function getAppBaseUrl(): string {
  const raw = process.env.APP_URL?.trim();
  if (raw && raw !== 'MY_APP_URL') return raw.replace(/\/+$/, '');
  return 'http://localhost:3000';
}

export function isGmailHost(host: string): boolean {
  const h = (host || '').trim().toLowerCase();
  return h.includes('gmail.com') || h.includes('googlemail.com');
}

export function normalizeMailboxPassword(host: string, pass: string): string {
  const trimmed = (pass || '').trim();
  // Google displays 16-character App Passwords in 4-character space-separated groups.
  if (isGmailHost(host)) {
    return trimmed.replace(/\s+/g, '');
  }
  return trimmed;
}

function formatMailboxAuthError(host: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    isGmailHost(host) &&
    /535|Username and Password not accepted|Application-specific password|InvalidSecondFactor|AUTHENTICATIONFAILED|Invalid credentials/i.test(
      raw
    )
  ) {
    return `${raw} — Tip: Gmail requires 2-Step Verification plus a 16-character Google App Password (myaccount.google.com/apppasswords), not your regular Gmail login password.`;
  }
  return raw;
}

export interface DryRunSentPayload {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  mailboxEmail: string;
  messageId: string;
}

let dryRunSink: ((payload: DryRunSentPayload) => void) | null = null;
export function setDryRunMailSink(fn: ((payload: DryRunSentPayload) => void) | null): void {
  dryRunSink = fn;
}

export async function testSmtpConnection(input: {
  host: string;
  port: number;
  user: string;
  pass: string;
}): Promise<{ ok: boolean; message: string }> {
  if (process.env.GLIDE_SMTP_DRY_RUN === '1') {
    return { ok: true, message: `SMTP connection verified in dry-run mode (${input.host}:${input.port}).` };
  }
  const normalizedPass = normalizeMailboxPassword(input.host, input.pass);
  const transporter = nodemailer.createTransport({
    host: input.host,
    port: input.port,
    secure: input.port === 465,
    requireTLS: input.port === 587,
    auth: {
      user: input.user,
      pass: normalizedPass,
    },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
  });

  try {
    await transporter.verify();
    return { ok: true, message: `SMTP connection verified (${input.host}:${input.port}).` };
  } catch (err) {
    return {
      ok: false,
      message: formatMailboxAuthError(input.host, err),
    };
  }
}

export async function testImapConnection(input: {
  host: string;
  port: number;
  user: string;
  pass: string;
}): Promise<{ ok: boolean; message: string }> {
  if (process.env.GLIDE_SMTP_DRY_RUN === '1') {
    return { ok: true, message: `IMAP connection verified in dry-run mode (${input.host}:${input.port}).` };
  }
  const normalizedPass = normalizeMailboxPassword(input.host, input.pass);
  const client = new ImapFlow({
    host: input.host,
    port: input.port,
    secure: input.port === 993,
    auth: {
      user: input.user,
      pass: normalizedPass,
    },
    logger: false,
  });

  try {
    await client.connect();
    await client.mailboxOpen('INBOX');
    await client.logout();
    return { ok: true, message: `IMAP connection verified (${input.host}:${input.port}).` };
  } catch (err) {
    try {
      client.close();
    } catch {
      // ignore
    }
    return {
      ok: false,
      message: formatMailboxAuthError(input.host, err),
    };
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function formatTrackedHtmlParagraph(
  paragraphText: string,
  opts: {
    baseUrl: string;
    organizationId?: string;
    scheduledEmailId?: string;
    campaignId?: string | null;
    leadId?: string | null;
    trackClicks?: boolean;
  }
): Promise<string> {
  const urlRe = /https?:\/\/[^\s<>()"']+/gi;
  let result = '';
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(paragraphText)) !== null) {
    const rawMatched = m[0];
    const cleanUrl = rawMatched.replace(/[.,!?;:]+$/, '');
    const trailingPunct = rawMatched.slice(cleanUrl.length);
    result += escapeHtml(paragraphText.slice(lastIdx, m.index)).replace(/\n/g, '<br/>');

    const safeDest = validateSafeRedirectUrl(cleanUrl);
    if (
      safeDest &&
      opts.trackClicks !== false &&
      opts.scheduledEmailId &&
      opts.organizationId &&
      !safeDest.includes('/api/unsubscribe/')
    ) {
      const linkKey = newId();
      const signedToken = signTrackingToken(`click:${linkKey}`);
      await db.createTrackedLink({
        organization_id: opts.organizationId,
        scheduled_email_id: opts.scheduledEmailId,
        campaign_id: opts.campaignId ?? null,
        lead_id: opts.leadId ?? null,
        token_hash: hashToken(linkKey),
        destination_url: safeDest,
      });
      const trackHref = `${opts.baseUrl}/api/track/click/${encodeURIComponent(signedToken)}`;
      result += `<a href="${escapeHtml(trackHref)}" style="color:#2563eb;text-decoration:underline;">${escapeHtml(cleanUrl)}</a>${escapeHtml(trailingPunct)}`;
    } else if (safeDest) {
      result += `<a href="${escapeHtml(safeDest)}" style="color:#2563eb;text-decoration:underline;">${escapeHtml(cleanUrl)}</a>${escapeHtml(trailingPunct)}`;
    } else {
      result += escapeHtml(rawMatched);
    }
    lastIdx = m.index + rawMatched.length;
  }
  result += escapeHtml(paragraphText.slice(lastIdx)).replace(/\n/g, '<br/>');
  return result;
}

export async function sendMailViaSmtp(input: {
  mailbox: Mailbox;
  toEmail: string;
  subject: string;
  bodyText: string;
  unsubscribeToken?: string;
  scheduledEmailId?: string;
  organizationId?: string;
  campaignId?: string | null;
  leadId?: string | null;
  trackOpens?: boolean;
  trackClicks?: boolean;
  inReplyTo?: string;
}): Promise<{ messageId: string }> {
  const pass = normalizeMailboxPassword(input.mailbox.smtp_host, decryptSecret(input.mailbox.smtp_pass_enc));
  if (!pass && process.env.GLIDE_SMTP_DRY_RUN !== '1') {
    throw new Error(`Mailbox ${input.mailbox.email} SMTP password could not be decrypted.`);
  }

  const baseUrl = getAppBaseUrl();
  const unsubUrl = input.unsubscribeToken ? `${baseUrl}/api/unsubscribe/${input.unsubscribeToken}` : '';
  const fullText = unsubUrl
    ? `${input.bodyText.trim()}\n\n--\nIf you prefer not to receive future emails, unsubscribe here: ${unsubUrl}`
    : input.bodyText.trim();

  const rawParagraphs = input.bodyText.trim().split(/\n{2,}/);
  const renderedParagraphs = await Promise.all(
    rawParagraphs.map((p) =>
      formatTrackedHtmlParagraph(p, {
        baseUrl,
        organizationId: input.organizationId,
        scheduledEmailId: input.scheduledEmailId,
        campaignId: input.campaignId,
        leadId: input.leadId,
        trackClicks: input.trackClicks,
      })
    )
  );
  const htmlParagraphs = renderedParagraphs
    .map((inner) => `<p style="margin:0 0 12px 0;line-height:1.55;">${inner}</p>`)
    .join('');

  const unsubHtml = unsubUrl
    ? `<p style="margin-top:24px;font-size:12px;color:#64748b;">If you'd rather not hear from us again, <a href="${unsubUrl}" style="color:#64748b;text-decoration:underline;">unsubscribe here</a>.</p>`
    : '';

  const openToken =
    input.trackOpens && input.scheduledEmailId
      ? encodeURIComponent(signTrackingToken(`open:${input.scheduledEmailId}`))
      : '';
  const trackingPixel = openToken
    ? `<img src="${baseUrl}/api/track/open/${openToken}.png" width="1" height="1" alt="" style="display:none;" />`
    : '';

  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;color:#111827;">${htmlParagraphs}${unsubHtml}${trackingPixel}</div>`;
  const fromField = input.mailbox.display_name
    ? `"${input.mailbox.display_name.replace(/"/g, '')}" <${input.mailbox.email}>`
    : input.mailbox.email;

  if (process.env.GLIDE_SMTP_DRY_RUN === '1') {
    const messageId = `<dryrun-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${input.mailbox.email.split('@')[1] || 'glide.local'}>`;
    if (dryRunSink) {
      dryRunSink({
        from: fromField,
        to: input.toEmail,
        subject: input.subject,
        text: fullText,
        html,
        mailboxEmail: input.mailbox.email,
        messageId,
      });
    }
    return { messageId };
  }

  const transporter = nodemailer.createTransport({
    host: input.mailbox.smtp_host,
    port: input.mailbox.smtp_port,
    secure: input.mailbox.smtp_port === 465,
    requireTLS: input.mailbox.smtp_port === 587,
    auth: {
      user: input.mailbox.smtp_user,
      pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
  });

  const info = await transporter.sendMail({
    from: fromField,
    to: input.toEmail,
    subject: input.subject,
    text: fullText,
    html,
    headers: {
      ...(unsubUrl ? { 'List-Unsubscribe': `<${unsubUrl}>` } : {}),
      ...(input.inReplyTo ? { 'In-Reply-To': input.inReplyTo, References: input.inReplyTo } : {}),
    },
  });

  return { messageId: info.messageId || `<${Date.now()}@${input.mailbox.email.split('@')[1] || 'glide.local'}>` };
}

export interface InboundImapInput {
  messageId?: string;
  fromAddress: string;
  fromName?: string;
  subject?: string;
  bodyText?: string;
  bodyHtml?: string;
  inReplyTo?: string;
  references?: string[];
  headers?: Record<string, string | string[] | undefined>;
  receivedAt?: string;
}

function getHeaderLower(headers: Record<string, string | string[] | undefined>, name: string): string {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name.toLowerCase()) {
      return Array.isArray(v) ? v.join(' ').trim() : String(v ?? '').trim();
    }
  }
  return '';
}

export async function processInboundImapMessage(
  organizationId: string,
  mailbox: Mailbox,
  rawOrParsed: InboundImapInput | Buffer | string
): Promise<{
  ingested: boolean;
  classification?: string;
  eventType?: string;
  scheduledEmailId?: string | null;
  campaignId?: string | null;
  emailStep?: number | null;
}> {
  let msgInput: InboundImapInput;
  if (Buffer.isBuffer(rawOrParsed) || typeof rawOrParsed === 'string') {
    const parsed = await simpleParser(rawOrParsed);
    const hdrObj: Record<string, string | string[]> = {};
    parsed.headers.forEach((val, key) => {
      if (typeof val === 'string') hdrObj[key] = val;
      else if (Array.isArray(val)) hdrObj[key] = val.map(String);
      else if (val && typeof val === 'object' && 'value' in val) {
        hdrObj[key] = String((val as { value?: unknown }).value ?? '');
      } else if (val && typeof val === 'object' && 'text' in val) {
        hdrObj[key] = String((val as { text?: unknown }).text ?? '');
      }
    });
    const refsRaw = parsed.references;
    const references = Array.isArray(refsRaw) ? refsRaw : refsRaw ? [refsRaw] : [];
    msgInput = {
      messageId: parsed.messageId || `imap-${mailbox.id}-${Date.now()}`,
      fromAddress: (parsed.from?.value?.[0]?.address || '').trim().toLowerCase(),
      fromName: parsed.from?.value?.[0]?.name || '',
      subject: parsed.subject || '(No Subject)',
      bodyText: (parsed.text || parsed.html || '').replace(/<[^>]+>/g, ' ').trim(),
      bodyHtml: typeof parsed.html === 'string' ? parsed.html : '',
      inReplyTo: parsed.inReplyTo || '',
      references,
      headers: hdrObj,
      receivedAt: (parsed.date || new Date()).toISOString(),
    };
  } else {
    msgInput = {
      ...rawOrParsed,
      fromAddress: (rawOrParsed.fromAddress || '').trim().toLowerCase(),
      subject: rawOrParsed.subject || '(No Subject)',
      bodyText: rawOrParsed.bodyText || '',
      bodyHtml: rawOrParsed.bodyHtml || '',
      inReplyTo: rawOrParsed.inReplyTo || '',
      references: rawOrParsed.references || [],
      headers: rawOrParsed.headers || {},
      receivedAt: rawOrParsed.receivedAt || new Date().toISOString(),
    };
  }

  const fromAddress = msgInput.fromAddress;
  if (!fromAddress || fromAddress === mailbox.email.toLowerCase()) {
    return { ingested: false };
  }

  const messageId = msgInput.messageId || `imap-${mailbox.id}-${Date.now()}`;
  const inReplyTo = msgInput.inReplyTo || '';
  const references = msgInput.references || [];
  const subject = msgInput.subject || '(No Subject)';
  const bodyText = msgInput.bodyText || '';
  const bodyHtml = msgInput.bodyHtml || '';
  const receivedAt = msgInput.receivedAt || new Date().toISOString();
  const headers = msgInput.headers || {};

  const autoSubmitted = getHeaderLower(headers, 'auto-submitted').toLowerCase();
  const xAutoreply = getHeaderLower(headers, 'x-autoreply').toLowerCase();
  const precedence = getHeaderLower(headers, 'precedence').toLowerCase();
  const xAutoSuppress = getHeaderLower(headers, 'x-auto-response-suppress').toLowerCase();
  const failedRecipientHdr = getHeaderLower(headers, 'x-failed-recipients').toLowerCase();

  const hasAutoReplyHeader =
    (Boolean(autoSubmitted) && autoSubmitted !== 'no') ||
    ['yes', 'true', '1'].includes(xAutoreply) ||
    /\b(?:bulk|junk|auto_reply|auto-reply)\b/.test(precedence) ||
    /\b(?:oof|autoreply|auto)\b/.test(xAutoSuppress);

  const combinedText = `${subject}\n${bodyText}`;
  const isMailerDaemon =
    /mailer-daemon|postmaster/i.test(fromAddress) ||
    /delivery status notification|undeliverable|returned mail|mail delivery subsystem/i.test(combinedText);

  const isHardBounceSignal =
    /\b5\.\d\.\d\b|\b55[0-4]\b|user unknown|does not exist|no such user|permanent failure|recipient address rejected/i.test(
      combinedText
    );
  const isSoftBounceSignal =
    !isHardBounceSignal &&
    /\b4\.\d\.\d\b|\b421\b|\b45[0-2]\b|mailbox full|temporarily deferred|try again later|greylisted|quota exceeded/i.test(
      combinedText
    );
  const isDsnDeliveredSignal =
    !isHardBounceSignal &&
    !isSoftBounceSignal &&
    (/action:\s*delivered\b/i.test(combinedText) || /\b2\.\d\.\d\b.*delivered/i.test(combinedText));

  let lead = await db.findLeadByEmail(organizationId, fromAddress);
  if (!lead && (isMailerDaemon || isHardBounceSignal || isSoftBounceSignal || isDsnDeliveredSignal || failedRecipientHdr)) {
    const emailCandidates = [
      ...(failedRecipientHdr.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []),
      ...(bodyText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []),
    ];
    for (const candidate of emailCandidates) {
      const norm = candidate.toLowerCase();
      if (norm !== mailbox.email.toLowerCase() && !norm.includes('mailer-daemon') && !norm.includes('postmaster')) {
        const found = await db.findLeadByEmail(organizationId, norm);
        if (found) {
          lead = found;
          break;
        }
      }
    }
  }

  // Exact outbound email association via In-Reply-To, References, or lead/subject fallback
  const matchedScheduled = await db.findScheduledEmailByThreadHeaders(organizationId, {
    inReplyTo,
    references,
    leadId: lead?.id ?? null,
    mailboxId: mailbox.id,
    subject,
  });

  if (!lead && matchedScheduled?.lead_id) {
    lead = await db.getLead(organizationId, matchedScheduled.lead_id);
  }

  // Only ingest messages tied to tracked leads, matched outbound threads, or direct replies
  if (!lead && !matchedScheduled && !inReplyTo && references.length === 0) {
    return { ingested: false };
  }

  const associatedCampaignId = matchedScheduled?.campaign_id ?? null;
  const associatedScheduledId = matchedScheduled?.id ?? null;
  const associatedStep = matchedScheduled?.step_number ?? null;

  // Handle DSN 2.x.x confirmed delivery notices cleanly without polluting human inbox replies
  if (isDsnDeliveredSignal && (lead || matchedScheduled)) {
    const ev = await db.recordEmailEvent({
      organization_id: organizationId,
      scheduled_email_id: associatedScheduledId,
      campaign_id: associatedCampaignId,
      lead_id: lead?.id ?? null,
      mailbox_id: mailbox.id,
      event_type: 'delivered',
      email_step: associatedStep,
      is_automated: true,
      idempotency_key: `dsn-delivered:${associatedScheduledId || messageId}`,
      occurred_at: receivedAt,
      metadata: {
        delivery_confirmed: true,
        source: 'imap_dsn',
        subject,
      },
    });
    if (!ev.deduplicated) {
      broadcastToOrg(organizationId, 'email:delivered', {
        campaignId: associatedCampaignId,
        leadId: lead?.id ?? null,
        scheduledEmailId: associatedScheduledId,
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'delivered',
        campaignId: associatedCampaignId,
        leadId: lead?.id ?? null,
      });
    }
    return {
      ingested: !ev.deduplicated,
      classification: 'Other',
      eventType: 'delivered',
      scheduledEmailId: associatedScheduledId,
      campaignId: associatedCampaignId,
      emailStep: associatedStep,
    };
  }

  const conv = await db.findOrCreateConversation(organizationId, {
    prospect_email: lead ? lead.email : fromAddress,
    prospect_name: lead
      ? `${lead.first_name} ${lead.last_name}`.trim() || lead.company_name || lead.email
      : msgInput.fromName || fromAddress,
    lead_id: lead?.id || null,
    campaign_id: associatedCampaignId,
    mailbox_id: mailbox.id,
    scheduled_email_id: associatedScheduledId,
    subject,
  });

  const added = await db.addMessage({
    organization_id: organizationId,
    conversation_id: conv.id,
    direction: 'inbound',
    from_email: fromAddress,
    to_email: mailbox.email,
    subject,
    body_text: bodyText,
    body_html: bodyHtml,
    message_id: messageId,
    in_reply_to: inReplyTo,
    received_at: receivedAt,
  });

  if (added.duplicate) {
    return { ingested: false };
  }

  let classificationResult = {
    classification: (isHardBounceSignal || isSoftBounceSignal || isMailerDaemon
      ? 'Bounce'
      : hasAutoReplyHeader
      ? 'Out of office'
      : 'Other') as Awaited<ReturnType<typeof classifyInboundReply>>['classification'],
    confidence: isHardBounceSignal || isSoftBounceSignal || isMailerDaemon ? 99 : hasAutoReplyHeader ? 98 : 60,
    reason: isSoftBounceSignal
      ? 'Detected temporary soft bounce (4.x.x).'
      : isHardBounceSignal || isMailerDaemon
      ? 'Detected permanent bounce / DSN failure.'
      : hasAutoReplyHeader
      ? 'Detected RFC auto-responder / out-of-office headers.'
      : 'Pending AI classification.',
  };

  if (!isHardBounceSignal && !isSoftBounceSignal && !hasAutoReplyHeader) {
    try {
      classificationResult = await classifyInboundReply(organizationId, {
        fromEmail: fromAddress,
        subject,
        bodyText,
        previousOutbound: matchedScheduled?.body,
      });
    } catch {
      // Keep deterministic fallback classification if AI unavailable
    }
  }

  if (hasAutoReplyHeader && classificationResult.classification !== 'Bounce' && classificationResult.classification !== 'Unsubscribe') {
    classificationResult = {
      classification: 'Out of office',
      confidence: Math.max(classificationResult.confidence, 96),
      reason: 'RFC Auto-Submitted / X-Autoreply header detected; treated strictly as automated OOO.',
    };
  }

  const effectiveCampaignId = associatedCampaignId ?? conv.campaign_id ?? null;

  await db.updateConversation(organizationId, conv.id, {
    campaign_id: effectiveCampaignId,
    scheduled_email_id: associatedScheduledId ?? conv.scheduled_email_id ?? null,
    classification: classificationResult.classification,
    classification_confidence: classificationResult.confidence,
    classification_reason: classificationResult.reason,
    is_read: false,
    last_message_at: receivedAt,
  });

  let recordedEventType = '';

  if (lead) {
    if (isSoftBounceSignal) {
      recordedEventType = 'soft_bounced';
      await db.recordEmailEvent({
        organization_id: organizationId,
        scheduled_email_id: associatedScheduledId,
        campaign_id: effectiveCampaignId,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'soft_bounced',
        email_step: associatedStep,
        is_automated: true,
        idempotency_key: `imap-soft:${messageId}`,
        occurred_at: receivedAt,
        metadata: { subject, classification: 'Soft Bounce', transient: true },
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'soft_bounced',
        campaignId: effectiveCampaignId,
        leadId: lead.id,
      });
    } else if (classificationResult.classification === 'Bounce' || isHardBounceSignal) {
      recordedEventType = 'bounced';
      await db.updateLead(organizationId, lead.id, { outreach_status: 'bounced' });
      await db.markLeadCampaignsStatusByLead(organizationId, lead.id, 'bounced');
      await db.cancelPendingEmailsForLead(organizationId, lead.id);
      await db.addSuppressionRecord(organizationId, {
        email: lead.email,
        scope: 'global',
        campaign_id: null,
        reason: 'bounce',
        source: 'imap_bounce_detector',
        notes: subject,
      });
      await db.recordEmailEvent({
        organization_id: organizationId,
        scheduled_email_id: associatedScheduledId,
        campaign_id: effectiveCampaignId,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'bounced',
        email_step: associatedStep,
        is_automated: true,
        idempotency_key: `imap-bounce:${messageId}`,
        occurred_at: receivedAt,
        metadata: { subject, reason: classificationResult.reason },
      });
      broadcastToOrg(organizationId, 'email:bounced', {
        campaignId: effectiveCampaignId,
        leadId: lead.id,
        scheduledEmailId: associatedScheduledId,
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'bounced',
        campaignId: effectiveCampaignId,
        leadId: lead.id,
      });
      await sendDiscordNotification(organizationId, {
        type: 'sending_error',
        title: `Bounce Detected: ${lead.company_name || lead.email}`,
        message: `${subject}\n${bodyText.slice(0, 350)}`,
        fields: [
          { name: 'Lead Email', value: lead.email, inline: true },
          { name: 'Mailbox', value: mailbox.email, inline: true },
        ],
      }).catch(() => {});
    } else if (classificationResult.classification === 'Out of office') {
      // Strictly separate automated OOO replies: record auto_replied WITHOUT stopping follow-up sequence or marking human replied!
      recordedEventType = 'auto_replied';
      await db.recordEmailEvent({
        organization_id: organizationId,
        scheduled_email_id: associatedScheduledId,
        campaign_id: effectiveCampaignId,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'auto_replied',
        email_step: associatedStep,
        is_automated: true,
        idempotency_key: `imap-ooo:${messageId}`,
        occurred_at: receivedAt,
        metadata: {
          subject,
          classification: 'Out of office',
          sequence_preserved: true,
          auto_submitted: autoSubmitted || undefined,
        },
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'auto_replied',
        campaignId: effectiveCampaignId,
        leadId: lead.id,
      });
    } else if (classificationResult.classification === 'Unsubscribe') {
      recordedEventType = 'unsubscribed';
      await db.updateLead(organizationId, lead.id, { outreach_status: 'unsubscribed' });
      await db.markLeadCampaignsStatusByLead(organizationId, lead.id, 'unsubscribed');
      await db.cancelPendingEmailsForLead(organizationId, lead.id);
      await db.addSuppressionRecord(organizationId, {
        email: lead.email,
        scope: 'global',
        campaign_id: null,
        reason: 'unsubscribe',
        source: 'imap_reply',
        notes: bodyText.slice(0, 200),
      });
      await db.recordEmailEvent({
        organization_id: organizationId,
        scheduled_email_id: associatedScheduledId,
        campaign_id: effectiveCampaignId,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'unsubscribed',
        email_step: associatedStep,
        idempotency_key: `imap-unsub:${messageId}`,
        occurred_at: receivedAt,
        metadata: { subject },
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'unsubscribed',
        campaignId: effectiveCampaignId,
        leadId: lead.id,
      });
      await sendDiscordNotification(organizationId, {
        type: 'inbound_reply',
        title: `Unsubscribe Reply: ${lead.company_name || lead.email}`,
        message: bodyText.slice(0, 400),
        fields: [
          { name: 'Prospect', value: `${lead.first_name} ${lead.last_name} (${lead.email})`, inline: true },
          { name: 'Action', value: 'Added to Global Suppression', inline: true },
        ],
      }).catch(() => {});
      runAutoLearnCycle(organizationId).catch(() => {});
    } else {
      recordedEventType = 'replied';
      const isHot = ['Interested', 'Positive', 'Meeting request'].includes(classificationResult.classification);
      await db.updateLead(organizationId, lead.id, { outreach_status: isHot ? 'interested' : 'replied' });
      await db.markLeadCampaignsStatusByLead(organizationId, lead.id, 'replied');
      await db.cancelPendingEmailsForLead(organizationId, lead.id);
      await db.recordEmailEvent({
        organization_id: organizationId,
        scheduled_email_id: associatedScheduledId,
        campaign_id: effectiveCampaignId,
        lead_id: lead.id,
        mailbox_id: mailbox.id,
        event_type: 'replied',
        email_step: associatedStep,
        is_automated: false,
        idempotency_key: `imap-reply:${messageId}`,
        occurred_at: receivedAt,
        metadata: {
          classification: classificationResult.classification,
          variant_code: matchedScheduled?.variant_code ?? null,
          subject,
        },
      });
      broadcastToOrg(organizationId, 'analytics:updated', {
        event: 'replied',
        campaignId: effectiveCampaignId,
        leadId: lead.id,
      });

      // Always notify Discord when any genuine human prospect replies
      await sendDiscordNotification(organizationId, {
        type:
          classificationResult.classification === 'Meeting request'
            ? 'meeting_request'
            : isHot
            ? 'interested_reply'
            : 'inbound_reply',
        title: `New Reply (${classificationResult.classification}): ${lead.company_name || lead.email}`,
        message: bodyText.slice(0, 600),
        fields: [
          { name: 'Prospect', value: `${lead.first_name} ${lead.last_name} (${lead.email})`, inline: true },
          { name: 'Company', value: lead.company_name || 'Unknown', inline: true },
          { name: 'AI Confidence', value: `${classificationResult.confidence}%`, inline: true },
          { name: 'Subject', value: subject.slice(0, 120), inline: false },
        ],
      }).catch(() => {});

      if (isHot || ['Objection', 'Not interested'].includes(classificationResult.classification)) {
        runAutoLearnCycle(organizationId).catch(() => {});
      }
    }

    if (classificationResult.classification !== 'Out of office' && !isSoftBounceSignal) {
      const affectedEnrollments = await db.listCampaignLeadsByLead(organizationId, lead.id);
      for (const cl of affectedEnrollments) {
        await checkCampaignCompletion(organizationId, cl.campaign_id);
      }
    }
  } else {
    // Direct reply not yet linked to a lead record — still notify Discord
    await sendDiscordNotification(organizationId, {
      type: 'inbound_reply',
      title: `New Reply (${classificationResult.classification}): ${fromAddress}`,
      message: bodyText.slice(0, 600),
      fields: [
        { name: 'From', value: fromAddress, inline: true },
        { name: 'Mailbox', value: mailbox.email, inline: true },
        { name: 'Subject', value: subject.slice(0, 120), inline: false },
      ],
    }).catch(() => {});
  }

  const log = await db.logActivity({
    organization_id: organizationId,
    actor_id: null,
    entity_type: 'conversation',
    entity_id: conv.id,
    action: classificationResult.classification === 'Out of office' ? 'auto_reply_received' : 'reply_received',
    summary: `Inbound message from ${fromAddress} classified as ${classificationResult.classification} (${classificationResult.confidence}%)`,
    level: 'info',
  });

  broadcastToOrg(organizationId, 'reply:received', {
    conversationId: conv.id,
    campaignId: effectiveCampaignId,
    leadId: lead?.id ?? null,
    scheduledEmailId: associatedScheduledId,
    classification: classificationResult.classification,
    isAutoReply: classificationResult.classification === 'Out of office',
  });
  broadcastToOrg(organizationId, 'activity:logged', log);

  return {
    ingested: true,
    classification: classificationResult.classification,
    eventType: recordedEventType,
    scheduledEmailId: associatedScheduledId,
    campaignId: effectiveCampaignId,
    emailStep: associatedStep,
  };
}

export async function pollMailboxImap(organizationId: string, mailbox: Mailbox): Promise<{ ingested: number }> {
  const pass = normalizeMailboxPassword(mailbox.imap_host, decryptSecret(mailbox.imap_pass_enc));
  if (!pass) {
    throw new Error(`Mailbox ${mailbox.email} IMAP password could not be decrypted.`);
  }

  const client = new ImapFlow({
    host: mailbox.imap_host,
    port: mailbox.imap_port,
    secure: mailbox.imap_port === 993,
    auth: {
      user: mailbox.imap_user,
      pass,
    },
    logger: false,
  });

  let ingested = 0;

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const sinceDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const uids = await client.search({ since: sinceDate }, { uid: true });
      const recentUids = Array.isArray(uids) ? uids.slice(-40) : [];

      for (const uid of recentUids) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const result = await processInboundImapMessage(organizationId, mailbox, msg.source);
        if (result.ingested) ingested++;
      }
    } finally {
      lock.release();
    }

    await db.updateMailbox(organizationId, mailbox.id, {
      health_status: 'healthy',
      last_checked_at: new Date().toISOString(),
      last_error: '',
    });
    await client.logout();
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await db.updateMailbox(organizationId, mailbox.id, {
      health_status: 'error',
      last_checked_at: new Date().toISOString(),
      last_error: errMsg,
    });
    await sendDiscordNotification(organizationId, {
      type: 'mailbox_error',
      title: `IMAP Sync Failure: ${mailbox.email}`,
      message: errMsg,
    }).catch(() => {});
    try {
      client.close();
    } catch {
      // ignore
    }
    throw err;
  }

  return { ingested };
}
