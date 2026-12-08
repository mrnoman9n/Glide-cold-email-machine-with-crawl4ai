import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 20_000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-research-upgrade-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_FORCE_CALIBRATION = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';
  process.env.GLIDE_ALLOW_LOCALHOST_CRAWL = '1';

  // Local multi-page mock website HTTP server (no Crawl4AI needed — tests Direct HTTP HTML + JSON-LD pipeline)
  const siteServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

    if (urlPath.startsWith('/thin')) {
      res.end('<html><head><title>Minimal Site</title></head><body><h1>Coming Soon</h1><p>Under construction.</p></body></html>');
      return;
    }

    if (urlPath.startsWith('/contradict')) {
      res.end(`
        <html>
          <head>
            <title>Zenith Dental Clinic | Miami, FL</title>
            <script type="application/ld+json">
              {"@context":"https://schema.org","@type":"LocalBusiness","name":"Zenith Dental Clinic","address":{"addressLocality":"Miami","addressRegion":"FL"},"telephone":"+1-305-555-0199"}
            </script>
          </head>
          <body>
            <h1>Zenith Dental Clinic</h1>
            <p>Serving Greater Miami and Coral Gables with cosmetic dentistry and orthodontics for residential families.</p>
            <a href="tel:3055550199">(305) 555-0199</a>
          </body>
        </html>
      `);
      return;
    }

    if (urlPath === '/about') {
      res.end(`
        <html><head><title>About Apex Air & Heating</title></head>
        <body>
          <h1>About Apex Air & Heating</h1>
          <p>Founded by Owner & President Marcus Vance in Austin, Texas.</p>
          <p>We serve both residential homeowners and commercial property managers across Austin, Round Rock, and Cedar Park.</p>
          <p>Reach Marcus directly at <a href="mailto:marcus@apexair.example">marcus@apexair.example</a> or call <a href="tel:+15125550144">(512) 555-0144</a>.</p>
        </body></html>
      `);
      return;
    }

    if (urlPath === '/services') {
      res.end(`
        <html><head><title>HVAC Services | Apex Air</title></head>
        <body>
          <h1>Residential & Commercial HVAC Services</h1>
          <ul>
            <li>24/7 Emergency AC Repair</li>
            <li>Heat Pump Installation</li>
            <li>Commercial Rooftop Maintenance Plans</li>
          </ul>
          <p>Open 24/7 for emergency dispatch across Central Texas.</p>
        </body></html>
      `);
      return;
    }

    if (urlPath === '/contact') {
      res.end(`
        <html><head><title>Contact Apex Air</title></head>
        <body>
          <h1>Request Service or Quote</h1>
          <form action="/submit-quote"><input name="name" placeholder="Name"/><button type="submit">Request Estimate</button></form>
          <script src="https://assets.calendly.com/widget.js"></script>
        </body></html>
      `);
      return;
    }

    if (urlPath === '/reviews') {
      res.end(`
        <html><head><title>Reviews | Apex Air</title></head>
        <body>
          <h1>Customer Feedback</h1>
          <p>4.9 stars across 340 Google Reviews on Google Business Profile.</p>
        </body></html>
      `);
      return;
    }

    // Default rich homepage with links to up to 5 internal pages for depth tests
    const reqUrlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const siteCompanyName = reqUrlObj.searchParams.get('co') || 'Apex Air & Heating';
    res.end(`
      <html>
        <head>
          <title>${siteCompanyName} | Austin TX HVAC</title>
          <meta name="description" content="24/7 Residential and Commercial HVAC contractor serving Austin TX." />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "HVACBusiness",
              "name": ${JSON.stringify(siteCompanyName)},
              "telephone": "+1-512-555-0144",
              "email": "dispatch@apexair.example",
              "address": { "@type": "PostalAddress", "addressLocality": "Austin", "addressRegion": "TX" }
            }
          </script>
        </head>
        <body>
          <nav>
            <a href="/about">About Us</a>
            <a href="/services">Services</a>
            <a href="/contact">Contact</a>
            <a href="/reviews">Reviews</a>
            <a href="/team">Team</a>
            <a href="/faq">FAQ</a>
          </nav>
          <h1>${siteCompanyName} — 24/7 Austin HVAC Experts</h1>
          <p>Trusted residential and commercial AC repair, furnace installation, and maintenance plans across Austin and Round Rock.</p>
          <p>Call us anytime at <a href="tel:+15125550144">(512) 555-0144</a> or email <a href="mailto:dispatch@apexair.example">dispatch@apexair.example</a>.</p>
          <form action="/quote"><input name="phone"/><button>Book Now</button></form>
        </body>
      </html>
    `);
  });

  await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', () => resolve()));
  const siteAddr = siteServer.address();
  assert(siteAddr && typeof siteAddr !== 'string');
  const siteBaseUrl = `http://127.0.0.1:${siteAddr.port}`;

  const { db } = await import('../server/db.ts');
  const { HttpStatusError, setTestAiProvider } = await import('../server/ai.ts');
  const { researchLeadWebsiteWithMeta } = await import('../server/research.ts');
  const {
    buildResearchDashboardData,
    startResearchWorker,
    stopResearchWorker,
  } = await import('../server/researchWorker.ts');
  const { encryptSecret, hashPassword } = await import('../server/crypto.ts');

  let activeAiInFlight = 0;
  let maxObservedConcurrent = 0;
  let force429ForHost: string | null = null;
  let permanentFailHost: string | null = null;
  const aiCallsByCompany: Record<string, number> = {};

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    if (agentSlug !== 'research' && operation !== 'research_analysis') {
      return '{}';
    }
    activeAiInFlight++;
    maxObservedConcurrent = Math.max(maxObservedConcurrent, activeAiInFlight);
    try {
      // Simulate brief async AI work so concurrency slots overlap measurably
      await new Promise((r) => setTimeout(r, 15));

      if (force429ForHost && prompt.includes(force429ForHost)) {
        force429ForHost = null;
        throw new HttpStatusError(429, 'Simulated provider 429 rate limit. Retry in 0.2s.', {
          retryAfterMs: 180,
          isRateLimit: true,
        });
      }
      if (permanentFailHost && prompt.includes(permanentFailHost)) {
        throw new HttpStatusError(429, 'Persistent 429 quota exhausted for test host', {
          retryAfterMs: 150,
          isRateLimit: true,
        });
      }

      const compMatch = prompt.match(/Company:\s*(.+)/);
      const compName = (compMatch?.[1] || 'Unknown').trim();
      aiCallsByCompany[compName] = (aiCallsByCompany[compName] || 0) + 1;

      if (prompt.includes('/thin')) {
        return JSON.stringify({
          company_overview: 'Thin coming-soon landing page with minimal information.',
          main_services: [],
          target_audience: 'Unknown',
          business_positioning: 'Not stated on website',
          website_observations: ['Minimal coming soon page'],
          operational_challenges: [],
          bottleneck_hypotheses: ['Missing contact form or service details'],
          opportunities: ['Lead capture setup'],
          personalization_angles: [],
          recommended_framework: 'A',
          recommended_reason: 'Direct intro is safest when website evidence is sparse.',
          verified_facts: ['Website displays Coming Soon placeholder'],
          supporting_evidence: ['Homepage text states Under construction'],
          contradictions: [],
          unknown_fields: ['Owner/founder name', 'Direct phone', 'Public email', 'Services offered'],
          business_profile: {
            verified_business_name: '',
            official_website: `${siteBaseUrl}/thin`,
            location: '',
            service_areas: [],
            customer_focus: 'unknown',
            decision_maker: { name: '', role: '', email: '', source: '' },
            direct_phone: '',
            public_email: '',
            website_contact_forms: [],
            booking_or_chat_tools: [],
            gbp_presence: '',
            review_signals: [],
            hours_or_emergency_coverage: '',
          },
          confidence_score: 95, // Deliberately inflated AI claim -> calibration must lower this!
        });
      }

      if (prompt.includes('/contradict')) {
        return JSON.stringify({
          company_overview: 'Zenith Dental Clinic serving Greater Miami families.',
          main_services: ['Cosmetic Dentistry', 'Orthodontics'],
          target_audience: 'Residential families in Miami',
          business_positioning: 'Family cosmetic dentist',
          website_observations: ['Direct phone published without online booking'],
          operational_challenges: ['Phone-only intake risk'],
          bottleneck_hypotheses: ['Unanswered phone inquiries during appointments'],
          opportunities: ['Missed-call text/voice intake'],
          personalization_angles: ['Cosmetic consult follow-up'],
          recommended_framework: 'B',
          recommended_reason: 'Phone-first clinic benefits from automated response.',
          verified_facts: ['Website states Miami, FL location and (305) 555-0199'],
          supporting_evidence: ['JSON-LD LocalBusiness confirms Zenith Dental Clinic in Miami FL'],
          contradictions: ['Website location Miami FL contradicts CRM record'],
          unknown_fields: ['Owner name'],
          business_profile: {
            verified_business_name: 'Zenith Dental Clinic',
            official_website: `${siteBaseUrl}/contradict`,
            location: 'Miami, FL',
            service_areas: ['Miami', 'Coral Gables'],
            customer_focus: 'residential',
            decision_maker: { name: '', role: '', email: '', source: '' },
            direct_phone: '+1-305-555-0199',
            public_email: '',
            website_contact_forms: [],
            booking_or_chat_tools: [],
            gbp_presence: '',
            review_signals: [],
            hours_or_emergency_coverage: '',
          },
          confidence_score: 92,
        });
      }

      return JSON.stringify({
        company_overview: `${compName} provides 24/7 residential and commercial HVAC service in Austin, TX.`,
        main_services: ['24/7 Emergency AC Repair', 'Heat Pump Installation', 'Commercial Rooftop Maintenance Plans'],
        target_audience: 'Austin residential homeowners and commercial property managers',
        business_positioning: '24/7 rapid HVAC dispatch contractor',
        website_observations: ['Static quote form plus Calendly widget'],
        operational_challenges: ['After-hours missed call risk across emergency dispatch'],
        bottleneck_hypotheses: ['Manual quote form callback delay'],
        opportunities: ['24/7 call capture & dispatch'],
        personalization_angles: ['Marcus Vance Austin 24/7 HVAC maintenance'],
        recommended_framework: 'B',
        recommended_reason: '24/7 emergency dispatch focus matches immediate call-capture ROI.',
        verified_facts: [
          'Offers residential and commercial HVAC across Austin, Round Rock, and Cedar Park',
          'Phone (512) 555-0144 and dispatch@apexair.example listed on homepage',
        ],
        supporting_evidence: [
          'JSON-LD HVACBusiness schema confirms Apex Air & Heating in Austin, TX',
          'About page lists Owner & President Marcus Vance',
          'Reviews page cites 4.9 stars across 340 Google Reviews',
        ],
        contradictions: [],
        unknown_fields: [],
        business_profile: {
          verified_business_name: compName === 'Apex Air & Heating' ? 'Apex Air & Heating' : compName,
          official_website: siteBaseUrl,
          location: 'Austin, TX',
          service_areas: ['Austin', 'Round Rock', 'Cedar Park'],
          customer_focus: 'both',
          decision_maker: {
            name: 'Marcus Vance',
            role: 'Owner & President',
            email: 'marcus@apexair.example',
            source: `${siteBaseUrl}/about`,
          },
          direct_phone: '+1-512-555-0144',
          public_email: 'dispatch@apexair.example',
          website_contact_forms: ['Quote form (/quote)'],
          booking_or_chat_tools: ['Calendly'],
          gbp_presence: 'Google Reviews cited (340 reviews)',
          review_signals: ['4.9 stars across 340 Google Reviews'],
          hours_or_emergency_coverage: '24/7 emergency dispatch',
        },
        confidence_score: 90,
      });
    } finally {
      activeAiInFlight--;
    }
  });

  try {
    const { org, user } = await db.createOrganizationWithOwner({
      orgName: 'Upgrade Test Org',
      fullName: 'Upgrade Tester',
      email: 'tester@upgrade.local',
      passwordHash: hashPassword('StrongPass123!'),
    });

    // Ensure Crawl4AI is UNCONFIGURED ('') to prove Direct HTTP parallel crawl works out of the box!
    await db.upsertSettings(org.id, {
      crawl4ai_base_url: '',
      research_worker_paused: false,
      research_auto_backfill: true,
      research_concurrency: 5,
      research_max_completion_tokens: 1200,
      research_input_token_budget: 4000,
      research_request_delay_ms: 0,
      research_tpm_limit: 1_000_000,
      research_otpm_limit: 500_000,
      research_depth: 'deep',
    });

    const researchAgent = await db.getAgentConfigBySlug(org.id, 'research');
    if (researchAgent) {
      await db.updateAgentConfig(org.id, researchAgent.agent.id, {
        provider: 'gemini',
        model: 'gemini-3.1-pro',
        fallback_provider: 'auto',
        fallback_model: '',
        key_pool_mode: 'all_eligible',
        assigned_key_ids: [],
        updated_by: user.id,
      });
    }
    await db.createGeminiKey(org.id, {
      name: 'Gemini Key',
      provider: 'gemini',
      base_url: 'https://generativelanguage.googleapis.com',
      default_model: 'gemini-3.1-pro',
      key_enc: encryptSecret('AIzaTestKey1234567890'),
      key_hint: 'AIza...7890',
      key_fingerprint: 'fp_upgrade_gemini',
      google_cloud_project: 'proj-1',
    });

    // 1. Direct HTTP depth modes, evidence calibration, anti-fabrication, contradiction detection
    const { lead: richLead } = await db.createLead(org.id, {
      first_name: 'Marcus',
      last_name: 'Vance',
      email: 'marcus@apexair.example',
      company_name: 'Apex Air & Heating',
      website: siteBaseUrl,
      industry: 'HVAC',
      location: 'Austin, TX',
    });

    const deepRes = await researchLeadWebsiteWithMeta(org.id, richLead.id, {
      force: true,
      researchDepth: 'deep',
    });
    assert(deepRes.research.source_urls.length >= 4, `Expected multi-page crawl >=4 pages, got ${deepRes.research.source_urls.length}`);
    assert(deepRes.research.confidence_score >= 70, `Rich site confidence should be >=70, got ${deepRes.research.confidence_score}`);
    assert(deepRes.research.confidence_breakdown, 'Must persist 6-dimension confidence_breakdown');
    assert.equal(deepRes.research.business_profile?.decision_maker.name, 'Marcus Vance');
    assert.equal(deepRes.research.business_profile?.customer_focus, 'both');
    assert.equal(deepRes.research.research_depth, 'deep');

    // Thin site: must penalize inflated AI confidence_score=95 down significantly!
    const { lead: thinLead } = await db.createLead(org.id, {
      first_name: '',
      last_name: '',
      email: 'info@thin.example',
      company_name: 'Thin Placeholder Co',
      website: `${siteBaseUrl}/thin`,
      industry: 'Unknown',
    });
    const thinRes = await researchLeadWebsiteWithMeta(org.id, thinLead.id, {
      force: true,
      researchDepth: 'fast',
    });
    assert(thinRes.research.confidence_score <= 55, `Thin site confidence must be penalized <=55, got ${thinRes.research.confidence_score}`);
    assert(thinRes.research.unknown_fields.length > 0, 'Thin site must record unknown_fields');

    // Contradiction site: CRM says Denver, CO while site says Miami, FL
    const { lead: contraLead } = await db.createLead(org.id, {
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'jane@different-domain.org',
      company_name: 'Completely Different Corp',
      website: `${siteBaseUrl}/contradict`,
      industry: 'Dental',
      location: 'Denver, CO',
    });
    const contraRes = await researchLeadWebsiteWithMeta(org.id, contraLead.id, {
      force: true,
      researchDepth: 'standard',
    });
    assert((contraRes.research.contradictions?.length || 0) >= 1, 'Contradictions between CRM and site must be flagged');
    assert(contraRes.research.confidence_score < deepRes.research.confidence_score, 'Contradictory lead confidence must be lower than rich verified lead');
    console.log(
      `[PASS] 1. Direct HTTP multi-page crawl, calibration & contradiction detection passed (rich=${deepRes.research.confidence_score}%, thin=${thinRes.research.confidence_score}%, contra=${contraRes.research.confidence_score}%)`
    );

    // Switch back to fast/standard depth for high-speed autonomous worker queue tests
    await db.upsertSettings(org.id, { research_depth: 'fast', research_concurrency: 5 });

    // 2. Start continuous research worker + test 1 single lead end-to-end
    await startResearchWorker();
    const { lead: singleAutoLead } = await db.createLead(org.id, {
      first_name: 'Single',
      last_name: 'Auto',
      email: 'single@apexair.example',
      company_name: 'Single Auto HVAC',
      website: `${siteBaseUrl}/?co=${encodeURIComponent('Single Auto HVAC')}`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });
    await db.enqueueResearchJob(org.id, { leadId: singleAutoLead.id, priority: 80 });
    await waitUntil(async () => (await db.getLead(org.id, singleAutoLead.id))?.research_status === 'completed', 10_000, 'single auto lead completion');
    console.log('[PASS] 2. Continuous background research worker automatically picked up and completed 1 new lead');

    // 3. Test 10-lead bulk research concurrency with continuous worker
    maxObservedConcurrent = 0;
    const bulk10Ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      const { lead } = await db.createLead(org.id, {
        first_name: `Bulk10_${i}`,
        last_name: 'Owner',
        email: `bulk10_${i}@apexair.example`,
        company_name: `Bulk10 Co ${i}`,
        website: `${siteBaseUrl}/?lead=bulk10_${i}&co=${encodeURIComponent(`Bulk10 Co ${i}`)}`,
        industry: 'HVAC',
        location: 'Austin, TX',
      });
      bulk10Ids.push(lead.id);
    }
    await db.bulkEnqueueResearchJobs(org.id, bulk10Ids, { priority: 70 });
    await waitUntil(async () => {
      const snap = await db.getResearchQueueSnapshot(org.id);
      return snap.waiting === 0 && snap.processing === 0 && snap.retrying === 0;
    }, 15_000, '10-lead bulk drain');
    assert(maxObservedConcurrent >= 2, `Expected concurrent execution (>=2 slots), observed ${maxObservedConcurrent}`);
    console.log(`[PASS] 3. 10-lead bulk research drained via continuous worker (maxConcurrent=${maxObservedConcurrent})`);

    // 4. Test 50-lead and 100-lead benchmarks
    for (const batchSize of [50, 100]) {
      const ids: string[] = [];
      for (let i = 0; i < batchSize; i++) {
        const { lead } = await db.createLead(org.id, {
          first_name: `Bench${batchSize}_${i}`,
          last_name: 'Lead',
          email: `bench${batchSize}_${i}@apexair.example`,
          company_name: `Bench${batchSize} Co ${i}`,
          website: `${siteBaseUrl}/?bench=${batchSize}_${i}&co=${encodeURIComponent(`Bench${batchSize} Co ${i}`)}`,
          industry: 'HVAC',
          location: 'Austin, TX',
        });
        ids.push(lead.id);
      }
      const t0 = Date.now();
      await db.bulkEnqueueResearchJobs(org.id, ids, { priority: 60 });
      await waitUntil(async () => {
        const snap = await db.getResearchQueueSnapshot(org.id);
        return snap.waiting === 0 && snap.processing === 0 && snap.retrying === 0;
      }, 30_000, `${batchSize}-lead benchmark`);
      const elapsedMs = Date.now() - t0;
      const rate = ((batchSize / Math.max(1, elapsedMs)) * 1000).toFixed(1);
      console.log(`[PASS] 4.${batchSize === 50 ? 'A' : 'B'} ${batchSize}-lead benchmark completed in ${elapsedMs}ms (${rate} leads/sec)`);
    }

    // 5. Restart recovery: stop worker, simulate crashed 'processing' job + pending 'waiting' job, verify completed lead NOT repeated
    stopResearchWorker();
    const callsBeforeRestart = aiCallsByCompany['Single Auto HVAC'] || 0;

    const { lead: crashLead } = await db.createLead(org.id, {
      first_name: 'Crash',
      last_name: 'Recover',
      email: 'crash@apexair.example',
      company_name: 'Crash Recover Co',
      website: `${siteBaseUrl}/?crash=1`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });
    const { lead: waitRestartLead } = await db.createLead(org.id, {
      first_name: 'Wait',
      last_name: 'Restart',
      email: 'wait@apexair.example',
      company_name: 'Wait Restart Co',
      website: `${siteBaseUrl}/?wait=1`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });
    const crashEnq = await db.enqueueResearchJob(org.id, { leadId: crashLead.id, priority: 90 });
    await db.enqueueResearchJob(org.id, { leadId: waitRestartLead.id, priority: 85 });
    // Force crashLead job into 'processing' with an active lease to simulate sudden process kill before restart
    await db.claimNextResearchJob('dead-pid-worker', 120_000, org.id);
    assert.equal((await db.getLead(org.id, crashLead.id))?.research_status, 'researching');
    assert(crashEnq.job);

    // Restart worker -> must force recover crashed 'processing' jobs & resume waiting jobs automatically!
    await startResearchWorker();
    await waitUntil(async () => {
      const l1 = await db.getLead(org.id, crashLead.id);
      const l2 = await db.getLead(org.id, waitRestartLead.id);
      return l1?.research_status === 'completed' && l2?.research_status === 'completed';
    }, 10_000, 'restart recovery completion');

    assert.equal(
      aiCallsByCompany['Single Auto HVAC'] || 0,
      callsBeforeRestart,
      'Already completed leads must NEVER be re-researched on restart'
    );
    console.log('[PASS] 5. Worker restart recovered interrupted/pending jobs and preserved completed research without re-running');

    // 6. Transient 429 recovery + exhausted max-attempts permanent 'failed' isolation (without blocking sibling leads!)
    const { lead: transient429Lead } = await db.createLead(org.id, {
      first_name: 'Retry',
      last_name: 'Lead',
      email: 'retry429@apexair.example',
      company_name: 'Retry 429 Co',
      website: `${siteBaseUrl}/?retry429=1`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });
    const { lead: permFailLead } = await db.createLead(org.id, {
      first_name: 'Perm',
      last_name: 'Fail',
      email: 'permfail@apexair.example',
      company_name: 'Perm Fail Co',
      website: `${siteBaseUrl}/?permfail=1`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });
    const { lead: healthySibling } = await db.createLead(org.id, {
      first_name: 'Healthy',
      last_name: 'Sibling',
      email: 'healthy@apexair.example',
      company_name: 'Healthy Sibling Co',
      website: `${siteBaseUrl}/?healthy=1`,
      industry: 'HVAC',
      location: 'Austin, TX',
    });

    force429ForHost = 'Retry 429 Co';
    permanentFailHost = 'Perm Fail Co';

    await db.enqueueResearchJob(org.id, { leadId: transient429Lead.id, priority: 95, maxAttempts: 4 });
    await db.enqueueResearchJob(org.id, { leadId: permFailLead.id, priority: 90, maxAttempts: 2 });
    await db.enqueueResearchJob(org.id, { leadId: healthySibling.id, priority: 85, maxAttempts: 3 });

    await waitUntil(async () => {
      const rLead = await db.getLead(org.id, transient429Lead.id);
      const pLead = await db.getLead(org.id, permFailLead.id);
      const hLead = await db.getLead(org.id, healthySibling.id);
      return (
        rLead?.research_status === 'completed' &&
        pLead?.research_status === 'failed' &&
        hLead?.research_status === 'completed'
      );
    }, 15_000, '429 retry recovery + permanent fail isolation');

    const failedLeadRow = await db.getLead(org.id, permFailLead.id);
    assert(failedLeadRow?.research_error?.includes('429'), `Expected clear 429 failure reason, got: ${failedLeadRow?.research_error}`);

    const finalDash = await buildResearchDashboardData(org.id);
    assert(finalDash.completed >= 165);
    assert.equal(finalDash.failed, 1);
    assert((finalDash.avgConfidenceScore || 0) >= 60);
    assert.equal(finalDash.researchDepth, 'fast');

    console.log(
      `[PASS] 6. Rate-limit 429 auto-recovery, max-retry Failed marking, and sibling isolation passed (completed=${finalDash.completed}, avgConfidence=${finalDash.avgConfidenceScore}%)`
    );
    console.log('ALL UPGRADED RESEARCH ENGINE VERIFICATION & BENCHMARK TESTS PASSED!');
  } finally {
    stopResearchWorker();
    setTestAiProvider(null);
    siteServer.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(`${tempDbPath}${suffix}`)) fs.unlinkSync(`${tempDbPath}${suffix}`);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

main().catch((err) => {
  console.error('UPGRADE TEST FAILED:', err);
  process.exit(1);
});
