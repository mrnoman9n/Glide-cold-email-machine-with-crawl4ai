import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glide-offer-test-'));
const testDbPath = path.join(tmpDir, 'glide-offer-test.db');

process.env.GLIDE_DB_PATH = testDbPath;
process.env.GLIDE_TEST_MODE = '1';
process.env.GLIDE_FORCE_CALIBRATION = '1';
process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function createLegacySeedDb(dbPath: string): { orgAutoId: string; orgCustomId: string } {
  const preDb = new Database(dbPath);
  const now = new Date().toISOString();
  const orgAutoId = 'org-auto-upgrade';
  const orgCustomId = 'org-custom-preserve';

  preDb.exec(`
    CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE users (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, full_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'owner', created_at TEXT NOT NULL);
    CREATE TABLE ai_agents (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', is_enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, UNIQUE (organization_id, slug));
    CREATE TABLE agent_configurations (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, agent_id TEXT NOT NULL UNIQUE, provider TEXT NOT NULL DEFAULT 'auto', model TEXT NOT NULL, fallback_provider TEXT NOT NULL DEFAULT 'auto', fallback_model TEXT NOT NULL DEFAULT 'gemini-3.1-flash-lite', key_pool_mode TEXT NOT NULL DEFAULT 'all_eligible', assigned_key_ids TEXT NOT NULL DEFAULT '[]', max_retries INTEGER NOT NULL DEFAULT 2, retry_backoff_ms INTEGER NOT NULL DEFAULT 1200, last_model_check_status TEXT NOT NULL DEFAULT 'unverified', last_model_checked_at TEXT, system_instructions TEXT NOT NULL, temperature REAL NOT NULL DEFAULT 0.4, thinking_level TEXT NOT NULL DEFAULT 'LOW', active_version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
    CREATE TABLE prompt_versions (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, agent_id TEXT NOT NULL, version_number INTEGER NOT NULL, model TEXT NOT NULL, system_instructions TEXT NOT NULL, temperature REAL NOT NULL DEFAULT 0.4, change_note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT 'system', created_at TEXT NOT NULL);
    CREATE TABLE knowledge_base (id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', chunk_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);

  preDb.prepare('INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)').run(orgAutoId, 'Auto Org', now);
  preDb.prepare('INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)').run(orgCustomId, 'Custom Org', now);

  const legacyV3Copy = `You are an elite B2B Cold Email Copywriter writing for GLIDE Media.
- For HVAC & compatible home-service prospects, combine GLIDE's expanded offer naturally:
  1) Getting 3-5 additional estimate appointments...
HYPER-PERSONALIZED 7-STEP FLOW & 5-PART GLIDE EMAIL STRUCTURE (weave naturally into crisp prose, NOT numbered headers):`;

  const legacyV2Qc = `You are the Quality Control Editor and A/B Decision Engine for GLIDE AI.
1. Business-specific intelligence & zero template swaps: Must match...
2. Honest offer framing & zero guarantees: When pitching GLIDE's 3-5 additional estimate appointments with nothing upfront for HVAC prospects...`;

  const insertAgent = (orgId: string, slug: string, ver: number, instr: string, createdBy: string) => {
    const aId = `${orgId}-${slug}`;
    preDb
      .prepare('INSERT INTO ai_agents (id, organization_id, slug, name, description, is_enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
      .run(aId, orgId, slug, slug, 'old desc', now);
    preDb
      .prepare(
        'INSERT INTO agent_configurations (id, organization_id, agent_id, model, system_instructions, active_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(`${aId}-cfg`, orgId, aId, 'gemini-4-hydrogen', instr, ver, now);
    preDb
      .prepare(
        'INSERT INTO prompt_versions (id, organization_id, agent_id, version_number, model, system_instructions, temperature, change_note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 0.4, ?, ?, ?)'
      )
      .run(`${aId}-ver`, orgId, aId, ver, 'gemini-4-hydrogen', instr, 'legacy', createdBy, now);
  };

  // Org A: unedited system prompts at v3 / v2 (must upgrade automatically!)
  insertAgent(orgAutoId, 'copywriter', 3, legacyV3Copy, 'system');
  insertAgent(orgAutoId, 'quality_control', 2, legacyV2Qc, 'system');

  // Org B: user-edited prompt (must NEVER be overwritten!)
  const customPrompt = 'CUSTOM AGENCY PROMPT: Always use our private workshop script and never overwrite this.';
  insertAgent(orgCustomId, 'copywriter', 3, customPrompt, 'user-owner-1');

  // Seed legacy v1 KB entry + custom KB entry
  preDb
    .prepare('INSERT INTO knowledge_base (id, organization_id, title, category, content, status, chunk_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
    .run(
      'kb-legacy-overview',
      orgAutoId,
      'GLIDE Media — Company Overview & Core Positioning',
      'positioning',
      'GLIDE Media builds practical after-hours call answering for local contractors.',
      'ready',
      now,
      now
    );
  preDb
    .prepare('INSERT INTO knowledge_base (id, organization_id, title, category, content, status, chunk_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
    .run(
      'kb-custom-edited',
      orgCustomId,
      'GLIDE Media — Company Overview & Core Positioning',
      'positioning',
      'Custom user positioning override that must stay intact forever.',
      'ready',
      now,
      now
    );

  preDb.close();
  return { orgAutoId, orgCustomId };
}

async function run() {
  const { orgAutoId, orgCustomId } = createLegacySeedDb(testDbPath);

  // Import after seeding DB and setting env
  const { db } = await import('../server/db.ts');
  const { DEFAULT_AGENTS } = await import('../server/seedDefaults.ts');
  const { generateAndScoreVariations, setTestAiProvider } = await import('../server/ai.ts');

  // 1. Verify non-destructive prompt & KB upgrades on startup
  const autoAgents = await db.listAgentsWithConfigs(orgAutoId);
  const autoCopy = autoAgents.find((a) => a.slug === 'copywriter')!;
  const autoQc = autoAgents.find((a) => a.slug === 'quality_control')!;
  const defaultCopy = DEFAULT_AGENTS.find((a) => a.slug === 'copywriter')!;
  const defaultQc = DEFAULT_AGENTS.find((a) => a.slug === 'quality_control')!;

  assert.equal(autoCopy.config.active_version, 4, 'Unedited v3 system copywriter prompt must upgrade to v4');
  assert.equal(autoCopy.config.system_instructions, defaultCopy.system_instructions);
  assert.equal(autoQc.config.active_version, 3, 'Unedited v2 system quality_control prompt must upgrade to v3');
  assert.equal(autoQc.config.system_instructions, defaultQc.system_instructions);

  const customAgents = await db.listAgentsWithConfigs(orgCustomId);
  const customCopy = customAgents.find((a) => a.slug === 'copywriter')!;
  assert.equal(customCopy.config.active_version, 3, 'Manually edited prompt must stay at v3');
  assert(customCopy.config.system_instructions.includes('CUSTOM AGENCY PROMPT'), 'User-edited prompt must be preserved');

  const autoKb = await db.listKnowledge(orgAutoId);
  const upgradedKb = autoKb.find((k) => k.title === 'GLIDE Media — Company Overview & Core Positioning')!;
  assert(
    upgradedKb.content.includes('NOT exclusively an AI receptionist agency'),
    'Unedited legacy KB entry must upgrade to multi-service GLIDE positioning'
  );

  const customKb = await db.listKnowledge(orgCustomId);
  const preservedKb = customKb.find((k) => k.title === 'GLIDE Media — Company Overview & Core Positioning')!;
  assert.equal(
    preservedKb.content,
    'Custom user positioning override that must stay intact forever.',
    'Custom-edited KB entry must be preserved untouched'
  );
  console.log('[PASS] 1. Non-destructive DB prompt (v1-v3) & KB upgrades verified while preserving user edits');

  // 2. Verify Campaign Offer Strategy persistence, update & duplication
  const createdCamp = await db.createCampaign(orgAutoId, {
    name: 'HVAC Growth Experiment — Auto Angle',
    status: 'draft',
    target_audience: 'US HVAC Owners',
    offer_strategy: {
      offer_angle: 'auto',
      primary_offer:
        "I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?",
      secondary_offer: 'Tighten online presence & website estimate flow where relevant',
      services_to_emphasize: ['Estimate Appointment Generation (3–5 Estimates, $0 Upfront)', 'Website Design & Improvement'],
      services_to_avoid: ['AI-Powered Receptionist', 'Missed-Call Recovery'],
      value_proposition: 'Multi-service HVAC growth focused on estimate appointments and digital credibility.',
      cta_style: 'Low-pressure open question (no calendar link push)',
      offer_messaging: 'Keep copy concise and strictly exclude AI receptionist or missed-call mentions.',
    },
  });

  const fetchedCamp = await db.getCampaign(orgAutoId, createdCamp.id);
  assert(fetchedCamp?.offer_strategy);
  assert.equal(fetchedCamp.offer_strategy.offer_angle, 'auto');
  assert.deepEqual(fetchedCamp.offer_strategy.services_to_avoid, ['AI-Powered Receptionist', 'Missed-Call Recovery']);

  const updatedCamp = await db.updateCampaign(orgAutoId, createdCamp.id, {
    offer_strategy: {
      ...fetchedCamp.offer_strategy,
      offer_angle: 'website_improvement',
    },
  });
  assert.equal(updatedCamp?.offer_strategy?.offer_angle, 'website_improvement');

  const duplicatedCamp = await db.duplicateCampaign(orgAutoId, createdCamp.id);
  assert.equal(duplicatedCamp?.offer_strategy?.offer_angle, 'website_improvement');
  assert.deepEqual(duplicatedCamp?.offer_strategy?.services_to_avoid, ['AI-Powered Receptionist', 'Missed-Call Recovery']);
  console.log('[PASS] 2. Campaign Offer Strategy persistence, update, and duplication verified');

  // 3. Verify Dynamic Multi-Angle Prompts + Generated Outputs + QC Rules
  const capturedPrompts: Array<{ scenario: string; systemInstruction: string; copyPrompt: string; qcPrompt: string }> = [];
  let currentScenario = '';
  let injectViolationMode: 'none' | 'avoided_service' | 'guarantee' = 'none';

  setTestAiProvider(async ({ agentSlug, prompt, systemInstruction }) => {
    if (agentSlug === 'copywriter') {
      capturedPrompts.push({
        scenario: currentScenario,
        systemInstruction,
        copyPrompt: prompt,
        qcPrompt: '',
      });

      if (injectViolationMode === 'avoided_service') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Forbidden Leak',
              chosen_strategy: 'revenue_leakage_hypothesis',
              subject: 'Northwind HVAC missed calls',
              body: `Hi Sam,\n\nSaw Northwind HVAC serves Austin homeowners. Our AI receptionist answers after-hours calls so you never lose a lead.\n\nOpen to a quick look?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Clean Fallback',
              chosen_strategy: 'appointment_conversion',
              subject: 'question about Northwind HVAC',
              body: `Hi Sam,\n\nSaw Northwind HVAC handles AC replacements and seasonal tune-ups across Austin.\n\nI'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?`,
            },
            {
              variation_index: 3,
              variant_code: 'C',
              angle_name: 'Short Check',
              chosen_strategy: 'direct_proposition',
              subject: 'quick question',
              body: `Hi Sam,\n\nNoticed Northwind HVAC focuses on residential cooling installs in Austin. I'd love to test helping you get 3–5 additional estimate appointments over the next couple of days with nothing upfront. Worth exploring?`,
            },
          ],
        });
      }

      if (injectViolationMode === 'guarantee') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Guarantee Leak',
              chosen_strategy: 'direct_proposition',
              subject: 'Northwind HVAC estimate slots',
              body: `Hi Sam,\n\nWe guarantee 5 new HVAC estimate appointments in 48 hours for Northwind HVAC with zero risk.\n\nCan we get started?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Honest Offer',
              chosen_strategy: 'appointment_conversion',
              subject: 'question about Northwind HVAC',
              body: `Hi Sam,\n\nSaw Northwind HVAC handles residential AC replacements in Austin. I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?`,
            },
          ],
        });
      }

      if (currentScenario === 'angle_d_website') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Website Improvement',
              chosen_strategy: 'customer_experience_improvement',
              subject: 'BlueRidge HVAC estimate page',
              body: `Hi Derek,\n\nHad a look at BlueRidge HVAC's site and noticed your furnace and heat-pump pages send visitors to a multi-field contact page that's tough to navigate on mobile.\n\nMaking it quicker for local homeowners to request an estimate right from those service pages could help turn more existing traffic into booked jobs without changing how your team runs.\n\nWould you be open to a couple of practical suggestions we noticed?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Website UX',
              chosen_strategy: 'business_observation',
              subject: 'Derek, quick site note',
              body: `Hi Derek,\n\nSaw BlueRidge HVAC covers heat pumps and ductwork in Charlotte, though the estimate button on your main page sits below the fold on mobile.\n\nTightening that flow usually makes it much easier for urgent homeowners to request a quote. Worth a quick look?`,
            },
            {
              variation_index: 3,
              variant_code: 'C',
              angle_name: 'Short Site Hook',
              chosen_strategy: 'curiosity_driven',
              subject: 'quick thought?',
              body: `Hi Derek,\n\nSpotted a small mobile friction point on BlueRidge HVAC's quote request flow. Happy to send over two quick ideas to make requesting estimates easier if you're open?`,
            },
          ],
        });
      }

      if (currentScenario === 'angle_b_online_presence') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Online Presence',
              chosen_strategy: 'business_observation',
              subject: 'question about Ironwood Heating',
              body: `Hi Rachel,\n\nTook a look at Ironwood Heating & Cooling's site—your residential AC and indoor air quality work in Columbus is solid, though I didn't see active social links or recent project proof connected to the site.\n\nWhen homeowners compare two local HVAC contractors side by side, tightening up online credibility and social visibility often tips who gets the estimate call.\n\nOpen to seeing a few straightforward ways we could strengthen that presence?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Digital Credibility',
              chosen_strategy: 'operational_opportunity',
              subject: 'Rachel, Ironwood online visibility',
              body: `Hi Rachel,\n\nSaw Ironwood Heating & Cooling focuses on residential AC service in Columbus, with no social profiles linked from the homepage.\n\nBuilding out stronger social and local credibility alongside your site can help convert more comparison shoppers into estimate requests. Worth exploring?`,
            },
            {
              variation_index: 3,
              variant_code: 'C',
              angle_name: 'Short Social Check',
              chosen_strategy: 'curiosity_driven',
              subject: 'Ironwood online presence',
              body: `Hi Rachel,\n\nNoticed Ironwood Heating & Cooling isn't linking active social channels on your site yet. Open to a couple of quick ideas for boosting homeowner trust before they book?`,
            },
          ],
        });
      }

      if (currentScenario === 'angle_c_missed_calls') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Missed-Call Recovery',
              chosen_strategy: 'revenue_leakage_hypothesis',
              subject: 'Beacon Air after-hours calls',
              body: `Hi Carlos,\n\nSaw Beacon Air advertises 24/7 emergency AC repair in Tampa, which usually means urgent calls keep coming in after the front desk wraps up.\n\nWe help HVAC teams recover missed and after-hours calls with an AI receptionist that captures customer details and books estimates instead of sending callers to voicemail.\n\nWould you be open to seeing how that would fit Beacon Air?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Call Capture',
              chosen_strategy: 'operational_opportunity',
              subject: 'Carlos — Beacon Air call intake',
              body: `Hi Carlos,\n\nNoticed Beacon Air handles emergency cooling calls across Tampa. When multiple lines ring or techs are out after 5 PM, missed calls often go straight to the next contractor.\n\nOpen to exploring a low-friction missed-call recovery setup?`,
            },
          ],
        });
      }

      if (currentScenario === 'step2_followup') {
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Website Improvement Follow-up',
              chosen_strategy: 'customer_experience_improvement',
              subject: 'Re: BlueRidge HVAC estimate page',
              body: `Hi Derek,\n\nJust circling back on my note about BlueRidge HVAC's mobile quote page—happy to share a brief breakdown of the two form tweaks that usually lift estimate requests without touching your current dispatch setup.\n\nOpen to taking a quick look?`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Website Follow-up',
              chosen_strategy: 'business_observation',
              subject: 'Re: BlueRidge HVAC estimate page',
              body: `Hi Derek,\n\nFollowing up briefly—if tightening the estimate request flow on BlueRidge HVAC's mobile pages is on your radar this quarter, I'd be glad to send over the exact two changes. Worth a quick look?`,
            },
          ],
        });
      }

      // Default: angle_a_estimates (clean site, no glaring digital gap -> primary tested offer)
      return JSON.stringify({
        variations: [
          {
            variation_index: 1,
            variant_code: 'A',
            angle_name: 'More Estimate Appointments',
            chosen_strategy: 'direct_proposition',
            subject: 'question about Summit Climate',
            body: `Hi Jordan,\n\nSaw Summit Climate Services has a clean site and strong local coverage for heat pump and AC installs in Denver.\n\nI'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. If helpful, we can also tighten a couple of online presence touchpoints as we go.\n\nWould you be open to exploring that?`,
          },
          {
            variation_index: 2,
            variant_code: 'B',
            angle_name: 'Estimate Opportunity',
            chosen_strategy: 'appointment_conversion',
            subject: 'Jordan, Summit Climate estimates',
            body: `Hi Jordan,\n\nNoticed Summit Climate Services focuses on high-efficiency HVAC replacements around Denver.\n\nWe're currently testing an offer to help local HVAC teams add 3–5 estimate appointments over the next couple of days with nothing upfront. Would you be open to exploring how that could work for you?`,
          },
          {
            variation_index: 3,
            variant_code: 'C',
            angle_name: 'Short Offer Loop',
            chosen_strategy: 'curiosity_driven',
            subject: 'quick question',
            body: `Hi Jordan,\n\nI'd love to help Summit Climate Services pick up 3–5 additional estimate appointments over the next couple of days with nothing upfront. Open to exploring that?`,
          },
        ],
      });
    }

    if (agentSlug === 'quality_control') {
      const lastCaptured = capturedPrompts[capturedPrompts.length - 1];
      if (lastCaptured) lastCaptured.qcPrompt = prompt;
      return JSON.stringify({
        selected_variation_index: injectViolationMode === 'none' ? 1 : 2,
        decision_rationale:
          injectViolationMode === 'none'
            ? 'Selected Variant A for strongest alignment with verified research and campaign offer strategy.'
            : 'Variant 1 violated offer guardrails; selected compliant Variant 2.',
        evaluations: [
          {
            variation_index: 1,
            score: injectViolationMode === 'none' ? 91 : 85,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Scored by QC.',
            breakdown: {
              personalization: 90,
              research_accuracy: 92,
              relevance: 91,
              natural_language: 90,
              subject_quality: 90,
              clarity: 91,
              value_proposition: 90,
              cta_quality: 90,
              spam_risk_safety: 95,
              compliance: 95,
            },
          },
          {
            variation_index: 2,
            score: 88,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Compliant alternative.',
            breakdown: {
              personalization: 88,
              research_accuracy: 88,
              relevance: 88,
              natural_language: 88,
              subject_quality: 87,
              clarity: 89,
              value_proposition: 88,
              cta_quality: 88,
              spam_risk_safety: 95,
              compliance: 95,
            },
          },
          {
            variation_index: 3,
            score: 84,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Concise variant C.',
          },
        ],
      });
    }

    return '{}';
  });

  const autoCampaign = await db.createCampaign(orgAutoId, {
    name: 'Dynamic Auto-Angle HVAC Outreach',
    status: 'active',
    target_audience: 'US HVAC Owners',
    offer_strategy: {
      offer_angle: 'auto',
      primary_offer:
        "I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?",
      secondary_offer: 'Online presence improvement when relevant',
      services_to_emphasize: [],
      services_to_avoid: [],
      value_proposition: 'Multi-service HVAC business growth and automation.',
      cta_style: 'Low-pressure open question',
      offer_messaging: '',
    },
  });

  const sequences = await db.listCampaignSequences(orgAutoId, autoCampaign.id);
  const step1 = sequences.find((s) => s.step_number === 1)!;
  const step2 = sequences.find((s) => s.step_number === 2)!;

  const baseResearch = {
    id: 'res-1',
    organization_id: orgAutoId,
    lead_id: 'lead-1',
    business_positioning: 'Residential HVAC',
    operational_challenges: [],
    recommended_framework: 'A' as const,
    recommended_reason: 'Evidence-based fit',
    confidence_score: 82,
    source_urls: ['https://example-hvac.test'],
    raw_markdown: '',
    is_partial: false,
    research_depth: 'standard' as const,
    supporting_evidence: [],
    contradictions: [],
    unknown_fields: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  // Scenario A: Clean site -> Angle A (Estimate Appointments)
  currentScenario = 'angle_a_estimates';
  const leadA = (
    await db.createLead(orgAutoId, {
      first_name: 'Jordan',
      email: 'jordan@summitclimate.test',
      company_name: 'Summit Climate Services',
      industry: 'HVAC',
      location: 'Denver, CO',
      website: 'https://summitclimate.test',
    })
  ).lead;
  const resA = await generateAndScoreVariations(orgAutoId, {
    lead: leadA,
    campaign: autoCampaign,
    step: step1,
    previousEmails: [],
    research: {
      ...baseResearch,
      lead_id: leadA.id,
      company_overview: 'Summit Climate Services provides heat pump and AC installations in Denver.',
      main_services: ['Heat Pump Installation', 'AC Replacement', 'Seasonal Maintenance'],
      target_audience: 'Denver homeowners',
      website_observations: ['Modern responsive website with clear estimate request page and linked Facebook/Instagram'],
      bottleneck_hypotheses: ['Growing homeowner estimate volume during shoulder season'],
      opportunities: ['Add 3-5 incremental estimate appointments with zero upfront risk'],
      personalization_angles: ['Denver heat pump & AC installation demand'],
      verified_facts: ['Serves Denver, CO', 'Linked Facebook and Instagram on header'],
      business_profile: {
        verified_business_name: 'Summit Climate Services',
        official_website: 'https://summitclimate.test',
        location: 'Denver, CO',
        service_areas: ['Denver'],
        customer_focus: 'residential',
        decision_maker: { name: 'Jordan', role: 'Owner', email: '', source: '' },
        direct_phone: '303-555-0140',
        public_email: 'info@summitclimate.test',
        website_contact_forms: ['Online Schedule Form'],
        booking_or_chat_tools: ['Housecall Pro'],
        hours_or_emergency_coverage: 'Mon-Sat 7am-7pm',
        social_links: ['https://facebook.com/summitclimate', 'https://instagram.com/summitclimate'],
        gbp_presence: 'Active Google Business Profile',
        review_signals: ['4.9 stars (210 reviews)'],
        online_presence_signals: ['HTTPS enabled', 'Mobile viewport present'],
      },
    },
  });
  const exampleA = resA.find((v) => v.is_selected)!;
  assert(!/ai receptionist/i.test(exampleA.body), 'Angle A email must NOT force AI receptionist');
  assert(/nothing upfront/i.test(exampleA.body), 'Angle A email should present the $0 upfront estimate offer');

  // Scenario B: Weak social / online presence -> Angle B
  currentScenario = 'angle_b_online_presence';
  const leadB = (
    await db.createLead(orgAutoId, {
      first_name: 'Rachel',
      email: 'rachel@ironwoodheating.test',
      company_name: 'Ironwood Heating & Cooling',
      industry: 'HVAC',
      location: 'Columbus, OH',
      website: 'https://ironwoodheating.test',
    })
  ).lead;
  const resB = await generateAndScoreVariations(orgAutoId, {
    lead: leadB,
    campaign: autoCampaign,
    step: step1,
    previousEmails: [],
    research: {
      ...baseResearch,
      lead_id: leadB.id,
      company_overview: 'Ironwood Heating & Cooling provides residential AC and indoor air quality services in Columbus.',
      main_services: ['AC Repair', 'Indoor Air Quality'],
      target_audience: 'Columbus homeowners',
      website_observations: ['No social media profiles linked; thin online visibility signals'],
      bottleneck_hypotheses: ['Homeowners comparing contractors see minimal social credibility'],
      opportunities: ['Strengthen online presence and social credibility'],
      personalization_angles: ['Columbus AC and indoor air quality positioning'],
      verified_facts: ['Serves Columbus, OH', 'No social links found on crawled pages'],
      business_profile: {
        verified_business_name: 'Ironwood Heating & Cooling',
        official_website: 'https://ironwoodheating.test',
        location: 'Columbus, OH',
        service_areas: ['Columbus'],
        customer_focus: 'residential',
        decision_maker: { name: 'Rachel', role: 'Owner', email: '', source: '' },
        direct_phone: '614-555-0192',
        public_email: '',
        website_contact_forms: ['Contact Form'],
        booking_or_chat_tools: ['Calendly'],
        hours_or_emergency_coverage: 'Mon-Fri 8am-5pm',
        social_links: [],
        gbp_presence: 'Not verified',
        review_signals: [],
        online_presence_signals: ['HTTPS enabled', 'No social links detected'],
      },
    },
  });
  const exampleB = resB.find((v) => v.is_selected)!;
  assert(!/ai receptionist/i.test(exampleB.body), 'Angle B email must NOT mention AI receptionist');
  assert(/online|social/i.test(exampleB.body), 'Angle B email should focus on online/social presence');

  // Scenario D: Outdated website -> Angle D + Step 2 Continuity
  currentScenario = 'angle_d_website';
  const leadD = (
    await db.createLead(orgAutoId, {
      first_name: 'Derek',
      email: 'derek@blueridgehvac.test',
      company_name: 'BlueRidge HVAC',
      industry: 'HVAC',
      location: 'Charlotte, NC',
      website: 'https://blueridgehvac.test',
    })
  ).lead;
  const researchD = {
    ...baseResearch,
    lead_id: leadD.id,
    company_overview: 'BlueRidge HVAC installs furnaces and heat pumps in Charlotte.',
    main_services: ['Furnace Installation', 'Heat Pump Service'],
    target_audience: 'Charlotte homeowners',
    website_observations: ['Outdated layout with static contact form buried below fold and missing mobile viewport'],
    bottleneck_hypotheses: ['Website conversion friction makes requesting estimates difficult on mobile'],
    opportunities: ['Website improvement to make requesting estimates easier'],
    personalization_angles: ['Charlotte furnace & heat pump service pages'],
    verified_facts: ['Serves Charlotte, NC', 'Uses static contact form'],
    business_profile: {
      verified_business_name: 'BlueRidge HVAC',
      official_website: 'https://blueridgehvac.test',
      location: 'Charlotte, NC',
      service_areas: ['Charlotte'],
      customer_focus: 'residential' as const,
      decision_maker: { name: 'Derek', role: 'Owner', email: '', source: '' },
      direct_phone: '704-555-0118',
      public_email: '',
      website_contact_forms: ['Static Contact Form'],
      booking_or_chat_tools: [],
      hours_or_emergency_coverage: 'Mon-Fri 8am-5pm',
      social_links: ['https://facebook.com/blueridgehvac'],
      gbp_presence: 'Not verified',
      review_signals: [],
      online_presence_signals: ['Not mobile responsive (missing viewport meta)', 'Static contact form only'],
    },
  };
  const resD = await generateAndScoreVariations(orgAutoId, {
    lead: leadD,
    campaign: autoCampaign,
    step: step1,
    previousEmails: [],
    research: researchD,
  });
  const exampleD = resD.find((v) => v.is_selected)!;
  assert(!/ai receptionist/i.test(exampleD.body), 'Angle D email must NOT mention AI receptionist');
  assert(/site|website|mobile|quote/i.test(exampleD.body), 'Angle D email should focus on website improvement');

  // Step 2 follow-up continuity on leadD
  currentScenario = 'step2_followup';
  const resStep2 = await generateAndScoreVariations(orgAutoId, {
    lead: leadD,
    campaign: autoCampaign,
    step: step2,
    previousEmails: [
      {
        step_number: 1,
        subject: exampleD.subject,
        body: exampleD.body,
        chosen_strategy: exampleD.chosen_strategy,
        angle_name: exampleD.angle_name,
      },
    ],
    research: researchD,
  });
  const step2Picked = resStep2.find((v) => v.is_selected)!;
  const step2PromptRecord = capturedPrompts.find((c) => c.scenario === 'step2_followup')!;
  assert(
    step2PromptRecord.copyPrompt.includes('FOLLOW-UP CONTINUITY (STEP 2 MUST STAY ALIGNED WITH STEP 1)'),
    'Step 2 prompt must enforce continuity with Step 1'
  );
  assert(
    step2PromptRecord.copyPrompt.includes(`Step 1 Subject: "${exampleD.subject}"`),
    'Step 2 prompt must anchor directly to Step 1 subject and angle'
  );
  assert(!/ai receptionist/i.test(step2Picked.body), 'Step 2 follow-up must stay consistent with Step 1 website angle');

  // Scenario C: Explicit after-hours signal -> Angle C
  currentScenario = 'angle_c_missed_calls';
  const leadC = (
    await db.createLead(orgAutoId, {
      first_name: 'Carlos',
      email: 'carlos@beaconair.test',
      company_name: 'Beacon Air',
      industry: 'HVAC',
      location: 'Tampa, FL',
      website: 'https://beaconair.test',
    })
  ).lead;
  await generateAndScoreVariations(orgAutoId, {
    lead: leadC,
    campaign: autoCampaign,
    step: step1,
    previousEmails: [],
    research: {
      ...baseResearch,
      lead_id: leadC.id,
      company_overview: 'Beacon Air provides 24/7 emergency AC repair in Tampa.',
      main_services: ['24/7 Emergency AC Repair', 'HVAC Service'],
      target_audience: 'Tampa homeowners',
      website_observations: ['Strong modern site with online booking and active social links'],
      bottleneck_hypotheses: ['After-hours and overflow emergency calls risk hitting voicemail'],
      opportunities: ['Capture missed/after-hours calls with AI receptionist'],
      personalization_angles: ['24/7 Tampa emergency AC coverage'],
      verified_facts: ['Advertises 24/7 emergency AC repair in Tampa'],
      business_profile: {
        verified_business_name: 'Beacon Air',
        official_website: 'https://beaconair.test',
        location: 'Tampa, FL',
        service_areas: ['Tampa'],
        customer_focus: 'residential',
        decision_maker: { name: 'Carlos', role: 'Owner', email: '', source: '' },
        direct_phone: '813-555-0166',
        public_email: '',
        website_contact_forms: [],
        booking_or_chat_tools: ['ServiceTitan'],
        hours_or_emergency_coverage: '24/7 emergency dispatch advertised',
        social_links: ['https://facebook.com/beaconair'],
        gbp_presence: 'Active Google Business Profile',
        review_signals: [],
        online_presence_signals: ['HTTPS enabled', 'Mobile viewport present'],
      },
    },
  });

  // Assert exact auto-angle selection recorded in each assembled Copywriter prompt
  const promptA = capturedPrompts.find((c) => c.scenario === 'angle_a_estimates')!;
  const promptB = capturedPrompts.find((c) => c.scenario === 'angle_b_online_presence')!;
  const promptD = capturedPrompts.find((c) => c.scenario === 'angle_d_website')!;
  const promptC = capturedPrompts.find((c) => c.scenario === 'angle_c_missed_calls')!;

  assert(promptA.copyPrompt.includes('Auto-Matched -> Angle A: More Estimate Appointments'));
  assert(promptB.copyPrompt.includes('Auto-Matched -> Angle B: Online Presence'));
  assert(promptD.copyPrompt.includes('Auto-Matched -> Angle D: Website Improvement'));
  assert(promptC.copyPrompt.includes('Auto-Matched -> Angle C: Missed-Call Recovery'));
  assert(promptA.systemInstruction.includes('NOT exclusively an AI receptionist agency'));

  console.log('[PASS] 3. Dynamic multi-angle routing (Angles A, B, C, D) & Step 2 continuity verified');

  // 4. Deterministic enforcement of services_to_avoid & anti-guarantee rules
  const noAiCampaign = await db.createCampaign(orgAutoId, {
    name: 'No AI Receptionist Campaign',
    status: 'active',
    offer_strategy: {
      offer_angle: 'estimate_appointments',
      primary_offer:
        "I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?",
      secondary_offer: '',
      services_to_emphasize: ['Estimate Appointment Generation (3–5 Estimates, $0 Upfront)'],
      services_to_avoid: ['AI-Powered Receptionist', 'Missed-Call Recovery'],
      value_proposition: 'Direct estimate appointment generation only.',
      cta_style: 'Low-pressure question',
      offer_messaging: 'Do not mention AI receptionist or missed calls.',
    },
  });

  const leadAvoid = (
    await db.createLead(orgAutoId, {
      first_name: 'Sam',
      email: 'sam@northwindhvac.test',
      company_name: 'Northwind HVAC',
      industry: 'HVAC',
      location: 'Austin, TX',
      website: 'https://northwindhvac.test',
    })
  ).lead;

  currentScenario = 'avoid_test';
  injectViolationMode = 'avoided_service';
  const avoidRes = await generateAndScoreVariations(orgAutoId, {
    lead: leadAvoid,
    campaign: noAiCampaign,
    step: step1,
    previousEmails: [],
    research: {
      ...baseResearch,
      lead_id: leadAvoid.id,
      company_overview: 'Northwind HVAC handles AC replacements in Austin.',
      main_services: ['AC Replacement', 'Seasonal Tune-Ups'],
      target_audience: 'Austin homeowners',
      website_observations: ['Active residential HVAC website'],
      bottleneck_hypotheses: ['Need steady estimate flow'],
      opportunities: ['3-5 additional estimate appointments'],
      personalization_angles: ['Austin AC replacement'],
      verified_facts: ['Serves Austin, TX'],
    },
  });
  assert.equal(
    avoidRes[0].evaluation_breakdown.compliance_passed,
    false,
    'Variant leaking excluded AI Receptionist must fail compliance_passed'
  );
  assert(avoidRes[0].score <= 40, 'Variant leaking excluded service must be heavily penalized');
  assert.equal(avoidRes[1].is_selected, true, 'Compliant Variant B without AI receptionist must be selected');

  injectViolationMode = 'guarantee';
  const guaranteeRes = await generateAndScoreVariations(orgAutoId, {
    lead: leadAvoid,
    campaign: noAiCampaign,
    step: step1,
    previousEmails: [],
    research: {
      ...baseResearch,
      lead_id: leadAvoid.id,
      company_overview: 'Northwind HVAC handles AC replacements in Austin.',
      main_services: ['AC Replacement'],
      target_audience: 'Austin homeowners',
      website_observations: ['Active residential HVAC website'],
      bottleneck_hypotheses: ['Need steady estimate flow'],
      opportunities: ['3-5 additional estimate appointments'],
      personalization_angles: ['Austin AC replacement'],
      verified_facts: ['Serves Austin, TX'],
    },
  });
  assert.equal(
    guaranteeRes[0].evaluation_breakdown.compliance_passed,
    false,
    'Variant framing offer as a guarantee must fail compliance_passed'
  );
  assert(guaranteeRes[0].score <= 40, 'Guarantee wording must be capped <= 40');
  assert.equal(guaranteeRes[1].is_selected, true, 'Honest non-guarantee offer Variant B must win');

  console.log('[PASS] 4. Strict services_to_avoid & non-guarantee QC enforcement verified');

  console.log('\n=== VERIFIED GENERATED EMAIL EXAMPLES ACROSS 3 ANGLES ===');
  for (const [label, item] of [
    ['Example 1 (Angle A — More Estimate Appointments)', exampleA],
    ['Example 2 (Angle B — Online Presence)', exampleB],
    ['Example 3 (Angle D — Website Improvement)', exampleD],
  ] as const) {
    console.log(`\n--- ${label} ---`);
    console.log(`Subject: ${item.subject}`);
    console.log(item.body);
  }
}

run()
  .catch((err) => {
    console.error('E2E Offer & Positioning Test Failed:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });
