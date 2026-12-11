import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '0.0.0.0', () => {
      const addr = srv.address();
      srv.close(() => {
        if (!addr || typeof addr === 'string') reject(new Error('Failed to get free port'));
        else resolve(addr.port);
      });
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function spawnGlideServer(env: Record<string, string>): {
  proc: ChildProcess;
  stop: () => Promise<void>;
} {
  const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
  const proc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  const stop = async () => {
    if (proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          if (proc.pid) process.kill(-proc.pid, 'SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        if (proc.pid) process.kill(-proc.pid, 'SIGTERM');
        else proc.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  };

  return { proc, stop };
}

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  assert(setCookie, 'Expected Set-Cookie header');
  const match = setCookie.match(/glide_session=([^;]+)/);
  assert(match, `Expected glide_session cookie in "${setCookie}"`);
  return `glide_session=${match[1]}`;
}

async function reqJson<T>(
  baseUrl: string,
  cookie: string,
  route: string,
  init: RequestInit = {}
): Promise<{ status: number; data: T }> {
  const headers = new Headers(init.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (cookie) headers.set('Cookie', cookie);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${baseUrl}${route}`, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

async function run() {
  const tempDbPath = path.join(os.tmpdir(), `glide-campaign-audit-12h-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SECRET_KEY = '';
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.SESSION_SECRET = 'audit-12h-secret-0123456789abcdef';

  const {
    parseNormalizedTime24h,
    formatTime24To12h,
    computeNextValidSendUtc,
  } = await import('../server/timezone.ts');
  const {
    normalizeTime24h,
    formatTimeHm12h,
    formatSendingWindow12h,
    formatDateTime12h,
    formatTimeOnly12h,
  } = await import('../src/lib/datetime.ts');
  const { db } = await import('../server/db.ts');
  const { encryptSecret, hashPassword } = await import('../server/crypto.ts');
  const {
    launchCampaignLeads,
    pauseCampaignExecution,
    processDueEmails,
  } = await import('../server/worker.ts');
  const { setDryRunMailSink } = await import('../server/mailer.ts');

  const cleanup = () => {
    for (const suffix of ['', '-shm', '-wal']) {
      try {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      } catch {
        // ignore
      }
    }
  };

  let serverStop: (() => Promise<void>) | null = null;

  try {
    // 1. Verify 12-hour AM/PM <-> 24-hour normalization & formatting edge cases
    assert.equal(parseNormalizedTime24h('12:00 AM'), '00:00');
    assert.equal(parseNormalizedTime24h('12:00 PM'), '12:00');
    assert.equal(parseNormalizedTime24h('8:30 AM'), '08:30');
    assert.equal(parseNormalizedTime24h('5:00 PM'), '17:00');
    assert.equal(parseNormalizedTime24h('11:59 PM'), '23:59');
    assert.equal(parseNormalizedTime24h('17:45'), '17:45');

    assert.equal(formatTime24To12h('00:00'), '12:00 AM');
    assert.equal(formatTime24To12h('08:30'), '8:30 AM');
    assert.equal(formatTime24To12h('12:00'), '12:00 PM');
    assert.equal(formatTime24To12h('17:00'), '5:00 PM');

    assert.equal(normalizeTime24h('9:15 AM'), '09:15');
    assert.equal(normalizeTime24h('6:45 PM'), '18:45');
    assert.equal(formatTimeHm12h('08:30'), '8:30 AM');
    assert.equal(formatTimeHm12h('17:00'), '5:00 PM');
    assert.equal(formatSendingWindow12h('08:30', '17:00'), '8:30 AM – 5:00 PM');
    assert(formatDateTime12h('2026-12-10T17:30:00Z', 'America/New_York').includes('PM'));
    assert(formatTimeOnly12h('2026-12-10T14:30:00Z', 'America/New_York').includes('AM'));

    // Cross-timezone scheduling check (accepts both 12h AM/PM and 24h strings)
    const slotNy = new Date(
      computeNextValidSendUtc(
        new Date('2026-12-11T05:00:00Z'),
        'America/New_York',
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        '8:30 AM',
        '5:00 PM'
      )
    );
    const slotLa = new Date(
      computeNextValidSendUtc(
        new Date('2026-12-11T05:00:00Z'),
        'America/Los_Angeles',
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        '8:30 AM',
        '5:00 PM'
      )
    );
    assert(slotLa.getTime() > slotNy.getTime(), 'Los Angeles 8:30 AM should occur after New York 8:30 AM');
    console.log('[PASS] 1. 12-hour AM/PM normalization, formatting, and timezone window scheduling verified');

    // 2. Seed Org, User, Mailbox, and 1,200 mixed leads
    const orgCreated = await db.createOrganizationWithOwner({
      orgName: 'Audit 12h Org',
      fullName: 'Audit Owner',
      email: 'owner@audit12h.test',
      passwordHash: hashPassword('AuditPass123!'),
    });
    const orgId = orgCreated.org.id;

    const mailbox = await db.createMailbox(orgId, {
      email: 'outreach@audit12h.test',
      display_name: 'Audit Sender',
      smtp_host: 'mail.spacemail.com',
      smtp_port: 465,
      smtp_user: 'outreach@audit12h.test',
      smtp_pass_enc: encryptSecret('dry-run-pass'),
      imap_host: 'mail.spacemail.com',
      imap_port: 993,
      imap_user: 'outreach@audit12h.test',
      imap_pass_enc: encryptSecret('dry-run-pass'),
      daily_limit: 500,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: new Date().toISOString(),
      last_error: '',
    });

    const createdLeads = [];
    for (let i = 0; i < 1200; i++) {
      const research_status: 'completed' | 'pending' | 'failed' =
        i < 900 ? 'completed' : i < 1100 ? 'pending' : 'failed';
      const outreach_status: 'new' | 'replied' | 'bounced' =
        i === 1198 ? 'replied' : i === 1199 ? 'bounced' : 'new';
      const { lead } = await db.createLead(orgId, {
        first_name: 'Alex',
        last_name: `Lead${i}`,
        email: `lead-${i}@example-${i % 25}.com`,
        company_name: `Service Co ${i}`,
        website: i === 1099 ? '' : `https://example-${i}.com`,
        industry: 'HVAC',
        location: 'Austin, TX',
        country: 'US',
        timezone: i % 2 === 0 ? 'America/New_York' : 'America/Los_Angeles',
        phone: '555-0100',
        custom_notes: '',
        tags: ['audit'],
        research_status,
        outreach_status,
      });
      createdLeads.push(lead);
    }
    assert.equal(createdLeads.length, 1200);

    for (let i = 0; i < 900; i++) {
      await db.updateLead(orgId, createdLeads[i].id, { research_status: 'completed' });
    }
    for (let i = 1100; i < 1200; i++) {
      await db.updateLead(orgId, createdLeads[i].id, { research_status: 'failed' });
    }

    // 3. Measure optimized bulk launchCampaignLeads + verify idempotency on Pause & Resume
    const campaign = await db.createCampaign(orgId, {
      name: 'Bulk Launch Perf Campaign',
      status: 'active',
      campaign_mode: 'fast',
      target_audience: 'HVAC Owners',
      selected_services: ['AI Receptionist'],
      daily_limit: 200,
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      start_time: '08:30',
      end_time: '17:00',
      timezone: 'America/New_York',
      mailbox_ids: [mailbox.id],
      track_opens: false,
      auto_reply_policy: 'manual_approval',
      ab_testing_mode: 'auto_ai_decide',
      autonomous_approval: true,
      min_quality_score: 75,
      max_regeneration_attempts: 2,
      variation_count: 3,
      auto_send: true,
      priority: 8,
      ab_testing_guidelines: '',
    });

    const enrollableIds = createdLeads.map((l) => l.id);
    await db.updateLead(orgId, createdLeads[1198].id, { outreach_status: 'replied' });
    await db.updateLead(orgId, createdLeads[1199].id, { outreach_status: 'bounced' });
    const enrolledCl = await db.bulkAddLeadsToCampaign(orgId, campaign.id, enrollableIds);
    assert.equal(enrolledCl.length, 1200);

    const launchStart = Date.now();
    const launchCount = await launchCampaignLeads(orgId, campaign.id);
    const launchMs = Date.now() - launchStart;
    assert(launchMs < 5000, `Expected 1,200-lead launch to be fast, took ${launchMs}ms`);
    assert.equal(launchCount, 1198, 'Should skip the 2 replied/bounced leads and queue 1,198 active leads');

    const [repliedCl] = await db.listCampaignLeadsByLead(orgId, createdLeads[1198].id);
    const [bouncedCl] = await db.listCampaignLeadsByLead(orgId, createdLeads[1199].id);
    assert.equal(repliedCl.status, 'replied');
    assert.equal(bouncedCl.status, 'bounced');

    // Pause cancels pending jobs -> Resume cleanly re-queues 1,198 -> second Launch adds 0 duplicates
    await db.updateCampaign(orgId, campaign.id, { status: 'paused' });
    await pauseCampaignExecution(orgId, campaign.id);
    await db.updateCampaign(orgId, campaign.id, { status: 'active' });
    const resumeCount = await launchCampaignLeads(orgId, campaign.id);
    assert.equal(resumeCount, 1198, 'Resume should re-queue the 1,198 paused leads once');
    const idempotentRelaunchCount = await launchCampaignLeads(orgId, campaign.id);
    assert.equal(idempotentRelaunchCount, 0, 'Repeated launch on active campaign must queue 0 duplicates');

    const activeJobs = await db.listActiveJobsForCampaign(orgId, campaign.id);
    const genJobsCount = activeJobs.filter((j) => j.job_type === 'generate_sequence').length;
    assert.equal(genJobsCount, 1198, `Expected 1,198 deduplicated generate_sequence jobs, got ${genJobsCount}`);
    console.log(`[PASS] 2. 1,200-lead bulk launch (${launchMs}ms) + exit gating + idempotent pause/resume (0 dupes) verified`);

    // 4. Dry-run SMTP send + Follow-up Step 2 reply exit gating
    const drySends: Array<{ to: string; subject: string }> = [];
    setDryRunMailSink((msg) => {
      drySends.push({ to: msg.to, subject: msg.subject });
    });

    const lead0 = createdLeads[0];
    const cl0List = await db.listCampaignLeadsByLead(orgId, lead0.id);
    const cl0 = cl0List.find((c) => c.campaign_id === campaign.id)!;
    const inWindowNow = new Date('2026-12-11T17:00:00Z'); // 12:00 PM EST (inside 8:30 AM - 5:00 PM)
    const pastIso = new Date('2026-12-11T16:50:00Z').toISOString();
    const se1 = await db.createScheduledEmail({
      organization_id: orgId,
      campaign_id: campaign.id,
      campaign_lead_id: cl0.id,
      lead_id: lead0.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Observation + CTA',
      subject: 'Quick note about after-hours calls',
      body: 'Hi Alex, noticed you handle emergency calls in Austin.',
      scheduled_for_utc: pastIso,
      idempotency_key: `${campaign.id}:${cl0.id}:step1`,
      unsubscribe_token: 'unsub-step1-test',
      status: 'pending',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: pastIso,
      quality_score: 90,
      selection_reason: 'Dry-run test',
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    assert(se1, 'Expected scheduled step 1 email');

    const sentDry = await processDueEmails(inWindowNow);
    assert.equal(sentDry, 1, 'Dry-run processDueEmails should send 1 due email without touching real SMTP');
    assert.equal(drySends.length, 1);

    // Ensure Step 2 follow-up scheduled after Step 1 does NOT send if lead replies
    await db.updateLead(orgId, lead0.id, { outreach_status: 'replied' });
    const se2 = await db.createScheduledEmail({
      organization_id: orgId,
      campaign_id: campaign.id,
      campaign_lead_id: cl0.id,
      lead_id: lead0.id,
      mailbox_id: mailbox.id,
      step_number: 2,
      variant_code: 'A',
      framework_name: 'Follow-up',
      subject: 'Re: Quick note about after-hours calls',
      body: 'Following up here.',
      scheduled_for_utc: pastIso,
      idempotency_key: `${campaign.id}:${cl0.id}:step2`,
      unsubscribe_token: 'unsub-step2-test',
      status: 'pending',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: pastIso,
      quality_score: 88,
      selection_reason: 'Dry-run test',
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    assert(se2, 'Expected scheduled step 2 email');
    const sentAfterReply = await processDueEmails(inWindowNow);
    assert.equal(sentAfterReply, 0);
    const clEmailsAfter = await db.listScheduledEmailsForCampaignLead(orgId, cl0.id);
    const updatedSe2 = clEmailsAfter.find((e) => e.id === se2.id);
    assert.equal(updatedSe2?.status, 'cancelled', 'Step 2 should auto-cancel when lead has replied');
    assert.equal(se1.id !== se2.id, true);
    setDryRunMailSink(null);
    console.log('[PASS] 3. Dry-run SMTP delivery & reply-exit cancellation verified (0 real emails sent)');

    // 5. Boot HTTP server and test 12h AM/PM API routes + lightweight ?summary=1 endpoint
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const srv = spawnGlideServer({
      PORT: String(port),
      GLIDE_DB_PATH: tempDbPath,
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
      GLIDE_TEST_MODE: '1',
      GLIDE_SMTP_DRY_RUN: '1',
      ENCRYPTION_KEY: process.env.ENCRYPTION_KEY!,
      SESSION_SECRET: process.env.SESSION_SECRET!,
    });
    serverStop = srv.stop;
    await waitForHealth(baseUrl);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner@audit12h.test', password: 'AuditPass123!' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookie(loginRes);

    // Create campaign using 12-hour AM/PM time strings -> verifies normalization to canonical HH:MM
    const create12h = await reqJson<{ campaign: { id: string; start_time: string; end_time: string } }>(
      baseUrl,
      cookie,
      '/api/campaigns',
      {
        method: 'POST',
        body: JSON.stringify({
          name: '12h Picker Test Campaign',
          status: 'draft',
          start_time: '8:30 AM',
          end_time: '5:45 PM',
          mailbox_ids: [mailbox.id],
        }),
      }
    );
    assert.equal(create12h.status, 201);
    assert.equal(create12h.data.campaign.start_time, '08:30');
    assert.equal(create12h.data.campaign.end_time, '17:45');

    // Edit campaign using 12-hour AM/PM time strings
    const patch12h = await reqJson<{ campaign: { start_time: string; end_time: string } }>(
      baseUrl,
      cookie,
      `/api/campaigns/${create12h.data.campaign.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          start_time: '12:00 PM',
          end_time: '9:30 PM',
        }),
      }
    );
    assert.equal(patch12h.status, 200);
    assert.equal(patch12h.data.campaign.start_time, '12:00');
    assert.equal(patch12h.data.campaign.end_time, '21:30');

    // Update Settings sending window using 12-hour AM/PM time strings
    const settingsPut = await reqJson<{ ok: boolean }>(
      baseUrl,
      cookie,
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify({
          sending_window_start: '9:15 AM',
          sending_window_end: '6:45 PM',
        }),
      }
    );
    assert.equal(settingsPut.status, 200);
    assert.equal(settingsPut.data.ok, true);

    const settingsGet = await reqJson<{ settings: { sending_window_start: string; sending_window_end: string } }>(
      baseUrl,
      cookie,
      '/api/settings'
    );
    assert.equal(settingsGet.status, 200);
    assert.equal(settingsGet.data.settings.sending_window_start, '09:15');
    assert.equal(settingsGet.data.settings.sending_window_end, '18:45');

    // Verify GET /api/campaigns/:id?summary=1 is lightweight (no giant campaignLeads array)
    const summaryRes = await reqJson<{
      campaignLeads?: unknown;
      metrics: {
        total_leads: number;
        research_completed: number;
        research_pending: number;
        research_failed: number;
      };
      sequences: unknown[];
      activityLogs: unknown[];
    }>(baseUrl, cookie, `/api/campaigns/${campaign.id}?summary=1`);
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.campaignLeads, undefined, '?summary=1 must omit heavy campaignLeads array');
    assert.equal(summaryRes.data.metrics.total_leads, 1200);
    assert.equal(summaryRes.data.metrics.research_completed, 900);
    assert.equal(
      summaryRes.data.metrics.research_pending + summaryRes.data.metrics.research_failed,
      299
    );
    assert(Array.isArray(summaryRes.data.sequences));
    assert(Array.isArray(summaryRes.data.activityLogs));
    console.log('[PASS] 4. HTTP 12-hour normalization + lightweight ?summary=1 endpoint verified');

    console.log('ALL 12-HOUR CAMPAIGN AUDIT & DRY-RUN REGRESSION TESTS PASSED.');
  } finally {
    if (serverStop) await serverStop();
    cleanup();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
