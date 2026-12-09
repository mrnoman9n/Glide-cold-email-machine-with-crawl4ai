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
        if (!addr || typeof addr === 'string') reject(new Error('Failed to allocate port'));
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
      // booting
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

function extractSessionCookie(setCookieHeader: string | null): string {
  assert(setCookieHeader, 'Expected Set-Cookie header');
  const match = setCookieHeader.match(/glide_session=([^;]+)/);
  assert(match, 'Expected glide_session cookie');
  return `glide_session=${match[1]}`;
}

async function main() {
  const dbPathDirect = path.join(os.tmpdir(), `glide-full-audit-direct-${Date.now()}.db`);
  const dbPathHttp = path.join(os.tmpdir(), `glide-full-audit-http-${Date.now()}.db`);

  process.env.GLIDE_DB_PATH = dbPathDirect;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.SESSION_SECRET = 'audit-session-secret-0123456789abcdef';
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const { db } = await import('../server/db.ts');
  const { hashPassword, encryptSecret } = await import('../server/crypto.ts');
  const {
    validateResearchPayload,
    reserveResearchTokenBudget,
    releaseResearchTokenReservation,
  } = await import('../server/ai.ts');
  const { setDryRunMailSink } = await import('../server/mailer.ts');
  const { processDueEmails } = await import('../server/worker.ts');

  const cleanupDbFiles = (base: string) => {
    for (const suffix of ['', '-shm', '-wal']) {
      try {
        fs.unlinkSync(`${base}${suffix}`);
      } catch {
        // ignore
      }
    }
  };

  let serverHandle: { proc: ChildProcess; stop: () => Promise<void> } | null = null;

  try {
    // 1. validateResearchPayload normalization & NaN protection
    const payloadCheck = validateResearchPayload({
      company_overview: 'Acme Plumbing provides 24/7 commercial plumbing repairs across Austin.',
      main_services: ['Commercial Plumbing', 'Emergency Leak Repair'],
      target_audience: 'Facility managers',
      business_positioning: 'Rapid emergency dispatch in Central Texas',
      website_observations: ['Contact form only, no after-hours booking'],
      operational_challenges: ['Missed night calls'],
      bottleneck_hypotheses: ['Unanswered overflow dispatch lines'],
      opportunities: ['24/7 AI call answering'],
      personalization_angles: ['Mention Austin commercial leak response'],
      recommended_framework: 'Framework B - Pain Point',
      recommended_reason: 'Strong pain fit for missed emergency dispatch.',
      verified_facts: ['Austin TX office'],
      unknown_fields: ['exact crew size'],
    });
    assert.equal(payloadCheck.valid, true, 'Research payload without confidence_score should validate cleanly');
    if (payloadCheck.valid) {
      assert.equal(payloadCheck.data.recommended_framework, 'B', 'Must normalize framework variant to single code B');
      assert.equal(payloadCheck.data.confidence_score, 50, 'Missing confidence_score must default to 50, never NaN');
    }
    console.log('[PASS] 1. validateResearchPayload normalization & NaN prevention verified');

    // 2. TPM rate budget cannot be bypassed by default fallback_model on Groq-only org
    const { org: orgA, user: userA } = await db.createOrganizationWithOwner({
      orgName: 'Audit Direct Org A',
      fullName: 'Audit Owner A',
      email: 'owner-a@audit.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    const { org: orgB } = await db.createOrganizationWithOwner({
      orgName: 'Audit Direct Org B',
      fullName: 'Audit Owner B',
      email: 'owner-b@audit.local',
      passwordHash: hashPassword('StrongPass123!'),
    });

    await db.upsertSettings(orgA.id, {
      research_concurrency: 3,
      research_tpm_limit: 8000,
      research_otpm_limit: 2000,
      research_request_delay_ms: 0,
    });
    const researchAgent = await db.getAgentConfigBySlug(orgA.id, 'research');
    assert(researchAgent);
    await db.updateAgentConfig(orgA.id, researchAgent.agent.id, {
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      fallback_provider: 'auto',
      fallback_model: 'gemini-3.1-flash-lite',
      updated_by: userA.id,
    });
    await db.createGeminiKey(orgA.id, {
      name: 'Groq Key Only',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'openai/gpt-oss-120b',
      key_enc: encryptSecret('gsk_audit_only_key'),
      key_hint: 'gsk_...audit',
      key_fingerprint: 'fp_audit_groq_only',
      google_cloud_project: 'audit-proj',
    });

    const r1 = await reserveResearchTokenBudget(orgA.id, 2800, 800);
    const r2 = await reserveResearchTokenBudget(orgA.id, 2800, 800);
    const r3 = await reserveResearchTokenBudget(orgA.id, 2800, 800);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false, '3rd slot must be blocked under 8000 TPM even with default fallback_model');
    releaseResearchTokenReservation(r1.reservationId);
    releaseResearchTokenReservation(r2.reservationId);
    console.log('[PASS] 2. Reserve TPM budget blocks burst even with default auto Gemini fallback');

    // 3. Exact JSON tag filtering + 1,200-lead pagination performance check
    for (let i = 0; i < 1200; i++) {
      await db.createLead(orgA.id, {
        email: `scale-${i}@audit.example`,
        first_name: `Lead${i}`,
        tags: i === 0 ? ['vip'] : i === 1 ? ['vip_2'] : i === 2 ? ['100%'] : ['standard'],
      });
    }

    const t0 = Date.now();
    const vipPage = await db.queryLeadsPaginated(orgA.id, { tag: 'vip', page: 1, pageSize: 50 });
    const queryMs = Date.now() - t0;
    assert.equal(vipPage.total, 1, 'Tag filter "vip" must match ONLY exact "vip" and NOT "vip_2"');
    assert.equal(vipPage.leads[0].email, 'scale-0@audit.example');

    const pctPage = await db.queryLeadsPaginated(orgA.id, { tag: '100%', page: 1, pageSize: 50 });
    assert.equal(pctPage.total, 1, 'Tag filter with "%" wildcard char must match literally');
    const allIdsVip = await db.listMatchingLeadIds(orgA.id, { tag: 'vip' });
    assert.deepEqual(allIdsVip, [vipPage.leads[0].id]);
    assert(queryMs < 500, `Paginated 1200-lead query should be fast (got ${queryMs}ms)`);
    console.log(`[PASS] 3. Exact JSON tag matching & 1,200-lead pagination (${queryMs}ms) verified`);

    // 4. Worker deferral sync, permanent send failure -> needs_attention + campaign completion, & deleteMailbox cleanup
    const mb = await db.createMailbox(orgA.id, {
      email: 'sender@audit.local',
      display_name: 'Audit Sender',
      smtp_host: 'smtp.audit.local',
      smtp_port: 465,
      smtp_user: 'sender@audit.local',
      smtp_pass_enc: encryptSecret('smtp_secret'),
      imap_host: 'imap.audit.local',
      imap_port: 993,
      imap_user: 'sender@audit.local',
      imap_pass_enc: encryptSecret('imap_secret'),
      daily_limit: 50,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });

    const camp = await db.createCampaign(orgA.id, {
      name: 'Failure & Cleanup Audit',
      status: 'active',
      mailbox_ids: [mb.id],
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      start_time: '00:00',
      end_time: '23:59',
      timezone: 'UTC',
      auto_send: false,
    });
    const { lead: failLead } = await db.createLead(orgA.id, {
      email: 'fail-target@audit.example',
      first_name: 'Fail',
      last_name: 'Target',
      timezone: 'UTC',
    });
    const enrolled = await db.addLeadToCampaign(orgA.id, camp.id, failLead.id);
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const sched = await db.createScheduledEmail({
      organization_id: orgA.id,
      campaign_id: camp.id,
      campaign_lead_id: enrolled.record.id,
      lead_id: failLead.id,
      mailbox_id: mb.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Direct',
      subject: 'Quick note',
      body: 'Hello there',
      scheduled_for_utc: pastIso,
      status: 'pending',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: null,
      idempotency_key: `audit-fail-${camp.id}-${enrolled.record.id}-1`,
      unsubscribe_token: `unsub-audit-${Date.now()}`,
      retry_count: 2,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    assert(sched);

    // Check deferral updates campaign_leads.next_send_at
    await processDueEmails(new Date());
    const afterDeferCl = await db.getCampaignLead(orgA.id, enrolled.record.id);
    assert(afterDeferCl?.next_send_at && afterDeferCl.next_send_at !== pastIso, 'Deferral must sync campaign_leads.next_send_at');

    // Now approve manually & force permanent 3rd SMTP failure
    await db.updateScheduledEmail(sched.id, {
      approval_status: 'approved',
      approved_by: 'manual',
      scheduled_for_utc: pastIso,
      retry_count: 2,
    });
    setDryRunMailSink(() => {
      throw new Error('550 Permanent mailbox unavailable');
    });
    await processDueEmails(new Date());
    setDryRunMailSink(null);

    const afterFailCl = await db.getCampaignLead(orgA.id, enrolled.record.id);
    assert.equal(afterFailCl?.status, 'needs_attention', 'Permanent failure must mark campaign_lead as needs_attention');
    assert.equal(afterFailCl?.next_send_at, null, 'Permanent failure must clear next_send_at');
    assert(afterFailCl?.attention_reason.includes('550 Permanent'), 'Permanent failure must set attention_reason');
    const afterFailCamp = await db.getCampaign(orgA.id, camp.id);
    assert.equal(afterFailCamp?.status, 'completed', 'Campaign must complete when sole lead moves to needs_attention');

    // deleteMailbox must scrub campaigns.mailbox_ids & assigned_mailbox_id
    const camp2 = await db.createCampaign(orgA.id, { name: 'Mailbox Cleanup Camp', mailbox_ids: [mb.id] });
    const { lead: l2 } = await db.createLead(orgA.id, { email: 'mb-clean@audit.example', first_name: 'Clean' });
    const cl2 = await db.addLeadToCampaign(orgA.id, camp2.id, l2.id);
    await db.updateCampaignLead(orgA.id, cl2.record.id, { assigned_mailbox_id: mb.id });

    const deletedMb = await db.deleteMailbox(orgA.id, mb.id);
    assert.equal(deletedMb, true);
    const cleanedCamp2 = await db.getCampaign(orgA.id, camp2.id);
    assert.deepEqual(cleanedCamp2?.mailbox_ids, [], 'deleteMailbox must remove deleted mailbox ID from campaigns.mailbox_ids');
    const cleanedCl2 = await db.getCampaignLead(orgA.id, cl2.record.id);
    assert.equal(cleanedCl2?.assigned_mailbox_id, null, 'deleteMailbox must null assigned_mailbox_id');
    console.log('[PASS] 4. Worker deferral sync, permanent fail needs_attention + completion, and deleteMailbox cleanup verified');

    // 5. addMessage empty message_id & cross-org isolation
    const convA = await db.findOrCreateConversation(orgA.id, {
      prospect_email: 'p1@audit.example',
      prospect_name: 'P1',
      lead_id: null,
      campaign_id: null,
      mailbox_id: null,
      subject: 'Empty Msg Id Thread',
    });
    const convB = await db.findOrCreateConversation(orgB.id, {
      prospect_email: 'p2@audit.example',
      prospect_name: 'P2',
      lead_id: null,
      campaign_id: null,
      mailbox_id: null,
      subject: 'Cross Org Thread',
    });
    const mEmpty1 = await db.addMessage({
      organization_id: orgA.id,
      conversation_id: convA.id,
      direction: 'inbound',
      from_email: 'p1@audit.example',
      to_email: 'sender@audit.local',
      subject: 'Re: Hi',
      body_text: 'First reply without Message-ID',
      body_html: '',
      message_id: '',
      in_reply_to: '',
      received_at: new Date().toISOString(),
    });
    const mEmpty2 = await db.addMessage({
      organization_id: orgA.id,
      conversation_id: convA.id,
      direction: 'inbound',
      from_email: 'p1@audit.example',
      to_email: 'sender@audit.local',
      subject: 'Re: Hi 2',
      body_text: 'Second reply without Message-ID',
      body_html: '',
      message_id: '',
      in_reply_to: '',
      received_at: new Date().toISOString(),
    });
    assert.equal(mEmpty1.duplicate, false);
    assert.equal(mEmpty2.duplicate, false, 'Two distinct messages with empty message_id must both persist');

    const sharedRfcId = '<shared-rfc-123@external.example>';
    const mOrgA1 = await db.addMessage({
      organization_id: orgA.id,
      conversation_id: convA.id,
      direction: 'inbound',
      from_email: 'p1@audit.example',
      to_email: 'sender@audit.local',
      subject: 'Shared ID',
      body_text: 'Org A copy',
      body_html: '',
      message_id: sharedRfcId,
      in_reply_to: '',
      received_at: new Date().toISOString(),
    });
    const mOrgB1 = await db.addMessage({
      organization_id: orgB.id,
      conversation_id: convB.id,
      direction: 'inbound',
      from_email: 'p2@audit.example',
      to_email: 'other@audit.local',
      subject: 'Shared ID',
      body_text: 'Org B copy',
      body_html: '',
      message_id: sharedRfcId,
      in_reply_to: '',
      received_at: new Date().toISOString(),
    });
    const mOrgBDup = await db.addMessage({
      organization_id: orgB.id,
      conversation_id: convB.id,
      direction: 'inbound',
      from_email: 'p2@audit.example',
      to_email: 'other@audit.local',
      subject: 'Shared ID',
      body_text: 'Org B dup',
      body_html: '',
      message_id: sharedRfcId,
      in_reply_to: '',
      received_at: new Date().toISOString(),
    });
    assert.equal(mOrgA1.duplicate, false);
    assert.equal(mOrgB1.duplicate, false, 'Different organizations must not drop messages sharing external Message-ID');
    assert.equal(mOrgBDup.duplicate, true, 'Same organization must still deduplicate identical Message-ID');
    console.log('[PASS] 5. addMessage blank message_id & cross-org isolation verified');

    // 6. Live HTTP server RBAC, input validation, and cross-org isolation checks
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    serverHandle = spawnGlideServer({
      PORT: String(port),
      NODE_ENV: 'production',
      GLIDE_DB_PATH: dbPathDirect,
      GLIDE_TEST_MODE: '1',
      GLIDE_SMTP_DRY_RUN: '1',
      ENCRYPTION_KEY: process.env.ENCRYPTION_KEY!,
      SESSION_SECRET: process.env.SESSION_SECRET!,
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    });
    await waitForHealth(baseUrl);

    const loginA = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'owner-a@audit.local',
        password: 'StrongPass123!',
      }),
    });
    assert.equal(loginA.status, 200);
    const cookieA = extractSessionCookie(loginA.headers.get('set-cookie'));

    const loginB = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'owner-b@audit.local',
        password: 'StrongPass123!',
      }),
    });
    assert.equal(loginB.status, 200);
    const cookieB = extractSessionCookie(loginB.headers.get('set-cookie'));

    // 0-CSRF check: Cookie mutation without Origin/X-Requested-With must be rejected 403
    const csrfBlocked = await fetch(`${baseUrl}/api/team/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        fullName: 'CSRF Test',
        email: 'csrf@audit.local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(csrfBlocked.status, 403, 'Cookie POST without CSRF header must be blocked');

    // Invite member in Org A
    const inviteRes = await fetch(`${baseUrl}/api/team/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        fullName: 'Member A',
        email: 'http-member-a@audit.local',
        password: 'StrongPassword123!',
        role: 'member',
      }),
    });
    assert.equal(inviteRes.status, 201);

    const loginMember = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'http-member-a@audit.local',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(loginMember.status, 200);
    const cookieMemberA = extractSessionCookie(loginMember.headers.get('set-cookie'));

    // RBAC on /api/settings*
    for (const [method, endpoint, payload] of [
      ['PUT', '/api/settings', { default_daily_limit: 99 }],
      ['POST', '/api/settings/test-discord', {}],
      ['POST', '/api/settings/test-crawl4ai', { baseUrl: 'http://127.0.0.1:11235' }],
      ['POST', '/api/settings/supabase', {}],
    ] as const) {
      const denied = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: cookieMemberA, 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(payload),
      });
      assert.equal(denied.status, 403, `Member role must get 403 on ${method} ${endpoint}`);
    }

    // Owner validation on /api/settings
    const badTz = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ default_timezone: 'Mars/Olympus' }),
    });
    assert.equal(badTz.status, 400);

    const badWindow = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ sending_window_start: '18:00', sending_window_end: '08:00' }),
    });
    assert.equal(badWindow.status, 400);

    const goodSettings = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        default_timezone: 'America/Chicago',
        sending_window_start: '09:00',
        sending_window_end: '17:30',
        default_daily_limit: 42,
      }),
    });
    assert.equal(goodSettings.status, 200);

    // PATCH /api/leads/:id validation + duplicate 409 + cross-org isolation
    const createL1 = await fetch(`${baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'l1@org-a.example', first_name: 'One' }),
    });
    const l1Json = (await createL1.json()) as { lead: { id: string } };
    const createL2 = await fetch(`${baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'l2@org-a.example', first_name: 'Two' }),
    });
    const l2Json = (await createL2.json()) as { lead: { id: string } };

    const badEmailPatch = await fetch(`${baseUrl}/api/leads/${l1Json.lead.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    assert.equal(badEmailPatch.status, 400);

    const dupEmailPatch = await fetch(`${baseUrl}/api/leads/${l1Json.lead.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'l2@org-a.example' }),
    });
    assert.equal(dupEmailPatch.status, 409);

    const badStatusPatch = await fetch(`${baseUrl}/api/leads/${l1Json.lead.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ outreach_status: 'bogus_status' }),
    });
    assert.equal(badStatusPatch.status, 400);

    // Cross-org access attempt by Org B on Org A's lead & Org A's campaign
    const crossLead = await fetch(`${baseUrl}/api/leads/${l2Json.lead.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ first_name: 'Hijacked' }),
    });
    assert.equal(crossLead.status, 404);

    const campA = await fetch(`${baseUrl}/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA, 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ name: 'Org A Private Campaign' }),
    });
    const campAJson = (await campA.json()) as { campaign: { id: string } };
    const crossCamp = await fetch(`${baseUrl}/api/campaigns/${campAJson.campaign.id}`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(crossCamp.status, 404);

    console.log('[PASS] 6. HTTP RBAC, settings validation, PATCH /api/leads validation & cross-org isolation verified');
    console.log('ALL FULL AUDIT REGRESSION TESTS PASSED.');
  } finally {
    if (serverHandle) await serverHandle.stop();
    cleanupDbFiles(dbPathDirect);
    cleanupDbFiles(dbPathHttp);
  }
}

main().catch((err) => {
  console.error('E2E FULL AUDIT FAILED:', err);
  process.exit(1);
});
