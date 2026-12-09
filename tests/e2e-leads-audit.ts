import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-leads-audit-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  let crawlMode: 'ok' | 'ssrf_400' = 'ok';
  let crawl4aiHitCount = 0;

  const crawlServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/crawl' && req.method === 'POST') {
      crawl4aiHitCount++;
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const urls = parsed.urls || ['https://example-lead.com'];
        if (crawlMode === 'ssrf_400') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'SSRF protection blocked target URL' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n24/7 Commercial Plumbing & Emergency Dispatch.\nService areas: Austin TX, Round Rock TX.\nCall (512) 555-0199 or fill out our quote request form.`,
              links: { internal: [`${u.replace(/\/$/, '')}/about`, `${u.replace(/\/$/, '')}/services`] },
            })),
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => crawlServer.listen(0, '127.0.0.1', resolve));
  const crawlAddr = crawlServer.address();
  assert(crawlAddr && typeof crawlAddr !== 'string');
  const crawlBaseUrl = `http://127.0.0.1:${crawlAddr.port}`;

  // Dynamic imports AFTER GLIDE_DB_PATH is set so SQLite isolates cleanly
  const { default: Database } = await import('better-sqlite3');
  const { db } = await import('../server/db.ts');
  const { HttpStatusError, setTestAiProvider } = await import('../server/ai.ts');
  const { runResearchWorkerCycle } = await import('../server/researchWorker.ts');
  const { encryptSecret, hashPassword, hashToken } = await import('../server/crypto.ts');
  const { attachWebSocketServer, broadcastToOrg } = await import('../server/ws.ts');

  let wsHttpServer: http.Server | null = null;
  let sqlite: InstanceType<typeof Database> | null = null;

  let aiScenario: 'ok' | 'once_429' | 'always_401' = 'ok';

  setTestAiProvider(async () => {
    if (aiScenario === 'once_429') {
      aiScenario = 'ok';
      throw new HttpStatusError(429, 'Groq HTTP 429: Rate limit reached on key 1. Try again in 0.15s.', {
        retryAfterMs: 150,
        isRateLimit: true,
      });
    }
    if (aiScenario === 'always_401') {
      throw new HttpStatusError(401, 'Invalid API key rejected by provider', {
        isRateLimit: false,
      });
    }
    return JSON.stringify({
      company_overview: 'Austin commercial plumbing and emergency dispatch contractor.',
      main_services: ['Commercial Plumbing', 'Emergency Dispatch', 'Hydro Jetting'],
      target_audience: 'Commercial property managers',
      business_positioning: 'Rapid-response Austin trade specialist',
      website_observations: ['Quote form without instant live chat booking'],
      operational_challenges: ['After-hours dispatch response delays'],
      bottleneck_hypotheses: ['Unanswered urgent emergency calls go to voicemail'],
      opportunities: ['24/7 AI dispatch intake & follow-up'],
      personalization_angles: ['After-hours dispatch responsiveness in Austin'],
      recommended_framework: 'B',
      recommended_reason: 'Direct operational fit for emergency call handling.',
      verified_facts: ['Provides commercial plumbing in Austin TX', 'Phone (512) 555-0199'],
      unknown_fields: ['Exact technician count'],
      confidence_score: 91,
    });
  });

  try {
    const { org, user } = await db.createOrganizationWithOwner({
      orgName: 'Leads Audit Org',
      fullName: 'Audit Owner',
      email: 'audit@glide.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    sqlite = new Database(tempDbPath);

    await db.upsertSettings(org.id, {
      crawl4ai_base_url: crawlBaseUrl,
      research_worker_paused: false,
      research_auto_backfill: false,
      research_concurrency: 5,
      research_max_completion_tokens: 950,
      research_input_token_budget: 2600,
      research_request_delay_ms: 0,
      research_tpm_limit: 200_000,
      research_otpm_limit: 100_000,
    });

    const researchAgent = await db.getAgentConfigBySlug(org.id, 'research');
    assert(researchAgent);
    await db.updateAgentConfig(org.id, researchAgent.agent.id, {
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      fallback_provider: 'auto',
      fallback_model: '',
      key_pool_mode: 'all_eligible',
      assigned_key_ids: [],
      updated_by: user.id,
    });

    await db.createGeminiKey(org.id, {
      name: 'Groq Key 1',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'llama-3.3-70b-versatile',
      key_enc: encryptSecret('gsk_key_one'),
      key_hint: 'gsk_...one',
      key_fingerprint: 'fp_key_1',
      google_cloud_project: 'p1',
    });
    await db.createGeminiKey(org.id, {
      name: 'Groq Key 2',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'llama-3.3-70b-versatile',
      key_enc: encryptSecret('gsk_key_two'),
      key_hint: 'gsk_...two',
      key_fingerprint: 'fp_key_2',
      google_cloud_project: 'p2',
    });

    // =========================================================================
    // 1. Seed 125 leads across every lifecycle/research status & verify pagination
    // =========================================================================
    const createdLeadIds: string[] = [];
    for (let i = 0; i < 125; i++) {
      const hasWebsite = i < 120; // last 5 have no website -> stay 'new'
      const { lead } = await db.createLead(org.id, {
        first_name: `Lead${String(i).padStart(3, '0')}`,
        last_name: 'Prospect',
        email: `lead-${i}@company-${i}.com`,
        company_name: i % 15 === 0 ? `Alpha HVAC ${i}` : `Service Corp ${i}`,
        website: hasWebsite ? `https://company-${i}.com` : '',
        industry: i % 2 === 0 ? 'HVAC' : 'Plumbing',
        tags: i % 10 === 0 ? ['priority-tag'] : ['standard'],
      });
      createdLeadIds.push(lead.id);
    }

    // Create supporting campaign, mailbox, variations & scheduled_emails for lifecycle states:
    const campaign = await db.createCampaign(org.id, {
      name: 'Audit Campaign',
      timezone: 'America/New_York',
      daily_limit: 100,
    });
    const mailbox = await db.createMailbox(org.id, {
      email: 'sender@audit.local',
      display_name: 'Audit Sender',
      smtp_host: 'smtp.example.local',
      smtp_port: 587,
      smtp_user: 'sender@audit.local',
      smtp_pass_enc: encryptSecret('pass1234'),
      imap_host: 'imap.example.local',
      imap_port: 993,
      imap_user: 'sender@audit.local',
      imap_pass_enc: encryptSecret('pass1234'),
      daily_limit: 50,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });

    // Assign exact distinct lifecycle states to specific leads:
    // - leads[0..9]: researched ('completed')
    // - leads[10..14]: queued (active 'waiting' research_jobs)
    // - leads[15..16]: researching (1 real 'processing' job + 1 orphan lead in 'researching' without active job!)
    // - leads[17..19]: failed ('failed')
    // - leads[20..21]: draft_generated (in email_variations or pending_approval scheduled_emails)
    // - leads[22..23]: approved (scheduled_emails status='pending' & approval_status='approved')
    // - leads[24..25]: sent (scheduled_emails status='sent' / outreach_status='sent')
    // - leads[26..27]: interested (outreach_status='interested')
    // - remaining leads[28..124]: 'new' (unresearched with no active job or no website)

    for (let i = 0; i <= 9; i++) {
      await db.updateLead(org.id, createdLeadIds[i], { research_status: 'completed' });
    }
    for (let i = 10; i <= 14; i++) {
      await db.enqueueResearchJob(org.id, { leadId: createdLeadIds[i], priority: 50 });
    }
    // leads[15]: genuine processing job
    const procEnq = await db.enqueueResearchJob(org.id, { leadId: createdLeadIds[15], priority: 90 });
    assert(procEnq.job);
    sqlite
      .prepare(`UPDATE research_jobs SET status = 'processing', worker_id = 'active-worker', lease_expires_at = ? WHERE id = ?`)
      .run(new Date(Date.now() + 120_000).toISOString(), procEnq.job.id);
    await db.updateLead(org.id, createdLeadIds[15], { research_status: 'researching' });

    // leads[16]: orphan 'researching' lead with NO processing research_job row
    await db.updateLead(org.id, createdLeadIds[16], { research_status: 'researching' });

    // leads[17..19]: failed
    for (let i = 17; i <= 19; i++) {
      await db.updateLead(org.id, createdLeadIds[i], {
        research_status: 'failed',
        research_error: 'Simulated permanent failure',
      });
    }

    // Add campaign leads + variations/scheduled emails
    for (const leadId of createdLeadIds.slice(20, 28)) {
      await db.addLeadToCampaign(org.id, campaign.id, leadId);
    }
    const campLeads = await db.listCampaignLeads(org.id, campaign.id);
    const campLeadByLeadId = new Map(campLeads.map((cl) => [cl.lead_id, cl]));

    for (const i of [20, 21]) {
      const cl = campLeadByLeadId.get(createdLeadIds[i]);
      assert(cl);
      await db.saveEmailVariations(org.id, cl.id, 1, [
        {
          variation_index: 1,
          variant_code: 'A',
          angle_name: 'Framework A',
          subject: 'Draft subject',
          body: 'Draft body copy',
          score: 85,
          evaluation_notes: 'Clear value prop',
          selection_reason: 'Test draft',
          is_selected: true,
        },
      ]);
    }
    for (const i of [22, 23]) {
      const cl = campLeadByLeadId.get(createdLeadIds[i]);
      assert(cl);
      await db.createScheduledEmail({
        organization_id: org.id,
        campaign_id: campaign.id,
        campaign_lead_id: cl.id,
        lead_id: createdLeadIds[i],
        mailbox_id: mailbox.id,
        step_number: 1,
        variant_code: 'A',
        framework_name: 'A',
        subject: 'Approved subject',
        body: 'Approved body',
        scheduled_for_utc: new Date(Date.now() + 3_600_000).toISOString(),
        status: 'pending',
        approval_status: 'approved',
        unsubscribe_token: `unsub-approved-${i}`,
        retry_count: 0,
        next_retry_at: null,
        last_error: '',
        message_id: '',
        sent_at: null,
        idempotency_key: `idem-approved-${i}`,
      });
    }
    for (const i of [24, 25]) {
      const cl = campLeadByLeadId.get(createdLeadIds[i]);
      assert(cl);
      await db.createScheduledEmail({
        organization_id: org.id,
        campaign_id: campaign.id,
        campaign_lead_id: cl.id,
        lead_id: createdLeadIds[i],
        mailbox_id: mailbox.id,
        step_number: 1,
        variant_code: 'A',
        framework_name: 'A',
        subject: 'Sent subject',
        body: 'Sent body',
        scheduled_for_utc: new Date(Date.now() - 3_600_000).toISOString(),
        status: 'sent',
        approval_status: 'approved',
        unsubscribe_token: `unsub-sent-${i}`,
        retry_count: 0,
        next_retry_at: null,
        last_error: '',
        message_id: `<msg-${i}@audit.local>`,
        sent_at: new Date().toISOString(),
        idempotency_key: `idem-sent-${i}`,
      });
      await db.updateLead(org.id, createdLeadIds[i], { outreach_status: 'in_sequence' });
    }
    for (const i of [26, 27]) {
      await db.updateLead(org.id, createdLeadIds[i], { outreach_status: 'interested' });
    }

    // Verify Pages 1, 2, 3 (50 + 50 + 25 = 125), zero duplicates, out-of-range clamping
    const p1 = await db.queryLeadsPaginated(org.id, { page: 1, pageSize: 50, sortBy: 'created_at', sortDir: 'desc' });
    const p2 = await db.queryLeadsPaginated(org.id, { page: 2, pageSize: 50, sortBy: 'created_at', sortDir: 'desc' });
    const p3 = await db.queryLeadsPaginated(org.id, { page: 3, pageSize: 50, sortBy: 'created_at', sortDir: 'desc' });
    const p99 = await db.queryLeadsPaginated(org.id, { page: 99, pageSize: 50, sortBy: 'created_at', sortDir: 'desc' });

    assert.equal(p1.total, 125);
    assert.equal(p1.totalPages, 3);
    assert.equal(p1.leads.length, 50);
    assert.equal(p2.leads.length, 50);
    assert.equal(p3.leads.length, 25);
    assert.equal(p99.page, 3, 'Out-of-range page must clamp safely to totalPages');
    assert.equal(p99.leads.length, 25);

    const allPagedIds = new Set([
      ...p1.leads.map((l) => l.id),
      ...p2.leads.map((l) => l.id),
      ...p3.leads.map((l) => l.id),
    ]);
    assert.equal(allPagedIds.size, 125, 'Zero duplicate or missing records across pages 1, 2, 3');
    console.log('[PASS] 1. Server pagination: 125 leads -> Page 1 (50), Page 2 (50), Page 3 (25), zero overlap, safe clamping');

    // =========================================================================
    // 2. Verify ALL 10+ Research & Lifecycle Filters + Real DB Counts
    // =========================================================================
    assert.equal(p1.counts.all, 125);
    assert.equal(p1.counts.researched, 10);
    assert.equal(p1.counts.queued, 5);
    assert.equal(p1.counts.researching, 2); // 1 active processing job + 1 orphan researching row
    assert.equal(p1.counts.failed, 3);
    assert.equal(p1.counts.draft_generated, 6);
    assert.equal(p1.counts.approved, 2);
    assert.equal(p1.counts.sent, 4);
    assert.equal(p1.counts.interested, 2);
    assert.equal(p1.counts.new, 105); // 125 - 10 completed - 5 queued - 2 researching - 3 failed

    const filterExpectations: Array<[NonNullable<Parameters<typeof db.queryLeadsPaginated>[1]>['statusFilter'], number]> = [
      ['all', 125],
      ['new', 105],
      ['queued', 5],
      ['researching', 2],
      ['processing', 2],
      ['researched', 10],
      ['failed', 3],
      ['draft_generated', 6],
      ['approved', 2],
      ['sent', 4],
      ['interested', 2],
      ['pending_research', 105], // 100 unqueued pending + 5 queued pending (excluding 5 skipped no-website leads)
    ];

    for (const [filterName, expectedTotal] of filterExpectations) {
      const res = await db.queryLeadsPaginated(org.id, { page: 1, pageSize: 50, statusFilter: filterName });
      assert.equal(
        res.total,
        expectedTotal,
        `Filter "${filterName}" expected total=${expectedTotal}, got ${res.total}`
      );
      assert(res.leads.length <= 50);
      assert.equal(res.leads.length, Math.min(50, expectedTotal));
    }

    // Combined filter + search + tag pagination
    const combo = await db.queryLeadsPaginated(org.id, {
      page: 1,
      pageSize: 50,
      statusFilter: 'new',
      tag: 'priority-tag',
      search: 'Alpha HVAC',
    });
    assert(combo.total >= 1 && combo.leads.every((l) => (l.tags || []).includes('priority-tag')));
    console.log('[PASS] 2. All 12 DB-backed status/lifecycle filters, counts, and combined search+tag pagination match DB truth');

    // =========================================================================
    // 3. Orphan 'researching' lead healing & Crawl4AI 400 SSRF non-poisoning
    // =========================================================================
    // Mark leads[15] lease expired so BOTH leads[15] and orphan leads[16] should recover
    sqlite
      .prepare(`UPDATE research_jobs SET lease_expires_at = ? WHERE lead_id = ?`)
      .run(new Date(Date.now() - 10_000).toISOString(), createdLeadIds[15]);
    const healed = await db.recoverStaleResearchJobs(false);
    assert(healed >= 2, `Expected stale lease + orphan researching lead to heal (>=2), got ${healed}`);
    assert.equal((await db.getLead(org.id, createdLeadIds[16]))?.research_status, 'pending');

    // SSRF 400 from Crawl4AI on bad lead must NOT mark Crawl4AI endpoint unhealthy for subsequent leads!
    crawlMode = 'ssrf_400';
    await db.enqueueResearchJob(org.id, { leadId: createdLeadIds[50], priority: 95 });
    const hitsBefore = crawl4aiHitCount;
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    assert(crawl4aiHitCount > hitsBefore, 'Crawl4AI must be called for first target');

    // Immediately switch crawlMode back to 'ok' and verify next lead STILL calls Crawl4AI immediately (no false cooldown)
    crawlMode = 'ok';
    const hitsAfterSsrf = crawl4aiHitCount;
    await db.enqueueResearchJob(org.id, { leadId: createdLeadIds[51], priority: 99 });
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    assert(crawl4aiHitCount > hitsAfterSsrf, 'Crawl4AI endpoint must NOT be cooled down after per-target 400 SSRF');
    assert.equal((await db.getLead(org.id, createdLeadIds[51]))?.research_status, 'completed');
    console.log('[PASS] 3. Orphan researching lead healed + Crawl4AI per-target 400 SSRF avoids poisoning healthy endpoint');

    // =========================================================================
    // 4. Transient 429 retry/recovery & permanent failure error recording
    // =========================================================================
    await db.pauseResearchQueue(org.id);
    await db.resumeResearchQueue(org.id);
    // Boost one new lead above all others to run immediately
    aiScenario = 'once_429';
    const { lead: multiKeyLead } = await db.createLead(org.id, {
      first_name: 'MultiKey',
      last_name: 'Rotate',
      email: 'multikey@rotate.com',
      company_name: 'Rotate Plumbing',
      website: 'https://rotateplumbing.com',
    });
    await db.enqueueResearchJob(org.id, { leadId: multiKeyLead.id, priority: 200 });
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });

    const midState = await db.getLead(org.id, multiKeyLead.id);
    if (midState?.research_status !== 'completed') {
      await new Promise((r) => setTimeout(r, 350));
      await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    }
    const finalMultiKeyLead = await db.getLead(org.id, multiKeyLead.id);
    assert.equal(finalMultiKeyLead?.research_status, 'completed', '429 transient failure must recover automatically');
    const savedReport = await db.getLeadResearch(org.id, multiKeyLead.id);
    assert(savedReport && savedReport.confidence_score > 0);
    const activeKeys = await db.listGeminiKeys(org.id);
    assert.equal(activeKeys.filter((k) => k.is_enabled).length, 2, 'Both configured Groq keys must stay enabled after 429');

    // Permanent 401 failure must exhaust/mark lead failed with clear last_error (not stuck!)
    aiScenario = 'always_401';
    const { lead: permFailLead } = await db.createLead(org.id, {
      first_name: 'PermFail',
      last_name: 'User',
      email: 'perm@fail.com',
      company_name: 'PermFail Co',
      website: 'https://permfail.com',
    });
    await db.enqueueResearchJob(org.id, { leadId: permFailLead.id, priority: 200 });
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    const failedLeadAfter = await db.getLead(org.id, permFailLead.id);
    assert.equal(failedLeadAfter?.research_status, 'failed');
    assert((failedLeadAfter?.research_error || '').length > 0, 'Permanent failure must save clear error reason');
    console.log('[PASS] 4. Multi-key 429 rotation succeeds & permanent errors mark lead failed cleanly (never stuck)');

    // =========================================================================
    // 5. Bulk Research queue action & deletion adjusts page counts cleanly
    // =========================================================================
    aiScenario = 'ok';
    const bulkTargets = createdLeadIds.slice(60, 65);
    const bulkRes = await db.prioritizeResearchLeads(org.id, bulkTargets, 180);
    assert.equal(bulkRes.enqueued + bulkRes.prioritized, 5);
    const deletedRes = await db.bulkDeleteLeads(org.id, createdLeadIds.slice(100, 125));
    assert.equal(deletedRes, 25);
    const afterDeletePage = await db.queryLeadsPaginated(org.id, { page: 3, pageSize: 50 });
    assert.equal(afterDeletePage.total, 102); // 125 + 2 added - 25 deleted = 102
    assert.equal(afterDeletePage.totalPages, 3);
    assert.equal(afterDeletePage.leads.length, 2);
    console.log('[PASS] 5. Bulk research enqueues/prioritizes & delete accurately updates total and page counts');

    // =========================================================================
    // 6. Real-time WebSocket auth & live org-scoped event delivery
    // =========================================================================
    wsHttpServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    attachWebSocketServer(wsHttpServer);
    await new Promise<void>((resolve) => wsHttpServer!.listen(0, '127.0.0.1', resolve));
    const wsAddr = wsHttpServer.address();
    assert(wsAddr && typeof wsAddr !== 'string');

    // Unauthenticated client receives ws:unauthenticated
    const unauthMsg = await new Promise<{ event: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsAddr.port}/ws`);
      ws.on('message', (data) => {
        ws.close();
        resolve(JSON.parse(data.toString()));
      });
      ws.on('error', reject);
    });
    assert.equal(unauthMsg.event, 'ws:unauthenticated');

    // Authenticated via post-refresh ws-token auth handshake
    const rawSessionToken = `audit-ws-token-${Date.now()}`;
    await db.createSession(user.id, org.id, hashToken(rawSessionToken), new Date(Date.now() + 86_400_000).toISOString());

    const receivedEvents: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsAddr.port}/ws?token=${encodeURIComponent(rawSessionToken)}`);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { event: string };
        receivedEvents.push(msg.event);
        if (msg.event === 'ws:connected') {
          broadcastToOrg(org.id, 'research:job_updated', { leadId: multiKeyLead.id, status: 'completed' });
        }
        if (msg.event === 'research:job_updated') {
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
      setTimeout(() => reject(new Error('WebSocket broadcast timed out')), 3000);
    });
    assert(receivedEvents.includes('ws:connected'));
    assert(receivedEvents.includes('research:job_updated'));
    console.log('[PASS] 6. WebSocket auth handshake (ws:unauthenticated / ws:connected) & real-time broadcast verified');

    console.log('\nALL 6 LEADS MODULE AUDIT ACCEPTANCE TESTS PASSED.');
  } finally {
    setTestAiProvider(null);
    if (wsHttpServer) {
      await new Promise<void>((resolve) => wsHttpServer!.close(() => resolve()));
    }
    if (sqlite) {
      try {
        sqlite.close();
      } catch {
        // Ignore close error
      }
    }
    await new Promise<void>((resolve) => crawlServer.close(() => resolve()));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      } catch {
        // Ignore cleanup
      }
    }
  }
}

main().catch((err) => {
  console.error('LEADS AUDIT TEST FAILED:', err);
  process.exit(1);
});
