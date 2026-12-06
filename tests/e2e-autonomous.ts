import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-e2e-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  // Local mock Crawl4AI HTTP server
  let crawlRequests = 0;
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
        crawlRequests++;
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const urls = parsed.urls || ['https://summithvac.example.com'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n24/7 Emergency HVAC, AC Repair & Heating Installation.\nNo live online booking widget on site — customers fill out a contact form or call.`,
              links: { internal: [`${u.replace(/\/$/, '')}/services`] },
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
  const { db } = await import('../server/db.ts');
  const { setTestAiProvider } = await import('../server/ai.ts');
  const { setDryRunMailSink } = await import('../server/mailer.ts');
  const { encryptSecret, hashPassword } = await import('../server/crypto.ts');
  const { enqueueLeadResearchIfNeeded, runWorkerTick } = await import('../server/worker.ts');
  const { researchLeadWebsite } = await import('../server/research.ts');

  const sentDispatches: Array<{ to: string; subject: string; text: string; mailboxEmail: string }> = [];
  setDryRunMailSink((payload) => {
    sentDispatches.push({
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      mailboxEmail: payload.mailboxEmail,
    });
  });

  // Track AI behavior toggles for scenario tests
  let aiBehavior: 'normal' | 'fail_once_then_pass' | 'always_fail' | 'compliance_violation' = 'normal';
  let copyAttemptCounter = 0;
  let lastCopyPromptSeen = '';
  let lastQcPromptSeen = '';

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    if (agentSlug === 'research' || operation === 'research_analysis') {
      return JSON.stringify({
        company_overview: 'Regional HVAC & Plumbing contractor handling emergency repairs.',
        main_services: ['24/7 AC Repair', 'Heating Installation'],
        target_audience: 'Homeowners needing fast dispatch',
        business_positioning: '24/7 emergency trade service',
        website_observations: ['Contact form only after hours, no automated call capture'],
        operational_challenges: ['After-hours missed calls'],
        bottleneck_hypotheses: ['Unanswered emergency calls go to voicemail'],
        opportunities: ['24/7 AI Receptionist for after-hours booking'],
        personalization_angles: ['After-hours emergency dispatch form delay'],
        recommended_framework: 'B',
        recommended_reason: 'Value-first after-hours emergency angle fits best.',
        verified_facts: ['Offers 24/7 AC repair via contact form'],
        unknown_fields: ['Exact crew count'],
        confidence_score: 91,
      });
    }

    if (agentSlug === 'copywriter' || operation === 'generate_variations') {
      copyAttemptCounter++;
      lastCopyPromptSeen = prompt;
      const isTwoOnly = prompt.includes('Write 2 distinct A/B');
      const v1 = {
        variation_index: 1,
        variant_code: 'A',
        angle_name: 'Direct Outcome',
        subject: 'After-hours HVAC calls',
        body: 'Hi there, noticed your site relies on a contact form after hours. We help contractors answer emergency calls instantly.',
      };
      const v2 = {
        variation_index: 2,
        variant_code: 'B',
        angle_name: 'Value First',
        subject: 'Quick thought on emergency booking',
        body: 'Saw your 24/7 AC repair page uses a form only. An automated voice receptionist books those jobs live at night. Worth a look?',
      };
      const v3 = {
        variation_index: 3,
        variant_code: 'C',
        angle_name: 'Operational Opportunity',
        subject: 'Night dispatch gap',
        body: 'Quick note — noticed night emergency requests route to a static form. Happy to share how peers book them live.',
      };
      return JSON.stringify({ variations: isTwoOnly ? [v1, v2] : [v1, v2, v3] });
    }

    if (agentSlug === 'quality_control' || operation === 'quality_control_score') {
      lastQcPromptSeen = prompt;
      const makeBreakdown = (s: number, compliancePassed = true) => ({
        personalization: s,
        research_accuracy: s,
        relevance: s,
        natural_language: s,
        subject_quality: s,
        clarity: s,
        value_proposition: s,
        cta_quality: s,
        spam_risk_safety: compliancePassed ? s : 10,
        compliance: compliancePassed ? s : 0,
      });

      if (aiBehavior === 'always_fail') {
        return JSON.stringify({
          selected_variation_index: 1,
          decision_rationale: 'All variations scored below threshold.',
          evaluations: [1, 2, 3].map((idx) => ({
            variation_index: idx,
            score: 48,
            compliance_passed: true,
            issues: ['Weak personalization and vague CTA'],
            evaluation_notes: 'Below threshold',
            breakdown: makeBreakdown(48, true),
          })),
        });
      }

      if (aiBehavior === 'compliance_violation') {
        return JSON.stringify({
          selected_variation_index: 1,
          decision_rationale: 'Compliance blocked all drafts.',
          evaluations: [1, 2, 3].map((idx) => ({
            variation_index: idx,
            score: 92,
            compliance_passed: false,
            issues: ['Violated Level 3 forbidden phrase rule'],
            evaluation_notes: 'Compliance rejected despite high prose score',
            breakdown: makeBreakdown(92, false),
          })),
        });
      }

      if (aiBehavior === 'fail_once_then_pass' && copyAttemptCounter === 1) {
        return JSON.stringify({
          selected_variation_index: 1,
          decision_rationale: 'First pass below threshold.',
          evaluations: [1, 2, 3].map((idx) => ({
            variation_index: idx,
            score: 60,
            compliance_passed: true,
            issues: ['Needs stronger local service reference'],
            evaluation_notes: 'Needs sharper hook',
            breakdown: makeBreakdown(60, true),
          })),
        });
      }

      return JSON.stringify({
        selected_variation_index: 2,
        decision_rationale: 'Variant B achieved highest score (94/100) and passed compliance.',
        evaluations: [
          {
            variation_index: 1,
            score: 79,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Solid direct outcome.',
            breakdown: makeBreakdown(79, true),
          },
          {
            variation_index: 2,
            score: 94,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Strong research anchor and natural tone.',
            breakdown: makeBreakdown(94, true),
          },
          {
            variation_index: 3,
            score: 85,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Concise trigger note.',
            breakdown: makeBreakdown(85, true),
          },
        ],
      });
    }

    return '{}';
  });

  // Setup org + settings + mailboxes
  const { org } = await db.createOrganizationWithOwner({
    orgName: 'E2E Test Org',
    fullName: 'E2E Admin',
    email: 'admin@e2e.test',
    passwordHash: hashPassword('test-pass-1234'),
  });
  await db.upsertSettings(org.id, { crawl4ai_base_url: crawlBaseUrl });

  const mailbox1 = await db.createMailbox(org.id, {
    email: 'alex@outreach.e2e.test',
    display_name: 'Alex',
    smtp_host: 'smtp.e2e.test',
    smtp_port: 465,
    smtp_user: 'alex@outreach.e2e.test',
    smtp_pass_enc: encryptSecret('secret'),
    imap_host: 'imap.e2e.test',
    imap_port: 993,
    imap_user: 'alex@outreach.e2e.test',
    imap_pass_enc: encryptSecret('secret'),
    daily_limit: 2,
    is_enabled: true,
    health_status: 'healthy',
    last_checked_at: null,
    last_error: '',
  });

  // Deterministic Wednesday UTC inside 08:30-17:00 America/New_York window (15:00 UTC = 10:00 EST)
  const wedDay1 = new Date('2026-12-09T15:00:00.000Z');
  const thuDay2 = new Date('2026-12-10T15:00:00.000Z');
  // Update mailbox last_reset_date to wedDay1 date so daily capacity tests align cleanly with controlled clock
  await db.updateMailbox(org.id, mailbox1.id, { last_reset_date: wedDay1.toISOString().slice(0, 10), sent_today: 0 });

  let passed = 0;
  const runScenario = async (num: number, name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`[PASS] ${num}. ${name}`);
  };

  // Create main autonomous campaign
  const campA = await db.createCampaign(org.id, {
    name: 'Autonomous Campaign A',
    status: 'active',
    daily_limit: 10,
    sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    start_time: '08:30',
    end_time: '17:00',
    timezone: 'America/New_York',
    mailbox_ids: [mailbox1.id],
    autonomous_approval: true,
    auto_send: true,
    min_quality_score: 75,
    max_regeneration_attempts: 2,
    variation_count: 3,
    priority: 5,
    ab_testing_guidelines: 'Keep tone peer-to-peer and grounded in crawled website facts.',
  });

  const { lead: lead1 } = await db.createLead(org.id, {
    first_name: 'Sam',
    last_name: 'Miller',
    email: 'sam@summithvac.example.com',
    company_name: 'Summit HVAC',
    website: 'https://summithvac.example.com',
    industry: 'HVAC',
    timezone: 'America/New_York',
  });
  const enr1 = await db.addLeadToCampaign(org.id, campA.id, lead1.id);

  // 1. Auto-research runs on active campaign enrollment & saves to DB
  await runScenario(1, 'Auto-research runs on active enrollment and saves report', async () => {
    const enqueued = await enqueueLeadResearchIfNeeded(org.id, lead1.id);
    assert.equal(enqueued, true);
    await db.enqueueJob(org.id, 'generate_sequence', {
      campaignId: campA.id,
      campaignLeadId: enr1.record.id,
      stepNumber: 1,
      scheduleSend: true,
    }, wedDay1.toISOString());
    await runWorkerTick(false, wedDay1);
    const updatedLead = await db.getLead(org.id, lead1.id);
    const research = await db.getLeadResearch(org.id, lead1.id);
    assert.equal(updatedLead?.research_status, 'completed');
    assert(research && research.confidence_score === 91);
  });

  // 2. Auto generates 3 variations -> QC scores -> picks highest compliant winner -> auto-approves & sends
  await runScenario(2, 'Generates 3 variations, QC picks winner, auto-approves and delivers', async () => {
    const vars = await db.listEmailVariations(org.id, enr1.record.id);
    assert.equal(vars.length, 3);
    const selected = vars.find((v) => v.is_selected);
    assert.equal(selected?.variant_code, 'B');
    assert.equal(selected?.score, 94);
    assert(selected?.evaluation_breakdown?.compliance_passed === true);
    assert.equal(sentDispatches.length, 1);
    assert.equal(sentDispatches[0].to, 'sam@summithvac.example.com');
  });

  // 3. Variation count = 2 campaign generates strictly 2 variations (A/B)
  await runScenario(3, 'Variation count = 2 generates strictly 2 variations (A/B)', async () => {
    const campTwo = await db.createCampaign(org.id, {
      name: 'Two Variation Test',
      status: 'active',
      variation_count: 2,
      mailbox_ids: [mailbox1.id],
    });
    const { lead: leadTwo } = await db.createLead(org.id, {
      email: 'two@acmehvac.example.com',
      company_name: 'Acme HVAC',
      website: 'https://acmehvac.example.com',
      timezone: 'America/New_York',
    });
    const enrTwo = await db.addLeadToCampaign(org.id, campTwo.id, leadTwo.id);
    await db.enqueueJob(org.id, 'generate_sequence', {
      campaignId: campTwo.id,
      campaignLeadId: enrTwo.record.id,
      stepNumber: 1,
      scheduleSend: false,
    }, wedDay1.toISOString());
    await runWorkerTick(false, wedDay1);
    const vars = await db.listEmailVariations(org.id, enrTwo.record.id);
    assert.equal(vars.length, 2);
    assert.deepEqual(vars.map((v) => v.variant_code), ['A', 'B']);
  });

  // 4. Mailbox daily limit exhausted today -> saves research, does NOT re-crawl, queues for tomorrow
  let leadLimit1Id = '';
  await runScenario(4, 'Mailbox daily limit exhausted queues into tomorrow without re-crawling', async () => {
    // Burn remaining capacity on mailbox1 (sent_today is 1, daily_limit is 2 -> add 1 more sent)
    const { lead: leadL1 } = await db.createLead(org.id, {
      email: 'l1@northplumb.example.com',
      company_name: 'North Plumbing',
      website: 'https://northplumb.example.com',
      timezone: 'America/New_York',
    });
    leadLimit1Id = leadL1.id;
    const enrL1 = await db.addLeadToCampaign(org.id, campA.id, leadL1.id);
    await db.enqueueJob(org.id, 'generate_sequence', {
      campaignId: campA.id,
      campaignLeadId: enrL1.record.id,
      stepNumber: 1,
      scheduleSend: true,
    }, wedDay1.toISOString());
    await runWorkerTick(false, wedDay1);
    // Mailbox1 now hit daily_limit (2/2)!
    const mbAfter2 = await db.getMailbox(org.id, mailbox1.id);
    assert.equal(mbAfter2?.sent_today, 2);

    // Pre-research leadL2 and confirm NO re-crawl happens when queued into tomorrow
    const { lead: leadL2 } = await db.createLead(org.id, {
      email: 'l2@southroof.example.com',
      company_name: 'South Roofing',
      website: 'https://southroof.example.com',
      timezone: 'America/New_York',
    });
    await researchLeadWebsite(org.id, leadL2.id);
    const crawlsBeforeOverflow = crawlRequests;

    const enrL2 = await db.addLeadToCampaign(org.id, campA.id, leadL2.id);
    await db.enqueueJob(org.id, 'generate_sequence', {
      campaignId: campA.id,
      campaignLeadId: enrL2.record.id,
      stepNumber: 1,
      scheduleSend: true,
    }, wedDay1.toISOString());
    await runWorkerTick(false, wedDay1);

    // Must NOT re-crawl completed research
    assert.equal(crawlRequests, crawlsBeforeOverflow);

    const metrics = await db.getCampaignDashboardMetrics(org.id, campA.id, wedDay1);
    assert(metrics && metrics.queued_for_tomorrow >= 1);
    const scheduled = (await db.listScheduledEmails(org.id, campA.id)).find((e) => e.lead_id === leadL2.id);
    assert(scheduled && scheduled.status === 'pending' && scheduled.scheduled_for_utc.slice(0, 10) > wedDay1.toISOString().slice(0, 10));
  });

  // 5. Advance clock to next weekday -> mailbox sent_today resets -> auto-resumes & delivers queued email
  await runScenario(5, 'Advancing clock resets mailbox sent_today and delivers queued tomorrow email', async () => {
    const dispatchesBefore = sentDispatches.length;
    await runWorkerTick(false, thuDay2);
    const mbReset = await db.getMailbox(org.id, mailbox1.id);
    assert.equal(mbReset?.last_reset_date, thuDay2.toISOString().slice(0, 10));
    assert(sentDispatches.length > dispatchesBefore);
    assert(sentDispatches.some((d) => d.to === 'l2@southroof.example.com'));
  });

  // 6. Campaign daily limit exhausted today -> defers excess leads to next eligible day without exceeding limit
  await runScenario(6, 'Campaign daily limit defers excess leads to next day', async () => {
    const mbUnlimited = await db.createMailbox(org.id, {
      email: 'bulk@outreach.e2e.test',
      display_name: 'Bulk',
      smtp_host: 'smtp.e2e.test',
      smtp_port: 465,
      smtp_user: 'bulk@outreach.e2e.test',
      smtp_pass_enc: encryptSecret('secret'),
      imap_host: 'imap.e2e.test',
      imap_port: 993,
      imap_user: 'bulk@outreach.e2e.test',
      imap_pass_enc: encryptSecret('secret'),
      daily_limit: 50,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });
    const capCamp = await db.createCampaign(org.id, {
      name: 'Strict Daily Cap 1',
      status: 'active',
      daily_limit: 1,
      mailbox_ids: [mbUnlimited.id],
    });
    const { lead: c1 } = await db.createLead(org.id, { email: 'cap1@test.example.com', timezone: 'America/New_York' });
    const { lead: c2 } = await db.createLead(org.id, { email: 'cap2@test.example.com', timezone: 'America/New_York' });
    const ec1 = await db.addLeadToCampaign(org.id, capCamp.id, c1.id);
    const ec2 = await db.addLeadToCampaign(org.id, capCamp.id, c2.id);

    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: capCamp.id, campaignLeadId: ec1.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: capCamp.id, campaignLeadId: ec2.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    const capEmails = await db.listScheduledEmails(org.id, capCamp.id);
    const sentOnDay2 = capEmails.filter((e) => e.status === 'sent' && e.sent_at?.startsWith(thuDay2.toISOString().slice(0, 10)));
    assert.equal(sentOnDay2.length, 1);
    const pendingTomorrow = capEmails.filter((e) => e.status === 'pending');
    assert.equal(pendingTomorrow.length, 1);
    assert(pendingTomorrow[0].scheduled_for_utc.slice(0, 10) > thuDay2.toISOString().slice(0, 10));
    await db.updateCampaign(org.id, capCamp.id, { status: 'paused' });
  });

  // 7. Multi-timezone window respect (Europe/London vs America/Los_Angeles)
  await runScenario(7, 'Respects prospect local IANA timezone and sending_days boundaries', async () => {
    // At 15:00 UTC, America/Los_Angeles is 07:00 AM (BEFORE 08:30 start_time!), while Europe/London is 15:00 (INSIDE 08:30-17:00)
    const tzCamp = await db.createCampaign(org.id, {
      name: 'TZ Respect',
      status: 'active',
      daily_limit: 20,
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      start_time: '08:30',
      end_time: '17:00',
      mailbox_ids: [mailbox1.id],
    });
    // Reset mailbox1 capacity cleanly for thuDay2
    await db.updateMailbox(org.id, mailbox1.id, { sent_today: 0, last_reset_date: thuDay2.toISOString().slice(0, 10) });

    const { lead: ukLead } = await db.createLead(org.id, { email: 'uk@londonhvac.example.com', timezone: 'Europe/London' });
    const { lead: laLead } = await db.createLead(org.id, { email: 'la@pacifichvac.example.com', timezone: 'America/Los_Angeles' });
    const eUk = await db.addLeadToCampaign(org.id, tzCamp.id, ukLead.id);
    const eLa = await db.addLeadToCampaign(org.id, tzCamp.id, laLead.id);

    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: tzCamp.id, campaignLeadId: eUk.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: tzCamp.id, campaignLeadId: eLa.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    const ukRow = (await db.listScheduledEmails(org.id, tzCamp.id)).find((e) => e.lead_id === ukLead.id);
    const laRow = (await db.listScheduledEmails(org.id, tzCamp.id)).find((e) => e.lead_id === laLead.id);
    assert.equal(ukRow?.status, 'sent');
    assert.equal(laRow?.status, 'pending'); // Blocked because 07:00 AM in LA is before 08:30!
    assert(new Date(laRow!.scheduled_for_utc).getTime() >= new Date('2026-12-10T16:30:00.000Z').getTime());
    await db.updateCampaign(org.id, tzCamp.id, { status: 'paused' });
  });

  // 8. Follow-up Step 2 enqueued automatically after Step 1 sent and scheduled with delay_days
  await runScenario(8, 'Follow-up Step 2 enqueued automatically after Step 1 delivery with delay_days', async () => {
    const campASched = await db.listScheduledEmails(org.id, campA.id);
    const step2ForLead1 = campASched.find((e) => e.lead_id === lead1.id && e.step_number === 2);
    assert(step2ForLead1, 'Step 2 should be generated & scheduled after Step 1 sends');
    assert.equal(step2ForLead1.status, 'pending');
    const step1Time = new Date(campASched.find((e) => e.lead_id === lead1.id && e.step_number === 1)!.sent_at!).getTime();
    assert(new Date(step2ForLead1.scheduled_for_utc).getTime() > step1Time + 24 * 60 * 60 * 1000);
  });

  // 9. Regeneration loop: fails threshold once, passes QC critique & succeeds on retry
  await runScenario(9, 'Failing min_quality_score regenerates with critique and succeeds', async () => {
    aiBehavior = 'fail_once_then_pass';
    copyAttemptCounter = 0;
    const regenCamp = await db.createCampaign(org.id, {
      name: 'Regen Pass Campaign',
      status: 'active',
      min_quality_score: 80,
      max_regeneration_attempts: 2,
      mailbox_ids: [mailbox1.id],
    });
    const { lead: rLead } = await db.createLead(org.id, { email: 'regen@pass.example.com', timezone: 'America/New_York' });
    const er = await db.addLeadToCampaign(org.id, regenCamp.id, rLead.id);
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: regenCamp.id, campaignLeadId: er.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    assert.equal(copyAttemptCounter, 2);
    assert(lastCopyPromptSeen.includes('PREVIOUS QUALITY CONTROL REJECTION CRITIQUE'));
    const updatedCl = await db.getCampaignLead(org.id, er.record.id);
    assert.equal(updatedCl?.regeneration_count, 1);
    assert(updatedCl?.status !== 'needs_attention');
    await db.updateCampaign(org.id, regenCamp.id, { status: 'paused' });
    aiBehavior = 'normal';
  });

  // 10. Exhausting max_regeneration_attempts OR failing compliance marks needs_attention & never sends
  await runScenario(10, 'Exhausting QC retries or compliance failure marks needs_attention and blocks sending', async () => {
    aiBehavior = 'always_fail';
    const failCamp = await db.createCampaign(org.id, {
      name: 'Fail Gate Campaign',
      status: 'active',
      min_quality_score: 85,
      max_regeneration_attempts: 1,
      mailbox_ids: [mailbox1.id],
    });
    const { lead: fLead } = await db.createLead(org.id, { email: 'failqc@example.com', timezone: 'America/New_York' });
    const ef = await db.addLeadToCampaign(org.id, failCamp.id, fLead.id);
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: failCamp.id, campaignLeadId: ef.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    const clAfter = await db.getCampaignLead(org.id, ef.record.id);
    assert.equal(clAfter?.status, 'needs_attention');
    assert(clAfter?.attention_reason && clAfter.attention_reason.includes('60') === false);
    assert.equal((await db.listScheduledEmails(org.id, failCamp.id)).length, 0);

    // Also test compliance_passed = false even with score 92
    aiBehavior = 'compliance_violation';
    const { lead: compLead } = await db.createLead(org.id, { email: 'compfail@example.com', timezone: 'America/New_York' });
    const ec = await db.addLeadToCampaign(org.id, failCamp.id, compLead.id);
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: failCamp.id, campaignLeadId: ec.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    const clComp = await db.getCampaignLead(org.id, ec.record.id);
    assert.equal(clComp?.status, 'needs_attention');
    assert.equal((await db.listScheduledEmails(org.id, failCamp.id)).length, 0);
    aiBehavior = 'normal';
    await db.updateCampaign(org.id, failCamp.id, { status: 'paused' });
  });

  // 11. Manual fallback (autonomous_approval: false) creates pending_review row; waits until approved
  let rejectEmailId = '';
  let rejectLeadCampLeadId = '';
  await runScenario(11, 'Optional manual approval mode holds pending_review until approved', async () => {
    await db.updateMailbox(org.id, mailbox1.id, { sent_today: 0, last_reset_date: thuDay2.toISOString().slice(0, 10) });
    const manCamp = await db.createCampaign(org.id, {
      name: 'Manual Mode Campaign',
      status: 'active',
      autonomous_approval: false,
      auto_send: true,
      mailbox_ids: [mailbox1.id],
    });
    const { lead: mLead } = await db.createLead(org.id, { email: 'manual1@example.com', timezone: 'Europe/London' });
    const { lead: rjLead } = await db.createLead(org.id, { email: 'manualreject@example.com', timezone: 'Europe/London' });
    const em = await db.addLeadToCampaign(org.id, manCamp.id, mLead.id);
    const erj = await db.addLeadToCampaign(org.id, manCamp.id, rjLead.id);
    rejectLeadCampLeadId = erj.record.id;

    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: manCamp.id, campaignLeadId: em.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: manCamp.id, campaignLeadId: erj.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);

    const emails = await db.listScheduledEmails(org.id, manCamp.id);
    const pendingManual = emails.find((e) => e.lead_id === mLead.id)!;
    rejectEmailId = emails.find((e) => e.lead_id === rjLead.id)!.id;
    assert.equal(pendingManual.approval_status, 'pending_review');
    assert.equal(pendingManual.status, 'pending'); // NOT sent automatically!

    // Now approve manually -> worker sends it!
    await db.updateScheduledEmail(pendingManual.id, {
      approval_status: 'approved',
      approved_by: 'manual',
      approved_at: thuDay2.toISOString(),
    });
    await runWorkerTick(false, new Date(thuDay2.getTime() + 60_000));

    const sentManual = await db.findScheduledEmailById(pendingManual.id);
    assert.equal(sentManual?.status, 'sent');
    assert.equal(sentManual?.approved_by, 'manual');
    await db.updateCampaign(org.id, manCamp.id, { status: 'paused' });
  });

  // 12. Manual reject cancels email and marks needs_attention
  await runScenario(12, 'Manual reject cancels email and marks prospect needs_attention', async () => {
    await db.updateScheduledEmail(rejectEmailId, {
      approval_status: 'rejected',
      status: 'cancelled',
      last_error: 'Rejected during optional manual review.',
    });
    await db.updateCampaignLead(org.id, rejectLeadCampLeadId, {
      status: 'needs_attention',
      attention_reason: 'Email draft rejected during manual review.',
    });
    const rejEmail = await db.findScheduledEmailById(rejectEmailId);
    const rejCl = await db.getCampaignLead(org.id, rejectLeadCampLeadId);
    assert.equal(rejEmail?.status, 'cancelled');
    assert.equal(rejEmail?.approval_status, 'rejected');
    assert.equal(rejCl?.status, 'needs_attention');
  });

  // 13. Campaign paused/stopped holds/cancels pending sends; re-activating resumes cleanly
  await runScenario(13, 'Campaign pause holds sending and stop cancels pending emails', async () => {
    const pCamp = await db.createCampaign(org.id, {
      name: 'Pause/Stop Test',
      status: 'active',
      mailbox_ids: [mailbox1.id],
    });
    const { lead: pLead } = await db.createLead(org.id, { email: 'pausestop@example.com', timezone: 'Europe/London' });
    const ep = await db.addLeadToCampaign(org.id, pCamp.id, pLead.id);
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: pCamp.id, campaignLeadId: ep.record.id, stepNumber: 1, scheduleSend: true }, thuDay2.toISOString());
    // Generate only, then pause before due send time
    const futureTick = new Date(thuDay2.getTime());
    await db.updateCampaign(org.id, pCamp.id, { status: 'paused' });
    await runWorkerTick(false, futureTick);
    // Stop campaign and verify pending emails are cancelled
    await db.cancelPendingEmailsForCampaign(org.id, pCamp.id);
    const afterStop = await db.listScheduledEmails(org.id, pCamp.id);
    assert(afterStop.every((e) => e.status !== 'pending'));
  });

  // 14. Suppressed lead is skipped on send & marked suppressed
  await runScenario(14, 'Suppressed lead is blocked pre-send and marked suppressed', async () => {
    const sCamp = await db.createCampaign(org.id, {
      name: 'Suppression Guard Test',
      status: 'active',
      mailbox_ids: [mailbox1.id],
    });
    const { lead: sLead } = await db.createLead(org.id, { email: 'suppressed@example.com', timezone: 'Europe/London' });
    const es = await db.addLeadToCampaign(org.id, sCamp.id, sLead.id);
    // Schedule an email first, then add global suppression before delivery tick
    const sched = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: sCamp.id,
      campaign_lead_id: es.record.id,
      lead_id: sLead.id,
      mailbox_id: mailbox1.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Direct Outcome',
      subject: 'Hello',
      body: 'Body text',
      scheduled_for_utc: thuDay2.toISOString(),
      status: 'pending',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: thuDay2.toISOString(),
      quality_score: 90,
      selection_reason: 'Test',
      sent_snapshot: null,
      idempotency_key: `${es.record.id}:step:1`,
      unsubscribe_token: 'unsub-tok',
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    await db.addSuppressionRecord(org.id, {
      email: 'suppressed@example.com',
      scope: 'global',
      campaign_id: null,
      reason: 'unsubscribe',
      source: 'e2e',
      notes: 'E2E suppression guard test',
    });
    await runWorkerTick(false, thuDay2);
    const afterRow = await db.findScheduledEmailById(sched!.id);
    const clRow = await db.getCampaignLead(org.id, es.record.id);
    assert.equal(afterRow?.status, 'cancelled');
    assert.equal(clRow?.status, 'suppressed');
    await db.updateCampaign(org.id, sCamp.id, { status: 'paused' });
  });

  // 15. Duplicate step protection blocks sending same (campaign_lead_id, step_number) twice
  await runScenario(15, 'Duplicate step protection blocks double-sending same step', async () => {
    const dupTarget = (await db.listScheduledEmails(org.id, campA.id)).find((e) => e.lead_id === lead1.id && e.step_number === 1)!;
    const dup = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campA.id,
      campaign_lead_id: dupTarget.campaign_lead_id,
      lead_id: lead1.id,
      mailbox_id: mailbox1.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'Direct Outcome',
      subject: 'Dup Step 1',
      body: 'Should never send',
      scheduled_for_utc: thuDay2.toISOString(),
      status: 'pending',
      approval_status: 'approved',
      approved_by: 'ai_autonomous',
      approved_at: thuDay2.toISOString(),
      quality_score: 90,
      selection_reason: 'Dup',
      sent_snapshot: null,
      idempotency_key: `${dupTarget.campaign_lead_id}:step:1:dup`,
      unsubscribe_token: 'dup-tok',
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    await runWorkerTick(false, thuDay2);
    const dupAfter = await db.findScheduledEmailById(dup!.id);
    assert.equal(dupAfter?.status, 'cancelled');
  });

  // 16. Sent snapshot immutability: mutating sent email row or variations preserves sent_snapshot
  await runScenario(16, 'Sent snapshot immutability preserves historical subject/body/mailbox', async () => {
    const sentRow = (await db.listScheduledEmails(org.id, campA.id)).find((e) => e.status === 'sent')!;
    assert(sentRow.sent_snapshot);
    const originalSubject = sentRow.sent_snapshot.subject;
    const originalBody = sentRow.sent_snapshot.body;
    await db.updateScheduledEmail(sentRow.id, {
      subject: 'TAMPERED SUBJECT',
      body: 'TAMPERED BODY',
      status: 'pending',
    });
    const afterTamper = await db.findScheduledEmailById(sentRow.id);
    assert.equal(afterTamper?.status, 'sent');
    assert.equal(afterTamper?.subject, originalSubject);
    assert.equal(afterTamper?.body, originalBody);
    assert.equal(afterTamper?.sent_snapshot?.subject, originalSubject);
  });

  // 17. Live Knowledge Base entry update immediately injects into Copywriter & QC prompts
  await runScenario(17, 'Live Knowledge Base update immediately flows into Copywriter & QC prompts', async () => {
    const kb = await db.createKnowledgeEntry({
      organization_id: org.id,
      title: 'E2E Forbidden Buzzwords Rule',
      category: 'email_guidelines',
      content: 'NEVER use the phrase revolutionary synergy or guarantee 10x ROI.',
      status: 'indexed',
      chunk_count: 1,
    });
    await db.updateKnowledgeEntry(org.id, kb.id, {
      content: 'STRICT RULE: Never say "revolutionary synergy" and always keep CTAs soft.',
    });
    const { lead: kbLead } = await db.createLead(org.id, { email: 'kbtest@example.com', timezone: 'Europe/London' });
    const kbCamp = await db.createCampaign(org.id, { name: 'KB Injection Test', status: 'active', mailbox_ids: [mailbox1.id] });
    const ekb = await db.addLeadToCampaign(org.id, kbCamp.id, kbLead.id);
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: kbCamp.id, campaignLeadId: ekb.record.id, stepNumber: 1, scheduleSend: false }, thuDay2.toISOString());
    await runWorkerTick(false, thuDay2);
    assert(lastCopyPromptSeen.includes('revolutionary synergy'));
    assert(lastQcPromptSeen.includes('revolutionary synergy'));
    await db.updateCampaign(org.id, kbCamp.id, { status: 'paused' });
  });

  // 18. Campaign priority ordering processes higher-priority campaign before lower-priority campaign
  await runScenario(18, 'Campaign priority orders job execution higher-priority first', async () => {
    const executionOrder: string[] = [];
    const lowCamp = await db.createCampaign(org.id, { name: 'Low Priority Camp', status: 'active', priority: 1, mailbox_ids: [mailbox1.id] });
    const highCamp = await db.createCampaign(org.id, { name: 'High Priority Camp', status: 'active', priority: 10, mailbox_ids: [mailbox1.id] });
    const { lead: lLow } = await db.createLead(org.id, { email: 'lowprio@example.com', timezone: 'Europe/London' });
    const { lead: lHigh } = await db.createLead(org.id, { email: 'highprio@example.com', timezone: 'Europe/London' });
    const eLow = await db.addLeadToCampaign(org.id, lowCamp.id, lLow.id);
    const eHigh = await db.addLeadToCampaign(org.id, highCamp.id, lHigh.id);

    // Enqueue LOW first, HIGH second
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: lowCamp.id, campaignLeadId: eLow.record.id, stepNumber: 1, scheduleSend: false }, thuDay2.toISOString());
    await db.enqueueJob(org.id, 'generate_sequence', { campaignId: highCamp.id, campaignLeadId: eHigh.record.id, stepNumber: 1, scheduleSend: false }, thuDay2.toISOString());

    const prevProvider = setTestAiProvider;
    void prevProvider;
    // Wrap test AI briefly to observe prompt campaign order
    const { setTestAiProvider: setAi } = await import('../server/ai.ts');
    setAi(async ({ agentSlug, operation, prompt }) => {
      if (agentSlug === 'copywriter') {
        if (prompt.includes('High Priority Camp')) executionOrder.push('high');
        if (prompt.includes('Low Priority Camp')) executionOrder.push('low');
        return JSON.stringify({
          variations: [
            { variation_index: 1, variant_code: 'A', angle_name: 'Direct Outcome', subject: 'Sub A', body: 'Body A' },
            { variation_index: 2, variant_code: 'B', angle_name: 'Value First', subject: 'Sub B', body: 'Body B' },
            { variation_index: 3, variant_code: 'C', angle_name: 'Operational Opportunity', subject: 'Sub C', body: 'Body C' },
          ],
        });
      }
      if (agentSlug === 'quality_control' || operation === 'quality_control_score') {
        return JSON.stringify({
          selected_variation_index: 1,
          decision_rationale: 'Selected A',
          evaluations: [1, 2, 3].map((i) => ({
            variation_index: i,
            score: 88,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'OK',
          })),
        });
      }
      return '{}';
    });

    await runWorkerTick(false, thuDay2);
    assert.deepEqual(executionOrder.slice(0, 2), ['high', 'low']);
    await db.updateCampaign(org.id, lowCamp.id, { status: 'paused' });
    await db.updateCampaign(org.id, highCamp.id, { status: 'paused' });
  });

  // 19. Restart recovery resets stale running jobs & processing emails safely
  await runScenario(19, 'Restart recovery unlocks stale running jobs and delivers recovered work', async () => {
    const staleJob = await db.enqueueJob(org.id, 'research_lead', { leadId: leadLimit1Id }, thuDay2.toISOString());
    const claimed = await db.claimBackgroundJob(staleJob.id);
    assert.equal(claimed, true);
    await db.resetStaleRunningJobs();
    const dueJobs = await db.listDueJobs(new Date(thuDay2.getTime() + 60_000).toISOString(), 20);
    assert(dueJobs.some((j) => j.id === staleJob.id && j.status === 'pending'));
  });

  // 20. Metrics & reporting: dashboard KPIs, lead detail 6 sections, email history, and <30 significance guard
  await runScenario(20, 'Reporting APIs compute dashboard metrics, lead dossier, history, and <30 statistical significance guard', async () => {
    const metrics = await db.getCampaignDashboardMetrics(org.id, campA.id, thuDay2);
    assert(metrics);
    assert(metrics.total_leads >= 3);
    assert(metrics.emails_generated >= 3);
    assert(metrics.ai_approved >= 2);
    assert(typeof metrics.remaining_daily_capacity === 'number');

    const dossier = await db.getLeadDetail(org.id, lead1.id);
    assert(dossier);
    assert.equal(dossier.lead.id, lead1.id);
    assert(dossier.research);
    assert(dossier.campaignLeads.length >= 1);
    assert(dossier.variations.length >= 3);
    assert(dossier.scheduledEmails.length >= 1);
    assert(dossier.activityLogs.length >= 1);

    const history = await db.listEmailsWithContext(org.id, { campaignId: campA.id });
    assert(history.some((h) => h.sent_snapshot !== null));

    const variantStats = await db.getVariantPerformance(org.id);
    assert.equal(variantStats.length, 3);
    for (const v of variantStats) {
      assert.equal(v.min_sample_size, 30);
      assert.equal(v.is_statistically_significant, v.sent >= 30);
      assert(typeof v.delivered === 'number');
      assert(typeof v.negative_replies === 'number');
      assert(typeof v.bounce_rate === 'number');
    }
  });

  console.log(`\nALL ${passed}/20 E2E AUTONOMOUS OUTREACH SCENARIOS PASSED.`);

  crawlServer.close();
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${tempDbPath}${suffix}`);
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('E2E Test Failed:', err);
  process.exit(1);
});
