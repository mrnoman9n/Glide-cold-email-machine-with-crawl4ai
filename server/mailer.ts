import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { classifyInboundReply, runAutoLearnCycle } from './ai.ts';
import { decryptSecret } from './crypto.ts';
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

export async function sendMailViaSmtp(input: {
  mailbox: Mailbox;
  toEmail: string;
  subject: string;
  bodyText: string;
  unsubscribeToken?: string;
  scheduledEmailId?: string;
  trackOpens?: boolean;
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

  const htmlParagraphs = input.bodyText
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px 0;line-height:1.55;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');

  const unsubHtml = unsubUrl
    ? `<p style="margin-top:24px;font-size:12px;color:#64748b;">If you'd rather not hear from us again, <a href="${unsubUrl}" style="color:#64748b;text-decoration:underline;">unsubscribe here</a>.</p>`
    : '';

  const trackingPixel =
    input.trackOpens && input.scheduledEmailId
      ? `<img src="${baseUrl}/api/track/open/${input.scheduledEmailId}.png" width="1" height="1" alt="" style="display:none;" />`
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
      // Fetch recent messages from the last 7 days
      const sinceDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const uids = await client.search({ since: sinceDate }, { uid: true });
      const recentUids = Array.isArray(uids) ? uids.slice(-40) : [];

      for (const uid of recentUids) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;

        const parsed = await simpleParser(msg.source);
        const fromAddress = (parsed.from?.value?.[0]?.address || '').trim().toLowerCase();
        if (!fromAddress || fromAddress === mailbox.email.toLowerCase()) continue;

        const messageId = parsed.messageId || `imap-${mailbox.id}-${uid}`;
        const inReplyTo = parsed.inReplyTo || '';
        const subject = parsed.subject || '(No Subject)';
        const bodyText = (parsed.text || parsed.html || '').replace(/<[^>]+>/g, ' ').trim();
        const bodyHtml = typeof parsed.html === 'string' ? parsed.html : '';
        const receivedAt = (parsed.date || new Date()).toISOString();

        // Check if this sender belongs to an existing lead or is a bounce notice
        const isMailerDaemon = /mailer-daemon|postmaster/i.test(fromAddress) || /undeliverable|delivery status notification|550 5\.1\.1/i.test(`${subject} ${bodyText}`);

        let lead = await db.findLeadByEmail(organizationId, fromAddress);
        if (!lead && isMailerDaemon) {
          // Try extracting bounced recipient email from DSN body
          const emailMatch = bodyText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
          for (const candidate of emailMatch) {
            const norm = candidate.toLowerCase();
            if (norm !== mailbox.email.toLowerCase() && !norm.includes('mailer-daemon')) {
              const found = await db.findLeadByEmail(organizationId, norm);
              if (found) {
                lead = found;
                break;
              }
            }
          }
        }

        // Only ingest conversations tied to tracked leads or direct replies to mailbox
        if (!lead && !inReplyTo) continue;

        const conv = await db.findOrCreateConversation(organizationId, {
          prospect_email: lead ? lead.email : fromAddress,
          prospect_name: lead ? `${lead.first_name} ${lead.last_name}`.trim() || lead.company_name || lead.email : parsed.from?.value?.[0]?.name || fromAddress,
          lead_id: lead?.id || null,
          mailbox_id: mailbox.id,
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

        if (added.duplicate) continue;
        ingested++;

        // Classify via Reply Classification Agent
        let classificationResult = {
          classification: (isMailerDaemon ? 'Bounce' : 'Other') as Awaited<ReturnType<typeof classifyInboundReply>>['classification'],
          confidence: isMailerDaemon ? 99 : 60,
          reason: isMailerDaemon ? 'Detected delivery status notification.' : 'Pending AI classification.',
        };

        try {
          classificationResult = await classifyInboundReply(organizationId, {
            fromEmail: fromAddress,
            subject,
            bodyText,
          });
        } catch {
          // Keep fallback classification if AI unavailable
        }

        await db.updateConversation(organizationId, conv.id, {
          classification: classificationResult.classification,
          classification_confidence: classificationResult.confidence,
          classification_reason: classificationResult.reason,
          is_read: false,
          last_message_at: receivedAt,
        });

        if (lead) {
          if (classificationResult.classification === 'Bounce') {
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
              scheduled_email_id: null,
              campaign_id: conv.campaign_id,
              lead_id: lead.id,
              mailbox_id: mailbox.id,
              event_type: 'bounced',
              metadata: { subject },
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
          } else if (classificationResult.classification === 'Unsubscribe') {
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
              scheduled_email_id: null,
              campaign_id: conv.campaign_id,
              lead_id: lead.id,
              mailbox_id: mailbox.id,
              event_type: 'unsubscribed',
              metadata: { subject },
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
            const isHot = ['Interested', 'Positive', 'Meeting request'].includes(classificationResult.classification);
            await db.updateLead(organizationId, lead.id, { outreach_status: isHot ? 'interested' : 'replied' });
            await db.markLeadCampaignsStatusByLead(organizationId, lead.id, 'replied');
            await db.cancelPendingEmailsForLead(organizationId, lead.id);
            await db.recordEmailEvent({
              organization_id: organizationId,
              scheduled_email_id: null,
              campaign_id: conv.campaign_id,
              lead_id: lead.id,
              mailbox_id: mailbox.id,
              event_type: 'replied',
              metadata: { classification: classificationResult.classification },
            });

            // Always notify Discord when any prospect replies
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
          const affectedEnrollments = await db.listCampaignLeadsByLead(organizationId, lead.id);
          for (const cl of affectedEnrollments) {
            await checkCampaignCompletion(organizationId, cl.campaign_id);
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
          action: 'reply_received',
          summary: `Inbound message from ${fromAddress} classified as ${classificationResult.classification} (${classificationResult.confidence}%)`,
          level: 'info',
        });

        broadcastToOrg(organizationId, 'reply:received', {
          conversationId: conv.id,
          classification: classificationResult.classification,
        });
        broadcastToOrg(organizationId, 'activity:logged', log);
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
