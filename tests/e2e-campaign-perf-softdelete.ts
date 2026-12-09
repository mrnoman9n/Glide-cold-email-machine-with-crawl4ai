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
  const tempDbPath = path.join(os.tmpdir(), `glide-campaign-perf-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SECRET_KEY = '';
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  const { db } = await import('../server/db.ts');
  const { encryptSecret, hashPassword } = await import('../server/crypto.ts');

  const orgA = await db.createOrganizationWithOwner({
    orgName: 'FastReach Org A',
    fullName: 'Owner A',
    email: 'owner-a@fastreach.test',
    passwordHash: hashPassword('Password123!'),
  });
  const orgB = await db.createOrganizationWithOwner({
    orgName: 'Other Org B',
    fullName: 'Owner B',
    email: 'owner-b@fastreach.test',
    passwordHash: hashPassword('Password123!'),
  });
  const orgAId = orgA.org.id;
  assert(orgB.org.id);

  // Seed Mailbox, Leads, Failed Email & Needs-Attention pre-launch items
  const mb = await db.createMailbox(orgAId, {
    email: 'sender1@fastreach.test',
    display_name: 'Alex',
    smtp_host: 'mail.spacemail.com',
    smtp_port: 465,
    smtp_user: 'sender1@fastreach.test',
    smtp_pass_enc: encryptSecret('dry-pass'),
    imap_host: 'mail.spacemail.com',
    imap_port: 993,
    imap_user: 'sender1@fastreach.test',
    imap_pass_enc: encryptSecret('dry-pass'),
    daily_limit: 50,
    is_enabled: true,
    health_status: 'healthy',
    last_checked_at: new Date().toISOString(),
    last_error: '',
  });

  const leadIds: string[] = [];
  for (let i = 1; i <= 15; i++) {
    const { lead } = await db.createLead(orgAId, {
      first_name: `Lead${i}`,
      last_name: 'Owner',
      email: `prospect${i}@example${i}.com`,
      company_name: `Company ${i} HVAC`,
      website: `https://example${i}.com`,
      industry: 'HVAC',
      location: 'Austin, TX',
      country: 'US',
      timezone: 'America/Chicago',
      research_status: 'completed',
    });
    leadIds.push(lead.id);
  }

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawnGlideServer({
    PORT: String(port),
    GLIDE_DB_PATH: tempDbPath,
    SUPABASE_URL: '',
    SUPABASE_SECRET_KEY: '',
    GLIDE_TEST_MODE: '1',
    GLIDE_SMTP_DRY_RUN: '1',
    SESSION_SECRET: 'perf-softdelete-session-secret-0123456789abcd',
    ENCRYPTION_KEY: 'perf-softdelete-encrypt-secret-0123456789abcd',
  });

  try {
    await waitForHealth(baseUrl);

    const loginA = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner-a@fastreach.test', password: 'Password123!' }),
    });
    assert.equal(loginA.status, 200);
    const cookieA = extractCookie(loginA);

    const loginB = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner-b@fastreach.test', password: 'Password123!' }),
    });
    assert.equal(loginB.status, 200);
    const cookieB = extractCookie(loginB);

    // 1. Create Lead List and add 12 leads
    const listRes = await reqJson<{ list: { id: string } }>(baseUrl, cookieA, '/api/lead-lists', {
      method: 'POST',
      body: JSON.stringify({ name: 'Fast Launch HVAC List', description: 'Top prospects' }),
    });
    assert.equal(listRes.status, 201);
    const listId = listRes.data.list.id;

    await reqJson(baseUrl, cookieA, `/api/lead-lists/${listId}/members`, {
      method: 'POST',
      body: JSON.stringify({ leadIds: leadIds.slice(0, 12) }),
    });

    // 2. Create Fast Campaign (1-Click mode) with Lead List + Active Launch
    const fastCreate = await reqJson<{
      campaign: { id: string; name: string; campaign_mode: string; status: string; mailbox_ids: string[] };
      enrollmentResult: { added: number };
    }>(baseUrl, cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Fast HVAC Blitz',
        campaign_mode: 'fast',
        status: 'active',
        target_audience: 'Austin HVAC Owners',
        leadListId: listId,
      }),
    });
    assert.equal(fastCreate.status, 201);
    assert.equal(fastCreate.data.campaign.campaign_mode, 'fast');
    assert.equal(fastCreate.data.campaign.status, 'active');
    assert(fastCreate.data.campaign.mailbox_ids.includes(mb.id), 'Fast campaign auto-assigns healthy mailbox');
    assert.equal(fastCreate.data.enrollmentResult.added, 12);
    const fastCampId = fastCreate.data.campaign.id;

    // 3. Create 2 standard campaigns (paused + draft)
    const pausedCamp = await reqJson<{ campaign: { id: string } }>(baseUrl, cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Alpha Plumbing Followup',
        campaign_mode: 'standard',
        status: 'paused',
        priority: 3,
      }),
    });
    assert.equal(pausedCamp.status, 201);

    const draftCamp = await reqJson<{ campaign: { id: string } }>(baseUrl, cookieA, '/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Zebra Roofing Draft',
        campaign_mode: 'standard',
        status: 'draft',
        priority: 9,
      }),
    });
    assert.equal(draftCamp.status, 201);

    // 4. Verify persistence across fresh re-login + server-side pagination/search/statusCounts
    const relogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner-a@fastreach.test', password: 'Password123!' }),
    });
    assert.equal(relogin.status, 200);
    const freshCookieA = extractCookie(relogin);

    const page1 = await reqJson<{
      campaigns: Array<{ id: string; name: string; campaign_mode?: string }>;
      total: number;
      totalPages: number;
      statusCounts: { all: number; active: number; paused: number; draft: number; archived: number };
    }>(baseUrl, freshCookieA, '/api/campaigns?page=1&pageSize=2&sortBy=name&sortDir=asc');
    assert.equal(page1.status, 200);
    assert.equal(page1.data.total, 3);
    assert.equal(page1.data.totalPages, 2);
    assert.equal(page1.data.campaigns.length, 2);
    assert.equal(page1.data.campaigns[0].name, 'Alpha Plumbing Followup');
    assert.equal(page1.data.statusCounts.active, 1);
    assert.equal(page1.data.statusCounts.paused, 1);
    assert.equal(page1.data.statusCounts.draft, 1);

    const searchFast = await reqJson<{ campaigns: Array<{ id: string; campaign_mode?: string }> }>(
      baseUrl,
      freshCookieA,
      '/api/campaigns?search=Blitz'
    );
    assert.equal(searchFast.data.campaigns.length, 1);
    assert.equal(searchFast.data.campaigns[0].id, fastCampId);
    assert.equal(searchFast.data.campaigns[0].campaign_mode, 'fast');

    // 5. Verify ?summary=1 omits heavy payloads and paginated /leads & /queue work
    const summaryRes = await reqJson<{
      campaign: { id: string };
      sequences: Array<{ step_number: number }>;
      metrics: { total_leads: number };
      campaignLeads?: unknown;
      scheduledEmails?: unknown;
    }>(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}?summary=1`);
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.data.metrics.total_leads, 12);
    assert.equal(summaryRes.data.sequences.length, 4);
    assert.equal(summaryRes.data.campaignLeads, undefined);
    assert.equal(summaryRes.data.scheduledEmails, undefined);

    const leadsP1 = await reqJson<{
      campaignLeads: Array<{ id: string; lead: { email: string } | null }>;
      total: number;
      totalPages: number;
    }>(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}/leads?page=1&pageSize=5`);
    assert.equal(leadsP1.status, 200);
    assert.equal(leadsP1.data.total, 12);
    assert.equal(leadsP1.data.totalPages, 3);
    assert.equal(leadsP1.data.campaignLeads.length, 5);

    const leadsSearch = await reqJson<{ campaignLeads: Array<{ lead: { email: string } }>; total: number }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}/leads?search=prospect10`
    );
    assert.equal(leadsSearch.data.total, 1);
    assert.equal(leadsSearch.data.campaignLeads[0].lead.email, 'prospect10@example10.com');

    // 6. Seed a failed scheduled email & needs_attention lead in DB -> test Retry All Failed over HTTP
    const enrolledAll = await db.listCampaignLeads(orgAId, fastCampId);
    assert(enrolledAll.length >= 10);
    const failedTargetCl = enrolledAll[0];
    const attentionTargetCl = enrolledAll[1];

    const failedEmail = await db.createScheduledEmail({
      organization_id: orgAId,
      campaign_id: fastCampId,
      campaign_lead_id: failedTargetCl.id,
      lead_id: failedTargetCl.lead_id,
      mailbox_id: mb.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Problem-Solution',
      subject: 'Test Failed Subject',
      body: 'Test body content',
      scheduled_for_utc: new Date(Date.now() - 60_000).toISOString(),
      status: 'failed',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: new Date().toISOString(),
      quality_score: 90,
      selection_reason: 'Top score',
      idempotency_key: `idem-fail-${Date.now()}`,
      unsubscribe_token: `tok-fail-${Date.now()}`,
      retry_count: 3,
      last_error: 'Simulated SMTP temporary 451 error',
      next_retry_at: null,
      sent_at: null,
      message_id: '',
    });
    assert(failedEmail, 'Failed email seed created');

    await db.updateCampaignLead(orgAId, attentionTargetCl.id, {
      status: 'needs_attention',
      attention_reason: 'Temporary AI rate limit',
    });

    const retryAllRes = await reqJson<{ retriedEmails: number; retriedLeads: number }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}/retry-failed`,
      { method: 'POST' }
    );
    assert.equal(retryAllRes.status, 200);
    assert(retryAllRes.data.retriedEmails >= 1, 'Retry All Failed re-queued failed email');
    assert(retryAllRes.data.retriedLeads >= 1, 'Retry All Failed re-queued needs_attention lead');

    const refreshedEmail = await db.findScheduledEmailById(failedEmail.id);
    assert.equal(refreshedEmail?.status, 'pending');
    assert.equal(refreshedEmail?.retry_count, 0);
    assert.equal(refreshedEmail?.last_error, '');

    const queueRes = await reqJson<{ scheduledEmails: Array<{ id: string }>; total: number }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}/queue?statusFilter=pending`
    );
    assert.equal(queueRes.status, 200);
    assert(queueRes.data.scheduledEmails.some((e) => e.id === failedEmail.id));

    // Create inbox conversation & email event linked to fastCampId to verify permanent deletion never destroys them
    const conv = await db.findOrCreateConversation(orgAId, {
      lead_id: failedTargetCl.lead_id,
      campaign_id: fastCampId,
      mailbox_id: mb.id,
      prospect_email: 'prospect1@example1.com',
      prospect_name: 'Lead1 Owner',
      subject: 'Re: Quick question',
    });
    await db.recordEmailEvent({
      organization_id: orgAId,
      scheduled_email_id: failedEmail.id,
      campaign_id: fastCampId,
      lead_id: failedTargetCl.lead_id,
      mailbox_id: mb.id,
      event_type: 'sent',
      metadata: { variant_code: 'A' },
    });

    // 7. Single & bulk remove enrolled leads preserving original leads
    const rmSingle = await reqJson(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}/leads/${enrolledAll[10].id}`, {
      method: 'DELETE',
    });
    assert.equal(rmSingle.status, 200);
    const rmBulk = await reqJson<{ removed: number }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}/leads/bulk-remove`,
      {
        method: 'POST',
        body: JSON.stringify({ campaignLeadIds: [enrolledAll[8].id, enrolledAll[9].id] }),
      }
    );
    assert.equal(rmBulk.status, 200);
    assert.equal(rmBulk.data.removed, 2);

    const allLeadsStillThere = await db.listLeads(orgAId);
    assert.equal(allLeadsStillThere.length, 15, 'Original leads must never be deleted when removing from campaign');

    // 8. Soft Delete (Archive) & Restore Workflow
    const archiveRes = await reqJson<{ mode: string; campaign: { archived_at: string | null; status: string } }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}`,
      { method: 'DELETE' }
    );
    assert.equal(archiveRes.status, 200);
    assert.equal(archiveRes.data.mode, 'archived');
    assert(archiveRes.data.campaign.archived_at);
    assert.equal(archiveRes.data.campaign.status, 'paused');

    const activeListAfterArchive = await reqJson<{
      campaigns: Array<{ id: string }>;
      statusCounts: { all: number; archived: number };
    }>(baseUrl, freshCookieA, '/api/campaigns');
    assert.equal(activeListAfterArchive.data.statusCounts.all, 2);
    assert.equal(activeListAfterArchive.data.statusCounts.archived, 1);
    assert(!activeListAfterArchive.data.campaigns.some((c) => c.id === fastCampId));

    const archivedOnlyList = await reqJson<{ campaigns: Array<{ id: string }> }>(
      baseUrl,
      freshCookieA,
      '/api/campaigns?archived=only'
    );
    assert.equal(archivedOnlyList.data.campaigns.length, 1);
    assert.equal(archivedOnlyList.data.campaigns[0].id, fastCampId);

    const dueEmails = await db.listDueScheduledEmails(new Date(Date.now() + 7 * 86400_000).toISOString());
    assert(!dueEmails.some((e) => e.campaign_id === fastCampId), 'Archived campaign emails must not execute');

    const patchArchived = await reqJson(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Should Not Edit' }),
    });
    assert.equal(patchArchived.status, 409);

    const restoreRes = await reqJson<{ campaign: { archived_at: string | null; status: string } }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}/restore`,
      { method: 'POST' }
    );
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.campaign.archived_at, null);
    assert.equal(restoreRes.data.campaign.status, 'paused');

    // 9. Permanent Deletion requires confirmPermanent: true and preserves leads, mailboxes, users, inbox, events
    const permNoConfirm = await reqJson(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}?permanent=true`, {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
    assert.equal(permNoConfirm.status, 400);

    const permConfirmed = await reqJson<{ mode: string }>(
      baseUrl,
      freshCookieA,
      `/api/campaigns/${fastCampId}?permanent=true`,
      {
        method: 'DELETE',
        body: JSON.stringify({ confirmPermanent: true }),
      }
    );
    assert.equal(permConfirmed.status, 200);
    assert.equal(permConfirmed.data.mode, 'permanent');

    const checkDeleted = await reqJson(baseUrl, freshCookieA, `/api/campaigns/${fastCampId}?summary=1`);
    assert.equal(checkDeleted.status, 404);

    assert.equal((await db.listLeads(orgAId)).length, 15, 'Original leads preserved after permanent campaign delete');
    assert.equal((await db.listMailboxes(orgAId)).length, 1, 'Mailbox preserved after permanent campaign delete');
    const persistedConvs = await db.listConversations(orgAId);
    const preservedConv = persistedConvs.find((c) => c.id === conv.id);
    assert(preservedConv, 'Inbox conversation preserved after permanent campaign delete');
    assert.equal(preservedConv.campaign_id, null, 'Inbox conversation safely unlinked from deleted campaign');

    // 10. Multi-tenant isolation checks on new endpoints
    const draftId = draftCamp.data.campaign.id;
    const crossChecks = await Promise.all([
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}/leads`),
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}/queue`),
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}/activity`),
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}/restore`, { method: 'POST' }),
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}/retry-failed`, { method: 'POST' }),
      reqJson(baseUrl, cookieB, `/api/campaigns/${draftId}?permanent=true`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmPermanent: true }),
      }),
    ]);
    for (const c of crossChecks) {
      assert.equal(c.status, 404, `Cross-org access must return 404, got ${c.status}`);
    }

    // 11. Verify Badges & Overview Light endpoints
    const badgesRes = await reqJson<{ unreadInbox: number; pendingApproval: number }>(
      baseUrl,
      freshCookieA,
      '/api/analytics/badges'
    );
    assert.equal(badgesRes.status, 200);
    assert.equal(typeof badgesRes.data.unreadInbox, 'number');

    const overviewRes = await reqJson<{ kpis: { totalLeads: number; totalCampaigns: number } }>(
      baseUrl,
      freshCookieA,
      '/api/analytics/overview'
    );
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.data.kpis.totalLeads, 15);
    assert.equal(overviewRes.data.kpis.totalCampaigns, 2);

    console.log('ALL CAMPAIGN PERF, PAGINATION, FAST MODE, ARCHIVE & PERMANENT DELETE TESTS PASSED!');
  } finally {
    await srv.stop();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${tempDbPath}${suffix}`)) {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      }
    }
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
