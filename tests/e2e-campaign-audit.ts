import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
  logs: string[];
} {
  const logs: string[] = [];
  const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
  const proc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  proc.stdout?.on('data', (d) => logs.push(String(d)));
  proc.stderr?.on('data', (d) => logs.push(String(d)));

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

  return { proc, stop, logs };
}

function extractSessionCookie(setCookieHeader: string | null): string {
  assert(setCookieHeader, 'Expected Set-Cookie header from auth endpoint');
  const match = setCookieHeader.match(/glide_session=([^;]+)/);
  assert(match, `Expected glide_session cookie in "${setCookieHeader}"`);
  return `glide_session=${match[1]}`;
}

function buildMockAiResponse(promptText: string): string {
  if (/quality control|evaluations|compliance_passed|selected_variation_index/i.test(promptText)) {
    const twoOnly = /variation 2/i.test(promptText) && !/variation 3/i.test(promptText);
    const indices = twoOnly ? [1, 2] : [1, 2, 3];
    return JSON.stringify({
      selected_variation_index: 1,
      decision_rationale: 'Strong personalization referencing verified operational facts.',
      evaluations: indices.map((idx) => ({
        variation_index: idx,
        score: idx === 1 ? 92 : 84,
        compliance_passed: true,
        issues: [],
        evaluation_notes: 'Clear, personalized, concise outbound copy.',
        breakdown: {
          personalization: 92,
          research_accuracy: 91,
          relevance: 90,
          natural_language: 92,
          subject_quality: 89,
          clarity: 93,
          value_proposition: 91,
          cta_quality: 90,
          spam_risk_safety: 96,
          compliance: 98,
        },
      })),
    });
  }

  if (/variations|variant_code|Write \d+ distinct A\/B/i.test(promptText)) {
    const twoOnly = promptText.includes('Write 2 distinct A/B');
    const vars = [
      {
        variation_index: 1,
        variant_code: 'A',
        angle_name: 'Direct Workflow Fit',
        subject: 'Quick idea for after-hours intake',
        body: 'Hi there, noticed your site relies on a manual contact form after hours. We help contractors book urgent inquiries live 24/7. Worth a quick look?',
      },
      {
        variation_index: 2,
        variant_code: 'B',
        angle_name: 'Value First',
        subject: 'Question on estimate response speed',
        body: 'Saw your preventive maintenance offering on the site. Teams use our automated intake to reply in under 30 seconds after hours. Open to a 2-minute walkthrough?',
      },
      {
        variation_index: 3,
        variant_code: 'C',
        angle_name: 'Operational Leverage',
        subject: 'Handling weekend service requests',
        body: 'Quick note — noticed weekend quote requests route to email forms. Happy to share how similar operators capture those bookings automatically.',
      },
    ];
    return JSON.stringify({ variations: twoOnly ? vars.slice(0, 2) : vars });
  }

  // Default research payload
  return JSON.stringify({
    company_overview: 'Commercial & residential service operator offering preventive plans and urgent dispatch.',
    main_services: ['Preventive Maintenance', 'Emergency Dispatch', 'System Retrofits'],
    target_audience: 'Operations & facility leaders',
    business_positioning: '24/7 rapid-response service contractor',
    website_observations: ['Static quote form without instant booking confirmation'],
    operational_challenges: ['After-hours intake delays'],
    bottleneck_hypotheses: ['Manual callback queue delays urgent jobs'],
    opportunities: ['Instant automated response & dispatch routing'],
    personalization_angles: ['Static after-hours request form'],
    recommended_framework: 'B',
    recommended_reason: 'Best aligns with operational speed gains.',
    verified_facts: ['Provides 24/7 emergency service and maintenance contracts'],
    unknown_fields: ['Field crew headcount'],
    confidence_score: 90,
  });
}

