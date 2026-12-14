import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  ENV_GEMINI_KEY_ID,
  generateAndScoreVariations,
  generateCampaignInsights,
  hasAvailableGeminiKey,
  indexKnowledgeEntry,
  PROVIDER_DEFAULT_BASE_URLS,
  retrieveRelevantKnowledge,
  runAutoLearnCycle,
  SUGGESTED_MODELS_BY_PROVIDER,
  testAgentPrompt,
  testGeminiApiKey,
  toSafeGeminiKey,
  verifyAgentModels,
} from './server/ai.ts';
import crypto from 'node:crypto';
import {
  canDecryptSecret,
  decryptSecret,
  encryptSecret,
  generateSessionToken,
  hashPassword,
  hashToken,
  isEncryptionKeyConfigured,
  newId,
  parseSessionCookie,
  verifyPassword,
  verifyTrackingToken,
  validateSafeRedirectUrl,
} from './server/crypto.ts';
import { db, getDatabaseStatus, initSupabaseIfAvailable, saveRuntimeSupabaseConfig } from './server/db.ts';
import { getDiscordWebhookUrl, sendDiscordNotification } from './server/discord.ts';
import {
  normalizeMailboxPassword,
  pollMailboxImap,
  sendMailViaSmtp,
  testImapConnection,
  testSmtpConnection,
} from './server/mailer.ts';
import {
  getCrawl4AIConfig,
  normalizeCrawl4AIBaseUrl,
  researchLeadWebsite,
  testCrawl4AIConnection,
} from './server/research.ts';
import { buildResearchDashboardData, runResearchWorkerCycle, triggerResearchWorker } from './server/researchWorker.ts';
import type {
  AgentProviderSetting,
  AIProvider,
  AnalyticsDateRangeInfo,
  AnalyticsDateRangePreset,
  Conversation,
  KnowledgeEntry,
  Lead,
  LearningInsight,
  SafeMailbox,
  SafeUser,
  User,
} from './server/types.ts';
import { attachWebSocketServer, broadcastToOrg, getConnectedClientCount, registerBroadcastListener } from './server/ws.ts';
import { isValidIanaTimezone, parseNormalizedTime24h } from './server/timezone.ts';
import {
  checkCampaignCompletion,
  computeCapacityAwareSendSlot,
  enqueueLeadResearchIfNeeded,
  enrollLeadsIntoCampaignWithDedup,
  launchCampaignLeads,
  pauseCampaignExecution,
  recalculatePendingCampaignSchedules,
  retryAllFailedInCampaign,
  retryCampaignLeadExecution,
  runWorkerTick,
  startAutonomousWorker,
  stopCampaignExecution,
  triggerAsyncWorkerTick,
} from './server/worker.ts';

interface AuthedRequest extends Request {
  user?: User & { organization_name: string };
}

function toSafeUser(u: User & { organization_name: string }): SafeUser {
  return {
    id: u.id,
    organization_id: u.organization_id,
    email: u.email,
    full_name: u.full_name,
    role: u.role,
    organization_name: u.organization_name,
    created_at: u.created_at,
  };
}

function toSafeMailbox(m: Awaited<ReturnType<typeof db.listMailboxes>>[number]): SafeMailbox {
  const { smtp_pass_enc, imap_pass_enc, ...rest } = m;
  const smtpOk = canDecryptSecret(smtp_pass_enc);
  const imapOk = canDecryptSecret(imap_pass_enc);
  const decryptMismatch = (Boolean(smtp_pass_enc) && !smtpOk) || (Boolean(imap_pass_enc) && !imapOk);
  return {
    ...rest,
    health_status: decryptMismatch ? 'error' : rest.health_status,
    last_error: decryptMismatch
      ? 'Stored mailbox password could not be decrypted under the current ENCRYPTION_KEY. Re-enter the mailbox password or restore ENCRYPTION_KEY.'
      : rest.last_error,
    has_smtp_password: smtpOk,
    has_imap_password: imapOk,
  };
}

const SESSION_COOKIE_NAME = 'glide_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

function isSecureRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || fwdProto.includes('https');
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function passesCookieCsrfCheck(req: Request): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    return true;
  }
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  const origin = String(req.headers.origin || '').trim();
  const referer = String(req.headers.referer || '').trim();
  const source = origin || referer;
  if (!source || !host) return false;
  try {
    return new URL(source).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieToken = !bearerToken ? parseSessionCookie(req.headers.cookie, SESSION_COOKIE_NAME) : '';
    const token = bearerToken || cookieToken;
    if (!token) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!bearerToken && cookieToken && !passesCookieCsrfCheck(req)) {
      res.status(403).json({ error: 'Cross-site request rejected.' });
      return;
    }
    const user = await db.findSessionUser(hashToken(token));
    if (!user) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Authentication check failed.' });
  }
}

function requireAdminOrOwner(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || (req.user.role !== 'owner' && req.user.role !== 'admin')) {
    res.status(403).json({ error: 'Administrator or Owner role required for API key management.' });
    return;
  }
  next();
}

