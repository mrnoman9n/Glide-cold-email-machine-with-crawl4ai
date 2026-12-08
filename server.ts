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
import { buildResearchDashboardData, triggerResearchWorker } from './server/researchWorker.ts';
import type { AgentProviderSetting, AIProvider, Lead, SafeMailbox, SafeUser, User } from './server/types.ts';
import { attachWebSocketServer, broadcastToOrg, getConnectedClientCount } from './server/ws.ts';
import {
  enqueueLeadResearchIfNeeded,
  launchCampaignLeads,
  runWorkerTick,
  startAutonomousWorker,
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
  app.use(express.json({ limit: '6mb' }));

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
      }
      res.send(
        '<html><body style="font-family:sans-serif;padding:48px;max-width:520px;margin:0 auto;background:#060913;color:#e2e8f0;"><h2>You have been unsubscribed</h2><p style="color:#94a3b8;line-height:1.6;">Your email address has been added to our suppression list and you will not receive any further outreach messages.</p></body></html>'
      );
    } catch {
      res.status(500).send('Unable to process unsubscribe request.');
    }
  });

  // Optional 1x1 open tracking pixel (only embedded when campaign.track_opens === true)
  const TRANSPARENT_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  app.get('/api/track/open/:id.png', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const scheduled = await db.findScheduledEmailById(id);
      if (scheduled) {
        const campaign = await db.getCampaign(scheduled.organization_id, scheduled.campaign_id);
        if (campaign?.track_opens) {
          await db.recordEmailEvent({
            organization_id: scheduled.organization_id,
            scheduled_email_id: scheduled.id,
            campaign_id: scheduled.campaign_id,
            lead_id: scheduled.lead_id,
            mailbox_id: scheduled.mailbox_id,
            event_type: 'opened',
            metadata: { step_number: scheduled.step_number },
          });
          broadcastToOrg(scheduled.organization_id, 'analytics:updated', { event: 'opened', campaignId: scheduled.campaign_id });
        }
      }
    } catch {
      // Never fail pixel response
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(TRANSPARENT_PNG);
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

  // ===== Overview & Analytics =====
  app.get('/api/analytics/overview', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const [leadCounts, campaigns, mailboxes, events, scheduled, conversations, activity, jobs, notifications, variantPerformance] =
        await Promise.all([
          db.getLeadCounts(orgId),
          db.listCampaigns(orgId),
          db.listMailboxes(orgId),
          db.listEmailEvents(orgId, 2000),
          db.listScheduledEmails(orgId),
          db.listConversations(orgId),
          db.listActivityLogs(orgId, 25),
          db.listRecentJobs(orgId, 20),
          db.listNotifications(orgId, 20),
          db.getVariantPerformance(orgId),
        ]);

      const sentEvents = events.filter((e) => e.event_type === 'sent');
      const failedEvents = events.filter((e) => e.event_type === 'failed');
      const openEvents = events.filter((e) => e.event_type === 'opened');
      const replyEvents = events.filter((e) => e.event_type === 'replied');
      const bounceEvents = events.filter((e) => e.event_type === 'bounced');

      const emailsSent = sentEvents.length;
      const emailsBounced = bounceEvents.length;
      const emailsDelivered = Math.max(0, emailsSent - emailsBounced);
      const uniqueOpened = new Set(openEvents.map((e) => e.scheduled_email_id || e.lead_id)).size;
      const uniqueReplied = Math.max(
        new Set(replyEvents.map((e) => e.lead_id)).size,
        conversations.filter((c) => !['Bounce', 'Out of office'].includes(c.classification)).length
      );
      const positiveConversations = conversations.filter((c) =>
        ['Interested', 'Positive', 'Meeting request'].includes(c.classification)
      );
      const meetingsRequested = conversations.filter((c) => c.classification === 'Meeting request').length;

      const openRate = emailsDelivered > 0 ? Number(((uniqueOpened / emailsDelivered) * 100).toFixed(1)) : 0;
      const replyRate = emailsDelivered > 0 ? Number(((uniqueReplied / emailsDelivered) * 100).toFixed(1)) : 0;
      const positiveReplyRate =
        emailsDelivered > 0 ? Number(((positiveConversations.length / emailsDelivered) * 100).toFixed(1)) : 0;
      const bounceRate = emailsSent > 0 ? Number(((emailsBounced / emailsSent) * 100).toFixed(1)) : 0;

      // Build 14-day time series strictly from actual DB events
      const dayBuckets = new Map<string, { date: string; sent: number; opens: number; replies: number; bounces: number }>();
      for (let d = 13; d >= 0; d--) {
        const dt = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
        dayBuckets.set(dt, { date: dt.slice(5), sent: 0, opens: 0, replies: 0, bounces: 0 });
      }
      for (const ev of events) {
        const day = ev.created_at.slice(0, 10);
        const bucket = dayBuckets.get(day);
        if (!bucket) continue;
        if (ev.event_type === 'sent') bucket.sent++;
        if (ev.event_type === 'opened') bucket.opens++;
        if (ev.event_type === 'replied') bucket.replies++;
        if (ev.event_type === 'bounced') bucket.bounces++;
      }

      const campaignBreakdown = await Promise.all(
        campaigns.map(async (c) => {
          const cLeads = await db.listCampaignLeads(orgId, c.id);
          const cSent = sentEvents.filter((e) => e.campaign_id === c.id).length;
          const cOpens = openEvents.filter((e) => e.campaign_id === c.id).length;
          const cReplies = conversations.filter((cv) => cv.campaign_id === c.id).length;
          const cPositive = conversations.filter(
            (cv) => cv.campaign_id === c.id && ['Interested', 'Positive', 'Meeting request'].includes(cv.classification)
          ).length;
          const cBounced = bounceEvents.filter((e) => e.campaign_id === c.id).length;
          return {
            id: c.id,
            name: c.name,
            status: c.status,
            leadsCount: cLeads.length,
            sent: cSent,
            opens: cOpens,
            replies: cReplies,
            positiveReplies: cPositive,
            bounces: cBounced,
            replyRate: cSent > 0 ? Number(((cReplies / cSent) * 100).toFixed(1)) : 0,
          };
        })
      );

      const mailboxBreakdown = mailboxes.map((m) => ({
        id: m.id,
        email: m.email,
        health_status: m.health_status,
        is_enabled: m.is_enabled,
        sent_today: m.sent_today,
        daily_limit: m.daily_limit,
        total_sent: m.total_sent,
        bounces: bounceEvents.filter((e) => e.mailbox_id === m.id).length,
        replies: conversations.filter((cv) => cv.mailbox_id === m.id).length,
      }));

      const classificationCounts: Record<string, number> = {};
      for (const c of conversations) {
        classificationCounts[c.classification] = (classificationCounts[c.classification] || 0) + 1;
      }

      res.json({
        kpis: {
          totalLeads: leadCounts.totalLeads,
          researchedLeads: leadCounts.researchedLeads,
          totalCampaigns: campaigns.length,
          activeCampaigns: campaigns.filter((c) => c.status === 'active').length,
          emailsSent,
          emailsDelivered,
          deliveryFailures: failedEvents.length,
          openRate,
          replyRate,
          positiveReplyRate,
          bounceRate,
          interestedProspects: positiveConversations.length,
          meetingsRequested,
          activeMailboxes: mailboxes.filter((m) => m.is_enabled).length,
          totalMailboxes: mailboxes.length,
          scheduledEmails: scheduled.filter((s) => s.status === 'pending').length,
        },
        dailyChart: Array.from(dayBuckets.values()),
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
          geminiConfigured: await hasAvailableGeminiKey(orgId),
          pendingJobs: jobs.filter((j) => j.status === 'pending' || j.status === 'running').length,
          failedJobs: jobs.filter((j) => j.status === 'failed').length,
        },
      });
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
      const updated = await db.updateLearningInsight(orgId, String(req.params.id), req.body);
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
    const ok = await db.deleteLearningInsight(req.user!.organization_id, String(req.params.id));
    res.json({ ok });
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
      const cleanIds = leadIds.map(String).filter(Boolean);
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

  app.post('/api/leads/export', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { leadIds, search, statusFilter, tag } = req.body as {
        leadIds?: string[];
        search?: string;
        statusFilter?: string;
        tag?: string;
      };
      const ids =
        Array.isArray(leadIds) && leadIds.length > 0
          ? leadIds.map(String)
          : await db.listMatchingLeadIds(orgId, {
              search: search || '',
              statusFilter: (statusFilter as 'all') || 'all',
              tag: tag || '',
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
      const { lead, duplicate } = await db.createLead(orgId, {
        ...(body as Record<string, string>),
        tags: rawTags,
        email: emailStr,
      });
      if (duplicate) {
        res.status(409).json({ error: `Duplicate lead detected for ${lead.email}.`, lead });
        return;
      }
      let shouldTick = false;
      if (lead.website?.trim()) {
        await db.enqueueResearchJob(orgId, { leadId: lead.id, priority: 50, researchVersion: lead.research_version });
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
      res.status(201).json({ lead });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create lead.' });
    }
  });

  app.post('/api/leads/import', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { rows, campaignId } = req.body as {
        rows?: Array<Record<string, string>>;
        campaignId?: string;
      };
      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'No lead rows provided for import.' });
        return;
      }

      const targetCampaign = campaignId ? await db.getCampaign(orgId, campaignId) : null;
      let createdCount = 0;
      let duplicateCount = 0;
      let invalidCount = 0;
      let queuedForCampaign = 0;
      const importedLeads = [];
      const researchLeadIds: string[] = [];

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
        const { lead, duplicate } = await db.createLead(orgId, { ...raw, tags: rawTags, email });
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
        entity_id: campaignId || 'bulk',
        action: 'leads_imported',
        summary: `Imported ${createdCount} leads (${duplicateCount} duplicates skipped, ${invalidCount} invalid, ${researchQueuedCount} queued for autonomous research)`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'leads:imported', { createdCount, duplicateCount, researchQueuedCount });
      broadcastToOrg(orgId, 'activity:logged', log);

      res.json({ createdCount, duplicateCount, invalidCount, researchQueuedCount, leads: importedLeads });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bulk lead import failed.' });
    }
  });

  app.patch('/api/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
    const updated = await db.updateLead(req.user!.organization_id, String(req.params.id), req.body);
    if (!updated) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    broadcastToOrg(req.user!.organization_id, 'lead:updated', updated);
    res.json({ lead: updated });
  });

  app.delete('/api/leads/:id', requireAuth, async (req: AuthedRequest, res) => {
    const ok = await db.deleteLead(req.user!.organization_id, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    broadcastToOrg(req.user!.organization_id, 'lead:deleted', { leadId: req.params.id });
    res.json({ ok: true });
  });

  app.get('/api/leads/:id/detail', requireAuth, async (req: AuthedRequest, res) => {
    const detail = await db.getLeadDetail(req.user!.organization_id, String(req.params.id));
    if (!detail) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    res.json(detail);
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

  // ===== Campaigns, Sequences & 3-Variation AI Copywriting =====
  app.get('/api/campaigns', requireAuth, async (req: AuthedRequest, res) => {
    const orgId = req.user!.organization_id;
    const [campaigns, events, conversations] = await Promise.all([
      db.listCampaigns(orgId),
      db.listEmailEvents(orgId, 2000),
      db.listConversations(orgId),
    ]);
    const enriched = await Promise.all(
      campaigns.map(async (c) => {
        const leads = await db.listCampaignLeads(orgId, c.id);
        const sent = events.filter((e) => e.campaign_id === c.id && e.event_type === 'sent').length;
        const replies = conversations.filter((cv) => cv.campaign_id === c.id).length;
        const positive = conversations.filter(
          (cv) => cv.campaign_id === c.id && ['Interested', 'Positive', 'Meeting request'].includes(cv.classification)
        ).length;
        return {
          ...c,
          leads_count: leads.length,
          sent_count: sent,
          replies_count: replies,
          positive_count: positive,
        };
      })
    );
    res.json({ campaigns: enriched });
  });

  app.post('/api/campaigns', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const { name, sequences, ...rest } = req.body as {
        name?: string;
        sequences?: Array<{ step_number: number; delay_days: number; subject_guidance: string; angle_guidance: string }>;
      };
      if (!name?.trim()) {
        res.status(400).json({ error: 'Campaign name is required.' });
        return;
      }
      const campaign = await db.createCampaign(orgId, { name: name.trim(), ...rest }, sequences);
      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaign.id,
        action: 'campaign_created',
        summary: `Created campaign "${campaign.name}"`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', campaign);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.status(201).json({ campaign });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create campaign.' });
    }
  });

  app.get('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    const orgId = req.user!.organization_id;
    const campaign = await db.getCampaign(orgId, String(req.params.id));
    if (!campaign) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }
    const [sequences, campaignLeads, scheduledEmails, metrics, activityLogs] = await Promise.all([
      db.listCampaignSequences(orgId, campaign.id),
      db.listCampaignLeads(orgId, campaign.id),
      db.listScheduledEmails(orgId, campaign.id),
      db.getCampaignDashboardMetrics(orgId, campaign.id),
      db.listActivityLogsForCampaign(orgId, campaign.id, 80),
    ]);

    const neededLeadIds = Array.from(new Set(campaignLeads.map((cl) => cl.lead_id).filter(Boolean)));
    const campaignLeadRows = await db.listLeadsByIds(orgId, neededLeadIds);
    const leadMap = new Map(campaignLeadRows.map((l) => [l.id, l]));
    const enrichedLeads = await Promise.all(
      campaignLeads.map(async (cl) => ({
        ...cl,
        lead: leadMap.get(cl.lead_id) || null,
        variations: await db.listEmailVariations(orgId, cl.id),
      }))
    );

    res.json({ campaign, sequences, campaignLeads: enrichedLeads, scheduledEmails, metrics, activityLogs });
  });

  app.patch('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const updated = await db.updateCampaign(orgId, campaignId, req.body);
      if (!updated) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      if (req.body.status === 'active') {
        await launchCampaignLeads(orgId, campaignId);
      } else if (req.body.status === 'stopped') {
        await db.cancelPendingEmailsForCampaign(orgId, campaignId);
      }

      const log = await db.logActivity({
        organization_id: orgId,
        actor_id: req.user!.id,
        entity_type: 'campaign',
        entity_id: campaignId,
        action: 'campaign_updated',
        summary: `Updated campaign "${updated.name}" (status: ${updated.status})`,
        level: 'info',
      });
      broadcastToOrg(orgId, 'campaign:updated', updated);
      broadcastToOrg(orgId, 'activity:logged', log);
      res.json({ campaign: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update campaign.' });
    }
  });

  app.delete('/api/campaigns/:id', requireAuth, async (req: AuthedRequest, res) => {
    const ok = await db.deleteCampaign(req.user!.organization_id, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Campaign not found.' });
      return;
    }
    broadcastToOrg(req.user!.organization_id, 'campaign:deleted', { campaignId: req.params.id });
    res.json({ ok: true });
  });

  app.put('/api/campaigns/:id/sequences', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const steps = req.body.sequences as Array<{
        step_number: number;
        delay_days: number;
        subject_guidance: string;
        angle_guidance: string;
      }>;
      const updated = await db.upsertCampaignSequences(orgId, String(req.params.id), steps);
      res.json({ sequences: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update sequence.' });
    }
  });

  app.post('/api/campaigns/:id/leads', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const { leadIds } = req.body as { leadIds?: string[] };
      if (!Array.isArray(leadIds) || leadIds.length === 0) {
        res.status(400).json({ error: 'Select at least one lead.' });
        return;
      }
      const campaign = await db.getCampaign(orgId, campaignId);
      if (!campaign) {
        res.status(404).json({ error: 'Campaign not found.' });
        return;
      }

      let added = 0;
      let researchQueued = 0;
      for (const leadId of leadIds) {
        const lead = await db.getLead(orgId, leadId);
        if (!lead) continue;
        if (await db.isSuppressed(orgId, lead.email, campaignId)) continue;
        const result = await db.addLeadToCampaign(orgId, campaignId, leadId);
        if (result.created) {
          added++;
          if (await enqueueLeadResearchIfNeeded(orgId, leadId)) {
            researchQueued++;
          }
          if (campaign.status === 'active') {
            await db.enqueueJob(orgId, 'generate_sequence', {
              campaignId,
              campaignLeadId: result.record.id,
              stepNumber: 1,
              scheduleSend: true,
            });
          }
        }
      }

      if ((campaign.status === 'active' && added > 0) || researchQueued > 0) {
        triggerAsyncWorkerTick();
      }
      broadcastToOrg(orgId, 'campaign:updated', { campaignId });
      res.json({ added, researchQueued });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to enroll leads.' });
    }
  });

  app.post('/api/campaigns/:id/leads/:campaignLeadId/retry', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaignLeadId = String(req.params.campaignLeadId);
      const campaign = await db.getCampaign(orgId, campaignId);
      const campLead = await db.getCampaignLead(orgId, campaignLeadId);
      if (!campaign || !campLead || campLead.campaign_id !== campaignId) {
        res.status(404).json({ error: 'Campaign or enrolled lead not found.' });
        return;
      }
      await enqueueLeadResearchIfNeeded(orgId, campLead.lead_id);
      await db.updateCampaignLead(orgId, campaignLeadId, {
        status: 'queued',
        attention_reason: '',
      });
      await db.enqueueJob(orgId, 'generate_sequence', {
        campaignId,
        campaignLeadId,
        stepNumber: campLead.current_step || 1,
        scheduleSend: campaign.status === 'active',
      });
      triggerAsyncWorkerTick();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
    }
  });

  app.post('/api/campaigns/:id/leads/:campaignLeadId/generate', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const campaignId = String(req.params.id);
      const campaignLeadId = String(req.params.campaignLeadId);
      const stepNumber = Number(req.body.stepNumber || 1);

      const campaign = await db.getCampaign(orgId, campaignId);
      const campLead = await db.getCampaignLead(orgId, campaignLeadId);
      if (!campaign || !campLead) {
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

      const existingVars = await db.listEmailVariations(orgId, campaignLeadId);
      const previousEmails = [];
      for (let s = 1; s < stepNumber; s++) {
        const win = existingVars.find((v) => v.step_number === s && v.is_selected);
        if (win) previousEmails.push({ step_number: s, subject: win.subject, body: win.body });
      }

      const variations = await generateAndScoreVariations(orgId, {
        lead,
        research,
        campaign,
        step,
        previousEmails,
      });

      const saved = await db.saveEmailVariations(orgId, campaignLeadId, stepNumber, variations);
      res.json({ variations: saved });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Copy generation failed.' });
    }
  });

  app.post('/api/variations/:variationId/select', requireAuth, async (req: AuthedRequest, res) => {
    const { subject, body } = req.body as { subject?: string; body?: string };
    const updated = await db.selectVariation(req.user!.organization_id, String(req.params.variationId), subject, body);
    if (!updated) {
      res.status(404).json({ error: 'Email variation not found.' });
      return;
    }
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
      res.json({ email: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Approval update failed.' });
    }
  });

  // ===== Mailboxes (SpaceMail SMTP/IMAP) =====
  app.get('/api/mailboxes', requireAuth, async (req: AuthedRequest, res) => {
    const mailboxes = await db.listMailboxes(req.user!.organization_id);
    res.json({ mailboxes: mailboxes.map(toSafeMailbox) });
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
    const ok = await db.deleteMailbox(req.user!.organization_id, String(req.params.id));
    if (!ok) {
      res.status(404).json({ error: 'Mailbox not found.' });
      return;
    }
    broadcastToOrg(req.user!.organization_id, 'mailbox:deleted', { mailboxId: req.params.id });
    res.json({ ok: true });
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
  });

  app.get('/api/inbox/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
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
  });

  app.patch('/api/inbox/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
    const updated = await db.updateConversation(req.user!.organization_id, String(req.params.id), req.body);
    if (!updated) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    broadcastToOrg(req.user!.organization_id, 'inbox:updated', updated);
    res.json({ conversation: updated });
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
      const updated = await db.updateKnowledgeEntry(orgId, String(req.params.id), req.body);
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
    const ok = await db.deleteKnowledgeEntry(req.user!.organization_id, String(req.params.id));
    res.json({ ok });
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

  // ===== AI Agent Studio =====
  app.get('/api/agents', requireAuth, async (req: AuthedRequest, res) => {
    const agents = await db.listAgentsWithConfigs(req.user!.organization_id);
    res.json({ agents });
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
    const records = await db.listSuppressionRecords(req.user!.organization_id);
    res.json({ records });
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
      }

      res.status(201).json({ record: rec });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add suppression record.' });
    }
  });

  app.delete('/api/suppression/:id', requireAuth, async (req: AuthedRequest, res) => {
    const ok = await db.deleteSuppressionRecord(req.user!.organization_id, String(req.params.id));
    res.json({ ok });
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
        crawl4aiConfigured: Boolean(crawl4ai.baseUrl),
        crawl4aiBaseUrl: crawl4ai.baseUrl,
        crawl4aiTokenConfigured: Boolean(crawl4ai.apiToken),
        discordConfigured: Boolean(discordWebhook),
        geminiConfigured: geminiReady,
        encryptionConfigured: isEncryptionKeyConfigured(),
        database: dbStatus,
      },
      teamUsers,
    });
  });

  app.put('/api/settings', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orgId = req.user!.organization_id;
      const b = req.body as Record<string, unknown>;
      const patch: Record<string, unknown> = {};
      if (typeof b.crawl4ai_base_url === 'string') {
        const trimmedUrl = b.crawl4ai_base_url.trim();
        patch.crawl4ai_base_url = trimmedUrl ? normalizeCrawl4AIBaseUrl(trimmedUrl) : '';
      }
      if (typeof b.crawl4ai_api_token === 'string' && b.crawl4ai_api_token.trim()) {
        patch.crawl4ai_token_enc = encryptSecret(b.crawl4ai_api_token.trim());
      }
      if (typeof b.discord_webhook_url === 'string' && b.discord_webhook_url.trim()) {
        patch.discord_webhook_enc = encryptSecret(b.discord_webhook_url.trim());
      }
      if (b.default_timezone !== undefined) patch.default_timezone = String(b.default_timezone);
      if (b.default_daily_limit !== undefined) {
        patch.default_daily_limit = Math.max(1, Math.min(1000, Number(b.default_daily_limit)));
      }
      if (b.sending_window_start !== undefined) patch.sending_window_start = String(b.sending_window_start);
      if (b.sending_window_end !== undefined) patch.sending_window_end = String(b.sending_window_end);
      if (b.research_worker_paused !== undefined) patch.research_worker_paused = Boolean(b.research_worker_paused);
      if (b.research_auto_backfill !== undefined) patch.research_auto_backfill = Boolean(b.research_auto_backfill);
      if (b.research_concurrency !== undefined) {
        patch.research_concurrency = Math.max(1, Math.min(5, Math.round(Number(b.research_concurrency) || 1)));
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

  app.post('/api/settings/test-discord', requireAuth, async (req: AuthedRequest, res) => {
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
  });

  app.post('/api/settings/test-crawl4ai', requireAuth, async (req: AuthedRequest, res) => {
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

  app.post('/api/settings/supabase', requireAuth, async (req: AuthedRequest, res) => {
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
    const result = await runWorkerTick(false);
    res.json({ ok: true, ...result });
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
    startAutonomousWorker().catch((err) => {
      console.error('Background worker startup error:', err);
    });
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