async function runHttpPhase(): Promise<void> {
  const tempDbPath = path.join(os.tmpdir(), `glide-campaign-http-${Date.now()}.db`);
  const cleanupFiles = [tempDbPath, `${tempDbPath}-shm`, `${tempDbPath}-wal`];

  const mockCrawl = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/crawl' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const urls = parsed.urls || ['https://example.com'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n24/7 Emergency Dispatch & Preventive Service Agreements. Static online estimate form.`,
              links: { internal: [] },
            })),
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const mockAi = http.createServer((req, res) => {
    if (req.url?.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'campaign-audit-model' }] }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as {
        messages?: Array<{ role: string; content: string }>;
      };
      const promptText = (parsed.messages || []).map((m) => m.content || '').join('\n');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: buildMockAiResponse(promptText) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 150 },
        })
      );
    });
  });

  await Promise.all([
    new Promise<void>((r) => mockCrawl.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => mockAi.listen(0, '127.0.0.1', () => r())),
  ]);

  const crawlPort = (mockCrawl.address() as net.AddressInfo).port;
  const aiPort = (mockAi.address() as net.AddressInfo).port;
  const crawlBaseUrl = `http://127.0.0.1:${crawlPort}`;
  const aiBaseUrl = `http://127.0.0.1:${aiPort}/v1`;

  // Seed Org A and Org B in isolated temp SQLite before booting server so both orgs exist cleanly
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SECRET_KEY = '';
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  const { db } = await import('../server/db.ts');
  const { hashPassword } = await import('../server/crypto.ts');

  await db.createOrganizationWithOwner({
    orgName: 'Alpha Outreach Org',
    fullName: 'Alice Owner',
    email: 'alice@alpha-audit.local',
    passwordHash: hashPassword('StrongPass123!'),
  });
  await db.createOrganizationWithOwner({
    orgName: 'Beta Competitor Org',
    fullName: 'Bob Owner',
    email: 'bob@beta-audit.local',
    passwordHash: hashPassword('StrongPass123!'),
  });

  const serverPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${serverPort}`;
  const srv = spawnGlideServer({
    PORT: String(serverPort),
    GLIDE_DB_PATH: tempDbPath,
    SUPABASE_URL: '',
    SUPABASE_SECRET_KEY: '',
    GLIDE_TEST_MODE: '1',
    GLIDE_SMTP_DRY_RUN: '1',
    SESSION_SECRET: 'campaign-audit-session-secret-0123456789abcdef',
    ENCRYPTION_KEY: 'campaign-audit-encryption-secret-0123456789abcdef',
  });

  try {
    await waitForHealth(baseUrl);

    const loginUser = async (email: string, password: string): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(res.status, 200, `Login failed for ${email}`);
      return extractSessionCookie(res.headers.get('set-cookie'));
    };

    const cookieA = await loginUser('alice@alpha-audit.local', 'StrongPass123!');
    const cookieB = await loginUser('bob@beta-audit.local', 'StrongPass123!');

    const reqJson = async (cookie: string, pathname: string, init: RequestInit = {}) => {
      const res = await fetch(`${baseUrl}${pathname}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: cookie,
          ...(init.headers || {}),
        },
      });
      const text = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        data = { raw: text };
      }
      return { status: res.status, ok: res.ok, data, rawText: text };
    };

    // Configure Org A AI Provider, Agents, Settings, and Mailbox
    const keyRes = await reqJson(cookieA, '/api/ai-keys', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Audit Custom AI',
        provider: 'custom',
        base_url: aiBaseUrl,
        apiKey: 'sk-audit-secret-key-999',
        default_model: 'campaign-audit-model',
        autoTest: false,
      }),
    });
    assert.equal(keyRes.status, 201);
    assert(!keyRes.rawText.includes('sk-audit-secret-key-999'), 'Raw API key must never leak');
    assert(!keyRes.rawText.includes('key_enc'), 'Encrypted key field must never leak');

    await reqJson(cookieA, '/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        crawl4ai_base_url: crawlBaseUrl,
        research_concurrency: 1,
        research_worker_paused: false,
      }),
    });

    const agentsRes = await reqJson(cookieA, '/api/agents');
    const agents = agentsRes.data.agents as Array<{ id: string; slug: string }>;
    for (const slug of ['research', 'copywriter', 'quality_control']) {
      const ag = agents.find((a) => a.slug === slug);
      assert(ag, `Missing agent ${slug}`);
      const upd = await reqJson(cookieA, `/api/agents/${ag.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          provider: 'custom',
          model: 'campaign-audit-model',
        }),
      });
      assert.equal(upd.status, 200);
    }

    const mbRes = await reqJson(cookieA, '/api/mailboxes', {
      method: 'POST',
      body: JSON.stringify({
        email: 'outreach@alpha-audit.local',
        display_name: 'Alice Sender',
        smtp_host: 'mail.spacemail.com',
        smtp_port: 465,
        smtp_pass: 'SuperSecretSmtpPass123!',
        daily_limit: 50,
      }),
    });
    assert.equal(mbRes.status, 201);
    assert(!mbRes.rawText.includes('smtp_pass_enc') && !mbRes.rawText.includes('SuperSecretSmtpPass123!'));
    const mailboxA = mbRes.data.mailbox as { id: string; email: string };

    // Org B Mailbox for cross-tenant ownership test
    const mbBRes = await reqJson(cookieB, '/api/mailboxes', {
      method: 'POST',
      body: JSON.stringify({
        email: 'outreach@beta-audit.local',
        smtp_pass: 'BetaSecretPass123!',
      }),
    });
    assert.equal(mbBRes.status, 201);
    const mailboxB = mbBRes.data.mailbox as { id: string };

    // 1. Campaign validation & creation
    const badTz = await reqJson(cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bad TZ', timezone: 'Mars/Olympus' }),
    });
    assert.equal(badTz.status, 400);

    const badWindow = await reqJson(cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bad Window', start_time: '18:00', end_time: '09:00' }),
    });
    assert.equal(badWindow.status, 400);

    const foreignMailboxCreate = await reqJson(cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ name: 'Steal Mailbox', mailbox_ids: [mailboxB.id] }),
    });
    assert.equal(foreignMailboxCreate.status, 400);

    const createCampRes = await reqJson(cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Audit Campaign Alpha',
        target_audience: 'Commercial HVAC Directors',
        selected_services: ['AI Receptionist', 'Instant Dispatch'],
        mailbox_ids: [mailboxA.id],
        daily_limit: 25,
        sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        start_time: '00:00',
        end_time: '23:59',
        timezone: 'America/New_York',
        priority: 7,
        variation_count: 3,
        ab_testing_mode: 'auto_ai_decide',
        autonomous_approval: false,
        auto_send: false,
        min_quality_score: 75,
        max_regeneration_attempts: 2,
      }),
    });
    assert.equal(createCampRes.status, 201);
    const campaignA = createCampRes.data.campaign as { id: string; status: string };
    assert.equal(campaignA.status, 'draft');
    console.log('[HTTP 1/8] Campaign validation, creation, and secret redaction passed.');

    // 2. Full Campaign Edit & 4-Step Sequence persistence
    const patchRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Audit Campaign Alpha v2',
        target_audience: 'Multi-site Facility VPs',
        selected_services: ['24/7 Voice AI'],
        timezone: 'America/Chicago',
        daily_limit: 40,
        priority: 9,
        min_quality_score: 80,
        max_regeneration_attempts: 3,
        track_opens: false,
      }),
    });
    assert.equal(patchRes.status, 200);
    const edited = patchRes.data.campaign as Record<string, unknown>;
    assert.equal(edited.name, 'Audit Campaign Alpha v2');
    assert.equal(edited.timezone, 'America/Chicago');
    assert.equal(edited.daily_limit, 40);
    assert.equal(edited.priority, 9);
    assert.equal(edited.track_opens, false);

    const seqRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/sequences`, {
      method: 'PUT',
      body: JSON.stringify({
        sequences: [
          { step_number: 1, delay_days: 0, subject_guidance: 'Initial audit hook', angle_guidance: 'Lead with speed' },
          { step_number: 2, delay_days: 3, subject_guidance: 'Follow-up metric', angle_guidance: 'Share benchmark' },
          { step_number: 3, delay_days: 4, subject_guidance: 'Case study angle', angle_guidance: 'Peer results' },
          { step_number: 4, delay_days: 7, subject_guidance: 'Breakup note', angle_guidance: 'Close loop politely' },
        ],
      }),
    });
    assert.equal(seqRes.status, 200);
    assert.equal((seqRes.data.sequences as unknown[]).length, 4);
    console.log('[HTTP 2/8] Campaign full config edit & 4-step sequence persistence passed.');

    // 3. Lead creation, enrollment dedup, single & bulk removal preserving main leads
    const createdLeads: Array<{ id: string; email: string }> = [];
    for (const item of [
      { first_name: 'John', last_name: 'Apex', email: 'john@apex-service.example', company_name: 'Apex Service', website: 'https://apex-service.example' },
      { first_name: 'Jane', last_name: 'Beacon', email: 'jane@beacon-air.example', company_name: 'Beacon Air', website: 'https://beacon-air.example' },
      { first_name: 'Mark', last_name: 'Crest', email: 'mark@crest-mech.example', company_name: 'Crest Mechanical', website: 'https://crest-mech.example' },
      { first_name: 'Sup', last_name: 'Blocked', email: 'suppressed@blocked.example', company_name: 'Blocked Co', website: 'https://blocked.example' },
    ]) {
      const r = await reqJson(cookieA, '/api/leads', { method: 'POST', body: JSON.stringify(item) });
      assert.equal(r.status, 201);
      createdLeads.push(r.data.lead as { id: string; email: string });
    }
    await reqJson(cookieA, '/api/suppression', {
      method: 'POST',
      body: JSON.stringify({ email: 'suppressed@blocked.example', scope: 'global', reason: 'Test suppression' }),
    });

    const enrollRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/leads`, {
      method: 'POST',
      body: JSON.stringify({ leadIds: createdLeads.map((l) => l.id) }),
    });
    assert.equal(enrollRes.status, 200);
    assert.equal(enrollRes.data.added, 3);
    assert.equal(enrollRes.data.suppressed, 1);

    const detailBeforeRemove = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const enrolledList1 = detailBeforeRemove.data.campaignLeads as Array<{ id: string; lead_id: string }>;
    assert.equal(enrolledList1.length, 3);

    // Single remove + bulk remove, then check main leads still intact
    const delSingle = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/leads/${enrolledList1[0].id}`, {
      method: 'DELETE',
    });
    assert.equal(delSingle.status, 200);
    const delBulk = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/leads/bulk-remove`, {
      method: 'POST',
      body: JSON.stringify({ campaignLeadIds: [enrolledList1[1].id, enrolledList1[2].id] }),
    });
    assert.equal(delBulk.status, 200);
    assert.equal(delBulk.data.removed, 2);

    const leadsCheckRes = await reqJson(cookieA, '/api/leads?page=1&pageSize=50');
    assert.equal((leadsCheckRes.data.leads as unknown[]).length, 4, 'Removing from campaign must NEVER delete main leads');

    // Re-enroll 2 active leads cleanly
    const reEnroll = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/leads`, {
      method: 'POST',
      body: JSON.stringify({ leadIds: [createdLeads[0].id, createdLeads[1].id] }),
    });
    assert.equal(reEnroll.data.added, 2);
    console.log('[HTTP 3/8] Campaign lead enrollment, dedup, single/bulk removal preserving main leads passed.');

    // 4. Launch in manual review mode -> variation edit sync -> reject & retry -> pause -> resume -> send once
    const launchManual = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(launchManual.status, 200);

    // Trigger worker tick until pending_review emails are generated
    for (let t = 0; t < 4; t++) {
      await reqJson(cookieA, '/api/worker/tick', { method: 'POST' });
    }
    const afterGenDetail = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const scheduled1 = afterGenDetail.data.scheduledEmails as Array<{
      id: string;
      campaign_lead_id: string;
      subject: string;
      body: string;
      status: string;
      approval_status: string;
    }>;
    assert(scheduled1.length >= 2, `Expected 2 pending_review scheduled emails, got ${scheduled1.length}`);
    assert(scheduled1.every((se) => se.approval_status === 'pending_review' && se.status === 'pending'));

    // Edit & select a variation -> verify pending scheduled email updates in sync!
    const campLeadsAfterGen = afterGenDetail.data.campaignLeads as Array<{
      id: string;
      variations: Array<{ id: string; variant_code: string }>;
    }>;
    const firstCl = campLeadsAfterGen[0];
    const targetVar = firstCl.variations.find((v) => v.variant_code === 'B') || firstCl.variations[0];
    const editedSubject = 'Edited Override Subject Line Synced';
    const editedBody = 'Custom edited variation body synced cleanly to queue.';
    const selRes = await reqJson(cookieA, `/api/variations/${targetVar.id}/select`, {
      method: 'POST',
      body: JSON.stringify({ subject: editedSubject, body: editedBody }),
    });
    assert.equal(selRes.status, 200);

    const afterSelectDetail = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const syncedEmail = (afterSelectDetail.data.scheduledEmails as typeof scheduled1).find(
      (se) => se.campaign_lead_id === firstCl.id && se.status === 'pending'
    );
    assert.equal(syncedEmail?.subject, editedSubject);
    assert.equal(syncedEmail?.body, editedBody);

    // Reject first email & retry lead via /retry -> must recover cleanly
    const rejectRes = await reqJson(cookieA, `/api/emails/${syncedEmail!.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ action: 'reject' }),
    });
    assert.equal(rejectRes.status, 200);

    // Approve second email so it's approved-pending before pausing
    const secondPending = (afterSelectDetail.data.scheduledEmails as typeof scheduled1).find(
      (se) => se.campaign_lead_id !== firstCl.id && se.status === 'pending'
    );
    assert(secondPending);
    await reqJson(cookieA, `/api/emails/${secondPending.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve' }),
    });

    // Enable auto_send & autonomous_approval, PAUSE immediately before ticking -> verify NO emails sent while paused & pending email preserved!
    await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'paused', autonomous_approval: true, auto_send: true }),
    });
    await reqJson(cookieA, '/api/worker/tick', { method: 'POST' });
    const whilePausedDetail = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const pausedMetrics = whilePausedDetail.data.metrics as { emails_sent: number; emails_pending: number };
    assert.equal(pausedMetrics.emails_sent, 0, 'Paused campaign must NOT send any emails');
    assert.equal(pausedMetrics.emails_pending, 1, 'Paused campaign must preserve pending approved email');

    // Retry the rejected lead, then RESUME campaign -> verify Step 1 sends cleanly once!
    const retryClRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/leads/${firstCl.id}/retry`, {
      method: 'POST',
    });
    assert.equal(retryClRes.status, 200);

    const resumeRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(resumeRes.status, 200);

    for (let t = 0; t < 4; t++) {
      await reqJson(cookieA, '/api/worker/tick', { method: 'POST' });
    }

    const afterResumeDetail = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const afterMetrics = afterResumeDetail.data.metrics as {
      emails_sent: number;
      completion_pct: number;
      daily_stats: Array<{ date: string; sent: number }>;
    };
    assert.equal(afterMetrics.emails_sent, 2, 'Both leads should have Step 1 sent exactly once after resume');
    assert.equal(afterResumeDetail.data.hasSentEmails, true);
    assert(afterMetrics.daily_stats.some((d) => d.sent === 2));

    // Tick again -> NEVER re-send Step 1
    await reqJson(cookieA, '/api/worker/tick', { method: 'POST' });
    const afterExtraTick = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    assert.equal((afterExtraTick.data.metrics as { emails_sent: number }).emails_sent, 2);
    console.log('[HTTP 4/8] Variation override sync, manual approve/reject, pause/resume safety, and idempotent sending passed.');

    // 5. Post-send variation_count 409 lock + Duplicate Campaign clone + Stop immutability
    const lockRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ variation_count: 2 }),
    });
    assert.equal(lockRes.status, 409);
    assert.equal(lockRes.data.code, 'VARIATION_COUNT_LOCKED');

    const dupRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}/duplicate`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Audit Campaign Alpha Clone', variation_count: 2 }),
    });
    assert.equal(dupRes.status, 201);
    const cloned = dupRes.data.campaign as { id: string; status: string; variation_count: number };
    assert.equal(cloned.status, 'draft');
    assert.equal(cloned.variation_count, 2);

    const stopRes = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'stopped' }),
    });
    assert.equal(stopRes.status, 200);
    const reactivateStopped = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'active' }),
    });
    assert.equal(reactivateStopped.status, 409);
    assert.equal(reactivateStopped.data.code, 'CAMPAIGN_STOPPED');
    console.log('[HTTP 5/8] Post-send variation_count lock, duplicate/clone, and stopped reactivation guard passed.');

    // 6. Test failed email retry endpoint (/api/emails/:id/retry) on cloned campaign
    await reqJson(cookieA, `/api/campaigns/${cloned.id}/leads`, {
      method: 'POST',
      body: JSON.stringify({ leadIds: [createdLeads[2].id] }),
    });
    const clonedDetail = await reqJson(cookieA, `/api/campaigns/${cloned.id}`);
    const clonedCl = (clonedDetail.data.campaignLeads as Array<{ id: string }>)[0];
    // Insert a failed scheduled email on cloned campaign using db helper (same temp DB) to exercise POST /api/emails/:id/retry
    const failedSe = await db.createScheduledEmail({
      organization_id: (await db.findUserByEmail('alice@alpha-audit.local'))!.organization_id,
      campaign_id: cloned.id,
      campaign_lead_id: clonedCl.id,
      lead_id: createdLeads[2].id,
      mailbox_id: mailboxA.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Direct',
      subject: 'Failed test retry subject',
      body: 'Retry test body',
      scheduled_for_utc: new Date().toISOString(),
      status: 'failed',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: new Date().toISOString(),
      quality_score: 88,
      selection_reason: 'Test',
      sent_snapshot: null,
      idempotency_key: `${clonedCl.id}:step:1`,
      unsubscribe_token: 'unsub-retry-token-1',
      retry_count: 3,
      next_retry_at: null,
      last_error: 'Transient SMTP 421 error',
      message_id: '',
      sent_at: null,
    });
    assert(failedSe);

    const retryEmailRes = await reqJson(cookieA, `/api/emails/${failedSe.id}/retry`, { method: 'POST' });
    assert.equal(retryEmailRes.status, 200);
    assert.equal((retryEmailRes.data.email as { status: string }).status, 'pending');

    // Verify GET /api/campaigns real counts
    const listRes = await reqJson(cookieA, '/api/campaigns');
    const campsList = listRes.data.campaigns as Array<{ id: string; sent_count: number; pending_count: number }>;
    const listedAlpha = campsList.find((c) => c.id === campaignA.id);
    const listedCloned = campsList.find((c) => c.id === cloned.id);
    assert.equal(listedAlpha?.sent_count, 2);
    assert.equal(listedCloned?.pending_count, 1);
    console.log('[HTTP 6/8] Failed email retry endpoint & GET /api/campaigns real metric counts passed.');

    // 7. Multi-tenant security isolation (Org B blocked from Org A campaign, sequences, leads, variations, emails)
    const crossReads = await Promise.all([
      reqJson(cookieB, `/api/campaigns/${campaignA.id}`),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Hacked' }) }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}`, { method: 'DELETE' }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/duplicate`, { method: 'POST', body: '{}' }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/sequences`, {
        method: 'PUT',
        body: JSON.stringify({ sequences: [{ step_number: 1, delay_days: 0, subject_guidance: 'x', angle_guidance: 'y' }] }),
      }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/leads`, { method: 'POST', body: JSON.stringify({ leadIds: [createdLeads[0].id] }) }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/leads/${firstCl.id}`, { method: 'DELETE' }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/leads/bulk-remove`, {
        method: 'POST',
        body: JSON.stringify({ campaignLeadIds: [firstCl.id] }),
      }),
      reqJson(cookieB, `/api/campaigns/${campaignA.id}/leads/${firstCl.id}/retry`, { method: 'POST' }),
      reqJson(cookieB, `/api/variations/${targetVar.id}/select`, { method: 'POST', body: '{}' }),
      reqJson(cookieB, `/api/emails/${failedSe.id}/retry`, { method: 'POST' }),
    ]);
    for (const r of crossReads) {
      assert.equal(r.status, 404, `Cross-tenant access returned ${r.status} instead of 404`);
    }

    const crossMailboxPatch = await reqJson(cookieA, `/api/campaigns/${cloned.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ mailbox_ids: [mailboxB.id] }),
    });
    assert.equal(crossMailboxPatch.status, 400);
    console.log('[HTTP 7/8] Multi-tenant isolation across all campaign/sequence/lead/variation/email endpoints passed.');

    // 8. Global unsubscribe link halts future campaign steps
    const sentRow = (afterResumeDetail.data.scheduledEmails as Array<{ unsubscribe_token: string; status: string }>).find(
      (se) => se.status === 'sent'
    );
    assert(sentRow?.unsubscribe_token);
    const unsubRes = await fetch(`${baseUrl}/api/unsubscribe/${sentRow.unsubscribe_token}`);
    assert.equal(unsubRes.status, 200);
    const listAfterUnsub = await reqJson(cookieA, `/api/campaigns/${campaignA.id}`);
    const unsubLead = (listAfterUnsub.data.campaignLeads as Array<{ status: string }>).find(
      (cl) => cl.status === 'unsubscribed'
    );
    assert(unsubLead, 'Unsubscribe token link must mark enrolled lead unsubscribed');
    console.log('[HTTP 8/8] Public unsubscribe token handling passed.');
  } finally {
    await srv.stop();
    await Promise.all([
      new Promise<void>((r) => mockCrawl.close(() => r())),
      new Promise<void>((r) => mockAi.close(() => r())),
    ]);
    for (const f of cleanupFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

async function runWorkerSubprocess(): Promise<void> {
  const tempDbPath = path.join(os.tmpdir(), `glide-campaign-clock-${Date.now()}.db`);
  const cleanupFiles = [tempDbPath, `${tempDbPath}-shm`, `${tempDbPath}-wal`];
  const inlineScript = `
    import assert from 'node:assert/strict';
    const { db } = await import('./server/db.ts');
    const { setTestAiProvider } = await import('./server/ai.ts');
    const { setDryRunMailSink } = await import('./server/mailer.ts');
    const { hashPassword, encryptSecret, newId } = await import('./server/crypto.ts');
    const {
      launchCampaignLeads,
      pauseCampaignExecution,
      retryCampaignLeadExecution,
      runWorkerTick,
    } = await import('./server/worker.ts');

    const sent = [];
    setDryRunMailSink((p) => sent.push(p));
    setTestAiProvider(async ({ agentSlug, operation }) => {
      if (agentSlug === 'research' || operation === 'research_analysis') {
        return JSON.stringify({
          company_overview: 'Regional Mechanical Co',
          main_services: ['HVAC'],
          target_audience: 'Owners',
          business_positioning: '24/7 Service',
          website_observations: ['Static quote form'],
          operational_challenges: ['Slow response'],
          bottleneck_hypotheses: ['Manual forms'],
          opportunities: ['Instant triage'],
          personalization_angles: ['Static quote form'],
          recommended_framework: 'B',
          recommended_reason: 'Best fit',
          verified_facts: ['Offers 24/7 HVAC service'],
          unknown_fields: ['Headcount'],
          confidence_score: 91,
        });
      }
      if (agentSlug === 'copywriter' || operation === 'generate_variations') {
        return JSON.stringify({
          variations: [
            { variation_index: 1, variant_code: 'A', angle_name: 'Direct', subject: 'Step copy A', body: 'Verified 24/7 HVAC service hook A.' },
            { variation_index: 2, variant_code: 'B', angle_name: 'Value', subject: 'Step copy B', body: 'Verified 24/7 HVAC service hook B.' },
          ],
        });
      }
      return JSON.stringify({
        selected_variation_index: 1,
        decision_rationale: 'Compliant',
        evaluations: [1, 2].map((i) => ({
          variation_index: i,
          score: 92,
          compliance_passed: true,
          issues: [],
          evaluation_notes: 'Pass',
          breakdown: { personalization: 92, research_accuracy: 92, relevance: 92, natural_language: 92, subject_quality: 92, clarity: 92, value_proposition: 92, cta_quality: 92, spam_risk_safety: 95, compliance: 98 },
        })),
      });
    });

    const { org } = await db.createOrganizationWithOwner({
      orgName: 'Clock Test Org',
      fullName: 'Clock Owner',
      email: 'clock@audit.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    const mb = await db.createMailbox(org.id, {
      email: 'clock-mb@audit.local',
      display_name: 'Clock Mailbox',
      smtp_host: 'mail.spacemail.com',
      smtp_port: 465,
      smtp_user: 'clock-mb@audit.local',
      smtp_pass_enc: encryptSecret('Secret123!'),
      imap_host: 'mail.spacemail.com',
      imap_port: 993,
      imap_user: 'clock-mb@audit.local',
      imap_pass_enc: encryptSecret('Secret123!'),
      daily_limit: 25,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });

    const camp = await db.createCampaign(org.id, {
      name: 'Clock Sequence Campaign',
      status: 'active',
      mailbox_ids: [mb.id],
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      start_time: '09:00',
      end_time: '17:00',
      timezone: 'America/New_York',
      daily_limit: 25,
      variation_count: 2,
      autonomous_approval: true,
      auto_send: true,
      min_quality_score: 75,
    }, [
      { step_number: 1, delay_days: 0, subject_guidance: 'S1', angle_guidance: 'A1' },
      { step_number: 2, delay_days: 3, subject_guidance: 'S2', angle_guidance: 'A2' },
      { step_number: 3, delay_days: 2, subject_guidance: 'S3', angle_guidance: 'A3' },
      { step_number: 4, delay_days: 2, subject_guidance: 'S4', angle_guidance: 'A4' },
    ]);

    const { lead } = await db.createLead(org.id, {
      first_name: 'West',
      last_name: 'Coast',
      email: 'west@coast-audit.example',
      company_name: 'Coast Co',
      website: '',
      timezone: 'America/Los_Angeles',
    });
    const { record: cl } = await db.addLeadToCampaign(org.id, camp.id, lead.id);

    // Wed 2026-05-06 14:30 UTC (10:30 AM EDT, 07:30 AM PDT — OUTSIDE LA 09:00-17:00 window!)
    const day1EarlyUtc = new Date('2026-05-06T14:30:00.000Z');
    await launchCampaignLeads(org.id, camp.id, day1EarlyUtc);
    await launchCampaignLeads(org.id, camp.id, day1EarlyUtc); // dedup second call!
    const activeJobs = await db.listActiveJobsForCampaign(org.id, camp.id);
    assert.equal(activeJobs.length, 1, 'Duplicate launchCampaignLeads must enqueue only 1 job per step');

    await runWorkerTick(false, day1EarlyUtc);
    assert.equal(sent.length, 0, 'Must respect lead local timezone (07:30 PDT < 09:00 PDT)');

    const pendingStep1 = (await db.listScheduledEmails(org.id, camp.id))[0];
    assert(pendingStep1);
    const savedSchedule = pendingStep1.scheduled_for_utc;

    // Pause before send window -> verify schedule untouched & zero sent even when inside window!
    await pauseCampaignExecution(org.id, camp.id);
    const day1InWindowUtc = new Date('2026-05-06T17:00:00.000Z'); // 10:00 AM PDT
    await runWorkerTick(false, day1InWindowUtc);
    assert.equal(sent.length, 0, 'Paused campaign must not send inside window');
    const afterPauseSe = (await db.listScheduledEmails(org.id, camp.id))[0];
    assert.equal(afterPauseSe.scheduled_for_utc, savedSchedule, 'Pause must preserve exact scheduled_for_utc');

    // Resume -> advance to 10:15 AM PDT -> Step 1 sends ONCE & Step 2 is queued after delay_days=3!
    await db.updateCampaign(org.id, camp.id, { status: 'active' });
    await launchCampaignLeads(org.id, camp.id, day1InWindowUtc);
    const day1SendUtc = new Date('2026-05-06T17:15:00.000Z');
    await runWorkerTick(false, day1SendUtc);
    assert.equal(sent.length, 1, 'Step 1 should send once upon resume');

    // Step 2 has delay_days = 3 anchored to 2026-05-06T17:15 -> +3 days = Sat May 9 -> next Mon May 11!
    await runWorkerTick(false, new Date('2026-05-06T17:16:00.000Z'));
    const allSeAfterS1 = await db.listScheduledEmails(org.id, camp.id);
    const step2Se = allSeAfterS1.find((s) => s.step_number === 2);
    assert(step2Se, 'Step 2 should be generated and scheduled');
    const s2Ms = Date.parse(step2Se.scheduled_for_utc);
    assert(s2Ms >= Date.parse('2026-05-11T16:00:00.000Z'), 'Step 2 must skip weekend and respect delay_days=3 + LA 09:00 PDT');

    // Test retryCampaignLeadExecution superseding a failed Step 2 email without idempotency collision
    await db.updateScheduledEmail(step2Se.id, { status: 'failed', last_error: 'Simulated SMTP failure' });
    await db.updateCampaignLead(org.id, cl.id, { status: 'needs_attention' });
    await retryCampaignLeadExecution(org.id, camp.id, cl.id, new Date('2026-05-11T17:00:00.000Z'));
    await runWorkerTick(false, new Date('2026-05-11T17:05:00.000Z'));
    const sentSteps = (await db.listScheduledEmails(org.id, camp.id)).filter((s) => s.status === 'sent').map((s) => s.step_number);
    assert.deepEqual(sentSteps, [1, 2], 'Retried failed Step 2 should supersede idempotency key and send cleanly');

    // Deliver Step 3 & Step 4 -> verify automatic campaign completion!
    await runWorkerTick(false, new Date('2026-05-13T17:10:00.000Z'));
    await runWorkerTick(false, new Date('2026-05-13T17:15:00.000Z')); // generates & sends step 3
    await runWorkerTick(false, new Date('2026-05-15T17:20:00.000Z'));
    await runWorkerTick(false, new Date('2026-05-15T17:25:00.000Z')); // generates & sends step 4
    const finalCamp = await db.getCampaign(org.id, camp.id);
    assert.equal(finalCamp?.status, 'completed', 'Campaign must auto-complete after Step 4 completes for last lead');
    console.log('[Worker Clock Phase] Pause/resume state, LA timezone enforcement, weekend skip, delay_days anchoring, failed-step retry supersede, and auto-completion passed.');
  `;

  try {
    const res = await new Promise<{ code: number; out: string }>((resolve) => {
      const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
      const p = spawn(tsxBin, ['--input-type=module', '-e', inlineScript], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          GLIDE_DB_PATH: tempDbPath,
          SUPABASE_URL: '',
          SUPABASE_SECRET_KEY: '',
          GLIDE_TEST_MODE: '1',
          GLIDE_SMTP_DRY_RUN: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      p.stdout?.on('data', (d) => (out += String(d)));
      p.stderr?.on('data', (d) => (out += String(d)));
      p.on('close', (code) => resolve({ code: code ?? 1, out }));
    });
    if (res.code !== 0) {
      throw new Error(`Worker clock phase failed (exit ${res.code}):\n${res.out}`);
    }
    process.stdout.write(res.out);
  } finally {
    for (const f of cleanupFiles) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

async function main() {
  console.log('=== GLIDE AI Campaign Module E2E Audit Suite ===');
  await runHttpPhase();
  await runWorkerSubprocess();
  console.log('ALL CAMPAIGN AUDIT E2E TESTS PASSED!');
}

main().catch((err) => {
  console.error('CAMPAIGN AUDIT TEST FAILED:', err);
  process.exit(1);
});