async function startServer() {
  await initSupabaseIfAvailable(decryptSecret);

  const app = express();
  app.set('trust proxy', true);
  app.use(
    express.json({
      limit: '6mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  const server = http.createServer(app);
  attachWebSocketServer(server);

  // ===== Public Endpoints =====
  app.get('/api/health', async (_req, res) => {
    const dbStatus = getDatabaseStatus();
    res.json({
      ok: true,
      service: 'GLIDE AI',
      database: dbStatus,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      encryptionConfigured: isEncryptionKeyConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  // One-click CAN-SPAM / UK GDPR / PECR unsubscribe endpoint
  app.get('/api/unsubscribe/:token', async (req, res) => {
    try {
      const token = String(req.params.token || '').trim();
      const scheduled = await db.findScheduledEmailByUnsubscribeToken(token);
      if (!scheduled) {
        res.status(404).send('<html><body style="font-family:sans-serif;padding:40px;background:#060913;color:#e2e8f0;"><h2>Unsubscribe link invalid or expired.</h2></body></html>');
        return;
      }
      const lead = await db.getLead(scheduled.organization_id, scheduled.lead_id);
      if (lead) {
        await db.updateLead(scheduled.organization_id, lead.id, { outreach_status: 'unsubscribed' });
        await db.markLeadCampaignsStatusByLead(scheduled.organization_id, lead.id, 'unsubscribed');
        await db.cancelPendingEmailsForLead(scheduled.organization_id, lead.id);
        await db.addSuppressionRecord(scheduled.organization_id, {
          email: lead.email,
          scope: 'global',
          campaign_id: null,
          reason: 'unsubscribe',
          source: 'one_click_link',
          notes: `Unsubscribed via Campaign ${scheduled.campaign_id}`,
        });
        await db.recordEmailEvent({
          organization_id: scheduled.organization_id,
          scheduled_email_id: scheduled.id,
          campaign_id: scheduled.campaign_id,
          lead_id: lead.id,
          mailbox_id: scheduled.mailbox_id,
          event_type: 'unsubscribed',
          metadata: { step_number: scheduled.step_number },
        });
        broadcastToOrg(scheduled.organization_id, 'lead:updated', { leadId: lead.id, outreach_status: 'unsubscribed' });
        const affectedEnrollments = await db.listCampaignLeadsByLead(scheduled.organization_id, lead.id);
        for (const cl of affectedEnrollments) {
          await checkCampaignCompletion(scheduled.organization_id, cl.campaign_id);
        }
      }
      res.send(
        '<html><body style="font-family:sans-serif;padding:48px;max-width:520px;margin:0 auto;background:#060913;color:#e2e8f0;"><h2>You have been unsubscribed</h2><p style="color:#94a3b8;line-height:1.6;">Your email address has been added to our suppression list and you will not receive any further outreach messages.</p></body></html>'
      );
    } catch {
      res.status(500).send('Unable to process unsubscribe request.');
    }
  });

  // Optional 1x1 open tracking pixel (HMAC-signed token or legacy UUID fallback)
  const TRANSPARENT_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  const AUTOMATED_OPEN_UA_RE =
    /AppleImageProxy|GoogleImageProxy|ggpht\.com|barracuda|proofpoint|mimecast|bot|crawler|spider|headless|curl|wget|outlook-ios|yahoo!|slurp/i;

  app.get('/api/track/open/:token.png', async (req, res) => {
    try {
      const rawToken = decodeURIComponent(String(req.params.token || '').trim());
      let scheduledId = '';
      if (rawToken.includes('.')) {
        const verified = verifyTrackingToken(rawToken);
        if (verified && verified.startsWith('open:')) {
          scheduledId = verified.slice('open:'.length);
        }
      } else if (/^[0-9a-f-]{16,}$/i.test(rawToken)) {
        // Legacy unsigned ID backward compatibility
        scheduledId = rawToken;
      }

      if (scheduledId) {
        const scheduled = await db.findScheduledEmailById(scheduledId);
        if (scheduled) {
          const campaign = await db.getCampaign(scheduled.organization_id, scheduled.campaign_id);
          if (campaign?.track_opens) {
            const ua = String(req.headers['user-agent'] || '');
            const isAutomated = AUTOMATED_OPEN_UA_RE.test(ua);
            const bucket = Math.floor(Date.now() / 15000);
            const uaDigest = crypto.createHash('sha1').update(ua).digest('hex').slice(0, 8);
            const ev = await db.recordEmailEvent({
              organization_id: scheduled.organization_id,
              scheduled_email_id: scheduled.id,
              campaign_id: scheduled.campaign_id,
              lead_id: scheduled.lead_id,
              mailbox_id: scheduled.mailbox_id,
              event_type: 'opened',
              email_step: scheduled.step_number,
              is_automated: isAutomated,
              idempotency_key: `open:${scheduled.id}:${bucket}:${uaDigest}`,
              metadata: {
                step_number: scheduled.step_number,
                variant_code: scheduled.variant_code,
                user_agent: ua.slice(0, 200),
                proxy_suspected: isAutomated,
                estimated_open: true,
              },
            });
            if (!ev.deduplicated) {
              broadcastToOrg(scheduled.organization_id, 'email:opened', {
                campaignId: scheduled.campaign_id,
                leadId: scheduled.lead_id,
                scheduledEmailId: scheduled.id,
                isAutomated,
              });
              broadcastToOrg(scheduled.organization_id, 'analytics:updated', {
                event: 'opened',
                campaignId: scheduled.campaign_id,
                leadId: scheduled.lead_id,
              });
            }
          }
        }
      }
    } catch {
      // Never fail pixel response
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(TRANSPARENT_PNG);
  });

  // Signed click tracking redirect backed strictly by server-side tracked_links table (no arbitrary ?url= open redirects)
  const AUTOMATED_CLICK_UA_RE = /barracuda|proofpoint|mimecast|safelinks|bot|crawler|spider|scanner|headless/i;
  app.get('/api/track/click/:token', async (req, res) => {
    try {
      const rawToken = decodeURIComponent(String(req.params.token || '').trim());
      const verified = verifyTrackingToken(rawToken);
      if (!verified || !verified.startsWith('click:')) {
        res.status(400).send('Invalid or tampered tracking link.');
        return;
      }
      const linkKey = verified.slice('click:'.length);
      const link = await db.getTrackedLinkByTokenHash(hashToken(linkKey));
      if (!link) {
        res.status(404).send('Tracked link not found.');
        return;
      }
      const safeDest = validateSafeRedirectUrl(link.destination_url);
      if (!safeDest) {
        res.status(400).send('Destination URL failed safety validation.');
        return;
      }
      const scheduled = await db.findScheduledEmailById(link.scheduled_email_id);
      const ua = String(req.headers['user-agent'] || '');
      const isAutomated = AUTOMATED_CLICK_UA_RE.test(ua);
      const bucket = Math.floor(Date.now() / 15000);
      const ev = await db.recordEmailEvent({
        organization_id: link.organization_id,
        scheduled_email_id: link.scheduled_email_id,
        campaign_id: link.campaign_id,
        lead_id: link.lead_id,
        mailbox_id: scheduled?.mailbox_id ?? null,
        event_type: 'clicked',
        email_step: scheduled?.step_number ?? null,
        is_automated: isAutomated,
        idempotency_key: `click:${link.id}:${bucket}`,
        metadata: {
          link_id: link.id,
          destination_url: safeDest,
          step_number: scheduled?.step_number ?? null,
          variant_code: scheduled?.variant_code ?? null,
          user_agent: ua.slice(0, 200),
          scanner_suspected: isAutomated,
        },
      });
      if (!ev.deduplicated) {
        broadcastToOrg(link.organization_id, 'email:clicked', {
          campaignId: link.campaign_id,
          leadId: link.lead_id,
          scheduledEmailId: link.scheduled_email_id,
          destinationUrl: safeDest,
        });
        broadcastToOrg(link.organization_id, 'analytics:updated', {
          event: 'clicked',
          campaignId: link.campaign_id,
          leadId: link.lead_id,
        });
      }
      res.redirect(302, safeDest);
    } catch {
      res.status(500).send('Unable to process tracking redirect.');
    }
  });

  // Signed webhook receiver for confirmed delivery, hard/soft bounces, and spam complaints
  app.post('/api/webhooks/email/:provider', async (req, res) => {
    try {
      const configuredSecret = process.env.EMAIL_WEBHOOK_SECRET?.trim() || '';
      if (!configuredSecret) {
        res.status(503).json({ error: 'EMAIL_WEBHOOK_SECRET is not configured on the server.' });
        return;
      }

      const authBearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      const headerSecret = String(req.headers['x-webhook-secret'] || '').trim();
      const sigHeader = String(req.headers['x-webhook-signature'] || '').trim().replace(/^sha256=/i, '');
      const rawBuf = (req as Request & { rawBody?: Buffer }).rawBody || Buffer.from(JSON.stringify(req.body || {}));

      const safeEqualStr = (a: string, b: string) => {
        if (!a || !b) return false;
        const ba = Buffer.from(a, 'utf8');
        const bb = Buffer.from(b, 'utf8');
        return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
      };

      const expectedHmac = crypto.createHmac('sha256', configuredSecret).update(rawBuf).digest('hex');
      const authorized =
        safeEqualStr(authBearer, configuredSecret) ||
        safeEqualStr(headerSecret, configuredSecret) ||
        safeEqualStr(sigHeader.toLowerCase(), expectedHmac.toLowerCase());

      if (!authorized) {
        res.status(401).json({ error: 'Invalid or missing webhook signature.' });
        return;
      }

      const provider = String(req.params.provider || 'generic').toLowerCase().trim();
      const bodyAny = req.body as Record<string, unknown> | Array<Record<string, unknown>>;
      const rawEvents: Array<Record<string, unknown>> = Array.isArray(bodyAny)
        ? bodyAny
        : Array.isArray((bodyAny as Record<string, unknown>)?.events)
        ? ((bodyAny as Record<string, unknown>).events as Array<Record<string, unknown>>)
        : [bodyAny as Record<string, unknown>];

      let processed = 0;
      let deduplicatedCount = 0;

      for (const item of rawEvents) {
        const rawType = String(item.event_type || item.event || item.type || '').toLowerCase().trim();
        const bounceKind = String(item.bounce_type || item.classification || '').toLowerCase().trim();
        let eventType: 'delivered' | 'bounced' | 'soft_bounced' | 'complained' | 'opened' | 'clicked' | null = null;
        if (rawType === 'delivered' || rawType === 'delivery') eventType = 'delivered';
        else if (rawType === 'soft_bounce' || rawType === 'soft_bounced' || rawType === 'deferred' || (rawType === 'bounce' && bounceKind === 'soft')) {
          eventType = 'soft_bounced';
        } else if (rawType === 'bounce' || rawType === 'bounced' || rawType === 'hard_bounce') eventType = 'bounced';
        else if (rawType === 'complaint' || rawType === 'complained' || rawType === 'spam' || rawType === 'spam_complaint') eventType = 'complained';
        else if (rawType === 'open' || rawType === 'opened') eventType = 'opened';
        else if (rawType === 'click' || rawType === 'clicked') eventType = 'clicked';
        if (!eventType) continue;

        const scheduledEmailId = typeof item.scheduled_email_id === 'string' ? item.scheduled_email_id.trim() : '';
        const messageId = typeof item.message_id === 'string' ? item.message_id.trim() : '';
        const recipientEmail = String(item.email || item.recipient || '').trim().toLowerCase();
        const occurredAt = typeof item.occurred_at === 'string' ? item.occurred_at : new Date().toISOString();
        const providerEventId = typeof item.event_id === 'string' ? item.event_id.trim() : typeof item.id === 'string' ? item.id.trim() : '';

        let scheduled = scheduledEmailId
          ? await db.findScheduledEmailById(scheduledEmailId)
          : messageId
          ? await db.findScheduledEmailByMessageIdGlobal(messageId)
          : null;

        let orgId = scheduled?.organization_id || '';
        let leadId = scheduled?.lead_id || null;
        let campaignId = scheduled?.campaign_id || null;
        let mailboxId = scheduled?.mailbox_id || null;

        if (!orgId && recipientEmail) {
          const matchedLeads = await db.findLeadsByEmailGlobal(recipientEmail);
          if (matchedLeads.length > 0) {
            orgId = matchedLeads[0].organization_id;
            leadId = matchedLeads[0].id;
          }
        }
        if (!orgId) continue;

        const idempKey = providerEventId
          ? `webhook:${provider}:${providerEventId}`
          : `webhook:${provider}:${eventType}:${scheduled?.id || leadId || recipientEmail}:${occurredAt}`;

        const ev = await db.recordEmailEvent({
          organization_id: orgId,
          scheduled_email_id: scheduled?.id ?? null,
          campaign_id: campaignId,
          lead_id: leadId,
          mailbox_id: mailboxId,
          event_type: eventType,
          email_step: scheduled?.step_number ?? null,
          idempotency_key: idempKey,
          occurred_at: occurredAt,
          metadata: {
            provider,
            delivery_confirmed: eventType === 'delivered',
            reason: item.reason || item.description || item.smtp_code || '',
            recipient: recipientEmail || undefined,
            message_id: messageId || undefined,
          },
        });

        if (ev.deduplicated) {
          deduplicatedCount++;
          continue;
        }
        processed++;

        if (leadId) {
          if (eventType === 'bounced') {
            await db.updateLead(orgId, leadId, { outreach_status: 'bounced' });
            await db.markLeadCampaignsStatusByLead(orgId, leadId, 'bounced');
            await db.cancelPendingEmailsForLead(orgId, leadId);
            const leadRec = await db.getLead(orgId, leadId);
            if (leadRec) {
              await db.addSuppressionRecord(orgId, {
                email: leadRec.email,
                scope: 'global',
                campaign_id: null,
                reason: 'bounce',
                source: `webhook_${provider}`,
                notes: String(item.reason || 'Confirmed hard bounce webhook'),
              });
            }
            const enrollments = await db.listCampaignLeadsByLead(orgId, leadId);
            for (const cl of enrollments) await checkCampaignCompletion(orgId, cl.campaign_id);
          } else if (eventType === 'complained') {
            await db.updateLead(orgId, leadId, { outreach_status: 'suppressed' });
            await db.markLeadCampaignsStatusByLead(orgId, leadId, 'suppressed');
            await db.cancelPendingEmailsForLead(orgId, leadId);
            const leadRec = await db.getLead(orgId, leadId);
            if (leadRec) {
              await db.addSuppressionRecord(orgId, {
                email: leadRec.email,
                scope: 'global',
                campaign_id: null,
                reason: 'complaint',
                source: `webhook_${provider}`,
                notes: String(item.reason || 'Spam complaint webhook'),
              });
            }
            const enrollments = await db.listCampaignLeadsByLead(orgId, leadId);
            for (const cl of enrollments) await checkCampaignCompletion(orgId, cl.campaign_id);
          }
        }

        const wsEvent =
          eventType === 'delivered'
            ? 'email:delivered'
            : eventType === 'bounced'
            ? 'email:bounced'
            : eventType === 'opened'
            ? 'email:opened'
            : eventType === 'clicked'
            ? 'email:clicked'
            : 'analytics:updated';
        broadcastToOrg(orgId, wsEvent, {
          campaignId,
          leadId,
          scheduledEmailId: scheduled?.id ?? null,
          eventType,
        });
        broadcastToOrg(orgId, 'analytics:updated', {
          event: eventType,
          campaignId,
          leadId,
        });
      }

      res.json({ ok: true, processed, deduplicated: deduplicatedCount });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Webhook processing failed.' });
    }
  });

  // Vercel / external cron hook
  app.post('/api/cron/tick', async (req, res) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (cronSecret) {
      const provided = req.headers.authorization?.replace('Bearer ', '').trim();
      if (provided !== cronSecret) {
        res.status(401).json({ error: 'Unauthorized cron tick.' });
        return;
      }
    }
    const result = await runWorkerTick(true);
    res.json({ ok: true, ...result });
  });

  // ===== Authentication Routes =====
  app.get('/api/auth/status', async (_req, res) => {
    const hasUsers = await db.hasAnyUsers();
    res.json({
      hasUsers,
      passcodeConfigured: Boolean(process.env.ADMIN_PASSCODE?.trim()),
    });
  });

  app.post('/api/auth/setup', async (req, res) => {
    try {
      const hasUsers = await db.hasAnyUsers();
      if (hasUsers) {
        res.status(403).json({ error: 'Workspace already initialized. Please sign in.' });
        return;
      }
      const { orgName, fullName, email, password } = req.body as {
        orgName?: string;
        fullName?: string;
        email?: string;
        password?: string;
      };
      if (!email || !email.includes('@') || !password || password.length < 8 || !fullName?.trim()) {
        res.status(400).json({ error: 'Provide full name, valid email, and password (minimum 8 characters).' });
        return;
      }

      const { org, user } = await db.createOrganizationWithOwner({
        orgName: orgName?.trim() || 'GLIDE Media',
        fullName: fullName.trim(),
        email: email.trim().toLowerCase(),
        passwordHash: hashPassword(password),
      });

      const { rawToken, tokenHash } = generateSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      await db.createSession(user.id, org.id, tokenHash, expiresAt);
      setSessionCookie(req, res, rawToken);

      res.json({
        token: rawToken,
        user: toSafeUser({ ...user, organization_name: org.name }),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Workspace setup failed.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      const user = await db.findUserByEmail(email);
      if (!user || !user.is_active) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
      const envPasscode = process.env.ADMIN_PASSCODE?.trim();
      const passcodeMatch = Boolean(envPasscode && user.role === 'owner' && password === envPasscode);
      if (!passcodeMatch && !verifyPassword(password, user.password_hash)) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }

      const { rawToken, tokenHash } = generateSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      await db.createSession(user.id, user.organization_id, tokenHash, expiresAt);
      setSessionCookie(req, res, rawToken);

      res.json({
        token: rawToken,
        user: toSafeUser(user),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Sign-in failed.' });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieToken = parseSessionCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (bearerToken) {
      await db.deleteSession(hashToken(bearerToken));
    }
    if (cookieToken && cookieToken !== bearerToken) {
      await db.deleteSession(hashToken(cookieToken));
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    res.json({ user: toSafeUser(req.user!) });
  });

  app.get('/api/auth/ws-token', requireAuth, async (req: AuthedRequest, res) => {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieToken = !bearerToken ? parseSessionCookie(req.headers.cookie, SESSION_COOKIE_NAME) : '';
    const token = bearerToken || cookieToken;
    res.json({ token });
  });

  // ===== Overview & Analytics =====
  const overviewCache = new Map<string, { ts: number; data: unknown }>();
  const OVERVIEW_CACHE_TTL_MS = 5000;
  registerBroadcastListener((orgId, event) => {
    if (!event.startsWith('research:')) {
      for (const k of overviewCache.keys()) {
        if (k === orgId || k.startsWith(`${orgId}:`)) {
          overviewCache.delete(k);
        }
      }
    }
  });

  function parseAnalyticsDateRange(query: Record<string, unknown>): AnalyticsDateRangeInfo {
    const rawRange = typeof query.range === 'string' ? query.range.trim().toLowerCase() : 'all';
    const validRanges: AnalyticsDateRangePreset[] = ['today', '7d', '30d', 'all', 'custom'];
    const range: AnalyticsDateRangePreset = validRanges.includes(rawRange as AnalyticsDateRangePreset)
      ? (rawRange as AnalyticsDateRangePreset)
      : 'all';

    const todayStr = new Date().toISOString().slice(0, 10);
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;

    if (range === 'today') {
      return {
        range: 'today',
        startDate: todayStr,
        endDate: todayStr,
        startIso: `${todayStr}T00:00:00.000Z`,
        endIso: `${todayStr}T23:59:59.999Z`,
        label: 'Today',
      };
    }
    if (range === '7d') {
      const startDate = new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10);
      return {
        range: '7d',
        startDate,
        endDate: todayStr,
        startIso: `${startDate}T00:00:00.000Z`,
        endIso: `${todayStr}T23:59:59.999Z`,
        label: 'Last 7 days',
      };
    }
    if (range === '30d') {
      const startDate = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
      return {
        range: '30d',
        startDate,
        endDate: todayStr,
        startIso: `${startDate}T00:00:00.000Z`,
        endIso: `${todayStr}T23:59:59.999Z`,
        label: 'Last 30 days',
      };
    }
    if (range === 'custom') {
      let s = typeof query.startDate === 'string' && isoDateRe.test(query.startDate.trim()) ? query.startDate.trim() : '';
      let e = typeof query.endDate === 'string' && isoDateRe.test(query.endDate.trim()) ? query.endDate.trim() : '';
      if (s && !e) e = todayStr;
      if (!s && e) s = e;
      if (s && e) {
        if (s > e) {
          const tmp = s;
          s = e;
          e = tmp;
        }
        return {
          range: 'custom',
          startDate: s,
          endDate: e,
          startIso: `${s}T00:00:00.000Z`,
          endIso: `${e}T23:59:59.999Z`,
          label: `${s} to ${e}`,
        };
      }
    }
    return {
      range: 'all',
      startDate: null,
      endDate: null,
      startIso: null,
      endIso: null,
      label: 'All time',
    };
  }

  app.get('/api/analytics/badges', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const badges = await db.getSidebarBadgesData(req.user!.organization_id);
      res.json(badges);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load badges.' });
    }
  });

  app.get('/api/analytics/overview', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const dateRange = parseAnalyticsDateRange(req.query as Record<string, unknown>);
      const cacheKey = `${orgId}:${dateRange.range}:${dateRange.startDate || ''}:${dateRange.endDate || ''}`;
      const forceFresh = req.query.fresh === '1';
      const cached = !forceFresh ? overviewCache.get(cacheKey) : undefined;
      if (cached && Date.now() - cached.ts < OVERVIEW_CACHE_TTL_MS) {
        res.json(cached.data);
        return;
      }

      const [light, activity, jobs, notifications, geminiConfigured] = await Promise.all([
        db.getOverviewLightData(orgId),
        db.listActivityLogs(orgId, 25),
        db.listRecentJobs(orgId, 20),
        db.listNotifications(orgId, 20),
        hasAvailableGeminiKey(orgId),
      ]);

      const { campaigns, mailboxes, events: allEvents, scheduledSlim, conversations: allConversations, leadCountsByCampaign } = light;
      const inRange = (iso: string | null | undefined): boolean => {
        if (!dateRange.startIso && !dateRange.endIso) return true;
        if (!iso) return false;
        if (dateRange.startIso && iso < dateRange.startIso) return false;
        if (dateRange.endIso && iso > dateRange.endIso) return false;
        return true;
      };

      const events = allEvents.filter((e) => inRange(e.occurred_at || e.created_at));
      const conversations = allConversations.filter((c) => inRange(c.last_message_at || c.created_at));
      const scheduledInRange = scheduledSlim.filter((s) => {
        if (!dateRange.startIso && !dateRange.endIso) return true;
        const ts = s.status === 'sent' ? s.sent_at || s.updated_at : s.status === 'pending' ? s.scheduled_for_utc : s.updated_at;
        return inRange(ts);
      });

      const variantPerformance = await db.getVariantPerformance(orgId, {
        scheduled: scheduledInRange,
        events,
        conversations,
      });

      const scheduledToLead = new Map(scheduledSlim.map((s) => [s.id, s.lead_id]));
      const resolveLeadId = (ev: (typeof events)[number]): string | null =>
        ev.lead_id || (ev.scheduled_email_id ? scheduledToLead.get(ev.scheduled_email_id) || null : null);

      const acceptedEvents = events.filter((e) => e.event_type === 'accepted' || e.event_type === 'sent');
      const confirmedDeliveredEvents = events.filter((e) => e.event_type === 'delivered');
      const failedEvents = events.filter((e) => e.event_type === 'failed');
      const openEvents = events.filter((e) => e.event_type === 'opened');
      const clickEvents = events.filter((e) => e.event_type === 'clicked');
      const humanReplyEvents = events.filter((e) => e.event_type === 'replied' && !e.is_automated);
      const autoReplyOooEvents = events.filter((e) => e.event_type === 'auto_replied');
      const hardBounceEvents = events.filter((e) => e.event_type === 'bounced');
      const softBounceEvents = events.filter((e) => e.event_type === 'soft_bounced');
      const complaintEvents = events.filter((e) => e.event_type === 'complained');
      const meetingBookedEvents = events.filter((e) => e.event_type === 'meeting_booked');

      const sentScheduledCount = scheduledInRange.filter((s) => s.status === 'sent').length;
      const emailsAccepted = acceptedEvents.length > 0 ? acceptedEvents.length : sentScheduledCount;
      const emailsSent = emailsAccepted;
      const emailsDeliveredConfirmed = new Set(
        confirmedDeliveredEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)
      ).size;
      const emailsDelivered = emailsDeliveredConfirmed;
      const hardBounces = new Set(hardBounceEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)).size;
      const softBounces = new Set(softBounceEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)).size;
      const spamComplaints = new Set(complaintEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)).size;
      const emailsBounced = hardBounces;

      const sentLeadSet = new Set<string>();
      for (const s of scheduledInRange) {
        if (s.status === 'sent' && s.lead_id) sentLeadSet.add(s.lead_id);
      }
      for (const ev of acceptedEvents) {
        const lid = resolveLeadId(ev);
        if (lid) sentLeadSet.add(lid);
      }
      const deliveredLeadSet = new Set<string>();
      for (const ev of confirmedDeliveredEvents) {
        const lid = resolveLeadId(ev);
        if (lid) {
          deliveredLeadSet.add(lid);
          sentLeadSet.add(lid);
        }
      }
      const hardBounceLeadSet = new Set<string>();
      for (const ev of hardBounceEvents) {
        const lid = resolveLeadId(ev);
        if (lid) hardBounceLeadSet.add(lid);
      }

      const eligibleDeliveredEmails = Math.max(emailsDeliveredConfirmed, Math.max(0, emailsAccepted - hardBounces));
      const nonBouncedSentRecipients = Array.from(sentLeadSet).filter((lid) => !hardBounceLeadSet.has(lid)).length;
      const eligibleDeliveredRecipients = Math.max(
        deliveredLeadSet.size,
        nonBouncedSentRecipients > 0 ? nonBouncedSentRecipients : Math.max(0, emailsAccepted - hardBounces)
      );

      const uniqueOpensEstimated = new Set(openEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)).size;
      const totalOpens = openEvents.length;
      const uniqueClicks = new Set(clickEvents.map((e) => e.scheduled_email_id || e.lead_id || e.id)).size;
      const totalClicks = clickEvents.length;

      const humanConvs = conversations.filter((c) => !['Bounce', 'Out of office'].includes(c.classification));
      const humanReplyRecipientSet = new Set<string>();
      const positiveRecipientSet = new Set<string>();
      const negativeRecipientSet = new Set<string>();
      const neutralRecipientSet = new Set<string>();
      const bookedMeetingSet = new Set<string>();

      for (const c of humanConvs) {
        const rKey = c.lead_id || c.prospect_email || c.id;
        humanReplyRecipientSet.add(rKey);
        if (['Interested', 'Positive', 'Meeting request'].includes(c.classification)) {
          positiveRecipientSet.add(rKey);
        } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(c.classification)) {
          negativeRecipientSet.add(rKey);
        } else {
          neutralRecipientSet.add(rKey);
        }
        if (c.meeting_booked) {
          bookedMeetingSet.add(c.id);
        }
      }
      for (const ev of humanReplyEvents) {
        const lid = resolveLeadId(ev);
        humanReplyRecipientSet.add(lid || ev.id);
      }
      for (const ev of meetingBookedEvents) {
        const convRef = typeof ev.metadata?.conversation_id === 'string' ? ev.metadata.conversation_id : '';
        bookedMeetingSet.add(convRef || resolveLeadId(ev) || ev.id);
      }

      const humanReplies = humanReplyRecipientSet.size;
      const autoRepliesOoo = Math.max(
        autoReplyOooEvents.length,
        conversations.filter((c) => c.classification === 'Out of office').length
      );
      const positiveReplies = positiveRecipientSet.size;
      const negativeReplies = negativeRecipientSet.size;
      const neutralReplies = neutralRecipientSet.size;
      const meetingsRequested = conversations.filter((c) => c.classification === 'Meeting request').length;
      const meetingsBooked = bookedMeetingSet.size;

      const deliveryRate = emailsAccepted > 0 ? Number(((emailsDeliveredConfirmed / emailsAccepted) * 100).toFixed(1)) : 0;
      const bounceRate = emailsAccepted > 0 ? Number(((emailsBounced / emailsAccepted) * 100).toFixed(1)) : 0;
      const openRate = eligibleDeliveredEmails > 0 ? Number(((uniqueOpensEstimated / eligibleDeliveredEmails) * 100).toFixed(1)) : 0;
      const clickRate = eligibleDeliveredEmails > 0 ? Number(((uniqueClicks / eligibleDeliveredEmails) * 100).toFixed(1)) : 0;
      const replyRate = eligibleDeliveredRecipients > 0 ? Number(((humanReplies / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;
      const positiveReplyRate =
        eligibleDeliveredRecipients > 0 ? Number(((positiveReplies / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;
      const meetingBookingRate =
        eligibleDeliveredRecipients > 0 ? Number(((meetingsBooked / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;

      // Build daily time series strictly from actual DB events & conversations in the active range
      const dayBuckets = new Map<
        string,
        {
          date: string;
          isoDate: string;
          sent: number;
          delivered: number;
          opens: number;
          clicks: number;
          replies: number;
          positiveReplies: number;
          negativeReplies: number;
          meetingsBooked: number;
          bounces: number;
        }
      >();
      const ensureDayBucket = (isoDay: string) => {
        let b = dayBuckets.get(isoDay);
        if (!b) {
          b = {
            date: isoDay.slice(5),
            isoDate: isoDay,
            sent: 0,
            delivered: 0,
            opens: 0,
            clicks: 0,
            replies: 0,
            positiveReplies: 0,
            negativeReplies: 0,
            meetingsBooked: 0,
            bounces: 0,
          };
          dayBuckets.set(isoDay, b);
        }
        return b;
      };

      const seedDays = dateRange.range === 'today' ? 1 : dateRange.range === '7d' ? 7 : dateRange.range === '30d' ? 30 : 14;
      if (dateRange.range === 'custom' && dateRange.startDate && dateRange.endDate) {
        const startMs = Date.parse(`${dateRange.startDate}T00:00:00.000Z`);
        const endMs = Date.parse(`${dateRange.endDate}T00:00:00.000Z`);
        const spanDays = Math.min(90, Math.max(1, Math.round((endMs - startMs) / 86_400_000) + 1));
        for (let i = 0; i < spanDays; i++) {
          const dt = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);
          ensureDayBucket(dt);
        }
      } else {
        for (let d = seedDays - 1; d >= 0; d--) {
          const dt = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
          ensureDayBucket(dt);
        }
      }
      for (const ev of events) {
        const day = (ev.occurred_at || ev.created_at).slice(0, 10);
        const bucket = dateRange.range === 'all' ? ensureDayBucket(day) : dayBuckets.get(day);
        if (!bucket) continue;
        if (ev.event_type === 'accepted' || ev.event_type === 'sent') bucket.sent++;
        if (ev.event_type === 'delivered') bucket.delivered++;
        if (ev.event_type === 'opened') bucket.opens++;
        if (ev.event_type === 'clicked') bucket.clicks++;
        if (ev.event_type === 'replied' && !ev.is_automated) bucket.replies++;
        if (ev.event_type === 'bounced') bucket.bounces++;
        if (ev.event_type === 'meeting_booked') bucket.meetingsBooked++;
      }
      for (const cv of humanConvs) {
        const day = (cv.last_message_at || cv.created_at).slice(0, 10);
        const bucket = dateRange.range === 'all' ? ensureDayBucket(day) : dayBuckets.get(day);
        if (!bucket) continue;
        if (['Interested', 'Positive', 'Meeting request'].includes(cv.classification)) {
          bucket.positiveReplies++;
        } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(cv.classification)) {
          bucket.negativeReplies++;
        }
      }

      const sentByCamp = new Map<string, number>();
      const deliveredByCamp = new Map<string, Set<string>>();
      const opensByCamp = new Map<string, Set<string>>();
      const bouncesByCamp = new Map<string, Set<string>>();
      const sentLeadsByCamp = new Map<string, Set<string>>();
      const deliveredLeadsByCamp = new Map<string, Set<string>>();
      const bouncedLeadsByCamp = new Map<string, Set<string>>();
      const bookedByCamp = new Map<string, Set<string>>();
      const bouncesByMb = new Map<string, number>();

      for (const e of events) {
        const cid = e.campaign_id;
        const key = e.scheduled_email_id || e.lead_id || e.id;
        const lid = resolveLeadId(e);
        if ((e.event_type === 'accepted' || e.event_type === 'sent') && cid) {
          sentByCamp.set(cid, (sentByCamp.get(cid) || 0) + 1);
          if (lid) {
            const set = sentLeadsByCamp.get(cid) || new Set<string>();
            set.add(lid);
            sentLeadsByCamp.set(cid, set);
          }
        }
        if (e.event_type === 'delivered' && cid) {
          const set = deliveredByCamp.get(cid) || new Set<string>();
          set.add(key);
          deliveredByCamp.set(cid, set);
          if (lid) {
            const lset = deliveredLeadsByCamp.get(cid) || new Set<string>();
            lset.add(lid);
            deliveredLeadsByCamp.set(cid, lset);
          }
        }
        if (e.event_type === 'opened' && cid) {
          const set = opensByCamp.get(cid) || new Set<string>();
          set.add(key);
          opensByCamp.set(cid, set);
        }
        if (e.event_type === 'bounced') {
          if (cid) {
            const set = bouncesByCamp.get(cid) || new Set<string>();
            set.add(key);
            bouncesByCamp.set(cid, set);
            if (lid) {
              const lset = bouncedLeadsByCamp.get(cid) || new Set<string>();
              lset.add(lid);
              bouncedLeadsByCamp.set(cid, lset);
            }
          }
          if (e.mailbox_id) bouncesByMb.set(e.mailbox_id, (bouncesByMb.get(e.mailbox_id) || 0) + 1);
        }
        if (e.event_type === 'meeting_booked' && cid) {
          const convRef = typeof e.metadata?.conversation_id === 'string' ? e.metadata.conversation_id : '';
          const set = bookedByCamp.get(cid) || new Set<string>();
          set.add(convRef || lid || e.id);
          bookedByCamp.set(cid, set);
        }
      }

      const repliesByCamp = new Map<string, Set<string>>();
      const posByCamp = new Map<string, Set<string>>();
      const negByCamp = new Map<string, Set<string>>();
      const repliesByMb = new Map<string, number>();
      const classificationCounts: Record<string, number> = {};
      for (const cv of conversations) {
        classificationCounts[cv.classification] = (classificationCounts[cv.classification] || 0) + 1;
        if (!['Bounce', 'Out of office'].includes(cv.classification)) {
          const rKey = cv.lead_id || cv.prospect_email || cv.id;
          if (cv.campaign_id) {
            const rset = repliesByCamp.get(cv.campaign_id) || new Set<string>();
            rset.add(rKey);
            repliesByCamp.set(cv.campaign_id, rset);
            if (['Interested', 'Positive', 'Meeting request'].includes(cv.classification)) {
              const pset = posByCamp.get(cv.campaign_id) || new Set<string>();
              pset.add(rKey);
              posByCamp.set(cv.campaign_id, pset);
            } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(cv.classification)) {
              const nset = negByCamp.get(cv.campaign_id) || new Set<string>();
              nset.add(rKey);
              negByCamp.set(cv.campaign_id, nset);
            }
            if (cv.meeting_booked) {
              const bset = bookedByCamp.get(cv.campaign_id) || new Set<string>();
              bset.add(cv.id);
              bookedByCamp.set(cv.campaign_id, bset);
            }
          }
          if (cv.mailbox_id) {
            repliesByMb.set(cv.mailbox_id, (repliesByMb.get(cv.mailbox_id) || 0) + 1);
          }
        }
      }

      const campaignBreakdown = campaigns.map((c) => {
        const cSent = sentByCamp.get(c.id) || 0;
        const cDelivered = deliveredByCamp.get(c.id)?.size || 0;
        const cOpens = opensByCamp.get(c.id)?.size || 0;
        const cBounces = bouncesByCamp.get(c.id)?.size || 0;
        const cReplies = repliesByCamp.get(c.id)?.size || 0;
        const cPositive = posByCamp.get(c.id)?.size || 0;
        const cNegative = negByCamp.get(c.id)?.size || 0;
        const cMeetings = bookedByCamp.get(c.id)?.size || 0;

        const cSentLeads = sentLeadsByCamp.get(c.id) || new Set<string>();
        const cDeliveredLeads = deliveredLeadsByCamp.get(c.id) || new Set<string>();
        const cBouncedLeads = bouncedLeadsByCamp.get(c.id) || new Set<string>();
        const cNonBouncedRecipients = Array.from(cSentLeads).filter((lid) => !cBouncedLeads.has(lid)).length;
        const cEligibleEmails = Math.max(cDelivered, Math.max(0, cSent - cBounces));
        const cEligibleRecipients = Math.max(
          cDeliveredLeads.size,
          cNonBouncedRecipients > 0 ? cNonBouncedRecipients : cEligibleEmails
        );

        return {
          id: c.id,
          name: c.name,
          status: c.status,
          leadsCount: leadCountsByCampaign.get(c.id) || 0,
          sent: cSent,
          delivered: cDelivered,
          opens: cOpens,
          replies: cReplies,
          positiveReplies: cPositive,
          negativeReplies: cNegative,
          meetingsBooked: cMeetings,
          bounces: cBounces,
          deliveryRate: cSent > 0 ? Number(((cDelivered / cSent) * 100).toFixed(1)) : 0,
          bounceRate: cSent > 0 ? Number(((cBounces / cSent) * 100).toFixed(1)) : 0,
          openRate: cEligibleEmails > 0 ? Number(((cOpens / cEligibleEmails) * 100).toFixed(1)) : 0,
          replyRate: cEligibleRecipients > 0 ? Number(((cReplies / cEligibleRecipients) * 100).toFixed(1)) : 0,
          positiveReplyRate: cEligibleRecipients > 0 ? Number(((cPositive / cEligibleRecipients) * 100).toFixed(1)) : 0,
          meetingBookingRate: cEligibleRecipients > 0 ? Number(((cMeetings / cEligibleRecipients) * 100).toFixed(1)) : 0,
        };
      });

      const mailboxBreakdown = mailboxes.map((m) => ({
        id: m.id,
        email: m.email,
        health_status: m.health_status,
        is_enabled: m.is_enabled,
        sent_today: m.sent_today,
        daily_limit: m.daily_limit,
        total_sent: m.total_sent,
        bounces: bouncesByMb.get(m.id) || 0,
        replies: repliesByMb.get(m.id) || 0,
      }));

      const totalRecipients = Array.from(leadCountsByCampaign.values()).reduce((sum, n) => sum + n, 0);
      const pendingScheduledCount = scheduledSlim.filter((s) => s.status === 'pending' || s.status === 'processing').length;
      const failedScheduledCount = scheduledInRange.filter((s) => s.status === 'failed').length;

      const payload = {
        dateRange,
        formulaDefinitions: {
          deliveryRate: 'Confirmed Delivered Emails (webhook/DSN) / Emails Sent × 100',
          bounceRate: 'Hard Bounced Emails / Emails Sent × 100',
          openRate: 'Unique Tracked Opens / Eligible Delivered Emails × 100 (estimate due to Apple MPP/proxies)',
          replyRate: 'Unique Human Replied Recipients (excluding OOO & bounces) / Eligible Delivered Recipients × 100',
          positiveReplyRate: 'Unique Positive Replied Recipients / Eligible Delivered Recipients × 100',
          meetingBookingRate: 'Explicitly Booked Meetings / Eligible Delivered Recipients × 100',
        },
        kpis: {
          totalLeads: light.totalLeads,
          totalRecipients,
          researchedLeads: light.researchedLeads,
          totalCampaigns: campaigns.length,
          activeCampaigns: campaigns.filter((c) => c.status === 'active').length,
          emailsSent,
          emailsAccepted,
          emailsDelivered,
          emailsDeliveredConfirmed,
          emailsPending: pendingScheduledCount,
          deliveryFailures: Math.max(failedEvents.length, failedScheduledCount),
          eligibleDeliveredEmails,
          eligibleDeliveredRecipients,
          deliveryRate,
          openRate,
          uniqueOpensEstimated,
          totalOpens,
          clickRate,
          uniqueClicks,
          totalClicks,
          replyRate,
          humanReplies,
          autoRepliesOoo,
          positiveReplyRate,
          positiveReplies,
          negativeReplies,
          neutralReplies,
          bounceRate,
          hardBounces,
          softBounces,
          spamComplaints,
          interestedProspects: positiveReplies,
          meetingsRequested,
          meetingsBooked,
          meetingBookingRate,
          activeMailboxes: mailboxes.filter((m) => m.is_enabled).length,
          totalMailboxes: mailboxes.length,
          scheduledEmails: pendingScheduledCount,
          openTrackingDisclaimer:
            'Open rates are estimates affected by Apple MPP, image proxies, and blocked images. SMTP acceptance differs from webhook/DSN-confirmed inbox delivery. Meetings Booked counts only explicitly confirmed bookings.',
        },
        dailyChart: Array.from(dayBuckets.values()).sort((a, b) => a.isoDate.localeCompare(b.isoDate)),
        campaignBreakdown,
        mailboxBreakdown,
        variantPerformance,
        classificationBreakdown: Object.entries(classificationCounts).map(([name, value]) => ({ name, value })),
        recentActivity: activity,
        recentJobs: jobs,
        notifications,
        systemHealth: {
          databaseDriver: getDatabaseStatus().driver,
          wsClients: getConnectedClientCount(orgId),
          geminiConfigured,
          pendingJobs: jobs.filter((j) => j.status === 'pending' || j.status === 'running').length,
          failedJobs: jobs.filter((j) => j.status === 'failed').length,
        },
      };

      overviewCache.set(cacheKey, { ts: Date.now(), data: payload });
      res.json(payload);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load analytics.' });
    }
  });

  app.post('/api/analytics/optimize', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const [leadCounts, campaigns, events, conversations, mailboxes] = await Promise.all([
        db.getLeadCounts(orgId),
        db.listCampaigns(orgId),
        db.listEmailEvents(orgId, 1000),
        db.listConversations(orgId),
        db.listMailboxes(orgId),
      ]);

      const snapshot = {
        totalLeads: leadCounts.totalLeads,
        researchedLeads: leadCounts.researchedLeads,
        campaigns: campaigns.map((c) => ({
          name: c.name,
          status: c.status,
          services: c.selected_services,
          sent: events.filter((e) => e.campaign_id === c.id && e.event_type === 'sent').length,
          replies: conversations.filter((cv) => cv.campaign_id === c.id).length,
          positive: conversations.filter(
            (cv) => cv.campaign_id === c.id && ['Interested', 'Positive', 'Meeting request'].includes(cv.classification)
          ).length,
          bounces: events.filter((e) => e.campaign_id === c.id && e.event_type === 'bounced').length,
        })),
        mailboxes: mailboxes.map((m) => ({
          email: m.email,
          health: m.health_status,
          sentToday: m.sent_today,
          dailyLimit: m.daily_limit,
          totalSent: m.total_sent,
        })),
        replyClassifications: conversations.reduce<Record<string, number>>((acc, c) => {
          acc[c.classification] = (acc[c.classification] || 0) + 1;
          return acc;
        }, {}),
      };

      const analysis = await generateCampaignInsights(orgId, snapshot);
      res.json(analysis);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Optimization analysis failed.' });
    }
  });

  // ===== Auto-Learning & A/B Variant Performance =====
  app.get('/api/learning', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const [insights, variantStats] = await Promise.all([
        db.listLearningInsights(orgId, false),
        db.getVariantPerformance(orgId),
      ]);
      res.json({ insights, variantStats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load learning rules.' });
    }
  });

  app.post('/api/learning/run', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const result = await runAutoLearnCycle(orgId);
      const variantStats = await db.getVariantPerformance(orgId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'learning',
        entity_id: 'auto_learn',
        action: 'auto_learn_cycle',
        summary: `Auto-Learning cycle extracted ${result.createdCount} new optimization rule(s)`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ...result, variantStats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Auto-learning cycle failed.' });
    }
  });

  app.patch('/api/learning/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = req.body as Record<string, unknown>;
      const patch: Partial<Pick<LearningInsight, 'title' | 'rule_text' | 'is_active' | 'confidence'>> = {};
      if (typeof body.title === 'string') patch.title = body.title.trim();
      if (typeof body.rule_text === 'string') patch.rule_text = body.rule_text.trim();
      if (body.is_active !== undefined) patch.is_active = Boolean(body.is_active);
      if (body.confidence !== undefined && Number.isFinite(Number(body.confidence))) {
        patch.confidence = Math.max(0, Math.min(100, Number(body.confidence)));
      }
      const updated = await db.updateLearningInsight(orgId, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Learning insight not found.' });
        return;
      }
      broadcastToOrg(orgId, 'learning:updated', { id: updated.id });
      res.json({ insight: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update learning rule.' });
    }
  });

  app.delete('/api/learning/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const ok = await db.deleteLearningInsight(req.user!.organization_id, String(req.params.id));
      res.json({ ok });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete learning rule.' });
    }
  });

  // ===== Leads & Research =====
  const ALLOWED_OUTREACH_STATUSES = new Set<Lead['outreach_status']>([
    'new',
    'queued',
    'in_sequence',
    'replied',
    'interested',
    'bounced',
    'unsubscribed',
    'suppressed',
    'completed',
  ]);

  function escapeCsvCell(val: unknown): string {
    let s = String(val ?? '');
    if (/^[=+\-@]/.test(s)) {
      s = `'${s}`;
    }
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  app.get('/api/leads', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const hasPagination =
        req.query.page !== undefined ||
        req.query.pageSize !== undefined ||
        req.query.search !== undefined ||
        req.query.statusFilter !== undefined ||
        req.query.tag !== undefined ||
        req.query.listId !== undefined ||
        req.query.sortBy !== undefined;

      if (!hasPagination) {
        const leads = await db.listLeads(orgId);
        res.json({ leads, total: leads.length });
        return;
      }

      const allowedSortColumns = new Set([
        'created_at',
        'updated_at',
        'company_name',
        'email',
        'research_status',
        'outreach_status',
      ]);
      const requestedSortBy = typeof req.query.sortBy === 'string' && allowedSortColumns.has(req.query.sortBy)
        ? (req.query.sortBy as 'created_at' | 'updated_at' | 'company_name' | 'email' | 'research_status' | 'outreach_status')
        : 'created_at';

      const result = await db.queryLeadsPaginated(orgId, {
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 50,
        search: typeof req.query.search === 'string' ? req.query.search : '',
        statusFilter: typeof req.query.statusFilter === 'string' ? (req.query.statusFilter as 'all') : 'all',
        tag: typeof req.query.tag === 'string' ? req.query.tag : '',
        listId: typeof req.query.listId === 'string' ? req.query.listId : '',
        sortBy: requestedSortBy,
        sortDir: req.query.sortDir === 'asc' ? 'asc' : 'desc',
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load leads.' });
    }
  });

  app.get('/api/leads/ids', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const ids = await db.listMatchingLeadIds(orgId, {
        search: typeof req.query.search === 'string' ? req.query.search : '',
        statusFilter: typeof req.query.statusFilter === 'string' ? (req.query.statusFilter as 'all') : 'all',
        tag: typeof req.query.tag === 'string' ? req.query.tag : '',
        listId: typeof req.query.listId === 'string' ? req.query.listId : '',
      });
      res.json({ ids, total: ids.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list matching lead IDs.' });
    }
  });

  app.post('/api/leads/bulk-delete', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds } = req.body as { leadIds?: unknown };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID.' });
        return;
      }
      const cleanIds = leadIds.map(String).filter(Boolean);
      const deleted = await db.bulkDeleteLeads(orgId, cleanIds);
      broadcastToOrg(orgId, 'leads:bulk_updated', { action: 'delete', count: deleted });
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk delete failed.' });
    }
  });

  app.post('/api/leads/bulk-status', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, outreach_status } = req.body as { leadIds?: unknown; outreach_status?: string };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID.' });
        return;
      }
      if (!outreach_status || !ALLOWED_OUTREACH_STATUSES.has(outreach_status as Lead['outreach_status'])) {
        res.status(400).json({ error: 'Invalid outreach status.' });
        return;
      }
      const cleanIds = leadIds.map(String).filter(Boolean);
      const updated = await db.bulkUpdateLeadsStatus(orgId, cleanIds, outreach_status as Lead['outreach_status']);
      broadcastToOrg(orgId, 'leads:bulk_updated', { action: 'status', count: updated });
      res.json({ ok: true, updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk status update failed.' });
    }
  });

  app.post('/api/leads/bulk-tag', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, tag } = req.body as { leadIds?: unknown; tag?: string };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID.' });
        return;
      }
      const cleanTag = String(tag || '').trim().slice(0, 64);
      if (!cleanTag) {
        res.status(400).json({ error: 'Tag cannot be empty.' });
        return;
      }
      const cleanIds = leadIds.map(String).filter(Boolean);
      const updated = await db.bulkAddTagToLeads(orgId, cleanIds, cleanTag);
      broadcastToOrg(orgId, 'leads:bulk_updated', { action: 'tag', count: updated });
      res.json({ ok: true, updated, tag: cleanTag });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk tag update failed.' });
    }
  });

  app.post('/api/leads/bulk-priority', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, priority } = req.body as { leadIds?: unknown; priority?: number };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID.' });
        return;
      }
      const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
      const clampedPriority = Math.max(1, Math.min(200, Number(priority ?? 100)));
      const result = await db.prioritizeResearchLeads(orgId, cleanIds, clampedPriority);
      triggerResearchWorker();
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      broadcastToOrg(orgId, 'leads:bulk_updated', { action: 'priority', ...result });
      res.json({ ok: true, ...result, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to prioritize leads.' });
    }
  });

  app.post('/api/leads/bulk-research', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, force = true, priority } = req.body as {
        leadIds?: unknown;
        force?: boolean;
        priority?: number;
      };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID to research.' });
        return;
      }
      const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
      const clampedPriority = Math.max(1, Math.min(200, Number(priority ?? 90)));
      const settings = await db.getSettings(orgId);
      if (settings.research_worker_paused) {
        await db.resumeResearchQueue(orgId);
      }

      let result: { prioritized: number; enqueued: number; skipped?: number };
      if (force) {
        result = await db.prioritizeResearchLeads(orgId, cleanIds, clampedPriority);
      } else {
        let enqueued = 0;
        let prioritized = 0;
        let skipped = 0;
        for (const leadId of cleanIds) {
          const enq = await db.enqueueResearchJob(orgId, {
            leadId,
            priority: clampedPriority,
            force: false,
          });
          if (enq.created) enqueued++;
          else if (enq.reason === 'priority_updated' || enq.reason === 'reset_to_waiting') prioritized++;
          else skipped++;
        }
        result = { enqueued, prioritized, skipped };
      }

      const skippedCount =
        result.skipped ?? Math.max(0, cleanIds.length - (result.enqueued + result.prioritized));

      await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'research',
        entity_id: 'bulk',
        action: 'bulk_research_queued',
        summary: `Queued bulk research for ${cleanIds.length} lead(s) (${result.enqueued} new, ${result.prioritized} re-queued/prioritized)`,
        level: 'info',
      });

      triggerResearchWorker();
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      broadcastToOrg(orgId, 'leads:bulk_updated', {
        action: 'bulk_research',
        enqueued: result.enqueued,
        prioritized: result.prioritized,
        skipped: skippedCount,
      });

      res.json({
        ok: true,
        totalTargeted: cleanIds.length,
        enqueued: result.enqueued,
        prioritized: result.prioritized,
        skipped: skippedCount,
        stats,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk research failed.' });
    }
  });

  app.post('/api/leads/export', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, search, statusFilter, tag, listId } = req.body as {
        leadIds?: string[];
        search?: string;
        statusFilter?: string;
        tag?: string;
        listId?: string;
      };
      const ids =
        Array.isArray(leadIds) && leadIds.length > 0
          ? leadIds.map(String)
          : await db.listMatchingLeadIds(orgId, {
              search: search || '',
              statusFilter: (statusFilter as 'all') || 'all',
              tag: tag || '',
              listId: listId || '',
            });
      const rows = await db.listLeadsByIds(orgId, ids);
      const headers = [
        'first_name',
        'last_name',
        'email',
        'company_name',
        'website',
        'industry',
        'location',
        'country',
        'timezone',
        'tags',
        'research_status',
        'outreach_status',
      ];
      const lines = [
        headers.join(','),
        ...rows.map((l) =>
          [
            l.first_name,
            l.last_name,
            l.email,
            l.company_name,
            l.website,
            l.industry,
            l.location,
            l.country,
            l.timezone,
            (l.tags || []).join('; '),
            l.research_status,
            l.outreach_status,
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ];
      res.json({
        filename: `glide-leads-${new Date().toISOString().slice(0, 10)}.csv`,
        count: rows.length,
        csv: lines.join('\n'),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'CSV export failed.' });
    }
  });

  function normalizeLeadInputFields(raw: Record<string, unknown>, isPatch = false): Partial<Lead> {
    const lowerMap = new Map<string, unknown>();
    for (const [k, v] of Object.entries(raw || {})) {
      lowerMap.set(k.trim().toLowerCase(), v);
    }
    const pickStr = (...keys: string[]): string | undefined => {
      for (const k of keys) {
        const val = lowerMap.get(k);
        if (val !== undefined && val !== null) {
          const s = String(val).trim();
          if (s || isPatch) return s;
        }
      }
      return undefined;
    };

    let firstName = pickStr('first_name', 'firstname', 'first name', 'first', 'fname');
    let lastName = pickStr('last_name', 'lastname', 'last name', 'last', 'lname');
    const fullName = pickStr('full_name', 'fullname', 'full name', 'contact_name', 'contact name', 'name');
    if ((!firstName || !firstName.trim()) && fullName && fullName.trim()) {
      const parts = fullName.trim().split(/\s+/);
      firstName = parts[0] || '';
      if ((!lastName || !lastName.trim()) && parts.length > 1) {
        lastName = parts.slice(1).join(' ');
      }
    }

    const out: Partial<Lead> = {};
    if (firstName !== undefined) out.first_name = firstName;
    if (lastName !== undefined) out.last_name = lastName;
    const companyName = pickStr('company_name', 'companyname', 'company name', 'company', 'business');
    if (companyName !== undefined) out.company_name = companyName;
    const jobTitle = pickStr('job_title', 'jobtitle', 'job title', 'title', 'role', 'position');
    if (jobTitle !== undefined) out.job_title = jobTitle;
    const website = pickStr('website', 'url', 'domain', 'site');
    if (website !== undefined) out.website = website;
    const industry = pickStr('industry', 'trade', 'niche', 'category');
    if (industry !== undefined) out.industry = industry;
    const location = pickStr('location', 'city', 'state', 'area');
    if (location !== undefined) out.location = location;
    const country = pickStr('country');
    if (country !== undefined) out.country = country;
    const timezone = pickStr('timezone', 'tz');
    if (timezone !== undefined) out.timezone = timezone;
    const phone = pickStr('phone', 'telephone', 'mobile');
    if (phone !== undefined) out.phone = phone;
    if (raw.custom_notes !== undefined) out.custom_notes = String(raw.custom_notes);
    return out;
  }

  app.post('/api/leads', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = req.body as Record<string, unknown>;
      const emailStr = String(body.email || '');
      if (!emailStr || !emailStr.includes('@')) {
        res.status(400).json({ error: 'A valid lead email address is required.' });
        return;
      }
      const rawTags = Array.isArray(body.tags)
        ? body.tags.map(String).filter(Boolean)
        : typeof body.tags === 'string'
        ? body.tags.split(',').map((t) => t.trim()).filter(Boolean)
        : [];
      const normalizedFields = normalizeLeadInputFields(body, false);
      const { lead, duplicate } = await db.createLead(orgId, {
        ...(body as Record<string, string>),
        ...normalizedFields,
        tags: rawTags,
        email: emailStr,
      });
      if (duplicate) {
        res.status(409).json({ error: `Duplicate lead detected for ${lead.email}.`, lead });
        return;
      }
      let shouldTick = false;
      let researchQueued = false;
      if (lead.website?.trim()) {
        const enq = await db.enqueueResearchJob(orgId, {
          leadId: lead.id,
          priority: 50,
          researchVersion: lead.research_version,
        });
        researchQueued = Boolean(enq.created || enq.job);
        triggerResearchWorker();
        buildResearchDashboardData(orgId)
          .then((stats) => broadcastToOrg(orgId, 'research:stats_updated', stats))
          .catch(() => {});
      }
      if (typeof body.campaignId === 'string' && body.campaignId) {
        const camp = await db.getCampaign(orgId, body.campaignId);
        if (camp && !(await db.isSuppressed(orgId, lead.email, camp.id))) {
          const enrolled = await db.addLeadToCampaign(orgId, camp.id, lead.id);
          if (enrolled.created && camp.status === 'active') {
            await db.enqueueJob(orgId, 'generate_sequence', {
              campaignId: camp.id,
              campaignLeadId: enrolled.record.id,
              stepNumber: 1,
              scheduleSend: true,
            });
            shouldTick = true;
          }
        }
      }
      if (shouldTick) {
        triggerAsyncWorkerTick();
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'lead',
        entity_id: lead.id,
        action: 'lead_created',
        summary: `Added lead ${lead.company_name || lead.email}`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'lead:created', lead);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ lead, researchQueued });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create lead.' });
    }
  });

  app.post('/api/leads/import', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { rows, campaignId, listId, listIds } = req.body as {
        rows?: Array<Record<string, string>>;
        campaignId?: string;
        listId?: string;
        listIds?: string[];
      };
      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'No lead rows provided for import.' });
        return;
      }

      const requestedListIds = Array.from(
        new Set([
          ...(typeof listId === 'string' && listId.trim() ? [listId.trim()] : []),
          ...(Array.isArray(listIds) ? listIds.map(String).map((x) => x.trim()).filter(Boolean) : []),
        ])
      );
      if (requestedListIds.length > 0) {
        const orgLists = await db.listLeadLists(orgId);
        const orgListSet = new Set(orgLists.map((l) => l.id));
        const missingList = requestedListIds.find((id) => !orgListSet.has(id));
        if (missingList) {
          res.status(404).json({ error: 'Selected lead list not found.' });
          return;
        }
      }

      const targetCampaign = campaignId ? await db.getCampaign(orgId, campaignId) : null;
      let createdCount = 0;
      let duplicateCount = 0;
      let invalidCount = 0;
      let queuedForCampaign = 0;
      const importedLeads = [];
      const researchLeadIds: string[] = [];
      const listCandidateLeadIds: string[] = [];

      for (const raw of rows) {
        const email = (raw.email || '').trim().toLowerCase();
        if (!email || !email.includes('@')) {
          invalidCount++;
          continue;
        }
        const rawTags = typeof raw.tags === 'string'
          ? raw.tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean)
          : Array.isArray(raw.tags)
          ? (raw.tags as string[]).map(String).filter(Boolean)
          : [];
        const normalizedRow = normalizeLeadInputFields(raw as Record<string, unknown>, false);
        const { lead, duplicate } = await db.createLead(orgId, { ...raw, ...normalizedRow, tags: rawTags, email });
        listCandidateLeadIds.push(lead.id);
        if (duplicate) {
          duplicateCount++;
        } else {
          createdCount++;
          importedLeads.push(lead);
          if (lead.website?.trim()) {
            researchLeadIds.push(lead.id);
          }
        }
        if (targetCampaign && !(await db.isSuppressed(orgId, lead.email, targetCampaign.id))) {
          const enrolled = await db.addLeadToCampaign(orgId, targetCampaign.id, lead.id);
          if (enrolled.created && targetCampaign.status === 'active') {
            await enqueueLeadResearchIfNeeded(orgId, lead.id);
            await db.enqueueJob(orgId, 'generate_sequence', {
              campaignId: targetCampaign.id,
              campaignLeadId: enrolled.record.id,
              stepNumber: 1,
              scheduleSend: true,
            });
            queuedForCampaign++;
          }
        }
      }

      let listAssignedCount = 0;
      let listQueuedBackground = false;
      const uniqueListLeadIds = Array.from(new Set(listCandidateLeadIds));
      if (requestedListIds.length > 0 && uniqueListLeadIds.length > 0) {
        if (uniqueListLeadIds.length >= 1000) {
          await db.enqueueJob(orgId, 'assign_leads_to_list', {
            listIds: requestedListIds,
            leadIds: uniqueListLeadIds,
          });
          listQueuedBackground = true;
          triggerAsyncWorkerTick();
        } else {
          for (const targetLid of requestedListIds) {
            const assignRes = await db.addLeadsToList(orgId, targetLid, uniqueListLeadIds);
            listAssignedCount += assignRes.added;
          }
          broadcastToOrg(orgId, 'lead_list:updated', { listIds: requestedListIds, added: listAssignedCount });
        }
      }

      let researchQueuedCount = 0;
      if (researchLeadIds.length > 0) {
        const enq = await db.bulkEnqueueResearchJobs(orgId, researchLeadIds, { priority: 50 });
        researchQueuedCount = enq.enqueued;
        if (researchQueuedCount > 0) {
          triggerResearchWorker();
          buildResearchDashboardData(orgId)
            .then((stats) => broadcastToOrg(orgId, 'research:stats_updated', stats))
            .catch(() => {});
        }
      }

      if (queuedForCampaign > 0) {
        triggerAsyncWorkerTick();
      }

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'lead',
        entity_id: campaignId || requestedListIds[0] || 'bulk',
        action: 'leads_imported',
        summary: `Imported ${createdCount} leads (${duplicateCount} duplicates skipped, ${invalidCount} invalid, ${researchQueuedCount} queued for autonomous research${
          requestedListIds.length > 0
            ? listQueuedBackground
              ? `, queued ${uniqueListLeadIds.length} lead(s) for background list assignment`
              : `, ${listAssignedCount} added to selected list(s)`
            : ''
        })`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'leads:imported', { createdCount, duplicateCount, researchQueuedCount });
      broadcastToOrg(orgId, 'activity:logged', log);

      res.json({
        createdCount,
        duplicateCount,
        invalidCount,
        researchQueuedCount,
        listAssignedCount,
        listQueuedBackground,
        leads: importedLeads,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk lead import failed.' });
    }
  });

  app.patch('/api/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const leadId = String(req.params.id);
      const body = (req.body || {}) as Record<string, unknown>;
      const patch: Partial<Lead> = normalizeLeadInputFields(body, true);
      if (body.custom_notes !== undefined) patch.custom_notes = String(body.custom_notes);
      if (body.tags !== undefined) {
        patch.tags = Array.isArray(body.tags)
          ? body.tags.map((t) => String(t).trim()).filter(Boolean)
          : typeof body.tags === 'string'
          ? body.tags.split(',').map((t) => t.trim()).filter(Boolean)
          : [];
      }
      if (body.email !== undefined) {
        const nextEmail = String(body.email).trim().toLowerCase();
        if (!nextEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
          res.status(400).json({ error: 'Invalid lead email address.' });
          return;
        }
        const conflict = await db.findLeadByEmail(orgId, nextEmail);
        if (conflict && conflict.id !== leadId) {
          res.status(409).json({ error: `Another lead already uses ${nextEmail}.` });
          return;
        }
        patch.email = nextEmail;
      }
      if (body.outreach_status !== undefined) {
        const nextStatus = String(body.outreach_status) as Lead['outreach_status'];
        if (!ALLOWED_OUTREACH_STATUSES.has(nextStatus)) {
          res.status(400).json({ error: `Invalid outreach_status: ${body.outreach_status}` });
          return;
        }
        patch.outreach_status = nextStatus;
      }

      const updated = await db.updateLead(orgId, leadId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      broadcastToOrg(orgId, 'lead:updated', updated);
      res.json({ lead: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update lead.' });
    }
  });

  app.delete('/api/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const ok = await db.deleteLead(req.user!.organization_id, String(req.params.id));
      if (!ok) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      broadcastToOrg(req.user!.organization_id, 'lead:deleted', { leadId: req.params.id });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete lead.' });
    }
  });

  app.get('/api/leads/:id/detail', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const detail = await db.getLeadDetail(req.user!.organization_id, String(req.params.id));
      if (!detail) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load lead detail.' });
    }
  });

  app.get('/api/leads/:id/research', requireAuth, async (req: AuthedRequest, res) => {
    const orgId = req.user!.organization_id;
    const lead = await db.getLead(orgId, String(req.params.id));
    if (!lead) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    const research = await db.getLeadResearch(orgId, lead.id);
    res.json({ lead, research });
  });

  app.post('/api/leads/:id/research', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const leadId = String(req.params.id);
      const lead = await db.getLead(orgId, leadId);
      if (!lead) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      if (!lead.website?.trim()) {
        res.status(400).json({ error: 'Lead has no website URL to crawl.' });
        return;
      }

      if (String(req.query.sync || '').toLowerCase() === 'true') {
        const research = await researchLeadWebsite(orgId, leadId, { force: true });
        res.json({ research });
        return;
      }

      const enq = await db.enqueueResearchJob(orgId, {
        leadId,
        priority: 150,
        force: true,
        researchVersion: lead.research_version,
      });
      const targetResearchStatus = enq.job?.status === 'processing' ? 'researching' : 'pending';
      if (enq.job?.status !== 'processing') {
        await db.updateLead(orgId, leadId, {
          research_status: 'pending',
          research_error: '',
        });
      }
      const updatedLead = await db.getLead(orgId, leadId);
      triggerResearchWorker();
      const stats = await buildResearchDashboardData(orgId).catch(() => null);
      if (stats) {
        broadcastToOrg(orgId, 'research:stats_updated', stats);
      }
      broadcastToOrg(orgId, 'lead:updated', {
        leadId,
        research_status: targetResearchStatus,
        research_error: '',
      });
      res.json({ ok: true, queued: true, job: enq.job, lead: updatedLead, stats });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Lead research failed.' });
    }
  });

  // ===== Lead Lists (Organizational Collections Without Duplicating Leads) =====
  app.get('/api/lead-lists', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const lists = await db.listLeadLists(req.user!.organization_id);
      res.json({ lists });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load lead lists.' });
    }
  });

  app.post('/api/lead-lists', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const name = String((req.body as { name?: unknown }).name || '').trim().slice(0, 120);
      const description = String((req.body as { description?: unknown }).description || '').trim().slice(0, 500);
      if (!name) {
        res.status(400).json({ error: 'List name is required.' });
        return;
      }
      const created = await db.createLeadList(orgId, { name, description });
      const enriched = (await db.getLeadList(orgId, created.id)) || {
        ...created,
        total_leads: 0,
        researched_leads: 0,
        pending_research_leads: 0,
        failed_leads: 0,
        campaign_enrolled_count: 0,
      };
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'lead_list',
        entity_id: created.id,
        action: 'lead_list_created',
        summary: `Created lead list "${created.name}"`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'lead_list:updated', { listId: created.id, action: 'created' });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ list: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create lead list.' });
    }
  });

  app.patch('/api/lead-lists/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const listId = String(req.params.id);
      const body = req.body as { name?: unknown; description?: unknown };
      const patch: { name?: string; description?: string } = {};
      if (body.name !== undefined) {
        const cleanName = String(body.name || '').trim().slice(0, 120);
        if (!cleanName) {
          res.status(400).json({ error: 'List name cannot be empty.' });
          return;
        }
        patch.name = cleanName;
      }
      if (body.description !== undefined) {
        patch.description = String(body.description || '').trim().slice(0, 500);
      }
      const updated = await db.updateLeadList(orgId, listId, patch);
      if (!updated) {
        res.status(404).json({ error: 'Lead list not found.' });
        return;
      }
      const enriched = (await db.getLeadList(orgId, updated.id)) || updated;
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'lead_list',
        entity_id: updated.id,
        action: 'lead_list_updated',
        summary: `Updated lead list "${updated.name}"`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'lead_list:updated', { listId: updated.id, action: 'updated' });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ list: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update lead list.' });
    }
  });

  app.delete('/api/lead-lists/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const listId = String(req.params.id);
      const existing = await db.getLeadList(orgId, listId);
      if (!existing) {
        res.status(404).json({ error: 'Lead list not found.' });
        return;
      }
      await db.deleteLeadList(orgId, listId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'lead_list',
        entity_id: listId,
        action: 'lead_list_deleted',
        summary: `Deleted lead list "${existing.name}" (all original leads preserved)`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'lead_list:updated', { listId, action: 'deleted' });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete lead list.' });
    }
  });

  const executeAssignLeadsToLists = async (params: {
    orgId: string;
    actorId: string;
    targetListIds: string[];
    leadIds?: unknown;
    selectAllMatching?: boolean;
    filter?: { search?: string; statusFilter?: string; tag?: string; listId?: string };
    background?: boolean;
  }) => {
    const { orgId, actorId, targetListIds, leadIds, selectAllMatching, filter, background } = params;
    const cleanIds = Array.isArray(leadIds) ? Array.from(new Set(leadIds.map(String).filter(Boolean))) : [];
    const safeFilter = {
      search: String(filter?.search || ''),
      statusFilter: String(filter?.statusFilter || 'all'),
      tag: String(filter?.tag || ''),
      listId: String(filter?.listId || ''),
    };

    const resolvedIds = selectAllMatching
      ? await db.listMatchingLeadIds(orgId, {
          search: safeFilter.search,
          statusFilter: safeFilter.statusFilter as 'all',
          tag: safeFilter.tag,
          listId: safeFilter.listId,
        })
      : cleanIds;

    if (resolvedIds.length === 0) {
      return { status: 400 as const, body: { error: 'No leads selected or matching the current filter.' } };
    }

    if (background || resolvedIds.length >= 1000) {
      const job = await db.enqueueJob(orgId, 'assign_leads_to_list', {
        listIds: targetListIds,
        leadIds: selectAllMatching ? [] : resolvedIds,
        selectAllMatching: Boolean(selectAllMatching),
        filter: safeFilter,
      });
      triggerAsyncWorkerTick();
      return {
        status: 200 as const,
        body: {
          ok: true,
          mode: 'background' as const,
          jobId: job.id,
          totalTargeted: resolvedIds.length,
          listCount: targetListIds.length,
        },
      };
    }

    let totalAdded = 0;
    let totalSkipped = 0;
    const results: Array<{ listId: string; added: number; skipped: number }> = [];
    for (const lid of targetListIds) {
      const r = await db.addLeadsToList(orgId, lid, resolvedIds);
      totalAdded += r.added;
      totalSkipped += r.skipped;
      results.push({ listId: lid, added: r.added, skipped: r.skipped });
    }

    const log = await db.logActivity({
      organization_id: orgId,
      actor_id: actorId,
      entity_type: 'lead_list',
      entity_id: targetListIds[0],
      action: 'lead_list_assigned',
      summary: `Added ${totalAdded} lead membership(s) across ${targetListIds.length} list(s) (${totalSkipped} duplicate/skipped).`,
      level: 'info',
    });
    broadcastToOrg(orgId, 'lead_list:updated', { listIds: targetListIds, added: totalAdded, skipped: totalSkipped });
    broadcastToOrg(orgId, 'activity:logged', log);

    return {
      status: 200 as const,
      body: {
        ok: true,
        mode: 'immediate' as const,
        added: totalAdded,
        skipped: totalSkipped,
        totalTargeted: resolvedIds.length,
        results,
      },
    };
  };

  app.post('/api/lead-lists/bulk-assign', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = req.body as {
        listIds?: unknown;
        listId?: unknown;
        leadIds?: unknown;
        selectAllMatching?: boolean;
        filter?: { search?: string; statusFilter?: string; tag?: string; listId?: string };
        background?: boolean;
      };
      const targetListIds = Array.from(
        new Set([
          ...(typeof body.listId === 'string' && body.listId.trim() ? [body.listId.trim()] : []),
          ...(Array.isArray(body.listIds) ? body.listIds.map(String).map((x) => x.trim()).filter(Boolean) : []),
        ])
      );
      if (targetListIds.length === 0) {
        res.status(400).json({ error: 'Select at least one lead list.' });
        return;
      }
      const orgLists = await db.listLeadLists(orgId);
      const orgListSet = new Set(orgLists.map((l) => l.id));
      const invalidList = targetListIds.find((id) => !orgListSet.has(id));
      if (invalidList) {
        res.status(404).json({ error: 'One or more target lead lists were not found.' });
        return;
      }

      const out = await executeAssignLeadsToLists({
        orgId,
        actorId: req.user!.id,
        targetListIds,
        leadIds: body.leadIds,
        selectAllMatching: body.selectAllMatching,
        filter: body.filter,
        background: body.background,
      });
      res.status(out.status).json(out.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to assign leads to lists.' });
    }
  });

  app.post('/api/lead-lists/:id/members', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const listId = String(req.params.id);
      const existing = await db.getLeadList(orgId, listId);
      if (!existing) {
        res.status(404).json({ error: 'Lead list not found.' });
        return;
      }
      const body = req.body as {
        leadIds?: unknown;
        selectAllMatching?: boolean;
        filter?: { search?: string; statusFilter?: string; tag?: string; listId?: string };
        background?: boolean;
      };
      const out = await executeAssignLeadsToLists({
        orgId,
        actorId: req.user!.id,
        targetListIds: [listId],
        leadIds: body.leadIds,
        selectAllMatching: body.selectAllMatching,
        filter: body.filter,
        background: body.background,
      });
      res.status(out.status).json(out.body);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add members to lead list.' });
    }
  });

  app.delete('/api/lead-lists/:id/members', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const listId = String(req.params.id);
      const existing = await db.getLeadList(orgId, listId);
      if (!existing) {
        res.status(404).json({ error: 'Lead list not found.' });
        return;
      }
      const { leadIds } = (req.body || {}) as { leadIds?: unknown };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Provide at least one lead ID to remove.' });
        return;
      }
      const removed = await db.removeLeadsFromList(orgId, listId, leadIds.map(String));
      broadcastToOrg(orgId, 'lead_list:updated', { listId, action: 'members_removed', removed });
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to remove members from list.' });
    }
  });

  app.post('/api/lead-lists/:id/enroll-campaign', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const listId = String(req.params.id);
      const { campaignId } = (req.body || {}) as { campaignId?: string };
      if (!campaignId) {
        res.status(400).json({ error: 'Select a target campaign.' });
        return;
      }
      const [list, campaign] = await Promise.all([db.getLeadList(orgId, listId), db.getCampaign(orgId, campaignId)]);
      if (!list) {
        res.status(404).json({ error: 'Lead list not found.' });
        return;
      }
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const memberIds = await db.listLeadListMemberIds(orgId, listId);
      const result = await enrollLeadsIntoCampaignWithDedup(orgId, campaignId, memberIds);

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'lead_list_enrolled_campaign',
        summary: `Enrolled ${result.added} lead(s) from list "${list.name}" into "${campaign.name}" (${result.duplicateProspects} duplicate prospect(s) excluded, ${result.alreadyEnrolled} already enrolled, ${result.suppressed} suppressed).`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      broadcastToOrg(orgId, 'lead_list:updated', { listId, action: 'enrolled_campaign', campaignId });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to enroll lead list into campaign.' });
    }
  });

  // ===== Autonomous Lead Research Engine Dashboard & Queue Controls =====
  app.get('/api/research/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const stats = await buildResearchDashboardData(req.user!.organization_id);
      res.json(stats);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load research dashboard.' });
    }
  });

  app.post('/api/research/pause', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const pausedCount = await db.pauseResearchQueue(orgId);
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, pausedCount, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to pause research queue.' });
    }
  });

  app.post('/api/research/resume', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const resumedCount = await db.resumeResearchQueue(orgId);
      triggerResearchWorker();
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, resumedCount, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume research queue.' });
    }
  });

  app.post('/api/research/retry-failed', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds } = (req.body || {}) as { leadIds?: string[] };
      const retriedCount = await db.retryFailedResearchJobs(
        orgId,
        Array.isArray(leadIds) && leadIds.length > 0 ? leadIds.map(String) : undefined
      );
      if (retriedCount > 0) {
        triggerResearchWorker();
      }
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, retriedCount, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to retry failed research jobs.' });
    }
  });

  app.post('/api/research/clear-failed', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const clearedCount = await db.clearEligibleFailedResearchJobs(orgId);
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, clearedCount, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to clear failed research jobs.' });
    }
  });

  app.post('/api/research/backfill', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const result = await db.runResearchBackfill(orgId, 1000);
      if (result.enqueued > 0) {
        triggerResearchWorker();
      }
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, ...result, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to run research backfill.' });
    }
  });

  app.post('/api/research/prioritize', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, priority } = req.body as { leadIds?: string[]; priority?: number };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Select at least one lead to prioritize.' });
        return;
      }
      const result = await db.prioritizeResearchLeads(orgId, leadIds.map(String), Number(priority ?? 100));
      triggerResearchWorker();
      const stats = await buildResearchDashboardData(orgId);
      broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true, ...result, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to prioritize research leads.' });
    }
  });

  const activePumpByOrg = new Map<string, Promise<number>>();
  app.post('/api/research/pump', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      let pumpPromise = activePumpByOrg.get(orgId);
      if (!pumpPromise) {
        pumpPromise = (async () => {
          try {
            return await runResearchWorkerCycle({
              organizationId: orgId,
              skipBackfill: false,
              waitForCompletion: false,
            });
          } finally {
            activePumpByOrg.delete(orgId);
          }
        })();
        activePumpByOrg.set(orgId, pumpPromise);
      }
      const dispatched = await pumpPromise;
      const stats = await buildResearchDashboardData(orgId);
      res.json({ ok: true, dispatched, stats });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to pump research queue.' });
    }
  });

  // ===== Campaigns, Sequences & 3-Variation AI Copywriting =====
  app.get('/api/campaigns', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const pageParam = req.query.page !== undefined ? Number(req.query.page) : undefined;
      const pageSizeParam = req.query.pageSize !== undefined ? Number(req.query.pageSize) : undefined;
      const archivedParam =
        req.query.archived === 'only' || req.query.archived === 'all' || req.query.archived === 'exclude'
          ? (req.query.archived as 'only' | 'all' | 'exclude')
          : undefined;
      const sortDirParam = req.query.sortDir === 'asc' ? 'asc' : req.query.sortDir === 'desc' ? 'desc' : undefined;

      const result = await db.getCampaignsPaginated(orgId, {
        status: req.query.status ? String(req.query.status) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        archived: archivedParam,
        sortBy: req.query.sortBy ? String(req.query.sortBy) : undefined,
        sortDir: sortDirParam,
        page: Number.isFinite(pageParam) ? pageParam : undefined,
        pageSize: Number.isFinite(pageSizeParam) ? pageSizeParam : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list campaigns.' });
    }
  });

  app.post('/api/campaigns', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = req.body as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        res.status(400).json({ error: 'Campaign name is required.' });
        return;
      }

      if (body.timezone !== undefined && !isValidIanaTimezone(String(body.timezone))) {
        res.status(400).json({ error: 'Invalid IANA timezone identifier.' });
        return;
      }

      const orgMailboxes = await db.listMailboxes(orgId);
      const ownedSet = new Set(orgMailboxes.map((m) => m.id));
      let requestedMailboxes = Array.isArray(body.mailbox_ids) ? body.mailbox_ids.map(String) : undefined;
      if (requestedMailboxes && requestedMailboxes.some((id) => !ownedSet.has(id))) {
        res.status(400).json({ error: 'One or more assigned mailboxes do not belong to your organization.' });
        return;
      }

      const campaignMode = body.campaign_mode === 'fast' ? 'fast' : 'standard';
      if (campaignMode === 'fast' && (!requestedMailboxes || requestedMailboxes.length === 0)) {
        requestedMailboxes = orgMailboxes
          .filter((m) => m.is_enabled && m.health_status !== 'disabled' && m.health_status !== 'error')
          .map((m) => m.id);
      }

      const startRaw = typeof body.start_time === 'string' ? body.start_time.trim() : '08:30';
      const endRaw = typeof body.end_time === 'string' ? body.end_time.trim() : '17:00';
      const startTime = parseNormalizedTime24h(startRaw);
      const endTime = parseNormalizedTime24h(endRaw);
      if (!startTime || !endTime) {
        res.status(400).json({ error: 'Start and end time must be valid times (e.g. 8:30 AM or 08:30).' });
        return;
      }
      if (startTime >= endTime) {
        res.status(400).json({ error: 'Sending window start_time must be earlier than end_time.' });
        return;
      }

      const sequences = Array.isArray(body.sequences)
        ? (body.sequences as Array<{ step_number: number; delay_days: number; subject_guidance: string; angle_guidance: string }>)
        : undefined;

      const campaign = await db.createCampaign(
        orgId,
        {
          name,
          status:
            typeof body.status === 'string' && ['draft', 'active', 'paused'].includes(body.status)
              ? (body.status as 'draft' | 'active' | 'paused')
              : 'draft',
          campaign_mode: campaignMode,
          target_audience: typeof body.target_audience === 'string' ? body.target_audience : undefined,
          selected_services: Array.isArray(body.selected_services) ? body.selected_services.map(String) : undefined,
          offer_strategy:
            body.offer_strategy && typeof body.offer_strategy === 'object' && !Array.isArray(body.offer_strategy)
              ? (body.offer_strategy as import('./server/types.ts').CampaignOfferStrategy)
              : undefined,
          daily_limit: body.daily_limit !== undefined ? Math.max(1, Number(body.daily_limit)) : undefined,
          sending_days: Array.isArray(body.sending_days) ? body.sending_days.map(String) : undefined,
          start_time: startTime,
          end_time: endTime,
          timezone: typeof body.timezone === 'string' ? body.timezone.trim() : undefined,
          mailbox_ids: requestedMailboxes,
          track_opens: body.track_opens !== undefined ? Boolean(body.track_opens) : undefined,
          auto_reply_policy:
            body.auto_reply_policy === 'notify_only' || body.auto_reply_policy === 'manual_approval'
              ? body.auto_reply_policy
              : undefined,
          ab_testing_mode:
            body.ab_testing_mode === 'ab_split_rotate' || body.ab_testing_mode === 'auto_ai_decide'
              ? body.ab_testing_mode
              : undefined,
          autonomous_approval: body.autonomous_approval !== undefined ? Boolean(body.autonomous_approval) : undefined,
          min_quality_score: body.min_quality_score !== undefined ? Number(body.min_quality_score) : undefined,
          max_regeneration_attempts:
            body.max_regeneration_attempts !== undefined ? Number(body.max_regeneration_attempts) : undefined,
          variation_count: body.variation_count !== undefined ? Number(body.variation_count) : undefined,
          auto_send: body.auto_send !== undefined ? Boolean(body.auto_send) : undefined,
          priority: body.priority !== undefined ? Number(body.priority) : undefined,
          ab_testing_guidelines: typeof body.ab_testing_guidelines === 'string' ? body.ab_testing_guidelines : undefined,
        },
        sequences
      );

      // Optional initial lead enrollment (used by Fast Campaign wizard or direct creation with leads/list)
      const directLeadIds = Array.isArray(body.leadIds) ? body.leadIds.map(String).filter(Boolean) : [];
      const leadListId = typeof body.leadListId === 'string' ? body.leadListId.trim() : '';
      let targetLeadIds = directLeadIds;
      if (leadListId) {
        const listMemberIds = await db.listLeadListMemberIds(orgId, leadListId);
        targetLeadIds = Array.from(new Set([...targetLeadIds, ...listMemberIds]));
      }

      let enrollmentResult: Awaited<ReturnType<typeof enrollLeadsIntoCampaignWithDedup>> | null = null;
      if (targetLeadIds.length > 0) {
        enrollmentResult = await enrollLeadsIntoCampaignWithDedup(orgId, campaign.id, targetLeadIds);
      } else if (campaign.status === 'active') {
        await launchCampaignLeads(orgId, campaign.id);
      }

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaign.id,
        action: campaignMode === 'fast' ? 'fast_campaign_created' : 'campaign_created',
        summary: `Created ${campaignMode === 'fast' ? 'Fast Campaign' : 'campaign'} "${campaign.name}"${enrollmentResult ? ` (${enrollmentResult.added} leads enrolled)` : ''}`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', campaign);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ campaign, enrollmentResult });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create campaign.' });
    }
  });

  app.get('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaign = await db.getCampaign(orgId, String(req.params.id));
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const summaryOnly = req.query.summary === '1' || req.query.includeLeads === '0';
      if (summaryOnly) {
        const [sequences, metrics, activityLogs, hasSentEmails] = await Promise.all([
          db.listCampaignSequences(orgId, campaign.id),
          db.getCampaignDashboardMetrics(orgId, campaign.id, new Date(), { campaign }),
          db.listActivityLogsForCampaign(orgId, campaign.id, 60),
          db.hasSentEmailsForCampaign(orgId, campaign.id),
        ]);
        res.json({
          campaign,
          sequences,
          metrics,
          activityLogs,
          hasSentEmails,
        });
        return;
      }

      const [sequences, campaignLeads, scheduledEmails, mailboxes, allConversations, activityLogs, hasSentEmails] =
        await Promise.all([
          db.listCampaignSequences(orgId, campaign.id),
          db.listCampaignLeads(orgId, campaign.id),
          db.listScheduledEmails(orgId, campaign.id),
          db.listMailboxes(orgId),
          db.listConversations(orgId),
          db.listActivityLogsForCampaign(orgId, campaign.id, 80),
          db.hasSentEmailsForCampaign(orgId, campaign.id),
        ]);

      const neededLeadIds = Array.from(new Set(campaignLeads.map((cl) => cl.lead_id).filter(Boolean)));
      const campaignLeadRows = await db.listLeadsByIds(orgId, neededLeadIds);

      const metrics = await db.getCampaignDashboardMetrics(orgId, campaign.id, new Date(), {
        campaign,
        campaignLeads,
        scheduled: scheduledEmails,
        mailboxes,
        conversations: allConversations.filter((c) => c.campaign_id === campaign.id),
        leads: campaignLeadRows,
      });

      const leadMap = new Map(campaignLeadRows.map((l) => [l.id, l]));
      const varMap = await db.listEmailVariationsByCampaignLeadIds(
        orgId,
        campaignLeads.map((cl) => cl.id)
      );
      const enrichedLeads = campaignLeads.map((cl) => ({
        ...cl,
        lead: leadMap.get(cl.lead_id) || null,
        variations: varMap.get(cl.id) || [],
      }));

      res.json({
        campaign,
        sequences,
        campaignLeads: enrichedLeads,
        scheduledEmails,
        metrics,
        activityLogs,
        hasSentEmails,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign detail.' });
    }
  });

  app.get('/api/campaigns/:id/leads', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const data = await db.queryCampaignLeadsPaginated(orgId, campaignId, {
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
        search: req.query.search ? String(req.query.search) : '',
        stageFilter: req.query.stageFilter ? String(req.query.stageFilter) : 'all',
        researchFilter: req.query.researchFilter ? String(req.query.researchFilter) : 'all',
        replyFilter: req.query.replyFilter ? String(req.query.replyFilter) : 'all',
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign leads.' });
    }
  });

  app.get('/api/campaigns/:id/queue', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const data = await db.queryCampaignScheduledEmailsPaginated(orgId, campaignId, {
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
        statusFilter: req.query.statusFilter ? String(req.query.statusFilter) : 'all',
        search: req.query.search ? String(req.query.search) : '',
      });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign queue.' });
    }
  });

  app.get('/api/campaigns/:id/activity', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const limit = Math.max(10, Math.min(200, Number(req.query.limit || 80)));
      const activityLogs = await db.listActivityLogsForCampaign(orgId, campaignId, limit);
      res.json({ activityLogs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign activity.' });
    }
  });

  app.get('/api/campaigns/:id/analytics', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const dateRange = parseAnalyticsDateRange(req.query as Record<string, unknown>);
      const analytics = await db.getCampaignDetailedAnalytics(orgId, campaignId, dateRange);
      if (!analytics) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      res.json(analytics);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load campaign analytics.' });
    }
  });

  app.post('/api/campaigns/:id/duplicate', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const body = (req.body || {}) as Record<string, unknown>;
      if (body.timezone !== undefined && !isValidIanaTimezone(String(body.timezone))) {
        res.status(400).json({ error: 'Invalid IANA timezone identifier.' });
        return;
      }
      if (Array.isArray(body.mailbox_ids) && body.mailbox_ids.length > 0) {
        const orgMailboxes = await db.listMailboxes(orgId);
        const ownedSet = new Set(orgMailboxes.map((m) => m.id));
        if (body.mailbox_ids.some((id) => !ownedSet.has(String(id)))) {
          res.status(400).json({ error: 'One or more assigned mailboxes do not belong to your organization.' });
          return;
        }
      }
      const cloned = await db.duplicateCampaign(orgId, campaignId, body as Partial<import('./server/types.ts').Campaign>);
      if (!cloned) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: cloned.id,
        action: 'campaign_duplicated',
        summary: `Duplicated campaign into "${cloned.name}"`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', cloned);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ campaign: cloned });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to duplicate campaign.' });
    }
  });

  app.patch('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const existing = await db.getCampaign(orgId, campaignId);
      if (!existing) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      if (existing.archived_at) {
        res.status(409).json({
          error: 'Archived campaigns must be restored before changing settings or status.',
          code: 'CAMPAIGN_ARCHIVED',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const requestedStatus = typeof body.status === 'string' ? body.status : undefined;
      if (requestedStatus && !['draft', 'active', 'paused', 'stopped', 'completed'].includes(requestedStatus)) {
        res.status(400).json({ error: 'Invalid campaign status.' });
        return;
      }
      if (existing.status === 'stopped' && requestedStatus && requestedStatus !== 'stopped') {
        res.status(409).json({
          error: 'Stopped campaigns cannot be resumed or reactivated. Duplicate the campaign to run a new copy.',
          code: 'CAMPAIGN_STOPPED',
        });
        return;
      }
      if (existing.status === 'completed' && requestedStatus === 'active') {
        const campLeads = await db.listCampaignLeads(orgId, campaignId);
        const hasRunnableLeads = campLeads.some((cl) =>
          ['queued', 'waiting_eligibility', 'paused', 'in_sequence', 'scheduled', 'copy_generating'].includes(cl.status)
        );
        if (!hasRunnableLeads) {
          res.status(409).json({
            error: 'All enrolled leads in this completed campaign have finished or exited. Enroll new leads or duplicate this campaign.',
            code: 'CAMPAIGN_COMPLETED',
          });
          return;
        }
      }

      if (body.variation_count !== undefined && Number(body.variation_count) !== existing.variation_count) {
        const hasSent = await db.hasSentEmailsForCampaign(orgId, campaignId);
        if (hasSent) {
          res.status(409).json({
            error: 'Variation count is locked after emails have been sent so historical A/B data stays consistent. Duplicate this campaign to change variation count.',
            code: 'VARIATION_COUNT_LOCKED',
          });
          return;
        }
      }

      if (body.name !== undefined && !String(body.name).trim()) {
        res.status(400).json({ error: 'Campaign name cannot be empty.' });
        return;
      }

      if (body.timezone !== undefined && !isValidIanaTimezone(String(body.timezone))) {
        res.status(400).json({ error: 'Invalid IANA timezone identifier.' });
        return;
      }

      const nextStartRaw = body.start_time !== undefined ? String(body.start_time).trim() : existing.start_time;
      const nextEndRaw = body.end_time !== undefined ? String(body.end_time).trim() : existing.end_time;
      const nextStart = parseNormalizedTime24h(nextStartRaw);
      const nextEnd = parseNormalizedTime24h(nextEndRaw);
      if (!nextStart || !nextEnd) {
        res.status(400).json({ error: 'Start and end time must be valid times (e.g. 8:30 AM or 08:30).' });
        return;
      }
      if (nextStart >= nextEnd) {
        res.status(400).json({ error: 'Sending window start_time must be earlier than end_time.' });
        return;
      }
      if (body.start_time !== undefined) body.start_time = nextStart;
      if (body.end_time !== undefined) body.end_time = nextEnd;

      if (body.daily_limit !== undefined && (!Number.isFinite(Number(body.daily_limit)) || Number(body.daily_limit) < 1)) {
        res.status(400).json({ error: 'Daily limit must be at least 1.' });
        return;
      }

      if (body.sending_days !== undefined) {
        if (
          !Array.isArray(body.sending_days) ||
          body.sending_days.filter((d) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].includes(String(d))).length === 0
        ) {
          res.status(400).json({ error: 'Select at least one valid sending day.' });
          return;
        }
      }

      if (body.mailbox_ids !== undefined) {
        if (!Array.isArray(body.mailbox_ids)) {
          res.status(400).json({ error: 'mailbox_ids must be an array.' });
          return;
        }
        const orgMailboxes = await db.listMailboxes(orgId);
        const ownedSet = new Set(orgMailboxes.map((m) => m.id));
        if (body.mailbox_ids.some((id) => !ownedSet.has(String(id)))) {
          res.status(400).json({ error: 'One or more assigned mailboxes do not belong to your organization.' });
          return;
        }
      }

      let updated: Awaited<ReturnType<typeof db.updateCampaign>> = null;
      if (requestedStatus === 'paused') {
        updated = await pauseCampaignExecution(orgId, campaignId);
        // Also persist any non-status config fields passed alongside pause
        const restPatch = { ...body };
        delete restPatch.status;
        if (Object.keys(restPatch).length > 0) {
          updated = await db.updateCampaign(orgId, campaignId, restPatch as Partial<import('./server/types.ts').Campaign>);
        }
      } else if (requestedStatus === 'stopped') {
        updated = await stopCampaignExecution(orgId, campaignId);
      } else {
        updated = await db.updateCampaign(orgId, campaignId, body as Partial<import('./server/types.ts').Campaign>);
      }

      if (!updated) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      const scheduleConfigChanged =
        body.sending_days !== undefined ||
        body.start_time !== undefined ||
        body.end_time !== undefined ||
        body.timezone !== undefined ||
        body.daily_limit !== undefined ||
        body.mailbox_ids !== undefined;

      if (updated.status === 'active') {
        if (scheduleConfigChanged && requestedStatus !== 'active') {
          await recalculatePendingCampaignSchedules(orgId, campaignId, new Date(), true);
        }
        if (requestedStatus === 'active') {
          await launchCampaignLeads(orgId, campaignId);
        }
      }

      const finalCampaign = (await db.getCampaign(orgId, campaignId)) || updated;
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action:
          requestedStatus === 'paused'
            ? 'campaign_paused'
            : requestedStatus === 'stopped'
            ? 'campaign_stopped'
            : requestedStatus === 'active'
            ? existing.status === 'paused'
              ? 'campaign_resumed'
              : 'campaign_launched'
            : 'campaign_updated',
        summary: `Updated campaign "${finalCampaign.name}" (status: ${finalCampaign.status})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', finalCampaign);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ campaign: finalCampaign });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update campaign.' });
    }
  });

  app.delete('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const permanent = String(req.query.permanent || '').toLowerCase() === 'true';

      const existing = await db.getCampaign(orgId, campaignId);
      if (!existing) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      if (permanent) {
        const body = (req.body || {}) as { confirmPermanent?: boolean };
        if (body.confirmPermanent !== true) {
          res.status(400).json({
            error: 'Permanent deletion requires explicit confirmation (confirmPermanent: true).',
            code: 'CONFIRM_PERMANENT_REQUIRED',
          });
          return;
        }
        const ok = await db.permanentlyDeleteCampaign(orgId, campaignId);
        if (!ok) {
          res.status(404).json({ error: 'Campaign not found.' });
          return;
        }
        const log = await db.logActivity({
          organization_id: orgId,
          actor_id: req.user!.id,
          entity_type: 'campaign',
          entity_id: campaignId,
          action: 'campaign_permanently_deleted',
          summary: `Permanently deleted campaign "${existing.name}" (leads, mailboxes, users, and inbox threads preserved)`,
          level: 'warning',
        });
        broadcastToOrg(orgId, 'campaign:deleted', { campaignId, mode: 'permanent' });
        broadcastToOrg(orgId, 'activity:logged', log);
        res.json({ ok: true, mode: 'permanent', campaignId });
        return;
      }

      const archived = await db.archiveCampaign(orgId, campaignId, req.user!.id);
      if (!archived) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_archived',
        summary: `Archived campaign "${archived.name}" (campaign history & email records preserved)`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:deleted', { campaignId, mode: 'archived', campaign: archived });
      broadcastToOrg(orgId, 'campaign:updated', archived);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, mode: 'archived', campaign: archived });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete campaign.' });
    }
  });

  app.post('/api/campaigns/:id/restore', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const restored = await db.restoreCampaign(orgId, campaignId);
      if (!restored) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_restored',
        summary: `Restored archived campaign "${restored.name}" (status: ${restored.status})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', restored);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, campaign: restored });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to restore campaign.' });
    }
  });

  app.put('/api/campaigns/:id/sequences', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const steps = req.body.sequences as Array<{
        step_number: number;
        delay_days: number;
        subject_guidance: string;
        angle_guidance: string;
      }>;
      if (!Array.isArray(steps) || steps.length === 0) {
        res.status(400).json({ error: 'Provide sequence steps.' });
        return;
      }
      const normalized = steps.map((s) => ({
        step_number: Math.max(1, Math.min(4, Math.round(Number(s.step_number || 1)))),
        delay_days:
          Number(s.step_number) === 1
            ? 0
            : Math.max(0, Math.min(90, Math.round(Number(s.delay_days ?? 3)))),
        subject_guidance: String(s.subject_guidance || ''),
        angle_guidance: String(s.angle_guidance || ''),
      }));
      const updated = await db.upsertCampaignSequences(orgId, campaignId, normalized);
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      res.json({ sequences: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update sequence.' });
    }
  });

  app.post('/api/campaigns/:id/leads', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const { leadIds, leadListId, selectAllMatching, search, statusFilter, tag, listId } = req.body as {
        leadIds?: string[];
        leadListId?: string;
        selectAllMatching?: boolean;
        search?: string;
        statusFilter?: string;
        tag?: string;
        listId?: string;
      };

      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      if (campaign.archived_at) {
        res.status(409).json({ error: 'Restore this archived campaign before enrolling leads.' });
        return;
      }
      if (campaign.status === 'stopped') {
        res.status(409).json({ error: 'Cannot enroll leads into a stopped campaign. Duplicate the campaign instead.' });
        return;
      }

      let targetIds = Array.isArray(leadIds) ? leadIds.map(String).filter(Boolean) : [];
      if (leadListId) {
        const listMembers = await db.listLeadListMemberIds(orgId, leadListId);
        targetIds = Array.from(new Set([...targetIds, ...listMembers]));
      }
      if (selectAllMatching) {
        const matchedIds = await db.listMatchingLeadIds(orgId, {
          search: search || '',
          statusFilter: (statusFilter as 'all') || 'all',
          tag: tag || '',
          listId: listId || '',
        });
        targetIds = Array.from(new Set([...targetIds, ...matchedIds]));
      }

      if (targetIds.length === 0) {
        res.status(400).json({ error: 'Select at least one lead.' });
        return;
      }

      const result = await enrollLeadsIntoCampaignWithDedup(orgId, campaignId, targetIds);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_leads_added',
        summary: `Enrolled ${result.added} lead(s) into "${campaign.name}"`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to enroll leads.' });
    }
  });

  app.delete('/api/campaigns/:id/leads/:campaignLeadId', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaignLeadId = String(req.params.campaignLeadId);
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const removed = await db.removeCampaignLead(orgId, campaignId, campaignLeadId);
      if (!removed) {
        res.status(404).json({ error: 'Enrolled lead not found in this campaign.' });
        return;
      }
      await checkCampaignCompletion(orgId, campaignId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_lead_removed',
        summary: `Removed 1 lead enrollment from "${campaign.name}" (main lead record preserved).`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, removed: 1 });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to remove lead from campaign.' });
    }
  });

  app.post('/api/campaigns/:id/leads/bulk-remove', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const { campaignLeadIds } = req.body as { campaignLeadIds?: string[] };
      if (!Array.isArray(campaignLeadIds) || campaignLeadIds.length === 0) {
        res.status(400).json({ error: 'Select at least one enrolled lead to remove.' });
        return;
      }
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }
      const result = await db.bulkRemoveCampaignLeads(orgId, campaignId, campaignLeadIds.map(String));
      if (result.removed > 0) {
        await checkCampaignCompletion(orgId, campaignId);
        const log = await db.logActivity({
          organization_id: orgId,
          actor_id: req.user!.id,
          entity_type: 'campaign',
          entity_id: campaignId,
          action: 'campaign_leads_bulk_removed',
          summary: `Removed ${result.removed} lead enrollment(s) from "${campaign.name}" (original lead records preserved).`,
          level: 'info',
        });
        broadcastToOrg(orgId, 'campaign:updated', { campaignId });
        broadcastToOrg(orgId, 'activity:logged', log);
      }
      res.json({ ok: true, removed: result.removed });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk removal failed.' });
    }
  });

  app.post('/api/campaigns/:id/retry-failed', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const result = await retryAllFailedInCampaign(orgId, campaignId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_failed_retried',
        summary: `Retried ${result.retriedEmails} failed email(s) and ${result.retriedLeads} lead(s)`,
        level: result.errors.length > 0 ? 'warning' : 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Retry all failed operations failed.';
      const code = msg.includes('not found') ? 404 : msg.includes('stopped') || msg.includes('Archived') ? 409 : 500;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/campaigns/:id/leads/:campaignLeadId/retry', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaignLeadId = String(req.params.campaignLeadId);
      const result = await retryCampaignLeadExecution(orgId, campaignId, campaignLeadId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign_lead',
        entity_id: campaignLeadId,
        action: 'campaign_lead_retried',
        summary: `Re-queued Step ${result.stepNumber} in autonomous pipeline`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Retry failed.';
      const code = msg.includes('not found') ? 404 : msg.includes('Cannot retry') ? 409 : 500;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/campaigns/:id/leads/:campaignLeadId/generate', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaignLeadId = String(req.params.campaignLeadId);
      const stepNumber = Math.max(1, Math.min(4, Number(req.body.stepNumber || 1)));

      const campaign = await db.getCampaign(orgId, campaignId);
      const campLead = await db.getCampaignLead(orgId, campaignLeadId);
      if (!campaign || !campLead || campLead.campaign_id !== campaignId) {
        res.status(404).json({ error: 'Campaign or enrolled lead not found.' });
        return;
      }
      const lead = await db.getLead(orgId, campLead.lead_id);
      if (!lead) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }

      const research = await db.getLeadResearch(orgId, lead.id);
      const sequences = await db.listCampaignSequences(orgId, campaignId);
      const step = sequences.find((s) => s.step_number === stepNumber);
      if (!step) {
        res.status(404).json({ error: 'Sequence step not found.' });
        return;
      }

      const existingScheduled = await db.listScheduledEmailsForCampaignLead(orgId, campaignLeadId);
      const lockedEmail = existingScheduled.find(
        (s) =>
          s.step_number === stepNumber &&
          (s.status === 'sent' ||
            s.status === 'processing' ||
            (s.status === 'pending' && s.approval_status === 'approved'))
      );
      if (lockedEmail) {
        res.status(409).json({
          error: `Step ${stepNumber} already has an ${lockedEmail.status === 'sent' ? 'already sent' : 'approved'} email and cannot be overwritten.`,
        });
        return;
      }

      const existingVars = await db.listEmailVariations(orgId, campaignLeadId);
      const previousEmails = [];
      for (let s = 1; s < stepNumber; s++) {
        const win = existingVars.find((v) => v.step_number === s && v.is_selected);
        if (win) previousEmails.push({ step_number: s, subject: win.subject, body: win.body });
      }

      if (!(lead.first_name || '').trim()) {
        const missingNameLog = await db.logActivity({
          organization_id: orgId,
          actor_id: req.user!.id,
          entity_type: 'lead',
          entity_id: lead.id,
          action: 'missing_first_name',
          summary: `Manual Step ${stepNumber} generation flagged missing first_name for ${lead.email}.`,
          level: 'warning',
        });
        broadcastToOrg(orgId, 'activity:logged', missingNameLog);
      }

      const variations = await generateAndScoreVariations(orgId, {
        lead,
        research,
        campaign,
        step,
        previousEmails,
      });

      const saved = await db.saveEmailVariations(orgId, campaignLeadId, stepNumber, variations);
      const winner = saved.find((v) => v.step_number === stepNumber && v.is_selected);
      if (winner) {
        await db.syncPendingScheduledEmailFromVariation(orgId, winner);
      }
      res.json({ variations: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Copy generation failed.' });
    }
  });

  app.post('/api/variations/:variationId/select', requireAuth, async (req: AuthedRequest, res) => {
    const orgId = req.user!.organization_id;
    const { subject, body } = req.body as { subject?: string; body?: string };
    const updated = await db.selectVariation(orgId, String(req.params.variationId), subject, body);
    if (!updated) {
      res.status(404).json({ error: 'Email variation not found.' });
      return;
    }
    broadcastToOrg(orgId, 'campaign:updated', { campaignLeadId: updated.campaign_lead_id });
    res.json({ variation: updated });
  });

  // ===== Email History Inspection & Optional Manual Approval =====
  app.get('/api/emails/history', requireAuth, async (req: AuthedRequest, res) => {
    const orgId = req.user!.organization_id;
    const campaignId = req.query.campaignId ? String(req.query.campaignId) : undefined;
    const status = req.query.status ? String(req.query.status) : undefined;
    const approvalStatus = req.query.approvalStatus ? String(req.query.approvalStatus) : undefined;
    const leadId = req.query.leadId ? String(req.query.leadId) : undefined;
    const emails = await db.listEmailsWithContext(orgId, { campaignId, status, approvalStatus, leadId });
    res.json({ emails });
  });

  app.post('/api/emails/:id/approve', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const emailId = String(req.params.id);
      const { action } = req.body as { action?: 'approve' | 'reject' };
      if (action !== 'approve' && action !== 'reject') {
        res.status(400).json({ error: "Action must be 'approve' or 'reject'." });
        return;
      }

      const emailRow = await db.findScheduledEmailById(emailId);
      if (!emailRow || emailRow.organization_id !== orgId) {
        res.status(404).json({ error: 'Scheduled email not found.' });
        return;
      }
      if (emailRow.status === 'sent') {
        res.status(409).json({ error: 'Sent emails are immutable and cannot be modified.' });
        return;
      }

      const now = new Date().toISOString();
      if (action === 'approve') {
        await db.updateScheduledEmail(emailId, {
          approval_status: 'approved',
          approved_by: 'manual',
          approved_at: now,
        });
        await db.updateCampaignLead(orgId, emailRow.campaign_lead_id, {
          status: 'scheduled',
          attention_reason: '',
        });
        const log = await db.logActivity({
          organization_id: orgId,
          actor_id: req.user!.id,
          entity_type: 'email',
          entity_id: emailId,
          action: 'email_manual_approved',
          summary: `Manually approved Step ${emailRow.step_number} (${emailRow.subject})`,
          level: 'info',
        });
        broadcastToOrg(orgId, 'activity:logged', log);
        triggerAsyncWorkerTick();
      } else {
        await db.updateScheduledEmail(emailId, {
          approval_status: 'rejected',
          status: 'cancelled',
          last_error: 'Rejected during optional manual review.',
        });
        await db.updateCampaignLead(orgId, emailRow.campaign_lead_id, {
          status: 'needs_attention',
          attention_reason: 'Email was rejected during optional manual review.',
        });
        const log = await db.logActivity({
          organization_id: orgId,
          actor_id: req.user!.id,
          entity_type: 'email',
          entity_id: emailId,
          action: 'email_manual_rejected',
          summary: `Manually rejected Step ${emailRow.step_number} (${emailRow.subject})`,
          level: 'warning',
        });
        broadcastToOrg(orgId, 'activity:logged', log);
      }

      const updated = await db.findScheduledEmailById(emailId);
      broadcastToOrg(orgId, 'campaign:updated', { campaignId: emailRow.campaign_id });
      res.json({ email: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Approval update failed.' });
    }
  });

  app.post('/api/emails/:id/retry', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const emailId = String(req.params.id);
      const emailRow = await db.findScheduledEmailById(emailId);
      if (!emailRow || emailRow.organization_id !== orgId) {
        res.status(404).json({ error: 'Scheduled email not found.' });
        return;
      }
      if (emailRow.status !== 'failed') {
        res.status(409).json({ error: `Only failed emails can be retried (current status: ${emailRow.status}).` });
        return;
      }
      const campaign = await db.getCampaign(orgId, emailRow.campaign_id);
      const lead = await db.getLead(orgId, emailRow.lead_id);
      const campLead = await db.getCampaignLead(orgId, emailRow.campaign_lead_id);
      if (!campaign || !lead || !campLead) {
        res.status(404).json({ error: 'Associated campaign or lead not found.' });
        return;
      }
      if (campaign.status === 'stopped') {
        res.status(409).json({ error: 'Cannot retry sending on a stopped campaign.' });
        return;
      }
      if (['replied', 'bounced', 'unsubscribed', 'suppressed'].includes(campLead.status)) {
        res.status(409).json({ error: `Cannot retry email for exited lead (${campLead.status}).` });
        return;
      }

      const slot = await computeCapacityAwareSendSlot({
        organizationId: orgId,
        campaign,
        lead,
        delayDays: 0,
        now: new Date(),
        preferredMailboxId: emailRow.mailbox_id || campLead.assigned_mailbox_id,
        excludeEmailId: emailRow.id,
      });

      await db.updateScheduledEmail(emailRow.id, {
        status: 'pending',
        retry_count: 0,
        next_retry_at: null,
        last_error: '',
        scheduled_for_utc: slot.scheduledForUtc,
        mailbox_id: slot.mailboxId,
      });
      await db.updateCampaignLead(orgId, campLead.id, {
        status: emailRow.approval_status === 'pending_review' ? 'waiting_eligibility' : 'scheduled',
        next_send_at: slot.scheduledForUtc,
        assigned_mailbox_id: slot.mailboxId || campLead.assigned_mailbox_id,
        attention_reason: '',
      });
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'email',
        entity_id: emailRow.id,
        action: 'email_send_retried',
        summary: `Re-queued failed Step ${emailRow.step_number} for ${lead.email}`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId: campaign.id });
      broadcastToOrg(orgId, 'activity:logged', log);
      if (campaign.status === 'active') triggerAsyncWorkerTick();
      res.json({ ok: true, email: await db.findScheduledEmailById(emailId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Email retry failed.' });
    }
  });

  app.patch('/api/scheduled-emails/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const emailId = String(req.params.id);
      const emailRow = await db.findScheduledEmailById(emailId);
      if (!emailRow || emailRow.organization_id !== orgId) {
        res.status(404).json({ error: 'Scheduled email not found.' });
        return;
      }
      if (emailRow.status === 'sent' || emailRow.status === 'processing') {
        res.status(409).json({
          error: `Emails with status "${emailRow.status}" are immutable and cannot be edited.`,
          code: 'EMAIL_IMMUTABLE',
        });
        return;
      }

      const body = (req.body || {}) as { subject?: unknown; body?: unknown };
      const nextSubject = typeof body.subject === 'string' ? body.subject.trim() : emailRow.subject;
      const nextBody = typeof body.body === 'string' ? body.body.trim() : emailRow.body;
      if (!nextSubject || !nextBody) {
        res.status(400).json({ error: 'Subject and email body cannot be empty.' });
        return;
      }

      await db.updateScheduledEmail(emailId, {
        subject: nextSubject,
        body: nextBody,
      });

      const variations = await db.listEmailVariations(orgId, emailRow.campaign_lead_id);
      const matchingVar =
        variations.find((v) => v.step_number === emailRow.step_number && v.is_selected) ||
        variations.find((v) => v.step_number === emailRow.step_number && v.variant_code === emailRow.variant_code);
      if (matchingVar) {
        await db.selectVariation(orgId, matchingVar.id, nextSubject, nextBody);
      }

      const updated = await db.findScheduledEmailById(emailId);
      for (const k of overviewCache.keys()) {
        if (k === orgId || k.startsWith(`${orgId}:`)) overviewCache.delete(k);
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'email',
        entity_id: emailId,
        action: 'scheduled_email_edited',
        summary: `Edited pre-send email copy for Step ${emailRow.step_number} (${nextSubject})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', { campaignId: emailRow.campaign_id });
      broadcastToOrg(orgId, 'analytics:updated', { campaignId: emailRow.campaign_id });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ email: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update scheduled email.' });
    }
  });

  // ===== Mailboxes (SpaceMail SMTP/IMAP) =====
  app.get('/api/mailboxes', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const mailboxes = await db.listMailboxes(req.user!.organization_id);
      res.json({ mailboxes: mailboxes.map(toSafeMailbox) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list mailboxes.' });
    }
  });

  app.post('/api/mailboxes', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const b = req.body as Record<string, unknown>;
      const email = String(b.email || '').trim().toLowerCase();
      const smtpHost = String(b.smtp_host || 'mail.spacemail.com').trim();
      const imapHost = String(b.imap_host || 'mail.spacemail.com').trim();
      const smtpUser = String(b.smtp_user || email).trim();
      const smtpPass = normalizeMailboxPassword(smtpHost, String(b.smtp_pass || ''));
      const imapUser = String(b.imap_user || email).trim();
      const imapPass = normalizeMailboxPassword(imapHost, String(b.imap_pass || smtpPass));
      const dailyLimit = Math.max(1, Math.min(500, Number(b.daily_limit || 30)));

      if (!email || !email.includes('@') || !smtpPass) {
        res.status(400).json({ error: 'Valid email address and SMTP / App password are required.' });
        return;
      }

      const mb = await db.createMailbox(orgId, {
        email,
        display_name: String(b.display_name || ''),
        smtp_host: smtpHost,
        smtp_port: Number(b.smtp_port || 465),
        smtp_user: smtpUser,
        smtp_pass_enc: encryptSecret(smtpPass),
        imap_host: imapHost,
        imap_port: Number(b.imap_port || 993),
        imap_user: imapUser,
        imap_pass_enc: encryptSecret(imapPass),
        daily_limit: dailyLimit,
        is_enabled: b.is_enabled !== false,
        health_status: 'unverified',
        last_checked_at: null,
        last_error: '',
      });

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'mailbox',
        entity_id: mb.id,
        action: 'mailbox_added',
        summary: `Connected mailbox ${mb.email} (${mb.smtp_host}:${mb.smtp_port})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'mailbox:updated', toSafeMailbox(mb));
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ mailbox: toSafeMailbox(mb) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create mailbox.' });
    }
  });

  app.patch('/api/mailboxes/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const existing = await db.getMailbox(orgId, String(req.params.id));
      if (!existing) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }
      const b = req.body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      const effectiveSmtpHost = b.smtp_host !== undefined ? String(b.smtp_host).trim() : existing.smtp_host;
      const effectiveImapHost = b.imap_host !== undefined ? String(b.imap_host).trim() : existing.imap_host;
      if (b.email !== undefined) patch.email = String(b.email).trim().toLowerCase();
      if (b.display_name !== undefined) patch.display_name = String(b.display_name);
      if (b.smtp_host !== undefined) patch.smtp_host = effectiveSmtpHost;
      if (b.smtp_port !== undefined) patch.smtp_port = Number(b.smtp_port);
      if (b.smtp_user !== undefined) patch.smtp_user = String(b.smtp_user);
      if (typeof b.smtp_pass === 'string' && b.smtp_pass.trim().length > 0) {
        patch.smtp_pass_enc = encryptSecret(normalizeMailboxPassword(effectiveSmtpHost, b.smtp_pass));
      }
      if (b.imap_host !== undefined) patch.imap_host = effectiveImapHost;
      if (b.imap_port !== undefined) patch.imap_port = Number(b.imap_port);
      if (b.imap_user !== undefined) patch.imap_user = String(b.imap_user);
      if (typeof b.imap_pass === 'string' && b.imap_pass.trim().length > 0) {
        patch.imap_pass_enc = encryptSecret(normalizeMailboxPassword(effectiveImapHost, b.imap_pass));
      }
      if (b.daily_limit !== undefined) patch.daily_limit = Math.max(1, Math.min(500, Number(b.daily_limit)));
      if (b.is_enabled !== undefined) patch.is_enabled = Boolean(b.is_enabled);

      const updated = await db.updateMailbox(orgId, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }
      broadcastToOrg(orgId, 'mailbox:updated', toSafeMailbox(updated));
      res.json({ mailbox: toSafeMailbox(updated) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update mailbox.' });
    }
  });

  app.delete('/api/mailboxes/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const ok = await db.deleteMailbox(req.user!.organization_id, String(req.params.id));
      if (!ok) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }
      broadcastToOrg(req.user!.organization_id, 'mailbox:deleted', { mailboxId: req.params.id });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete mailbox.' });
    }
  });

  app.post('/api/mailboxes/:id/test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const mb = await db.getMailbox(orgId, String(req.params.id));
      if (!mb) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }

      const mode = String((req.body as { mode?: string }).mode || 'both');
      const smtpPass = decryptSecret(mb.smtp_pass_enc);
      const imapPass = decryptSecret(mb.imap_pass_enc);

      const smtp =
        mode === 'imap'
          ? { ok: true, message: 'Skipped' }
          : mb.smtp_pass_enc && !smtpPass
          ? { ok: false, message: 'Stored SMTP password could not be decrypted (ENCRYPTION_KEY mismatch). Re-enter password.' }
          : await testSmtpConnection({
              host: mb.smtp_host,
              port: mb.smtp_port,
              user: mb.smtp_user,
              pass: smtpPass,
            });

      const imap =
        mode === 'smtp'
          ? { ok: true, message: 'Skipped' }
          : mb.imap_pass_enc && !imapPass
          ? { ok: false, message: 'Stored IMAP password could not be decrypted (ENCRYPTION_KEY mismatch). Re-enter password.' }
          : await testImapConnection({
              host: mb.imap_host,
              port: mb.imap_port,
              user: mb.imap_user,
              pass: imapPass,
            });

      const healthy = smtp.ok && imap.ok;
      const errSummary = [!smtp.ok ? `SMTP: ${smtp.message}` : '', !imap.ok ? `IMAP: ${imap.message}` : '']
        .filter(Boolean)
        .join(' | ');

      const updated = await db.updateMailbox(orgId, mb.id, {
        health_status: healthy ? 'healthy' : 'error',
        last_checked_at: new Date().toISOString(),
        last_error: errSummary,
      });

      if (!healthy) {
        await sendDiscordNotification(orgId, {
          type: 'mailbox_error',
          title: `Mailbox Health Check Failed: ${mb.email}`,
          message: errSummary,
        }).catch(() => {});
      }

      broadcastToOrg(orgId, 'mailbox:updated', updated ? toSafeMailbox(updated) : {});
      res.json({ healthy, smtp, imap, mailbox: updated ? toSafeMailbox(updated) : null });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Mailbox connection test failed.' });
    }
  });

  app.post('/api/mailboxes/:id/sync', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const mb = await db.getMailbox(orgId, String(req.params.id));
      if (!mb) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }
      const result = await pollMailboxImap(orgId, mb);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'IMAP sync failed.' });
    }
  });

  app.post('/api/mailboxes/:id/send-test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const mb = await db.getMailbox(orgId, String(req.params.id));
      if (!mb) {
        res.status(404).json({ error: 'Mailbox not found.' });
        return;
      }
      const { toEmail, subject, bodyText } = req.body as {
        toEmail?: string;
        subject?: string;
        bodyText?: string;
      };
      const recipient = (toEmail || '').trim().toLowerCase();
      if (!recipient || !recipient.includes('@')) {
        res.status(400).json({ error: 'Provide a valid recipient email address for the test send.' });
        return;
      }

      const sendRes = await sendMailViaSmtp({
        mailbox: mb,
        toEmail: recipient,
        subject: (subject || '').trim() || `GLIDE AI Delivery Test from ${mb.email}`,
        bodyText:
          (bodyText || '').trim() ||
          `Hello,\n\nThis is a live delivery test sent from ${mb.email} via GLIDE AI (${mb.smtp_host}:${mb.smtp_port}).\n\nIf you received this message cleanly, your sender mailbox is ready for outreach.`,
      });

      const todayPrefix = new Date().toISOString().slice(0, 10);
      const updated = await db.updateMailbox(orgId, mb.id, {
        health_status: 'healthy',
        last_checked_at: new Date().toISOString(),
        last_error: '',
        sent_today: (mb.last_reset_date === todayPrefix ? mb.sent_today : 0) + 1,
        total_sent: mb.total_sent + 1,
        last_reset_date: todayPrefix,
      });
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'mailbox',
        entity_id: mb.id,
        action: 'mailbox_test_email_sent',
        summary: `Sent test email from ${mb.email} to ${recipient}`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'mailbox:updated', updated ? toSafeMailbox(updated) : toSafeMailbox(mb));
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, messageId: sendRes.messageId, message: `Test email sent to ${recipient}.` });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Test email failed.' });
    }
  });

  // ===== Unified Inbox =====
  app.get('/api/inbox/conversations', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const [conversations, campaigns] = await Promise.all([
        db.listConversations(orgId),
        db.listCampaigns(orgId),
      ]);
      const neededLeadIds = Array.from(
        new Set(conversations.map((c) => c.lead_id).filter((id): id is string => Boolean(id)))
      );
      const leads = await db.listLeadsByIds(orgId, neededLeadIds);
      const campMap = new Map(campaigns.map((c) => [c.id, c.name]));
      const leadMap = new Map(leads.map((l) => [l.id, l]));
      res.json({
        conversations: conversations.map((c) => ({
          ...c,
          campaign_name: c.campaign_id ? campMap.get(c.campaign_id) || 'Campaign' : 'Direct',
          lead: c.lead_id ? leadMap.get(c.lead_id) || null : null,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list conversations.' });
    }
  });

  app.get('/api/inbox/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const conv = await db.getConversation(orgId, String(req.params.id));
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      const messages = await db.listMessages(orgId, conv.id);
      const lead = conv.lead_id ? await db.getLead(orgId, conv.lead_id) : null;
      const research = lead ? await db.getLeadResearch(orgId, lead.id) : null;
      res.json({ conversation: conv, messages, lead, research });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load conversation.' });
    }
  });

  app.patch('/api/inbox/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = (req.body || {}) as Record<string, unknown>;
      const patch: Partial<Conversation> = {};
      if (body.is_read !== undefined) patch.is_read = Boolean(body.is_read);
      if (body.is_archived !== undefined) patch.is_archived = Boolean(body.is_archived);
      if (typeof body.classification === 'string' && body.classification.trim()) {
        patch.classification = body.classification.trim() as Conversation['classification'];
      }
      if (body.classification_confidence !== undefined && Number.isFinite(Number(body.classification_confidence))) {
        patch.classification_confidence = Math.max(0, Math.min(100, Number(body.classification_confidence)));
      }
      if (typeof body.classification_reason === 'string') {
        patch.classification_reason = body.classification_reason;
      }
      const updated = await db.updateConversation(orgId, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      broadcastToOrg(orgId, 'inbox:updated', updated);
      res.json({ conversation: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update conversation.' });
    }
  });

  app.post('/api/inbox/conversations/:id/meeting', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const convId = String(req.params.id);
      const conv = await db.getConversation(orgId, convId);
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      const body = (req.body || {}) as { booked?: unknown; notes?: unknown };
      const booked = body.booked === undefined ? true : Boolean(body.booked);
      const notes = typeof body.notes === 'string' ? body.notes.trim() : conv.meeting_notes || '';
      const now = new Date().toISOString();

      const updated = await db.updateConversation(orgId, convId, {
        meeting_booked: booked,
        meeting_booked_at: booked ? now : null,
        meeting_notes: notes,
      });

      if (booked) {
        await db.recordEmailEvent({
          organization_id: orgId,
          scheduled_email_id: conv.scheduled_email_id ?? null,
          campaign_id: conv.campaign_id,
          lead_id: conv.lead_id,
          mailbox_id: conv.mailbox_id,
          event_type: 'meeting_booked',
          email_step: 1,
          is_unique: true,
          is_automated: false,
          idempotency_key: `meeting_booked:${conv.id}`,
          occurred_at: now,
          metadata: {
            conversation_id: conv.id,
            prospect_email: conv.prospect_email,
            notes,
            recorded_by: req.user!.id,
          },
        });
      } else {
        await db.deleteEmailEventByIdempotencyKey(orgId, `meeting_booked:${conv.id}`);
      }

      for (const k of overviewCache.keys()) {
        if (k === orgId || k.startsWith(`${orgId}:`)) overviewCache.delete(k);
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'inbox',
        entity_id: conv.id,
        action: booked ? 'meeting_booked_confirmed' : 'meeting_booked_removed',
        summary: booked
          ? `Confirmed meeting booked with ${conv.prospect_name || conv.prospect_email}`
          : `Unmarked meeting booked for ${conv.prospect_name || conv.prospect_email}`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'inbox:updated', updated);
      broadcastToOrg(orgId, 'analytics:updated', { conversationId: conv.id });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ conversation: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update meeting status.' });
    }
  });

  app.post('/api/inbox/conversations/:id/reply', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const conv = await db.getConversation(orgId, String(req.params.id));
      if (!conv) {
        res.status(404).json({ error: 'Conversation not found.' });
        return;
      }
      const { bodyText, subject, mailboxId } = req.body as {
        bodyText?: string;
        subject?: string;
        mailboxId?: string;
      };
      if (!bodyText?.trim()) {
        res.status(400).json({ error: 'Reply body cannot be empty.' });
        return;
      }

      const mailboxes = await db.listMailboxes(orgId);
      const mailbox = mailboxes.find((m) => m.id === (mailboxId || conv.mailbox_id)) || mailboxes.find((m) => m.is_enabled);
      if (!mailbox) {
        res.status(400).json({ error: 'No enabled SpaceMail mailbox available to send reply.' });
        return;
      }

      const existingMsgs = await db.listMessages(orgId, conv.id);
      const lastInbound = [...existingMsgs].reverse().find((m) => m.direction === 'inbound') || existingMsgs[existingMsgs.length - 1];
      const replySubject = subject?.trim() || (conv.subject.startsWith('Re:') ? conv.subject : `Re: ${conv.subject}`);

      const sendRes = await sendMailViaSmtp({
        mailbox,
        toEmail: conv.prospect_email,
        subject: replySubject,
        bodyText: bodyText.trim(),
        inReplyTo: lastInbound?.message_id,
      });

      const now = new Date().toISOString();
      const added = await db.addMessage({
        organization_id: orgId,
        conversation_id: conv.id,
        direction: 'outbound',
        from_email: mailbox.email,
        to_email: conv.prospect_email,
        subject: replySubject,
        body_text: bodyText.trim(),
        body_html: '',
        message_id: sendRes.messageId,
        in_reply_to: lastInbound?.message_id || '',
        received_at: now,
      });
      await db.updateConversation(orgId, conv.id, { last_message_at: now, is_read: true });
      broadcastToOrg(orgId, 'inbox:message', { conversationId: conv.id, message: added.message });
      res.json({ message: added.message });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to send manual reply.' });
    }
  });

  app.post('/api/inbox/sync', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const mailboxes = await db.listMailboxes(orgId);
      let ingested = 0;
      const errors: string[] = [];
      for (const mb of mailboxes) {
        if (!mb.is_enabled) continue;
        try {
          const r = await pollMailboxImap(orgId, mb);
          ingested += r.ingested;
        } catch (err) {
          errors.push(`${mb.email}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      res.json({ ok: errors.length === 0, ingested, errors });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Inbox sync failed.' });
    }
  });

  // ===== Knowledge Base & Semantic Embeddings =====
  app.get('/api/knowledge', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      let entries = await db.listKnowledge(orgId);
      if ((await hasAvailableGeminiKey(orgId)) && entries.some((e) => e.status === 'pending')) {
        for (const e of entries) {
          if (e.status === 'pending') {
            try {
              await indexKnowledgeEntry(orgId, e.id);
            } catch {
              // Keep pending if embedding API temporarily unavailable
            }
          }
        }
        entries = await db.listKnowledge(orgId);
      }
      res.json({ entries });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load knowledge base.' });
    }
  });

  app.post('/api/knowledge', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { title, category, content } = req.body as { title?: string; category?: string; content?: string };
      if (!title?.trim() || !content?.trim()) {
        res.status(400).json({ error: 'Title and content are required.' });
        return;
      }
      const entry = await db.createKnowledgeEntry({
        organization_id: orgId,
        title: title.trim(),
        category: category?.trim() || 'services',
        content: content.trim(),
        status: 'pending',
        chunk_count: 0,
      });
      try {
        await indexKnowledgeEntry(orgId, entry.id);
      } catch {
        // Entry saved even if Gemini embedding fails
      }
      const all = await db.listKnowledge(orgId);
      res.status(201).json({ entry: all.find((e) => e.id === entry.id) || entry });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create knowledge entry.' });
    }
  });

  app.patch('/api/knowledge/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = (req.body || {}) as Record<string, unknown>;
      const patch: Partial<KnowledgeEntry> = {};
      if (body.title !== undefined) {
        const title = String(body.title).trim();
        if (!title) {
          res.status(400).json({ error: 'Knowledge entry title cannot be empty.' });
          return;
        }
        patch.title = title;
      }
      if (body.category !== undefined) {
        patch.category = String(body.category).trim() || 'services';
      }
      if (body.content !== undefined) {
        const content = String(body.content).trim();
        if (!content) {
          res.status(400).json({ error: 'Knowledge entry content cannot be empty.' });
          return;
        }
        patch.content = content;
      }
      const updated = await db.updateKnowledgeEntry(orgId, String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Knowledge entry not found.' });
        return;
      }
      try {
        await indexKnowledgeEntry(orgId, updated.id);
      } catch {
        // ignore embedding error
      }
      const all = await db.listKnowledge(orgId);
      res.json({ entry: all.find((e) => e.id === updated.id) || updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update knowledge entry.' });
    }
  });

  app.delete('/api/knowledge/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const ok = await db.deleteKnowledgeEntry(req.user!.organization_id, String(req.params.id));
      res.json({ ok });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete knowledge entry.' });
    }
  });

  app.post('/api/knowledge/:id/reindex', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const chunks = await indexKnowledgeEntry(req.user!.organization_id, String(req.params.id));
      res.json({ ok: true, chunks });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Reindexing failed.' });
    }
  });

  app.post('/api/knowledge/search', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { query } = req.body as { query?: string };
      if (!query?.trim()) {
        res.status(400).json({ error: 'Search query is required.' });
        return;
      }
      const results = await retrieveRelevantKnowledge(req.user!.organization_id, query.trim(), 5);
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Semantic search failed.' });
    }
  });

  app.post('/api/knowledge/apply-glide-offer', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const result = await db.applyGlideOfferKnowledge(orgId);
      let entries = await db.listKnowledge(orgId);
      if (await hasAvailableGeminiKey(orgId)) {
        for (const e of entries) {
          if (e.status === 'pending') {
            try {
              await indexKnowledgeEntry(orgId, e.id);
            } catch {
              // Keep pending if embedding API temporarily unavailable
            }
          }
        }
        entries = await db.listKnowledge(orgId);
      }
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'knowledge',
        entity_id: 'glide_offer_sync',
        action: 'knowledge_offer_synced',
        summary: `Synced GLIDE expanded offer playbooks (${result.added} added, ${result.updated} updated, ${result.preservedCustom} custom preserved)`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ ok: true, ...result, entries });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to apply GLIDE offer playbooks.' });
    }
  });

  // ===== AI Agent Studio =====
  app.get('/api/agents', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const agents = await db.listAgentsWithConfigs(req.user!.organization_id);
      res.json({ agents });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load AI agents.' });
    }
  });

  const VALID_PROVIDERS = new Set<string>([
    'gemini',
    'openai',
    'anthropic',
    'openrouter',
    'groq',
    'deepseek',
    'custom',
  ]);
  const VALID_AGENT_PROVIDERS = new Set<string>(['auto', ...VALID_PROVIDERS]);

  app.put('/api/agents/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const body = req.body as Record<string, unknown>;
      if (typeof body.model === 'string' && !body.model.trim()) {
        res.status(400).json({ error: 'Primary model ID cannot be empty.' });
        return;
      }
      if (typeof body.provider === 'string' && !VALID_AGENT_PROVIDERS.has(body.provider)) {
        res.status(400).json({ error: `Unsupported AI provider '${body.provider}'.` });
        return;
      }
      if (typeof body.fallback_provider === 'string' && !VALID_AGENT_PROVIDERS.has(body.fallback_provider)) {
        res.status(400).json({ error: `Unsupported fallback AI provider '${body.fallback_provider}'.` });
        return;
      }
      await db.updateAgentConfig(orgId, String(req.params.id), {
        is_enabled: body.is_enabled !== undefined ? Boolean(body.is_enabled) : undefined,
        provider:
          typeof body.provider === 'string' && VALID_AGENT_PROVIDERS.has(body.provider)
            ? (body.provider as AgentProviderSetting)
            : undefined,
        model: typeof body.model === 'string' ? body.model.trim() : undefined,
        fallback_provider:
          typeof body.fallback_provider === 'string' && VALID_AGENT_PROVIDERS.has(body.fallback_provider)
            ? (body.fallback_provider as AgentProviderSetting)
            : undefined,
        fallback_model:
          typeof body.fallback_model === 'string'
            ? body.fallback_model === 'none'
              ? ''
              : body.fallback_model.trim()
            : undefined,
        key_pool_mode:
          body.key_pool_mode === 'specific_keys' || body.key_pool_mode === 'all_eligible'
            ? body.key_pool_mode
            : undefined,
        assigned_key_ids: Array.isArray(body.assigned_key_ids) ? body.assigned_key_ids.map(String) : undefined,
        max_retries: body.max_retries !== undefined ? Number(body.max_retries) : undefined,
        retry_backoff_ms: body.retry_backoff_ms !== undefined ? Number(body.retry_backoff_ms) : undefined,
        system_instructions: typeof body.system_instructions === 'string' ? body.system_instructions : undefined,
        temperature: body.temperature !== undefined ? Number(body.temperature) : undefined,
        thinking_level:
          body.thinking_level === 'LOW' || body.thinking_level === 'MEDIUM' || body.thinking_level === 'HIGH'
            ? body.thinking_level
            : undefined,
        change_note: typeof body.change_note === 'string' ? body.change_note : undefined,
        updated_by: req.user!.email,
      });
      const agents = await db.listAgentsWithConfigs(orgId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'ai_agent',
        entity_id: String(req.params.id),
        action: 'prompt_updated',
        summary: `Updated AI agent configuration (${String(body.change_note || 'Prompt Studio')})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ agents });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update agent.' });
    }
  });

  app.post('/api/agents/:id/reset-default', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      await db.resetAgentToDefaultPrompt(orgId, String(req.params.id), req.user!.email);
      const agents = await db.listAgentsWithConfigs(orgId);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'ai_agent',
        entity_id: String(req.params.id),
        action: 'prompt_reset_default',
        summary: 'Reset AI agent system prompt to latest GLIDE AI recommended default',
        level: 'info',
      });
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ agents });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load recommended prompt.' });
    }
  });

  app.post('/api/agents/:id/test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const {
        provider,
        model,
        fallback_provider,
        fallback_model,
        key_pool_mode,
        assigned_key_ids,
        max_retries,
        retry_backoff_ms,
        system_instructions,
        thinking_level,
        temperature,
        testInput,
      } = req.body as {
        provider?: AgentProviderSetting;
        model: string;
        fallback_provider?: AgentProviderSetting;
        fallback_model?: string;
        key_pool_mode?: 'all_eligible' | 'specific_keys';
        assigned_key_ids?: string[];
        max_retries?: number;
        retry_backoff_ms?: number;
        system_instructions: string;
        thinking_level: string;
        temperature?: number;
        testInput: string;
      };
      if (!testInput?.trim()) {
        res.status(400).json({ error: 'Test input prompt is required.' });
        return;
      }
      const output = await testAgentPrompt({
        organizationId: req.user!.organization_id,
        agentId: String(req.params.id),
        provider,
        model,
        fallbackProvider: fallback_provider,
        fallbackModel: fallback_model,
        keyPoolMode: key_pool_mode,
        assignedKeyIds: assigned_key_ids,
        maxRetries: max_retries,
        retryBackoffMs: retry_backoff_ms,
        systemInstructions: system_instructions,
        thinkingLevel: thinking_level,
        temperature,
        testInput: testInput.trim(),
      });
      res.json({ output });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Agent test execution failed.' });
    }
  });

  app.post('/api/agents/:id/verify-model', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { provider, model, fallback_provider, fallback_model } = req.body as {
        provider?: AgentProviderSetting;
        model?: string;
        fallback_provider?: AgentProviderSetting;
        fallback_model?: string;
      };
      const agents = await db.listAgentsWithConfigs(req.user!.organization_id);
      const target = agents.find((a) => a.id === String(req.params.id));
      if (!target) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      const result = await verifyAgentModels(
        req.user!.organization_id,
        target.id,
        model || target.config.model,
        fallback_model !== undefined ? fallback_model : target.config.fallback_model,
        provider ?? target.config.provider ?? 'auto',
        fallback_provider ?? target.config.fallback_provider ?? 'auto'
      );
      const updatedAgents = await db.listAgentsWithConfigs(req.user!.organization_id);
      res.json({ ...result, agents: updatedAgents });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Model verification failed.' });
    }
  });

  // ===== Suppression & Compliance =====
  app.get('/api/suppression', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const records = await db.listSuppressionRecords(req.user!.organization_id);
      res.json({ records });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load suppression list.' });
    }
  });

  app.post('/api/suppression', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { email, scope, campaign_id, reason, notes } = req.body as {
        email?: string;
        scope?: 'global' | 'campaign';
        campaign_id?: string | null;
        reason?: 'unsubscribe' | 'bounce' | 'do_not_contact' | 'manual';
        notes?: string;
      };
      if (!email || !email.includes('@')) {
        res.status(400).json({ error: 'Valid email address is required.' });
        return;
      }
      const rec = await db.addSuppressionRecord(orgId, {
        email: email.trim().toLowerCase(),
        scope: scope || 'global',
        campaign_id: scope === 'campaign' ? campaign_id || null : null,
        reason: reason || 'do_not_contact',
        source: req.user!.email,
        notes: notes || '',
      });

      const lead = await db.findLeadByEmail(orgId, email);
      if (lead) {
        await db.updateLead(orgId, lead.id, { outreach_status: 'suppressed' });
        await db.markLeadCampaignsStatusByLead(orgId, lead.id, 'suppressed');
        await db.cancelPendingEmailsForLead(orgId, lead.id, scope === 'campaign' ? campaign_id || undefined : undefined);
        const affectedEnrollments = await db.listCampaignLeadsByLead(orgId, lead.id);
        for (const cl of affectedEnrollments) {
          await checkCampaignCompletion(orgId, cl.campaign_id);
        }
      }

      res.status(201).json({ record: rec });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add suppression record.' });
    }
  });

  app.delete('/api/suppression/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const ok = await db.deleteSuppressionRecord(req.user!.organization_id, String(req.params.id));
      res.json({ ok });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to remove suppression record.' });
    }
  });

  // ===== Universal AI API Key Management & Usage Telemetry =====
  const handleListAiKeys = async (req: AuthedRequest, res: Response) => {
    const orgId = req.user!.organization_id;
    const [keys, rateLimits] = await Promise.all([db.listGeminiKeys(orgId), db.listRateLimits(orgId)]);
    const envRaw = process.env.GEMINI_API_KEY?.trim() || '';
    res.json({
      keys: keys.map((k) => toSafeGeminiKey(k, rateLimits)),
      envKeyConfigured: Boolean(envRaw),
      envKeyId: ENV_GEMINI_KEY_ID,
      envKeyHint: envRaw ? `••••${envRaw.slice(-4)}` : null,
      providerDefaults: PROVIDER_DEFAULT_BASE_URLS,
      suggestedModels: SUGGESTED_MODELS_BY_PROVIDER,
      projectMetadataNote:
        'Add API keys from any provider (Google Gemini, OpenAI, Anthropic Claude, OpenRouter, Groq, DeepSeek, or custom OpenAI-compatible endpoints). For keys sharing a Google Cloud project or account quota, assign the same Project / Account Label so cooldowns apply accurately.',
    });
  };
  app.get('/api/gemini-keys', requireAuth, handleListAiKeys);
  app.get('/api/ai-keys', requireAuth, handleListAiKeys);

  const handleCreateAiKey = async (req: AuthedRequest, res: Response) => {
    try {
      const orgId = req.user!.organization_id;
      const { name, provider, base_url, default_model, apiKey, google_cloud_project, is_enabled, autoTest } = req.body as {
        name?: string;
        provider?: string;
        base_url?: string;
        default_model?: string;
        apiKey?: string;
        google_cloud_project?: string;
        is_enabled?: boolean;
        autoTest?: boolean;
      };
      const cleanName = (name || '').trim();
      const cleanKey = (apiKey || '').trim();
      const chosenProvider: AIProvider =
        typeof provider === 'string' && VALID_PROVIDERS.has(provider) ? (provider as AIProvider) : 'gemini';
      const cleanBaseUrl = (base_url || PROVIDER_DEFAULT_BASE_URLS[chosenProvider] || '').trim().replace(/\/+$/, '');

      if (!cleanName || cleanKey.length < 6) {
        res.status(400).json({ error: 'Provide a custom key name and a valid API key.' });
        return;
      }
      if (chosenProvider === 'custom' && !cleanBaseUrl) {
        res.status(400).json({ error: 'Base URL is required for custom OpenAI-compatible providers.' });
        return;
      }
      if (cleanBaseUrl) {
        const parsed = new URL(cleanBaseUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          res.status(400).json({ error: 'API Base URL must start with http:// or https://.' });
          return;
        }
      }

      const created = await db.createGeminiKey(orgId, {
        name: cleanName,
        provider: chosenProvider,
        base_url: cleanBaseUrl,
        default_model: (default_model || '').trim(),
        key_enc: encryptSecret(cleanKey),
        key_fingerprint: hashToken(cleanKey),
        key_hint: `••••${cleanKey.slice(-4)}`,
        google_cloud_project: (google_cloud_project || '').trim(),
        is_enabled: is_enabled !== false,
      });

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'gemini_key',
        entity_id: created.id,
        action: 'ai_key_added',
        summary: `Added ${chosenProvider.toUpperCase()} API key "${created.name}" (${created.key_hint})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'activity:logged', log);

      if (autoTest !== false && created.is_enabled) {
        const testResult = await testGeminiApiKey(orgId, created.id);
        res.status(201).json({ key: testResult.key, testResult });
        return;
      }

      const rateLimits = await db.listRateLimits(orgId);
      res.status(201).json({ key: toSafeGeminiKey(created, rateLimits) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add API key.';
      const status = /already registered/i.test(msg) ? 409 : 400;
      res.status(status).json({ error: msg });
    }
  };
  app.post('/api/gemini-keys', requireAuth, requireAdminOrOwner, handleCreateAiKey);
  app.post('/api/ai-keys', requireAuth, requireAdminOrOwner, handleCreateAiKey);

  const handleUpdateAiKey = async (req: AuthedRequest, res: Response) => {
    try {
      const orgId = req.user!.organization_id;
      const id = String(req.params.id);
      const existing = await db.getGeminiKey(orgId, id);
      if (!existing) {
        res.status(404).json({ error: 'API key not found.' });
        return;
      }
      const b = req.body as {
        name?: string;
        provider?: string;
        base_url?: string;
        default_model?: string;
        apiKey?: string;
        google_cloud_project?: string;
        is_enabled?: boolean;
      };
      const patch: Parameters<typeof db.updateGeminiKey>[2] = {};
      if (typeof b.name === 'string' && b.name.trim()) patch.name = b.name.trim();
      if (typeof b.provider === 'string' && VALID_PROVIDERS.has(b.provider)) {
        patch.provider = b.provider as AIProvider;
      }
      if (typeof b.base_url === 'string') {
        const trimmedUrl = b.base_url.trim().replace(/\/+$/, '');
        if (trimmedUrl) {
          const parsed = new URL(trimmedUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            res.status(400).json({ error: 'API Base URL must start with http:// or https://.' });
            return;
          }
        }
        patch.base_url = trimmedUrl;
      }
      if (typeof b.default_model === 'string') patch.default_model = b.default_model.trim();
      if (typeof b.google_cloud_project === 'string') patch.google_cloud_project = b.google_cloud_project.trim();
      if (typeof b.is_enabled === 'boolean') {
        patch.is_enabled = b.is_enabled;
        patch.status = b.is_enabled ? (existing.last_tested_at ? 'active' : 'untested') : 'disabled';
      }
      if (typeof b.apiKey === 'string' && b.apiKey.trim().length >= 6) {
        const rawKey = b.apiKey.trim();
        patch.key_enc = encryptSecret(rawKey);
        patch.key_fingerprint = hashToken(rawKey);
        patch.key_hint = `••••${rawKey.slice(-4)}`;
        patch.status = patch.is_enabled === false ? 'disabled' : 'untested';
        patch.supported_models = [];
        patch.last_error = '';
      }

      const updated = await db.updateGeminiKey(orgId, id, patch);
      const rateLimits = await db.listRateLimits(orgId);
      res.json({ key: updated ? toSafeGeminiKey(updated, rateLimits) : null });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update API key.' });
    }
  };
  app.patch('/api/gemini-keys/:id', requireAuth, requireAdminOrOwner, handleUpdateAiKey);
  app.patch('/api/ai-keys/:id', requireAuth, requireAdminOrOwner, handleUpdateAiKey);

  const handleDeleteAiKey = async (req: AuthedRequest, res: Response) => {
    const orgId = req.user!.organization_id;
    const id = String(req.params.id);
    const existing = await db.getGeminiKey(orgId, id);
    const ok = await db.deleteGeminiKey(orgId, id);
    if (!ok) {
      res.status(404).json({ error: 'API key not found.' });
      return;
    }
    const log = await db.logActivity({
      organization_id: orgId,
      actor_id: req.user!.id,
      entity_type: 'gemini_key',
      entity_id: id,
      action: 'ai_key_removed',
      summary: `Removed ${existing?.provider?.toUpperCase() || 'AI'} API key "${existing?.name || id}"`,
      level: 'info',
    });
    broadcastToOrg(orgId, 'activity:logged', log);
    res.json({ ok: true });
  };
  app.delete('/api/gemini-keys/:id', requireAuth, requireAdminOrOwner, handleDeleteAiKey);
  app.delete('/api/ai-keys/:id', requireAuth, requireAdminOrOwner, handleDeleteAiKey);

  const handleTestAiKey = async (req: AuthedRequest, res: Response) => {
    try {
      const result = await testGeminiApiKey(req.user!.organization_id, String(req.params.id));
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, message: err instanceof Error ? err.message : 'Key test failed.' });
    }
  };
  app.post('/api/gemini-keys/:id/test', requireAuth, requireAdminOrOwner, handleTestAiKey);
  app.post('/api/ai-keys/:id/test', requireAuth, requireAdminOrOwner, handleTestAiKey);

  const handleAiUsage = async (req: AuthedRequest, res: Response) => {
    try {
      const orgId = req.user!.organization_id;
      const since7d = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const todayPrefix = new Date().toISOString().slice(0, 10);

      const [logs, keys, rateLimits] = await Promise.all([
        db.listGeminiUsageLogs(orgId, since7d, 3000),
        db.listGeminiKeys(orgId),
        db.listRateLimits(orgId),
      ]);

      const todayLogs = logs.filter((l) => l.created_at.startsWith(todayPrefix));
      const nowMs = Date.now();

      const agentMap = new Map<
        string,
        { agent_slug: string; requests_today: number; total_7d: number; success_today: number; failed_today: number; rate_limits_today: number }
      >();
      const modelMap = new Map<
        string,
        { model: string; provider: string; requests_today: number; total_7d: number; success_today: number; failed_today: number; rate_limits_today: number }
      >();
      const providerMap = new Map<
        string,
        { provider: string; requests_today: number; total_7d: number; success_today: number; failed_today: number; rate_limits_today: number }
      >();
      const projectMap = new Map<
        string,
        { project: string; requests_today: number; total_7d: number; success_today: number; failed_today: number; rate_limits_today: number }
      >();

      for (const l of logs) {
        const isToday = l.created_at.startsWith(todayPrefix);
        const isSucc = l.status === 'success';
        const isRl = l.status === 'rate_limited';
        const isFail = !isSucc;
        const prov = l.provider || 'gemini';

        const aEntry = agentMap.get(l.agent_slug) || {
          agent_slug: l.agent_slug,
          requests_today: 0,
          total_7d: 0,
          success_today: 0,
          failed_today: 0,
          rate_limits_today: 0,
        };
        aEntry.total_7d++;
        if (isToday) {
          aEntry.requests_today++;
          if (isSucc) aEntry.success_today++;
          if (isFail) aEntry.failed_today++;
          if (isRl) aEntry.rate_limits_today++;
        }
        agentMap.set(l.agent_slug, aEntry);

        const mKey = `${prov}:${l.model}`;
        const mEntry = modelMap.get(mKey) || {
          model: l.model,
          provider: prov,
          requests_today: 0,
          total_7d: 0,
          success_today: 0,
          failed_today: 0,
          rate_limits_today: 0,
        };
        mEntry.total_7d++;
        if (isToday) {
          mEntry.requests_today++;
          if (isSucc) mEntry.success_today++;
          if (isFail) mEntry.failed_today++;
          if (isRl) mEntry.rate_limits_today++;
        }
        modelMap.set(mKey, mEntry);

        const provEntry = providerMap.get(prov) || {
          provider: prov,
          requests_today: 0,
          total_7d: 0,
          success_today: 0,
          failed_today: 0,
          rate_limits_today: 0,
        };
        provEntry.total_7d++;
        if (isToday) {
          provEntry.requests_today++;
          if (isSucc) provEntry.success_today++;
          if (isFail) provEntry.failed_today++;
          if (isRl) provEntry.rate_limits_today++;
        }
        providerMap.set(prov, provEntry);

        const projLabel =
          l.google_cloud_project.trim() ||
          (l.key_id === ENV_GEMINI_KEY_ID ? 'env-default' : `${prov} (unscoped)`);
        const pEntry = projectMap.get(projLabel) || {
          project: projLabel,
          requests_today: 0,
          total_7d: 0,
          success_today: 0,
          failed_today: 0,
          rate_limits_today: 0,
        };
        pEntry.total_7d++;
        if (isToday) {
          pEntry.requests_today++;
          if (isSucc) pEntry.success_today++;
          if (isFail) pEntry.failed_today++;
          if (isRl) pEntry.rate_limits_today++;
        }
        projectMap.set(projLabel, pEntry);
      }

      const safeKeys = keys.map((k) => toSafeGeminiKey(k, rateLimits));
      const byKey = safeKeys.map((k) => {
        const keyToday = todayLogs.filter((l) => l.key_id === k.id);
        return {
          id: k.id,
          name: k.name,
          provider: k.provider,
          base_url: k.base_url,
          key_hint: k.key_hint,
          google_cloud_project: k.google_cloud_project || 'Unassigned',
          status: k.status,
          is_enabled: k.is_enabled,
          requests_today: keyToday.length,
          total_requests: k.request_count,
          success_count: k.success_count,
          error_count: k.error_count,
          rate_limit_count: k.rate_limit_count,
          active_cooldowns: k.active_cooldowns,
        };
      });

      const envLogs7d = logs.filter((l) => l.key_id === ENV_GEMINI_KEY_ID);
      const envLogsToday = todayLogs.filter((l) => l.key_id === ENV_GEMINI_KEY_ID);
      if (process.env.GEMINI_API_KEY?.trim() || envLogs7d.length > 0) {
        const envRaw = process.env.GEMINI_API_KEY?.trim() || '';
        byKey.push({
          id: ENV_GEMINI_KEY_ID,
          name: 'Server Environment (GEMINI_API_KEY)',
          provider: 'gemini',
          base_url: PROVIDER_DEFAULT_BASE_URLS.gemini,
          key_hint: envRaw ? `••••${envRaw.slice(-4)}` : 'Not set',
          google_cloud_project: 'env-default',
          status: envRaw ? 'active' : 'disabled',
          is_enabled: Boolean(envRaw),
          requests_today: envLogsToday.length,
          total_requests: envLogs7d.length,
          success_count: envLogs7d.filter((l) => l.status === 'success').length,
          error_count: envLogs7d.filter((l) => l.status !== 'success').length,
          rate_limit_count: envLogs7d.filter((l) => l.status === 'rate_limited').length,
          active_cooldowns: rateLimits
            .filter((r) => r.project_scope === 'env:gemini' && r.cooldown_until && new Date(r.cooldown_until).getTime() > nowMs)
            .map((r) => ({
              model: r.model,
              cooldown_until: r.cooldown_until!,
              last_status_code: r.last_status_code,
              last_error: r.last_error,
            })),
        });
      }

      const activeCooldowns = rateLimits
        .filter((r) => r.cooldown_until && new Date(r.cooldown_until).getTime() > nowMs)
        .map((r) => ({
          project_scope: r.project_scope,
          model: r.model,
          cooldown_until: r.cooldown_until!,
          consecutive_errors: r.consecutive_errors,
          last_status_code: r.last_status_code,
          last_error: r.last_error,
        }));

      const latencySum = todayLogs.reduce((acc, l) => acc + (l.latency_ms || 0), 0);

      res.json({
        summary: {
          requestsToday: todayLogs.length,
          successToday: todayLogs.filter((l) => l.status === 'success').length,
          failedToday: todayLogs.filter((l) => l.status !== 'success').length,
          rateLimits429Today: todayLogs.filter((l) => l.status === 'rate_limited').length,
          unavailable503Today: todayLogs.filter((l) => l.status === 'unavailable').length,
          avgLatencyMsToday: todayLogs.length > 0 ? Math.round(latencySum / todayLogs.length) : 0,
          total7d: logs.length,
          activeCooldownCount: activeCooldowns.length,
        },
        byAgent: Array.from(agentMap.values()).sort((a, b) => b.requests_today - a.requests_today || b.total_7d - a.total_7d),
        byModel: Array.from(modelMap.values()).sort((a, b) => b.requests_today - a.requests_today || b.total_7d - a.total_7d),
        byProvider: Array.from(providerMap.values()).sort((a, b) => b.requests_today - a.requests_today || b.total_7d - a.total_7d),
        byProject: Array.from(projectMap.values()).sort((a, b) => b.requests_today - a.requests_today || b.total_7d - a.total_7d),
        byKey,
        activeCooldowns,
        recentLogs: logs.slice(0, 25),
        quotaInfo: {
          telemetrySource: 'local_app_telemetry',
          googleQuotaExposed: false,
          remainingQuotaAvailable: false,
          explanation:
            'Counts above reflect local requests tracked by GLIDE AI across all configured AI providers (Gemini, OpenAI, Anthropic, OpenRouter, Groq, DeepSeek, Custom). Check your provider dashboard for account-level quota ceilings.',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load AI API usage telemetry.' });
    }
  };
  app.get('/api/gemini-usage', requireAuth, handleAiUsage);
  app.get('/api/ai-usage', requireAuth, handleAiUsage);

  // ===== Settings, Integrations & Team =====
  app.get('/api/settings', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const [settings, teamUsers, geminiReady] = await Promise.all([
        db.getSettings(orgId),
        db.listUsers(orgId),
        hasAvailableGeminiKey(orgId),
      ]);
      const crawl4ai = await getCrawl4AIConfig(orgId);
      const discordWebhook = await getDiscordWebhookUrl(orgId);
      const dbStatus = getDatabaseStatus();

      res.json({
        settings: {
          default_timezone: settings.default_timezone,
          default_daily_limit: settings.default_daily_limit,
          sending_window_start: settings.sending_window_start,
          sending_window_end: settings.sending_window_end,
          research_worker_paused: settings.research_worker_paused,
          research_auto_backfill: settings.research_auto_backfill,
          research_concurrency: settings.research_concurrency,
          research_max_completion_tokens: settings.research_max_completion_tokens,
          research_input_token_budget: settings.research_input_token_budget,
          research_request_delay_ms: settings.research_request_delay_ms,
          research_tpm_limit: settings.research_tpm_limit,
          research_otpm_limit: settings.research_otpm_limit,
          research_depth: settings.research_depth || 'standard',
          crawl4aiConfigured: Boolean(crawl4ai.baseUrl || crawl4ai.fallbackUrl),
          crawl4aiBaseUrl: crawl4ai.baseUrl,
          crawl4aiFallbackUrl: crawl4ai.fallbackUrl,
          crawl4aiTokenConfigured: Boolean(crawl4ai.apiToken),
          discordConfigured: Boolean(discordWebhook),
          geminiConfigured: geminiReady,
          encryptionConfigured: isEncryptionKeyConfigured(),
          database: dbStatus,
        },
        teamUsers,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load settings.' });
    }
  });

  app.put('/api/settings', requireAuth, requireAdminOrOwner, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const b = req.body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (typeof b.crawl4ai_base_url === 'string') {
        const trimmedUrl = b.crawl4ai_base_url.trim();
        patch.crawl4ai_base_url = trimmedUrl ? normalizeCrawl4AIBaseUrl(trimmedUrl) : '';
      }
      if (typeof b.crawl4ai_fallback_url === 'string') {
        const trimmedFallback = b.crawl4ai_fallback_url.trim();
        patch.crawl4ai_fallback_url = trimmedFallback ? normalizeCrawl4AIBaseUrl(trimmedFallback) : '';
      }
      if (typeof b.crawl4ai_api_token === 'string' && b.crawl4ai_api_token.trim()) {
        patch.crawl4ai_token_enc = encryptSecret(b.crawl4ai_api_token.trim());
      }
      if (typeof b.discord_webhook_url === 'string' && b.discord_webhook_url.trim()) {
        patch.discord_webhook_enc = encryptSecret(b.discord_webhook_url.trim());
      }
      if (b.default_timezone !== undefined) {
        const tz = String(b.default_timezone).trim();
        if (!tz || !isValidIanaTimezone(tz)) {
          res.status(400).json({ error: 'Invalid IANA timezone identifier.' });
          return;
        }
        patch.default_timezone = tz;
      }
      if (b.default_daily_limit !== undefined) {
        patch.default_daily_limit = Math.max(1, Math.min(1000, Number(b.default_daily_limit)));
      }
      if (b.sending_window_start !== undefined || b.sending_window_end !== undefined) {
        const current = await db.getSettings(orgId);
        const startRaw =
          b.sending_window_start !== undefined ? String(b.sending_window_start).trim() : current.sending_window_start;
        const endRaw =
          b.sending_window_end !== undefined ? String(b.sending_window_end).trim() : current.sending_window_end;
        const start = parseNormalizedTime24h(startRaw);
        const end = parseNormalizedTime24h(endRaw);
        if (!start || !end) {
          res.status(400).json({ error: 'Sending window times must be valid times (e.g. 8:30 AM or 08:30).' });
          return;
        }
        if (start >= end) {
          res.status(400).json({ error: 'Sending window start must be earlier than end.' });
          return;
        }
        if (b.sending_window_start !== undefined) patch.sending_window_start = start;
        if (b.sending_window_end !== undefined) patch.sending_window_end = end;
      }
      if (b.research_worker_paused !== undefined) patch.research_worker_paused = Boolean(b.research_worker_paused);
      if (b.research_auto_backfill !== undefined) patch.research_auto_backfill = Boolean(b.research_auto_backfill);
      if (b.research_concurrency !== undefined) {
        patch.research_concurrency = Math.max(1, Math.min(10, Math.round(Number(b.research_concurrency) || 1)));
      }
      if (b.research_max_completion_tokens !== undefined) {
        patch.research_max_completion_tokens = Math.max(
          250,
          Math.min(4096, Math.round(Number(b.research_max_completion_tokens) || 800))
        );
      }
      if (b.research_input_token_budget !== undefined) {
        patch.research_input_token_budget = Math.max(
          800,
          Math.min(12000, Math.round(Number(b.research_input_token_budget) || 2800))
        );
      }
      if (b.research_request_delay_ms !== undefined) {
        const parsedDelay = Number(b.research_request_delay_ms);
        patch.research_request_delay_ms = Math.max(
          0,
          Math.min(30000, Math.round(Number.isFinite(parsedDelay) ? parsedDelay : 4000))
        );
      }
      if (b.research_tpm_limit !== undefined) {
        patch.research_tpm_limit = Math.max(1000, Math.min(2_000_000, Math.round(Number(b.research_tpm_limit) || 8000)));
      }
      if (b.research_otpm_limit !== undefined) {
        patch.research_otpm_limit = Math.max(500, Math.min(500_000, Math.round(Number(b.research_otpm_limit) || 2000)));
      }
      if (b.research_depth === 'fast' || b.research_depth === 'standard' || b.research_depth === 'deep') {
        patch.research_depth = b.research_depth;
      }

      await db.upsertSettings(orgId, patch);
      if (patch.research_auto_backfill === true) {
        await db.runResearchBackfill(orgId, 500).catch(() => {});
        triggerResearchWorker();
      }
      const stats = await buildResearchDashboardData(orgId).catch(() => null);
      if (stats) broadcastToOrg(orgId, 'research:stats_updated', stats);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save settings.' });
    }
  });

  app.post('/api/settings/test-discord', requireAuth, requireAdminOrOwner, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { webhookUrl } = req.body as { webhookUrl?: string };
      if (webhookUrl?.trim()) {
        await db.upsertSettings(orgId, { discord_webhook_enc: encryptSecret(webhookUrl.trim()) });
      }
      const result = await sendDiscordNotification(orgId, {
        type: 'test',
        title: 'GLIDE AI Webhook Verified',
        message: `Connected by ${req.user!.full_name} (${req.user!.email}). Interested replies and system alerts will appear here in real time.`,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, message: err instanceof Error ? err.message : 'Discord test failed.' });
    }
  });

  app.post('/api/settings/test-crawl4ai', requireAuth, requireAdminOrOwner, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { baseUrl, apiToken } = req.body as { baseUrl?: string; apiToken?: string };
      const patch: Record<string, unknown> = {};
      if (typeof baseUrl === 'string' && baseUrl.trim()) {
        patch.crawl4ai_base_url = normalizeCrawl4AIBaseUrl(baseUrl.trim());
      }
      if (typeof apiToken === 'string' && apiToken.trim()) {
        patch.crawl4ai_token_enc = encryptSecret(apiToken.trim());
      }
      if (Object.keys(patch).length > 0) {
        await db.upsertSettings(orgId, patch);
      }
      const effective = await getCrawl4AIConfig(orgId);
      const urlToTest = baseUrl?.trim() ? normalizeCrawl4AIBaseUrl(baseUrl.trim()) : effective.baseUrl;
      const tokenToTest = apiToken?.trim() || effective.apiToken;
      const result = await testCrawl4AIConnection(urlToTest, tokenToTest);
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, message: err instanceof Error ? err.message : 'Crawl4AI test failed.' });
    }
  });

  app.post('/api/settings/supabase', requireAuth, requireAdminOrOwner, async (req: AuthedRequest, res) => {
    try {
      const { supabaseUrl, supabaseSecretKey } = req.body as {
        supabaseUrl?: string;
        supabaseSecretKey?: string;
      };
      if (supabaseUrl?.trim()) {
        saveRuntimeSupabaseConfig(
          supabaseUrl.trim(),
          supabaseSecretKey?.trim() ? encryptSecret(supabaseSecretKey.trim()) : ''
        );
      }
      const status = await initSupabaseIfAvailable(decryptSecret);
      res.json(status);
    } catch (err) {
      res.status(500).json({ connected: false, message: err instanceof Error ? err.message : 'Supabase check failed.' });
    }
  });

  app.get('/api/settings/supabase-schema', requireAuth, async (_req, res) => {
    const schemaPath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
    const sql = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf8') : '';
    res.json({ sql });
  });

  app.post('/api/team/users', requireAuth, async (req: AuthedRequest, res) => {
    try {
      if (req.user!.role === 'member') {
        res.status(403).json({ error: 'Only owners or admins can invite team members.' });
        return;
      }
      const { fullName, email, password, role } = req.body as {
        fullName?: string;
        email?: string;
        password?: string;
        role?: 'admin' | 'member';
      };
      if (!fullName?.trim() || !email?.includes('@') || !password || password.length < 8) {
        res.status(400).json({ error: 'Provide full name, valid email, and password (min 8 chars).' });
        return;
      }
      const created = await db.createTeamUser({
        organization_id: req.user!.organization_id,
        full_name: fullName.trim(),
        email: email.trim().toLowerCase(),
        role: role === 'admin' ? 'admin' : 'member',
        password_hash: hashPassword(password),
      });
      res.status(201).json({
        user: {
          id: created.id,
          organization_id: created.organization_id,
          email: created.email,
          full_name: created.full_name,
          role: created.role,
          is_active: created.is_active,
          last_login_at: created.last_login_at,
          created_at: created.created_at,
        },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user.' });
    }
  });

  app.post('/api/worker/tick', requireAuth, async (_req, res) => {
    try {
      const result = await runWorkerTick(false);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Worker tick failed.' });
    }
  });

  // ===== Frontend Serving (Vite dev middleware or production dist) =====
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`GLIDE AI server listening on http://0.0.0.0:${PORT}`);
    startAutonomousWorker().catch((err: unknown) => {
      console.error('Background worker startup error:', err);
    });
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
