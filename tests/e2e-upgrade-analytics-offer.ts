import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => {
        if (!addr || typeof addr === 'string') reject(new Error('Failed to allocate free port'));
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
    await new Promise((r) => setTimeout(r, 150));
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

function cleanupDbFiles(base: string) {
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${base}${suffix}`);
    } catch {
      // ignore
    }
  }
}

async function main() {
  const ts = Date.now();
  const dbPathDirect = path.join(os.tmpdir(), `glide-upgrade-direct-${ts}.db`);
  const dbPathHttp = path.join(os.tmpdir(), `glide-upgrade-http-${ts}.db`);
  const dbPathMigrationCopy = path.join(os.tmpdir(), `glide-upgrade-migcopy-${ts}.db`);
  const backupDbPath = path.join(process.cwd(), 'data', 'backup-before-upgrade-2026-12-14.db');
  const webhookSecret = 'upgrade-webhook-secret-123456';
  const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const sessSecret = 'upgrade-session-secret-0123456789abcdef';

  process.env.GLIDE_DB_PATH = dbPathDirect;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_FORCE_CALIBRATION = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';
  process.env.GLIDE_ALLOW_LOCALHOST_CRAWL = '1';
  process.env.ENCRYPTION_KEY = encKey;
  process.env.SESSION_SECRET = sessSecret;
  process.env.EMAIL_WEBHOOK_SECRET = webhookSecret;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Local test website server with two HVAC sites:
  // 1) /hvac-with-social: viewport meta + Facebook/Instagram/LinkedIn links + static estimate form
  // 2) /hvac-no-social: NO viewport meta, NO social links, static quote form
  const siteServer = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (reqPath.startsWith('/hvac-with-social')) {
      res.end(`
        <html>
          <head>
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>Apex Air & Heating | Phoenix AZ HVAC</title>
          </head>
          <body>
            <h1>Apex Air & Heating — Residential HVAC Estimates & Repair</h1>
            <p>Serving Phoenix, AZ homeowners with AC installation, furnace tune-ups, and 24/7 after-hours emergency dispatch.</p>
            <p>Call (602) 555-0144 or submit our free estimate form.</p>
            <form action="/estimate"><input name="phone"/><button>Request Free Estimate</button></form>
            <footer>
              <a href="https://facebook.com/apexairphoenix">Facebook</a>
              <a href="https://instagram.com/apexairphoenix">Instagram</a>
              <a href="https://linkedin.com/company/apexairphoenix">LinkedIn</a>
            </footer>
          </body>
        </html>
      `);
      return;
    }
    if (reqPath.startsWith('/hvac-no-social')) {
      res.end(`
        <html>
          <head>
            <title>Desert Comfort Cooling | Tucson AZ</title>
          </head>
          <body>
            <h1>Desert Comfort Cooling — AC Repair & Replacement in Tucson, AZ</h1>
            <p>Family-owned HVAC contractor offering AC replacements, duct cleaning, and heat pump estimates in Tucson.</p>
            <p>Call (520) 555-0177 for an estimate callback.</p>
            <form action="/quote"><input name="email"/><button>Request Quote</button></form>
          </body>
        </html>
      `);
      return;
    }
    res.end('<html><body><h1>Default Mock</h1></body></html>');
  });

  await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', () => resolve()));
  const siteAddr = siteServer.address();
  assert(siteAddr && typeof siteAddr !== 'string');
  const siteBaseUrl = `http://127.0.0.1:${siteAddr.port}`;

  const { db, checkpointSqlite } = await import('../server/db.ts');
  const { hashPassword, encryptSecret } = await import('../server/crypto.ts');
  const { setTestAiProvider } = await import('../server/ai.ts');
  const { extractHtmlStructuredMetaAndMarkdown, researchLeadWebsiteWithMeta } = await import('../server/research.ts');
  const { extractDeterministicWebsiteSignals } = await import('../server/research-sanitize.ts');
  const { generateStepForCampaignLead } = await import('../server/worker.ts');

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    if (agentSlug === 'research' || operation === 'research_analysis') {
      const hasSocial = prompt.includes('apexairphoenix') || prompt.includes('Apex Air');
      return JSON.stringify({
        company_overview: hasSocial
          ? 'Apex Air & Heating is a residential HVAC contractor in Phoenix, AZ offering AC installations and 24/7 after-hours repair.'
          : 'Desert Comfort Cooling is a Tucson, AZ HVAC contractor providing AC replacements and heat pump estimates.',
        main_services: ['AC Installation', 'Furnace Tune-Ups', '24/7 After-Hours Dispatch'],
        target_audience: 'Residential homeowners',
        business_positioning: 'Local residential HVAC service and installation company',
        website_observations: hasSocial
          ? ['Uses static Request Free Estimate form with Facebook/Instagram/LinkedIn links and mobile viewport']
          : ['No social links found on crawled pages; missing viewport meta tag; static Request Quote callback form'],
        social_media_presence: hasSocial
          ? 'Linked Facebook, Instagram, and LinkedIn profiles found on crawled site.'
          : 'No social media profile links detected on crawled pages.',
        website_optimization_signals: hasSocial
          ? ['Static free estimate form without instant scheduling']
          : ['Missing mobile viewport meta tag', 'Static quote form without online estimate booking'],
        operational_challenges: ['After-hours missed calls and unbooked estimate form inquiries'],
        bottleneck_hypotheses: ['Homeowners needing estimates call competitors when lines go to voicemail'],
        opportunities: ['Book 3-5 more estimate appointments over the next couple days while tightening online presence and 24/7 call capture'],
        personalization_angles: ['After-hours estimate recovery & online presence'],
        recommended_framework: 'B',
        recommended_reason: 'Strong HVAC fit for estimate growth + after-hours AI receptionist + online presence.',
        verified_facts: hasSocial
          ? ['Phoenix AZ HVAC', 'Facebook, Instagram, LinkedIn links present', 'Static Request Free Estimate form']
          : ['Tucson AZ HVAC', 'No social profile links on crawled pages', 'Missing viewport meta tag'],
        unknown_fields: ['After-hours staffing'],
        business_intelligence: {
          business_model: 'Residential HVAC service and replacement',
          primary_products_services: ['AC Installation', 'Furnace Repair', 'Maintenance'],
          target_customers: 'Residential homeowners',
          geographical_market: hasSocial ? 'Phoenix, AZ' : 'Tucson, AZ',
          website_structure: 'Homepage with estimate form',
          customer_acquisition_methods: ['Free estimate form', 'Phone calls'],
          sales_process: 'Inquiry -> callback -> in-home estimate -> install',
          communication_channels: ['Phone', 'Web estimate form'],
          booking_or_appointment_process: 'Manual callback',
          lead_capture_mechanisms: ['Static estimate form'],
          customer_support_approach: 'Office phone line',
          operational_inefficiencies: ['After-hours missed calls', 'Manual quote follow-up'],
          revenue_leakage_hypotheses: ['Missed calls after closing lose estimate bookings'],
        },
        opportunity_discovery: {
          business_goal: 'Book more residential HVAC estimate appointments',
          customer_drop_off_points: ['After-hours calls and manual estimate callbacks'],
          faster_communication_value: 'The calls do not stop just because the office closes for the day.',
          top_opportunity: 'Booking 3-5 additional estimate appointments while strengthening online presence and 24/7 call recovery',
          top_opportunity_evidence: 'Static estimate form without 24/7 instant booking',
          secondary_opportunities: ['Website and social presence optimization'],
          why_relevant_now: 'Peak seasonal HVAC demand',
        },
        service_matches: [
          {
            service_name: 'HVAC Estimate Growth, Online Presence & After-Hours AI Receptionist',
            relevance: 'high',
            evidence: 'Residential HVAC site with manual estimate form',
            rationale: 'Captures after-hours calls and converts more web visitors into estimate appointments',
          },
        ],
        service_fit_summary: {
          is_good_fit: true,
          recommended_services: ['Estimate Appointment Growth', '24/7 AI Receptionist', 'Online Presence Optimization'],
          poor_fit_reason: '',
        },
        outreach_strategy: {
          strategy_type: 'appointment_conversion',
          angle_summary: 'Helping HVAC teams book more estimates with stronger online presence and 24/7 call capture',
          why_this_strategy: 'Directly matches residential HVAC estimate workflow',
          supporting_evidence: ['Static estimate form', 'Residential HVAC services'],
          avoid_assumptions: ['Never frame 3-5 estimate appointments as a guarantee; present as an offer with nothing upfront'],
        },
        confidence_score: 90,
      });
    }

    if (agentSlug === 'copywriter' || operation === 'copywriting_variations') {
      const firstNameMatch = prompt.match(/First Name:\s*([^\n\r]+)/);
      const firstName = (firstNameMatch?.[1] || 'Marcus').trim();
      const companyMatch = prompt.match(/Company Name:\s*([^\n\r]+)/);
      const company = (companyMatch?.[1] || 'Apex Air & Heating').trim();
      return JSON.stringify({
        variations: [
          {
            variant_code: 'A',
            angle_name: 'HVAC Estimate & After-Hours Offer',
            chosen_strategy: 'appointment_conversion',
            subject: `${firstName}, quick note for ${company}`,
            body: `Hi ${firstName},\n\nSaw ${company} handles residential AC installations in Phoenix and uses a static estimate form on your site.\n\nWe help HVAC companies tighten their website and social presence while running a 24/7 AI receptionist, because the calls don't stop just because the business closes for the day.\n\nIf we could offer to help ${company} book 3-5 additional estimate appointments over the next couple of days with nothing upfront, would you be open to a quick 2-minute overview?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
          },
          {
            variant_code: 'B',
            angle_name: 'Online Presence & Missed Call Recovery',
            chosen_strategy: 'lead_response_optimization',
            subject: `${company} estimate bookings`,
            body: `Hi ${firstName},\n\nNoticed ${company}'s website links to your social channels and directs homeowners to a free estimate request form.\n\nCombining stronger online visibility with after-hours AI call handling ensures emergency and estimate callers never hit voicemail.\n\nOpen to exploring how we can help add 3-5 estimate appointments over the next couple of days with nothing upfront?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
          },
          {
            variant_code: 'C',
            angle_name: 'Short Offer Note',
            chosen_strategy: 'direct_proposition',
            subject: `question for ${firstName}`,
            body: `Hi ${firstName},\n\nHad a quick look at ${company}'s Phoenix HVAC pages — looks like estimate requests still wait for a manual callback.\n\nHappy to share how we help HVAC teams strengthen their online presence and capture after-hours calls so we can offer to help you book 3-5 more estimates with nothing upfront.\n\nWorth a quick chat?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
          },
        ],
      });
    }

    if (agentSlug === 'quality_control' || operation === 'quality_control_score') {
      return JSON.stringify({
        selected_variation_index: 1,
        decision_rationale: 'Strong HVAC expanded offer alignment without guarantees.',
        evaluations: [
          {
            variation_index: 1,
            score: 92,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Uses DB first name, verified online presence observation, and non-guarantee offer.',
            breakdown: {
              personalization: 92,
              research_accuracy: 92,
              relevance: 92,
              natural_language: 90,
              subject_quality: 90,
              clarity: 92,
              value_proposition: 92,
              cta_quality: 90,
              spam_risk_safety: 95,
              compliance: 95,
              evidence_accuracy: 92,
              opportunity_relevance: 92,
              opening_quality: 92,
              generic_risk_score: 10,
              repetition_risk_score: 8,
              chosen_strategy: 'appointment_conversion',
            },
          },
        ],
      });
    }
    return '{}';
  });

  let serverHandle: { proc: ChildProcess; stop: () => Promise<void> } | null = null;

  try {
    // =========================================================
    // 1. Non-Destructive Backup Migration Check (on isolated copy!)
    // =========================================================
    if (fs.existsSync(backupDbPath)) {
      fs.copyFileSync(backupDbPath, dbPathMigrationCopy);
      const copyDb = new Database(dbPathMigrationCopy);
      const beforeConvCount = (copyDb.prepare('SELECT COUNT(*) AS c FROM conversations').get() as { c: number }).c;
      const beforeKbCount = (copyDb.prepare('SELECT COUNT(*) AS c FROM knowledge_base').get() as { c: number }).c;
      const beforeAgentCount = (copyDb.prepare('SELECT COUNT(*) AS c FROM ai_agents').get() as { c: number }).c;
      const beforeColumns = (copyDb.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>).map(
        (col) => col.name
      );
      assert(!beforeColumns.includes('meeting_booked'), 'Pre-upgrade backup should not have meeting_booked column yet');
      copyDb.close();

      // Run additive SQL statements mirroring server/db.ts ensureColumn
      const migDb = new Database(dbPathMigrationCopy);
      const addIfMissing = (col: string, ddl: string) => {
        const cols = (migDb.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>).map((c) => c.name);
        if (!cols.includes(col)) migDb.exec(`ALTER TABLE conversations ADD COLUMN ${col} ${ddl}`);
      };
      addIfMissing('meeting_booked', 'INTEGER NOT NULL DEFAULT 0');
      addIfMissing('meeting_booked_at', 'TEXT');
      addIfMissing('meeting_notes', "TEXT NOT NULL DEFAULT ''");
      const afterConvCount = (migDb.prepare('SELECT COUNT(*) AS c FROM conversations').get() as { c: number }).c;
      const afterKbCount = (migDb.prepare('SELECT COUNT(*) AS c FROM knowledge_base').get() as { c: number }).c;
      const afterAgentCount = (migDb.prepare('SELECT COUNT(*) AS c FROM ai_agents').get() as { c: number }).c;
      const afterColumns = (migDb.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>).map(
        (col) => col.name
      );
      migDb.close();

      assert.equal(afterConvCount, beforeConvCount, 'Additive migration must preserve all conversations');
      assert.equal(afterKbCount, beforeKbCount, 'Additive migration must preserve all knowledge_base entries');
      assert.equal(afterAgentCount, beforeAgentCount, 'Additive migration must preserve all ai_agents');
      assert(afterColumns.includes('meeting_booked'));
      assert(afterColumns.includes('meeting_booked_at'));
      assert(afterColumns.includes('meeting_notes'));
      console.log('[PASS] 1. Additive migration on pre-upgrade DB backup preserves 100% of existing rows');
    } else {
      console.log('[SKIP] 1. Pre-upgrade backup file not found; skipped backup copy check');
    }

    // =========================================================
    // 2. Social Links, Viewport, HTTPS & Online Presence Signal Extraction (No Fabrication)
    // =========================================================
    const htmlWithSocial = `
      <html><head><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Apex HVAC</title></head>
      <body>
        <h1>Apex HVAC</h1>
        <form><input name="phone"/></form>
        <a href="https://facebook.com/apexhvac">FB</a>
        <a href="https://instagram.com/apexhvac">IG</a>
        <a href="https://twitter.com/intent/tweet?text=share">Ignore Share Intent</a>
      </body></html>`;
    const extractedWithSocial = extractHtmlStructuredMetaAndMarkdown('https://apexhvac.example', htmlWithSocial);
    const signalsWithSocial = extractDeterministicWebsiteSignals(extractedWithSocial.markdown, ['https://apexhvac.example']);
    assert.equal(signalsWithSocial.isHttps, true);
    assert.equal(signalsWithSocial.hasViewportMeta, true);
    assert.equal(signalsWithSocial.socialLinks.length, 2, 'Must extract real social profiles and ignore share intents');
    assert(signalsWithSocial.onlinePresenceSignals.some((s) => s.includes('Facebook') && s.includes('Instagram')));

    const htmlNoSocial = `<html><head><title>Plain HVAC</title></head><body><h1>Plain HVAC</h1><p>Call us for AC repair.</p></body></html>`;
    const extractedNoSocial = extractHtmlStructuredMetaAndMarkdown('http://plainhvac.example', htmlNoSocial);
    const signalsNoSocial = extractDeterministicWebsiteSignals(extractedNoSocial.markdown, ['http://plainhvac.example']);
    assert.equal(signalsNoSocial.isHttps, false);
    assert.equal(signalsNoSocial.hasViewportMeta, false);
    assert.equal(signalsNoSocial.socialLinks.length, 0, 'Must NOT fabricate social links when none exist');
    assert(signalsNoSocial.onlinePresenceSignals.some((s) => /non-HTTPS/i.test(s)));
    assert(signalsNoSocial.onlinePresenceSignals.some((s) => /viewport meta tag missing/i.test(s)));
    assert(signalsNoSocial.onlinePresenceSignals.some((s) => /No social media profile links detected/i.test(s)));
    console.log('[PASS] 2. Deterministic social_links, isHttps, hasViewportMeta & onlinePresenceSignals extraction verified (zero fabrication)');

    // =========================================================
    // 3. Seed Org, Leads, Campaigns, Expanded Offer Copy & Pre-Send Editing + Immutability
    // =========================================================
    const { org } = await db.createOrganizationWithOwner({
      orgName: 'GLIDE Upgrade Test Org',
      fullName: 'Test Owner',
      email: 'owner@glideupgrade.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    await db.createGeminiKey(org.id, {
      name: 'Test Key',
      provider: 'gemini',
      base_url: '',
      default_model: 'gemini-2.5-flash',
      key_enc: encryptSecret('test-key-upgrade'),
      key_hint: 'test-...upg',
      key_fingerprint: 'fp_upgrade_test',
      google_cloud_project: 'upgrade-proj',
    });

    // Add a custom user KB entry to verify applyGlideOfferKnowledge preserves custom entries
    const customKb = await db.createKnowledgeEntry({
      organization_id: org.id,
      title: 'Custom Regional HVAC Pricing Policy',
      category: 'objection_handling',
      content: 'Never discount commercial rooftop maintenance contracts upfront.',
      status: 'indexed',
      chunk_count: 1,
    });
    assert(customKb?.id, 'Custom KB entry must be created');

    const mailbox = await db.createMailbox(org.id, {
      email: 'outreach@glideupgrade.test',
      display_name: 'Noman at GLIDE',
      smtp_host: 'smtp.test.local',
      smtp_port: 465,
      smtp_user: 'outreach@glideupgrade.test',
      smtp_pass_enc: encryptSecret('smtp-pass'),
      imap_host: 'imap.test.local',
      imap_port: 993,
      imap_user: 'outreach@glideupgrade.test',
      imap_pass_enc: encryptSecret('imap-pass'),
      daily_limit: 100,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });

    const { lead: hvacLead } = await db.createLead(org.id, {
      first_name: 'Marcus',
      last_name: 'Vance',
      email: 'marcus@apexair.test',
      company_name: 'Apex Air & Heating',
      job_title: 'Owner',
      website: `${siteBaseUrl}/hvac-with-social`,
      industry: 'HVAC',
      location: 'Phoenix, AZ',
      country: 'US',
      timezone: 'UTC',
    });
    const { research: hvacReport } = await researchLeadWebsiteWithMeta(org.id, hvacLead.id, { researchDepth: 'standard' });
    await db.upsertLeadResearch(org.id, hvacLead.id, hvacReport);
    await db.updateLead(org.id, hvacLead.id, { research_status: 'completed' });
    assert(
      (hvacReport.business_profile?.social_links?.length || 0) >= 3,
      'Research report must persist crawled social_links in business_profile'
    );

    const { lead: hvacLead2 } = await db.createLead(org.id, {
      first_name: 'Rachel',
      last_name: 'Dunn',
      email: 'rachel@desertcomfort.test',
      company_name: 'Desert Comfort Cooling',
      job_title: 'Founder',
      website: `${siteBaseUrl}/hvac-no-social`,
      industry: 'HVAC',
      location: 'Tucson, AZ',
      country: 'US',
      timezone: 'UTC',
    });
    const { lead: hvacLead3 } = await db.createLead(org.id, {
      first_name: 'Carlos',
      last_name: 'Mendez',
      email: 'carlos@sunstatehvac.test',
      company_name: 'SunState HVAC',
      job_title: 'Owner',
      website: '',
      industry: 'HVAC',
      location: 'Mesa, AZ',
      country: 'US',
      timezone: 'UTC',
    });
    const { lead: hvacLead4 } = await db.createLead(org.id, {
      first_name: 'Tina',
      last_name: 'Brooks',
      email: 'tina@canyonair.test',
      company_name: 'Canyon Air',
      job_title: 'Owner',
      website: '',
      industry: 'HVAC',
      location: 'Scottsdale, AZ',
      country: 'US',
      timezone: 'UTC',
    });

    const campA = await db.createCampaign(org.id, {
      name: 'Phoenix HVAC Estimate Growth',
      target_audience: 'HVAC Owners',
      selected_services: [
        'HVAC Estimate Appointment Growth',
        'Website & Online Presence Optimization',
        '24/7 AI Receptionist & After-Hours Call Recovery',
      ],
      daily_limit: 50,
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      start_time: '00:00',
      end_time: '23:59',
      timezone: 'UTC',
      mailbox_ids: [mailbox.id],
      track_opens: true,
      ab_testing_mode: 'auto_ai_decide',
      autonomous_approval: true,
      min_quality_score: 75,
      max_regeneration_attempts: 2,
      variation_count: 3,
      auto_send: false,
    });
    const campB = await db.createCampaign(org.id, {
      name: 'Historical Q3 HVAC Campaign',
      target_audience: 'HVAC Owners',
      selected_services: ['24/7 AI Receptionist & After-Hours Call Recovery'],
      daily_limit: 50,
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      start_time: '08:00',
      end_time: '17:00',
      timezone: 'UTC',
      mailbox_ids: [mailbox.id],
      track_opens: true,
      ab_testing_mode: 'auto_ai_decide',
      autonomous_approval: true,
      min_quality_score: 75,
      max_regeneration_attempts: 1,
      variation_count: 2,
      auto_send: false,
    });

    const { record: cl1 } = await db.addLeadToCampaign(org.id, campA.id, hvacLead.id);
    const { record: cl2 } = await db.addLeadToCampaign(org.id, campA.id, hvacLead2.id);
    const { record: cl3 } = await db.addLeadToCampaign(org.id, campA.id, hvacLead3.id);
    const { record: cl4 } = await db.addLeadToCampaign(org.id, campB.id, hvacLead4.id);
    await db.updateCampaign(org.id, campA.id, { status: 'active' });
    await db.updateCampaign(org.id, campB.id, { status: 'active' });

    // Generate pending scheduled email for Lead 1 via expanded HVAC offer
    await generateStepForCampaignLead(org.id, campA.id, cl1.id, 1, true, new Date());
    const pendingList = await db.listScheduledEmailsForCampaignLead(org.id, cl1.id);
    assert(pendingList.length === 1, 'Pending scheduled email must be generated');
    const pendingEmail = pendingList[0];
    assert(pendingEmail.body.startsWith('Hi Marcus,'), 'Generated email must greet using DB first_name');
    assert(!/\bguarantee(?:d|s)?\b/i.test(pendingEmail.body), 'Generated copy must NEVER frame 3-5 estimates as a guarantee');

    // Seed exact timestamps across Today, 10 days ago, and 45 days ago to test analytics formulas & date filtering!
    const now = Date.now();
    const todayIso = new Date(now - 30 * 60_000).toISOString();
    const tenDaysAgoIso = new Date(now - 10 * 86_400_000).toISOString();
    const fortyFiveDaysAgoIso = new Date(now - 45 * 86_400_000).toISOString();

    // Multi-step sends to hvacLead (cl1): 2 sent emails to SAME recipient -> must count as 1 recipient in replyRate!
    const sent1A = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campA.id,
      campaign_lead_id: cl1.id,
      lead_id: hvacLead.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'appointment_conversion',
      subject: 'Marcus, quick note for Apex Air',
      body: 'Hi Marcus,\n\nImmutable sent snapshot check.',
      scheduled_for_utc: todayIso,
      status: 'sent',
      sent_at: todayIso,
      idempotency_key: `sent1a-${ts}`,
      unsubscribe_token: `unsub1a-${ts}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<sent1a-${ts}@glide.test>`,
      sent_snapshot: {
        subject: 'Marcus, quick note for Apex Air',
        body: 'Hi Marcus,\n\nImmutable sent snapshot check.',
        mailbox_email: mailbox.email,
        sent_at: todayIso,
        variant_code: 'A',
        message_id: `<sent1a-${ts}@glide.test>`,
      },
    });
    const sent1B = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campA.id,
      campaign_lead_id: cl1.id,
      lead_id: hvacLead.id,
      mailbox_id: mailbox.id,
      step_number: 2,
      variant_code: 'A',
      framework_name: 'appointment_conversion',
      subject: 'Re: Marcus, quick note',
      body: 'Hi Marcus,\n\nFollow up step 2.',
      scheduled_for_utc: todayIso,
      status: 'sent',
      sent_at: todayIso,
      idempotency_key: `sent1b-${ts}`,
      unsubscribe_token: `unsub1b-${ts}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<sent1b-${ts}@glide.test>`,
    });
    // Lead 2: sent 10 days ago, accepted + webhook delivered + OOO auto-reply (excluded from humanReplies!)
    const sent2 = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campA.id,
      campaign_lead_id: cl2.id,
      lead_id: hvacLead2.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'B',
      framework_name: 'lead_response_optimization',
      subject: 'Desert Comfort estimate bookings',
      body: 'Hi Rachel,\n\nTest.',
      scheduled_for_utc: tenDaysAgoIso,
      status: 'sent',
      sent_at: tenDaysAgoIso,
      idempotency_key: `sent2-${ts}`,
      unsubscribe_token: `unsub2-${ts}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<sent2-${ts}@glide.test>`,
    });
    // Lead 3: sent today, hard bounced (must NOT be in eligibleDelivered)
    const sent3 = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campA.id,
      campaign_lead_id: cl3.id,
      lead_id: hvacLead3.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'C',
      framework_name: 'direct_proposition',
      subject: 'SunState HVAC note',
      body: 'Hi Carlos,\n\nTest.',
      scheduled_for_utc: todayIso,
      status: 'sent',
      sent_at: todayIso,
      idempotency_key: `sent3-${ts}`,
      unsubscribe_token: `unsub3-${ts}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<sent3-${ts}@glide.test>`,
    });
    // Lead 4 (Camp B): sent 45 days ago, delivered + opened + negative reply
    const sent4 = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campB.id,
      campaign_lead_id: cl4.id,
      lead_id: hvacLead4.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'direct_proposition',
      subject: 'Canyon Air follow up',
      body: 'Hi Tina,\n\nTest.',
      scheduled_for_utc: fortyFiveDaysAgoIso,
      status: 'sent',
      sent_at: fortyFiveDaysAgoIso,
      idempotency_key: `sent4-${ts}`,
      unsubscribe_token: `unsub4-${ts}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<sent4-${ts}@glide.test>`,
    });
    assert(sent1A && sent1B && sent2 && sent3 && sent4);

    // Record exact DB email_events
    const addEv = (
      ev: Omit<Parameters<typeof db.recordEmailEvent>[0], 'metadata'> & { metadata?: Record<string, unknown> }
    ) => db.recordEmailEvent({ ...ev, metadata: ev.metadata || {} });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1A.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'accepted', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `acc-1a-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1A.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'delivered', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `del-1a-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1A.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'opened', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `opn-1a-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1B.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'accepted', email_step: 2, is_unique: true, is_automated: false, idempotency_key: `acc-1b-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1B.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'delivered', email_step: 2, is_unique: true, is_automated: false, idempotency_key: `del-1b-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent1A.id, campaign_id: campA.id, lead_id: hvacLead.id, mailbox_id: mailbox.id, event_type: 'replied', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `rep-1a-${ts}`, occurred_at: todayIso });

    await addEv({ organization_id: org.id, scheduled_email_id: sent2.id, campaign_id: campA.id, lead_id: hvacLead2.id, mailbox_id: mailbox.id, event_type: 'accepted', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `acc-2-${ts}`, occurred_at: tenDaysAgoIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent2.id, campaign_id: campA.id, lead_id: hvacLead2.id, mailbox_id: mailbox.id, event_type: 'delivered', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `del-2-${ts}`, occurred_at: tenDaysAgoIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent2.id, campaign_id: campA.id, lead_id: hvacLead2.id, mailbox_id: mailbox.id, event_type: 'auto_replied', email_step: 1, is_unique: true, is_automated: true, idempotency_key: `ooo-2-${ts}`, occurred_at: tenDaysAgoIso });

    await addEv({ organization_id: org.id, scheduled_email_id: sent3.id, campaign_id: campA.id, lead_id: hvacLead3.id, mailbox_id: mailbox.id, event_type: 'accepted', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `acc-3-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent3.id, campaign_id: campA.id, lead_id: hvacLead3.id, mailbox_id: mailbox.id, event_type: 'bounced', email_step: 1, is_unique: true, is_automated: true, idempotency_key: `bnc-3-${ts}`, occurred_at: todayIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent3.id, campaign_id: campA.id, lead_id: hvacLead3.id, mailbox_id: mailbox.id, event_type: 'soft_bounced', email_step: 1, is_unique: true, is_automated: true, idempotency_key: `sbnc-3-${ts}`, occurred_at: todayIso });

    await addEv({ organization_id: org.id, scheduled_email_id: sent4.id, campaign_id: campB.id, lead_id: hvacLead4.id, mailbox_id: mailbox.id, event_type: 'accepted', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `acc-4-${ts}`, occurred_at: fortyFiveDaysAgoIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent4.id, campaign_id: campB.id, lead_id: hvacLead4.id, mailbox_id: mailbox.id, event_type: 'delivered', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `del-4-${ts}`, occurred_at: fortyFiveDaysAgoIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent4.id, campaign_id: campB.id, lead_id: hvacLead4.id, mailbox_id: mailbox.id, event_type: 'opened', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `opn-4-${ts}`, occurred_at: fortyFiveDaysAgoIso });
    await addEv({ organization_id: org.id, scheduled_email_id: sent4.id, campaign_id: campB.id, lead_id: hvacLead4.id, mailbox_id: mailbox.id, event_type: 'replied', email_step: 1, is_unique: true, is_automated: false, idempotency_key: `rep-4-${ts}`, occurred_at: fortyFiveDaysAgoIso });

    // Conversations:
    // - conv1: Marcus Vance -> 'Meeting request' (must count in meetingsRequested + positiveReplies, NOT meetingsBooked!)
    // - conv2: Rachel Dunn -> 'Out of office' (must NOT count in humanReplies)
    // - conv4: Tina Brooks -> 'Not interested' (45 days ago -> negativeReplies)
    const conv1Base = await db.findOrCreateConversation(org.id, {
      campaign_id: campA.id,
      lead_id: hvacLead.id,
      mailbox_id: mailbox.id,
      scheduled_email_id: sent1A.id,
      prospect_email: hvacLead.email,
      prospect_name: 'Marcus Vance',
      subject: 'Re: Marcus, quick note for Apex Air',
    });
    const conv1 = (await db.updateConversation(org.id, conv1Base.id, {
      classification: 'Meeting request',
      last_message_at: todayIso,
    }))!;
    const conv2Base = await db.findOrCreateConversation(org.id, {
      campaign_id: campA.id,
      lead_id: hvacLead2.id,
      mailbox_id: mailbox.id,
      scheduled_email_id: sent2.id,
      prospect_email: hvacLead2.email,
      prospect_name: 'Rachel Dunn',
      subject: 'Automatic reply: Out of office',
    });
    const conv2 = (await db.updateConversation(org.id, conv2Base.id, {
      classification: 'Out of office',
      last_message_at: tenDaysAgoIso,
    }))!;
    const conv4Base = await db.findOrCreateConversation(org.id, {
      campaign_id: campB.id,
      lead_id: hvacLead4.id,
      mailbox_id: mailbox.id,
      scheduled_email_id: sent4.id,
      prospect_email: hvacLead4.email,
      prospect_name: 'Tina Brooks',
      subject: 'Re: Canyon Air follow up',
    });
    const conv4 = (await db.updateConversation(org.id, conv4Base.id, {
      classification: 'Not interested',
      last_message_at: fortyFiveDaysAgoIso,
    }))!;
    assert(conv1 && conv2 && conv4);

    // =========================================================
    // 4. Boot Live HTTP Server & Verify API Endpoints
    // =========================================================
    checkpointSqlite();
    fs.copyFileSync(dbPathDirect, dbPathHttp);
    const port = await getFreePort();
    const httpBaseUrl = `http://127.0.0.1:${port}`;
    serverHandle = spawnGlideServer({
      PORT: String(port),
      GLIDE_DB_PATH: dbPathHttp,
      GLIDE_TEST_MODE: '1',
      GLIDE_FORCE_CALIBRATION: '1',
      GLIDE_SMTP_DRY_RUN: '1',
      ENCRYPTION_KEY: encKey,
      SESSION_SECRET: sessSecret,
      EMAIL_WEBHOOK_SECRET: webhookSecret,
      APP_URL: httpBaseUrl,
    });
    await waitForHealth(httpBaseUrl);

    const loginRes = await fetch(`${httpBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@glideupgrade.local', password: 'StrongPass123!' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = (await loginRes.json()) as { token: string };
    const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 4a. Pre-send email editing + sent immutability guard
    const editPendingRes = await fetch(`${httpBaseUrl}/api/scheduled-emails/${pendingEmail.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        subject: 'Marcus, updated pre-send subject',
        body: 'Hi Marcus,\n\nEdited pre-send body copy for Apex Air & Heating.',
      }),
    });
    assert.equal(editPendingRes.status, 200, 'Editing a pending scheduled email must succeed with 200');
    const editPendingJson = (await editPendingRes.json()) as { email: { subject: string; body: string } };
    assert.equal(editPendingJson.email.subject, 'Marcus, updated pre-send subject');
    assert(editPendingJson.email.body.includes('Edited pre-send body copy'));

    const editSentRes = await fetch(`${httpBaseUrl}/api/scheduled-emails/${sent1A.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        subject: 'Attempted overwrite of sent email',
        body: 'Should be rejected',
      }),
    });
    assert.equal(editSentRes.status, 409, 'Sent scheduled email must be immutable and return 409');
    const editSentJson = (await editSentRes.json()) as { code?: string };
    assert.equal(editSentJson.code, 'EMAIL_IMMUTABLE');
    console.log('[PASS] 3. Pre-send scheduled email editing & 409 sent-immutability protection verified');

    // 4b. Verify Analytics Math (All Time) BEFORE explicit meeting booking
    // Totals across campA + campB:
    //   accepted/sent = 5 (sent1A, sent1B, sent2, sent3, sent4)
    //   confirmedDelivered = 4 (sent1A, sent1B, sent2, sent4) -> deliveryRate = 4/5 * 100 = 80.0%
    //   hardBounces = 1 (sent3) -> bounceRate = 1/5 * 100 = 20.0%
    //   eligibleDeliveredEmails = 4
    //   uniqueOpensEstimated = 2 (sent1A, sent4) -> openRate = 2/4 * 100 = 50.0%
    //   eligibleDeliveredRecipients = 3 unique non-bounced leads (hvacLead, hvacLead2, hvacLead4)
    //   humanReplies = 2 unique recipients (hvacLead, hvacLead4; hvacLead2 OOO excluded; sent1A+sent1B deduplicated to 1 recipient!)
    //   replyRate = 2/3 * 100 = 66.7%
    //   positiveReplies = 1 (hvacLead Meeting request) -> positiveReplyRate = 1/3 * 100 = 33.3%
    //   negativeReplies = 1 (hvacLead4 Not interested)
    //   meetingsRequested = 1, meetingsBooked = 0 -> meetingBookingRate = 0%
    const ovAllRes = await fetch(`${httpBaseUrl}/api/analytics/overview?range=all&fresh=1`, { headers: authHeaders });
    assert.equal(ovAllRes.status, 200);
    const ovAll = (await ovAllRes.json()) as {
      formulaDefinitions: Record<string, string>;
      kpis: {
        emailsSent: number;
        emailsDeliveredConfirmed: number;
        hardBounces: number;
        softBounces: number;
        uniqueOpensEstimated: number;
        humanReplies: number;
        autoRepliesOoo: number;
        positiveReplies: number;
        negativeReplies: number;
        meetingsRequested: number;
        meetingsBooked: number;
        eligibleDeliveredEmails: number;
        eligibleDeliveredRecipients: number;
        deliveryRate: number;
        bounceRate: number;
        openRate: number;
        replyRate: number;
        positiveReplyRate: number;
        meetingBookingRate: number;
      };
      campaignBreakdown: Array<Record<string, unknown>>;
    };
    assert(ovAll.formulaDefinitions.deliveryRate && ovAll.formulaDefinitions.meetingBookingRate);
    assert.equal(ovAll.kpis.emailsSent, 5);
    assert.equal(ovAll.kpis.emailsDeliveredConfirmed, 4);
    assert.equal(ovAll.kpis.hardBounces, 1);
    assert.equal(ovAll.kpis.softBounces, 1);
    assert.equal(ovAll.kpis.deliveryRate, 80);
    assert.equal(ovAll.kpis.bounceRate, 20);
    assert.equal(ovAll.kpis.eligibleDeliveredEmails, 4);
    assert.equal(ovAll.kpis.openRate, 50);
    assert.equal(ovAll.kpis.eligibleDeliveredRecipients, 3);
    assert.equal(ovAll.kpis.humanReplies, 2, 'Multi-step sends to 1 recipient + OOO exclusion must yield 2 unique human replies');
    assert.equal(ovAll.kpis.autoRepliesOoo, 1);
    assert.equal(ovAll.kpis.replyRate, 66.7);
    assert.equal(ovAll.kpis.positiveReplies, 1);
    assert.equal(ovAll.kpis.negativeReplies, 1);
    assert.equal(ovAll.kpis.positiveReplyRate, 33.3);
    assert.equal(ovAll.kpis.meetingsRequested, 1);
    assert.equal(ovAll.kpis.meetingsBooked, 0, 'Meeting request classification must NEVER auto-increment meetingsBooked');
    assert.equal(ovAll.kpis.meetingBookingRate, 0);
    assert.equal(ovAll.campaignBreakdown.length, 2);

    // 4c. Explicit Meeting Booking & Unmark Sync
    const bookRes = await fetch(`${httpBaseUrl}/api/inbox/conversations/${conv1.id}/meeting`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ booked: true, notes: 'Estimate set for Thursday 2pm' }),
    });
    assert.equal(bookRes.status, 200);
    const bookJson = (await bookRes.json()) as { conversation: { meeting_booked: boolean; meeting_notes: string } };
    assert.equal(bookJson.conversation.meeting_booked, true);
    assert.equal(bookJson.conversation.meeting_notes, 'Estimate set for Thursday 2pm');

    const ovAfterBook = await (await fetch(`${httpBaseUrl}/api/analytics/overview?range=all&fresh=1`, { headers: authHeaders })).json() as typeof ovAll;
    assert.equal(ovAfterBook.kpis.meetingsBooked, 1, 'Explicit meeting booking must increment meetingsBooked to 1');
    assert.equal(ovAfterBook.kpis.meetingBookingRate, 33.3);

    const unbookRes = await fetch(`${httpBaseUrl}/api/inbox/conversations/${conv1.id}/meeting`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ booked: false, notes: 'Prospect rescheduled' }),
    });
    assert.equal(unbookRes.status, 200);
    const ovAfterUnbook = await (await fetch(`${httpBaseUrl}/api/analytics/overview?range=all&fresh=1`, { headers: authHeaders })).json() as typeof ovAll;
    assert.equal(ovAfterUnbook.kpis.meetingsBooked, 0, 'Unmarking booked meeting must remove meeting_booked event and drop count to 0');
    assert.equal(ovAfterUnbook.kpis.meetingBookingRate, 0);

    // Re-book for date-range checks below
    await fetch(`${httpBaseUrl}/api/inbox/conversations/${conv1.id}/meeting`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ booked: true, notes: 'Confirmed slot' }),
    });

    // 4d. Date Range Filtering: today, 7d, 30d, custom (both /api/analytics/overview and /api/campaigns/:id/analytics)
    // - today / 7d: only today events (sent1A, sent1B, sent3 => sent=3, delivered=2, bounces=1, humanReplies=1, meetingsBooked=1)
    const ovToday = await (await fetch(`${httpBaseUrl}/api/analytics/overview?range=today&fresh=1`, { headers: authHeaders })).json() as typeof ovAll;
    assert.equal(ovToday.kpis.emailsSent, 3, 'range=today must include only today sends (sent1A, sent1B, sent3)');
    assert.equal(ovToday.kpis.emailsDeliveredConfirmed, 2);
    assert.equal(ovToday.kpis.hardBounces, 1);
    assert.equal(ovToday.kpis.humanReplies, 1);
    assert.equal(ovToday.kpis.meetingsBooked, 1);

    const ov7d = await (await fetch(`${httpBaseUrl}/api/analytics/overview?range=7d&fresh=1`, { headers: authHeaders })).json() as typeof ovAll;
    assert.equal(ov7d.kpis.emailsSent, 3, 'range=7d must exclude 10d and 45d events');

    // - 30d: today (3) + 10d ago (1 sent2) = 4 sent, excludes 45d ago sent4!
    const ov30d = await (await fetch(`${httpBaseUrl}/api/analytics/overview?range=30d&fresh=1`, { headers: authHeaders })).json() as typeof ovAll;
    assert.equal(ov30d.kpis.emailsSent, 4, 'range=30d must include today + 10d sends and exclude 45d send');
    assert.equal(ov30d.kpis.autoRepliesOoo, 1);
    assert.equal(ov30d.kpis.negativeReplies, 0, '45d negative reply must be excluded in 30d view');

    // - custom around 45d ago only -> captures sent4 (1 sent, 1 delivered, 1 open, 1 negative reply)
    const customDay = fortyFiveDaysAgoIso.slice(0, 10);
    const ovCustom = await (
      await fetch(`${httpBaseUrl}/api/analytics/overview?range=custom&startDate=${customDay}&endDate=${customDay}&fresh=1`, {
        headers: authHeaders,
      })
    ).json() as typeof ovAll;
    assert.equal(ovCustom.kpis.emailsSent, 1, 'Custom date range around 45d ago must isolate sent4');
    assert.equal(ovCustom.kpis.emailsDeliveredConfirmed, 1);
    assert.equal(ovCustom.kpis.negativeReplies, 1);
    assert.equal(ovCustom.kpis.meetingsBooked, 0);

    // - Campaign-level analytics date filtering (/api/campaigns/:id/analytics)
    const campA30dRes = await fetch(`${httpBaseUrl}/api/campaigns/${campA.id}/analytics?range=7d`, { headers: authHeaders });
    assert.equal(campA30dRes.status, 200);
    const campA7d = (await campA30dRes.json()) as {
      totals: {
        accepted: number;
        confirmedDelivered: number;
        hardBounces: number;
        humanReplies: number;
        meetingsBooked: number;
        replyRate: number;
        meetingBookingRate: number;
      };
    };
    assert.equal(campA7d.totals.accepted, 3);
    assert.equal(campA7d.totals.confirmedDelivered, 2);
    assert.equal(campA7d.totals.hardBounces, 1);
    assert.equal(campA7d.totals.humanReplies, 1);
    assert.equal(campA7d.totals.meetingsBooked, 1);
    assert.equal(campA7d.totals.replyRate, 100);
    assert.equal(campA7d.totals.meetingBookingRate, 100);
    console.log('[PASS] 4. DB-event analytics, unique-recipient reply denominator, explicit meeting booking & date-range filtering verified');

    // =========================================================
    // 5. Non-Destructive GLIDE Offer Playbook Sync (Preserves Custom KB)
    // =========================================================
    const syncRes = await fetch(`${httpBaseUrl}/api/knowledge/apply-glide-offer`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      added: number;
      updated: number;
      preservedCustom: number;
      entries: Array<{ id: string; title: string; content: string }>;
    };
    assert.equal(syncJson.ok, true);
    assert(syncJson.preservedCustom >= 1, 'Custom KB entry must be preserved');
    assert(
      syncJson.entries.some((e) => e.id === customKb.id && e.title === 'Custom Regional HVAC Pricing Policy'),
      'Custom KB entry content must remain untouched'
    );
    assert(
      syncJson.entries.some(
        (e) =>
          e.title === 'GLIDE Media — Company Overview & Core Positioning' &&
          /3-5 additional estimate appointments/i.test(e.content) &&
          /online presence/i.test(e.content)
      ),
      'Updated GLIDE HVAC & Online Presence playbooks must be present'
    );
    console.log('[PASS] 5. Non-destructive GLIDE offer playbook sync verified with custom KB preserved');
    console.log('\nALL UPGRADE ANALYTICS & OFFER E2E CHECKS PASSED');
  } finally {
    setTestAiProvider(null);
    if (serverHandle) {
      await serverHandle.stop();
    }
    await new Promise<void>((resolve) => siteServer.close(() => resolve()));
    cleanupDbFiles(dbPathDirect);
    cleanupDbFiles(dbPathHttp);
    cleanupDbFiles(dbPathMigrationCopy);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
