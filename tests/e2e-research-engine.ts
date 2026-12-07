import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-research-e2e-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  let crawlCount = 0;
  const crawlServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/crawl' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        crawlCount++;
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const urls = parsed.urls || ['https://example-company.com'];
        // Generate verbose noisy markdown with base64/nav boilerplate to verify sanitizer trims size cleanly
        const noisyBlock = 'Navigation Menu | Privacy Policy | Terms of Service\n'.repeat(80);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n![logo](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA)\n${noisyBlock}\nWe provide commercial HVAC maintenance, emergency dispatch, and preventive service agreements.\nCustomers submit an online quote form.`,
              links: { internal: [`${u.replace(/\/$/, '')}/about`] },
            })),
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    crawlServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = crawlServer.address();
  assert(addr && typeof addr !== 'string');
  const crawlBaseUrl = `http://127.0.0.1:${addr.port}`;

  // Dynamic imports AFTER GLIDE_DB_PATH is set
  const { default: Database } = await import('better-sqlite3');
  const { db } = await import('../server/db.ts');
  const {
    checkResearchRateBudget,
    classifyAiError,
    estimateTokens,
    HttpStatusError,
    recordOrganizationTokenUsage,
    setTestAiProvider,
  } = await import('../server/ai.ts');
  const { sanitizeAndChunkWebsiteMarkdown } = await import('../server/research-sanitize.ts');
  const { buildResearchDashboardData, runResearchWorkerCycle } = await import('../server/researchWorker.ts');
  const { encryptSecret, hashPassword } = await import('../server/crypto.ts');

  let testSqlite: InstanceType<typeof Database> | null = null;

  let failRateLimitMode: 'none' | 'once_413_tpm' | 'once_429' = 'none';
  let researchAiCalls = 0;

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    if (agentSlug === 'research' || operation === 'research_analysis') {
      researchAiCalls++;
      if (failRateLimitMode === 'once_413_tpm') {
        failRateLimitMode = 'none';
        throw new HttpStatusError(
          413,
          'Groq HTTP 413: Request too large for model llama-3.3-70b-versatile on TPM. Requested 9500, Limit 8000. Please try again in 0.25s.',
          { retryAfterMs: 250, isRateLimit: true }
        );
      }
      if (failRateLimitMode === 'once_429') {
        failRateLimitMode = 'none';
        throw new HttpStatusError(
          429,
          'Groq HTTP 429: Output Tokens Per Minute (OTPM) exceeded. Try again in 0.25s.',
          { retryAfterMs: 250, isRateLimit: true }
        );
      }
      // Verify sanitized prompt respected token budget (< 5000 tokens despite huge boilerplate)
      assert(estimateTokens(prompt) < 5000, `Prompt too large: ${estimateTokens(prompt)} tokens`);
      return JSON.stringify({
        company_overview: 'Commercial HVAC and emergency dispatch service.',
        main_services: ['Commercial HVAC', 'Preventive Maintenance'],
        target_audience: 'Facility managers',
        business_positioning: '24/7 rapid response contractor',
        website_observations: ['Quote request form only, no instant callback'],
        operational_challenges: ['Missed after-hours service calls'],
        bottleneck_hypotheses: ['Delayed inbound lead response'],
        opportunities: ['Automated intake & dispatch'],
        personalization_angles: ['Quote form callback latency'],
        recommended_framework: 'B',
        recommended_reason: 'Operational bottleneck aligns directly with value-first outreach.',
        verified_facts: ['Offers commercial HVAC maintenance'],
        unknown_fields: ['Exact fleet size'],
        confidence_score: 88,
      });
    }
    return '{}';
  });

  try {
    // Seed test organization, settings, and Groq key
    const { org, user } = await db.createOrganizationWithOwner({
      orgName: 'Research Engine Test Org',
      fullName: 'Test Owner',
      email: 'owner@test.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    testSqlite = new Database(tempDbPath);
    await db.upsertSettings(org.id, {
      crawl4ai_base_url: crawlBaseUrl,
      research_worker_paused: false,
      research_auto_backfill: true,
      research_concurrency: 1,
      research_max_completion_tokens: 900,
      research_input_token_budget: 2400,
      research_request_delay_ms: 0,
      research_tpm_limit: 20_000,
      research_otpm_limit: 8_000,
    });
    const researchAgent = await db.getAgentConfigBySlug(org.id, 'research');
    if (researchAgent) {
      await db.updateAgentConfig(org.id, researchAgent.agent.id, {
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        fallback_provider: 'auto',
        fallback_model: '',
        key_pool_mode: 'all_eligible',
        assigned_key_ids: [],
        updated_by: user.id,
      });
    }
    const groqKey = await db.createGeminiKey(org.id, {
      name: 'Groq Primary Key',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'llama-3.3-70b-versatile',
      key_enc: encryptSecret('gsk_test_mock_key_123456'),
      key_hint: 'gsk_...3456',
      key_fingerprint: 'fp_test_groq_1',
      google_cloud_project: 'groq-main',
    });

    // 1. Markdown sanitization & token budgeting
    const noisyRaw =
      '# Welcome\n![img](data:image/png;base64,' +
      'A'.repeat(20_000) +
      ')\n' +
      'Cookie Consent | Accept All\n'.repeat(120) +
      'Real service copy about commercial roofing and HVAC installation.';
    const sanitized = sanitizeAndChunkWebsiteMarkdown(noisyRaw, 2500);
    assert(!sanitized.cleanedText.includes('data:image/png;base64'), 'Base64 images must be stripped');
    assert(sanitized.estimatedTokens <= 800, 'Sanitized output must stay within token budget');
    assert(sanitized.cleanedText.includes('commercial roofing'), 'Real business content must be preserved');
    console.log('[PASS] 1. Website markdown sanitizer removes base64/boilerplate and enforces token ceiling');

    // 2. Auto-enqueue & duplicate prevention across manual create + bulk import
    const { lead: manualLead } = await db.createLead(org.id, {
      first_name: 'Alice',
      last_name: 'Manual',
      email: 'alice@manualhvac.com',
      company_name: 'Manual HVAC Co',
      website: 'https://manualhvac.com',
      industry: 'HVAC',
      tags: ['vip'],
    });
    const { lead: noWebsiteLead } = await db.createLead(org.id, {
      first_name: 'Bob',
      last_name: 'NoSite',
      email: 'bob@nosite.com',
      company_name: 'No Site LLC',
      website: '',
      industry: 'HVAC',
    });

    const firstEnq = await db.enqueueResearchJob(org.id, { leadId: manualLead.id, priority: 50 });
    assert.equal(firstEnq.created, true, 'Manual lead with website should enqueue');
    const dupEnq = await db.enqueueResearchJob(org.id, { leadId: manualLead.id, priority: 50 });
    assert.equal(dupEnq.created, false, 'Duplicate active job for same lead/version must be prevented');
    const noSiteEnq = await db.enqueueResearchJob(org.id, { leadId: noWebsiteLead.id, priority: 50 });
    assert.equal(noSiteEnq.created, false, 'Lead without website should not enqueue');

    // Bulk import 15 leads (including 1 duplicate email + 2 without website)
    const bulkInput = Array.from({ length: 14 }, (_, idx) => ({
      first_name: `Bulk${idx}`,
      last_name: 'Prospect',
      email: `bulk${idx}@company-${idx}.com`,
      company_name: `Bulk Co ${idx}`,
      website: idx < 12 ? `https://company-${idx}.com` : '',
      industry: 'Plumbing',
    }));
    bulkInput.push({
      first_name: 'Alice',
      last_name: 'Dup',
      email: 'alice@manualhvac.com',
      company_name: 'Manual HVAC Co',
      website: 'https://manualhvac.com',
      industry: 'HVAC',
    });
    let insertedBulk = 0;
    let skippedBulk = 0;
    const insertedLeadIds: string[] = [];
    for (const row of bulkInput) {
      const { lead, duplicate } = await db.createLead(org.id, row);
      if (duplicate) skippedBulk++;
      else {
        insertedBulk++;
        if (lead.website?.trim()) insertedLeadIds.push(lead.id);
      }
    }
    assert.equal(insertedBulk, 14);
    assert.equal(skippedBulk, 1);
    const bulkJobsRes = await db.bulkEnqueueResearchJobs(org.id, insertedLeadIds, { priority: 50 });
    assert.equal(bulkJobsRes.enqueued, 12, 'Exactly 12 imported leads with websites should enqueue');
    console.log('[PASS] 2. Auto-enqueueing creates persistent jobs for eligible leads and blocks duplicates');

    // 3. Autonomous worker drain + strict decoupling from campaign email sending
    let cycles = 0;
    while (cycles < 25) {
      const snap = await db.getResearchQueueSnapshot(org.id);
      if (snap.waiting + snap.processing + snap.retrying === 0) break;
      await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
      cycles++;
    }
    const postDrainSnap = await db.getResearchQueueSnapshot(org.id);
    assert.equal(postDrainSnap.waiting, 0);
    assert.equal(postDrainSnap.processing, 0);
    assert.equal(postDrainSnap.completed, 13, 'All 13 eligible leads should complete autonomously');
    const refreshedManualLead = await db.getLead(org.id, manualLead.id);
    assert.equal(refreshedManualLead?.research_status, 'completed');
    assert(refreshedManualLead?.last_researched_at, 'last_researched_at timestamp must be set');
    const savedReport = await db.getLeadResearch(org.id, manualLead.id);
    assert(savedReport && savedReport.confidence_score === 88);

    const scheduledRows = testSqlite
      .prepare('SELECT COUNT(*) AS cnt FROM scheduled_emails WHERE organization_id = ?')
      .get(org.id) as { cnt: number };
    assert.equal(scheduledRows.cnt, 0, 'Research completion must NEVER trigger or schedule emails');
    console.log('[PASS] 3. Autonomous worker drains queue, saves research reports, and never schedules emails');

    // 4. Groq 413 TPM & 429 OTPM rate-limit classification, retry scheduling, recovery, and key safety
    const err413 = classifyAiError(
      new HttpStatusError(413, 'Request too large for model llama-3.3-70b-versatile on TPM (tokens per minute)', {
        retryAfterMs: 300,
        isRateLimit: true,
      })
    );
    assert.equal(err413.status, 'rate_limited');
    assert.equal(err413.isTransient, true);
    assert.equal(err413.isAuthError, false);

    const { lead: rateLead } = await db.createLead(org.id, {
      first_name: 'Rate',
      last_name: 'Limit',
      email: 'rate@ratelimitco.com',
      company_name: 'Rate Limit Co',
      website: 'https://ratelimitco.com',
    });
    await db.enqueueResearchJob(org.id, { leadId: rateLead.id, priority: 80 });
    failRateLimitMode = 'once_413_tpm';

    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    const retryingSnap = await db.getResearchQueueSnapshot(org.id);
    assert.equal(retryingSnap.retrying, 1, 'Transient 413 TPM error must reschedule job to retrying');
    const leadMidRetry = await db.getLead(org.id, rateLead.id);
    assert.equal(leadMidRetry?.research_status, 'pending', 'Managed queue retry must not permanently mark lead failed');
    const keyAfter413 = (await db.listGeminiKeys(org.id)).find((k) => k.id === groqKey.id);
    assert.equal(keyAfter413?.is_enabled, true, 'API key must NEVER be permanently disabled on transient 413/429');

    // Wait past the test-mode retry backoff (250ms + up to 150ms jitter) and trigger another worker cycle -> should recover & complete!
    await new Promise((r) => setTimeout(r, 550));
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    const leadAfterRecovery = await db.getLead(org.id, rateLead.id);
    assert.equal(leadAfterRecovery?.research_status, 'completed', 'Job should recover automatically after cooldown');

    // Verify rolling 60s TPM tracker pauses before bursting when budget exhausted
    recordOrganizationTokenUsage(org.id, 19_500, 1_000);
    const tightBudget = await checkResearchRateBudget(org.id, 2400);
    assert.equal(tightBudget.allowed, false, 'Rolling 60s TPM budget check should pace when limit approached');
    assert(tightBudget.waitMs > 0);
    console.log('[PASS] 4. Groq 413/429 rate-limit tracking, backoff recovery, TPM pacing, and key preservation verified');

    // Reset settings limit high so remaining unit tests aren't blocked by rolling TPM memory from previous assertion
    await db.upsertSettings(org.id, { research_tpm_limit: 100_000, research_otpm_limit: 50_000 });

    // 5. Restart recovery / stale lease recovery
    const { lead: staleLead } = await db.createLead(org.id, {
      first_name: 'Stale',
      last_name: 'Worker',
      email: 'stale@recoverco.com',
      company_name: 'Recover Co',
      website: 'https://recoverco.com',
    });
    const staleEnq = await db.enqueueResearchJob(org.id, { leadId: staleLead.id, priority: 50 });
    assert(staleEnq.job);
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    testSqlite
      .prepare(
        `UPDATE research_jobs SET status = 'processing', worker_id = 'dead-worker', lease_expires_at = ? WHERE id = ?`
      )
      .run(expiredIso, staleEnq.job.id);
    testSqlite
      .prepare(`UPDATE leads SET research_status = 'researching' WHERE id = ?`)
      .run(staleLead.id);

    const recoveredCount = await db.recoverStaleResearchJobs(false);
    assert.equal(recoveredCount, 1, 'Expired lease job must be recovered');
    const leadAfterRecover = await db.getLead(org.id, staleLead.id);
    assert.equal(leadAfterRecover?.research_status, 'pending');
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    assert.equal((await db.getLead(org.id, staleLead.id))?.research_status, 'completed');
    console.log('[PASS] 5. Stale lease & crashed-worker recovery restores and finishes interrupted jobs');

    // 6. Smart priority ordering + pause/resume + retry failed + clear failed
    const { lead: lowLead } = await db.createLead(org.id, {
      first_name: 'Low',
      last_name: 'Priority',
      email: 'low@prio.com',
      company_name: 'Low Co',
      website: 'https://lowprio.com',
    });
    const { lead: boostLead } = await db.createLead(org.id, {
      first_name: 'High',
      last_name: 'Priority',
      email: 'high@prio.com',
      company_name: 'High Co',
      website: 'https://highprio.com',
    });
    await db.enqueueResearchJob(org.id, { leadId: lowLead.id, priority: 10 });
    await db.enqueueResearchJob(org.id, { leadId: boostLead.id, priority: 20 });
    await db.prioritizeResearchLeads(org.id, [boostLead.id], 100);

    // Pause stops claiming & updates job statuses to paused
    const pausedCount = await db.pauseResearchQueue(org.id);
    assert.equal(pausedCount, 2);
    const dispatchedWhilePaused = await runResearchWorkerCycle({
      organizationId: org.id,
      skipBackfill: true,
      waitForCompletion: true,
    });
    assert.equal(dispatchedWhilePaused, 0, 'Worker must not dispatch while paused');

    const resumedCount = await db.resumeResearchQueue(org.id);
    assert.equal(resumedCount, 2);

    const firstClaim = await db.claimNextResearchJob('test-worker', 60_000, org.id);
    assert.equal(firstClaim?.lead_id, boostLead.id, 'Highest-priority boosted lead must be claimed first');
    await db.failResearchJob(firstClaim!.id, 'Simulated permanent error');

    const retriedCount = await db.retryFailedResearchJobs(org.id, [boostLead.id]);
    assert.equal(retriedCount, 1);

    // Drain remaining 2 jobs (lowLead + boostLead)
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    await runResearchWorkerCycle({ organizationId: org.id, skipBackfill: true, waitForCompletion: true });
    assert.equal((await db.getLead(org.id, boostLead.id))?.research_status, 'completed');
    assert.equal((await db.getLead(org.id, lowLead.id))?.research_status, 'completed');

    // Verify clear failed cleans failed records safely
    const { lead: clearTestLead } = await db.createLead(org.id, {
      first_name: 'Clear',
      last_name: 'Failed',
      email: 'clear@failed.com',
      company_name: 'Clear Co',
      website: 'https://clearfailed.com',
    });
    const failClearEnq = await db.enqueueResearchJob(org.id, { leadId: clearTestLead.id, priority: 10 });
    await db.failResearchJob(failClearEnq.job!.id, 'Cleanable failure');
    const cleared = await db.clearEligibleFailedResearchJobs(org.id);
    assert.equal(cleared, 1);
    await db.deleteLead(org.id, clearTestLead.id);
    console.log('[PASS] 6. Smart priority, Pause/Resume, Retry Failed, and Clear Failed queue controls work');

    // 7. Safe backfill never overwrites completed research & respects toggle
    const legacyLeads: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { lead: l } = await db.createLead(org.id, {
        first_name: `Legacy${i}`,
        last_name: 'Unresearched',
        email: `legacy${i}@oldcrm.com`,
        company_name: `Legacy Co ${i}`,
        website: `https://oldcrm-${i}.com`,
      });
      legacyLeads.push(l.id);
    }
    const backfillRes = await db.runResearchBackfill(org.id, 100);
    assert.equal(backfillRes.enqueued, 4, 'Backfill must only enqueue unresearched leads, never completed ones');

    await db.upsertSettings(org.id, { research_auto_backfill: false });
    const { lead: disabledLead } = await db.createLead(org.id, {
      first_name: 'Disabled',
      last_name: 'Backfill',
      email: 'disabled@backfill.com',
      company_name: 'Disabled Co',
      website: 'https://disabledbackfill.com',
    });
    const skippedBackfill = await db.runResearchBackfill(org.id, 100);
    assert.equal(skippedBackfill.enqueued, 0, 'Backfill must stop when research_auto_backfill is false');
    assert.ok(disabledLead.id);

    const dashboardStats = await buildResearchDashboardData(org.id);
    assert.equal(dashboardStats.waiting, 4);
    assert(dashboardStats.completed >= 16);
    assert.equal(dashboardStats.activeProvider, 'groq');
    assert.equal(dashboardStats.activeModel, 'llama-3.3-70b-versatile');
    console.log('[PASS] 7. Safe backfill protects completed research, respects toggle, and dashboard stats aggregate accurately');

    // 8. 5,000-lead SQLite pagination, search, tag/status filtering & bulk ops benchmark
    const insertStmt = testSqlite.prepare(`
      INSERT INTO leads (
        id, organization_id, first_name, last_name, email, company_name, website,
        industry, location, country, timezone, phone, custom_notes, tags,
        research_version, research_error, last_researched_at, research_status, outreach_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', 'US', 'America/New_York', '', '', ?, 1, '', NULL, 'pending', 'new', ?, ?)
    `);
    const nowIsoStr = new Date().toISOString();
    const insertBatch = testSqlite.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        insertStmt.run(
          `scale-lead-${i}`,
          org.id,
          `Scale${i}`,
          'User',
          `scale-${i}@enterprise-${i % 25}.com`,
          i % 50 === 0 ? `Target Dental Clinic ${i}` : `Enterprise Corp ${i}`,
          `https://enterprise-${i}.com`,
          i % 2 === 0 ? 'Dental' : 'HVAC',
          JSON.stringify(i % 10 === 0 ? ['enterprise-batch'] : ['standard']),
          nowIsoStr,
          nowIsoStr
        );
      }
    });
    insertBatch();

    const t0 = Date.now();
    const page1 = await db.queryLeadsPaginated(org.id, {
      page: 1,
      pageSize: 50,
      sortBy: 'created_at',
      sortDir: 'desc',
    });
    const pageMs = Date.now() - t0;
    assert.equal(page1.leads.length, 50);
    assert(page1.total >= 5022);
    assert(page1.totalPages >= 101);
    assert(pageMs < 300, `5,000-lead pagination took too long: ${pageMs}ms`);

    const searchRes = await db.queryLeadsPaginated(org.id, {
      page: 1,
      pageSize: 25,
      search: 'Target Dental Clinic',
      tag: 'enterprise-batch',
    });
    assert.equal(searchRes.total, 100, 'Combined search + tag query across 5k leads should return exact 100 matches');

    const matchingIds = await db.listMatchingLeadIds(org.id, {
      search: 'Target Dental Clinic',
      tag: 'enterprise-batch',
    });
    assert.equal(matchingIds.length, 100);

    const taggedCount = await db.bulkAddTagToLeads(org.id, matchingIds.slice(0, 20), 'q4-priority');
    assert.equal(taggedCount, 20);
    const statusUpdated = await db.bulkUpdateLeadsStatus(org.id, matchingIds.slice(0, 20), 'interested');
    assert.equal(statusUpdated, 20);
    const deletedCount = await db.bulkDeleteLeads(org.id, matchingIds.slice(80, 100));
    assert.equal(deletedCount, 20);

    console.log(`[PASS] 8. 5,000-lead SQL pagination (${pageMs}ms), multi-page ID selection & bulk actions verified`);
    console.log(
      `\nALL 8 AUTONOMOUS RESEARCH ENGINE & 5K-LEAD UX TESTS PASSED (crawlCalls=${crawlCount}, aiCalls=${researchAiCalls}).`
    );
  } finally {
    setTestAiProvider(null);
    if (testSqlite) {
      try {
        testSqlite.close();
      } catch {
        // Ignore close error
      }
    }
    await new Promise<void>((resolve) => crawlServer.close(() => resolve()));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      } catch {
        // Ignore cleanup missing file
      }
    }
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
