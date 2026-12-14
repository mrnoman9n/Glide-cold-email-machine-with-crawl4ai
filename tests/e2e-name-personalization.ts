import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

interface BackupLead {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  company_name: string;
  website: string;
  industry: string;
  location: string;
  country: string;
  timezone: string;
  phone: string;
  custom_notes: string;
}

interface BackupResearch {
  lead_id: string;
  company_overview: string;
  main_services: string[];
  target_audience: string;
  business_positioning: string;
  website_observations: string[];
  operational_challenges: string[];
  bottleneck_hypotheses: string[];
  opportunities: string[];
  personalization_angles: string[];
  recommended_framework: 'A' | 'B' | 'C';
  recommended_reason: string;
  verified_facts: string[];
  unknown_fields: string[];
  confidence_score: number;
  source_urls: string[];
}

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

async function run() {
  const tempDbPath = path.join(os.tmpdir(), `glide-e2e-names-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.SUPABASE_URL = '';
  process.env.SUPABASE_SECRET_KEY = '';
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  const backupRaw = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'data', 'backup-before-audit-2026-12-08T12-56-15-645Z.json'), 'utf8')
  ) as {
    data: {
      leads: BackupLead[];
      lead_research: BackupResearch[];
    };
  };

  const backupLeads = backupRaw.data.leads;
  const backupResearchByLeadId = new Map<string, BackupResearch>(
    backupRaw.data.lead_research.map((r) => [r.lead_id, r])
  );

  // Pick 3 real leads from the production backup that also have real crawled website research:
  // 1. Tyler Rodighiero (Pac Build)
  // 2. Tyler Knaut (ADX Construction — website has testimonials mentioning "Armando Alcantara")
  // 3. Todd Bedford or another real researched lead
  const real1 = backupLeads.find(
    (l) => l.first_name === 'Tyler' && l.last_name === 'Rodighiero' && backupResearchByLeadId.has(l.id)
  )!;
  const real2 = backupLeads.find(
    (l) => l.first_name === 'Tyler' && l.last_name === 'Knaut' && backupResearchByLeadId.has(l.id)
  )!;
  const real3 = backupLeads.find(
    (l) => l.first_name === 'Todd' && l.last_name === 'Bedford' && backupResearchByLeadId.has(l.id)
  )!;
  assert(real1 && real2 && real3, 'Expected real test leads from backup JSON');

  const { db } = await import('../server/db.ts');
  const {
    buildStructuredProspectContext,
    generateAndScoreVariations,
    setTestAiProvider,
    validateVariantGreeting,
  } = await import('../server/ai.ts');
  const { DEFAULT_AGENTS } = await import('../server/seedDefaults.ts');
  const { encryptSecret, hashPassword, newId } = await import('../server/crypto.ts');
  const { generateStepForCampaignLead } = await import('../server/worker.ts');

  const { org } = await db.createOrganizationWithOwner({
    orgName: 'Real Leads Personalization Org',
    fullName: 'Audit Owner',
    email: 'owner@name-test.local',
    passwordHash: hashPassword('StrongPass123!'),
  });

  const mailbox = await db.createMailbox(org.id, {
    email: 'outreach@glidemedia.test',
    display_name: 'GLIDE Outreach',
    smtp_host: 'mail.spacemail.com',
    smtp_port: 465,
    smtp_user: 'outreach@glidemedia.test',
    smtp_pass_enc: encryptSecret('secret'),
    imap_host: 'mail.spacemail.com',
    imap_port: 993,
    imap_user: 'outreach@glidemedia.test',
    imap_pass_enc: encryptSecret('secret'),
    daily_limit: 50,
    is_enabled: true,
    health_status: 'healthy',
    last_checked_at: null,
    last_error: '',
  });

  // Verify default template preserves personalization structure & Tag A/B/C rules while requiring First Name greeting
  const defaultCopywriter = DEFAULT_AGENTS.find((a) => a.slug === 'copywriter')!;
  assert(defaultCopywriter.system_instructions.includes('PERSONALIZED OPENING & STRUCTURE'));
  assert(defaultCopywriter.system_instructions.includes('Variant A Subject'));
  assert(defaultCopywriter.system_instructions.includes('Variant B Subject'));
  assert(defaultCopywriter.system_instructions.includes('Variant C Subject'));
  assert(defaultCopywriter.system_instructions.includes('Hi [FirstName],'));

  // Insert the 3 real backup leads (preserving exact names) + job_title + their real research reports
  const jobTitles = ['Managing Partner', 'Operations Director', 'Security Systems Director'];
  const realRecords = [real1, real2, real3].map((r, idx) => ({ backup: r, title: jobTitles[idx] }));
  const createdRealLeads = [];

  for (const { backup, title } of realRecords) {
    const { lead } = await db.createLead(org.id, {
      first_name: backup.first_name,
      last_name: backup.last_name,
      email: backup.email,
      company_name: backup.company_name,
      job_title: title,
      website: backup.website,
      industry: backup.industry || 'Construction',
      location: backup.location,
      country: backup.country || 'US',
      timezone: backup.timezone || 'Pacific/Honolulu',
      phone: backup.phone,
      custom_notes: backup.custom_notes || 'Qualified contractor lead from backup dataset',
      research_status: 'completed',
    });
    await db.updateLead(org.id, lead.id, { research_status: 'completed' });
    const res = backupResearchByLeadId.get(backup.id)!;
    await db.upsertLeadResearch(org.id, lead.id, {
      company_overview: res.company_overview,
      main_services: res.main_services,
      target_audience: res.target_audience,
      business_positioning: res.business_positioning,
      website_observations: res.website_observations,
      operational_challenges: res.operational_challenges,
      bottleneck_hypotheses: res.bottleneck_hypotheses,
      opportunities: res.opportunities,
      personalization_angles: res.personalization_angles,
      recommended_framework: res.recommended_framework,
      recommended_reason: res.recommended_reason,
      verified_facts: res.verified_facts,
      unknown_fields: res.unknown_fields,
      confidence_score: res.confidence_score,
      source_urls: res.source_urls,
      raw_markdown: '',
    });
    createdRealLeads.push(lead);
  }

  const campaign = await db.createCampaign(org.id, {
    name: 'Real Lead Personalization Campaign',
    status: 'active',
    target_audience: 'Construction & Home-Service Owners',
    selected_services: ['24/7 after-hours call answering', 'missed-call text-back'],
    mailbox_ids: [mailbox.id],
    variation_count: 3,
    autonomous_approval: true,
    auto_send: false,
    min_quality_score: 75,
  });
  const sequences = await db.listCampaignSequences(org.id, campaign.id);
  const step1 = sequences.find((s) => s.step_number === 1)!;

  // Track prompts passed to Copywriter and QC
  const seenCopyPrompts: string[] = [];
  const seenQcPrompts: string[] = [];
  let mode: 'retry_fixes_name' | 'stubborn_bad_names' | 'missing_name_test' = 'retry_fixes_name';

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    if (agentSlug === 'copywriter' || operation === 'generate_variations') {
      seenCopyPrompts.push(prompt);
      const isRetry = prompt.includes('GREETING VALIDATION FAILURE');
      const firstMatch = prompt.match(/- First Name:\s*(.+)/);
      const companyMatch = prompt.match(/- Company Name:\s*(.+)/);
      const storedFirst = firstMatch ? firstMatch[1].trim() : '';
      const company = companyMatch ? companyMatch[1].trim() : 'your team';

      if (mode === 'retry_fixes_name') {
        if (!isRetry) {
          // Simulate the exact old bug: AI emits "Hi there", [FirstName] placeholder, and zero greeting
          return JSON.stringify({
            variations: [
              {
                variation_index: 1,
                variant_code: 'A',
                angle_name: 'Direct Outcome',
                subject: `${company} after-hours calls`,
                body: `Hi there,\n\nI was checking how ${company} handles project inquiries after hours and noticed calls route to a contact form. We help builders answer missed calls and book estimates directly. Let me know what you think.`,
              },
              {
                variation_index: 2,
                variant_code: 'B',
                angle_name: 'Value First',
                subject: `[FirstName], estimate response coverage`,
                body: `Hello [FirstName],\n\nSaw ${company} handles custom builds without instant callback after 5 PM. Our team covers after-hours calls and missed-call text-backs so crews stay focused on active jobs. Worth a quick look?`,
              },
              {
                variation_index: 3,
                variant_code: 'C',
                angle_name: 'Operational Opportunity',
                subject: `after-hours calls?`,
                body: `Noticed ${company}'s website routes evening project requests to a static form. Happy to share a live test number showing how contractors catch those calls.`,
              },
            ],
          });
        }
        // On retry after validation failure feedback, model corrects all 3 greetings while preserving Tag A/B/C subjects
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Direct Outcome',
              subject: `${company} after-hours calls`,
              body: `Hi ${storedFirst},\n\nI was checking how ${company} handles project inquiries after hours and noticed calls route to a contact form. We help builders answer missed calls and book estimates directly. Let me know what you think.`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Value First',
              subject: `${storedFirst}, estimate response coverage`,
              body: `Hi ${storedFirst},\n\nSaw ${company} handles custom builds without instant callback after 5 PM. Our team covers after-hours calls and missed-call text-backs so crews stay focused on active jobs. Worth a quick look?`,
            },
            {
              variation_index: 3,
              variant_code: 'C',
              angle_name: 'Operational Opportunity',
              subject: `after-hours calls?`,
              body: `Hi ${storedFirst}, noticed ${company}'s website routes evening project requests to a static form. Happy to share a live test number showing how contractors catch those calls.`,
            },
          ],
        });
      }

      if (mode === 'stubborn_bad_names') {
        // Simulate stubborn model that STILL picks testimonial name "Armando" / generic "Hello," / no greeting even on retry
        return JSON.stringify({
          variations: [
            {
              variation_index: 1,
              variant_code: 'A',
              angle_name: 'Direct Outcome',
              subject: `${company} project inquiries`,
              body: `Hi Armando, noticed ${company} showcases strong residential work in Maui with only a contact form after hours. We help contractors answer missed calls live. Let me know what you think.`,
            },
            {
              variation_index: 2,
              variant_code: 'B',
              angle_name: 'Value First',
              subject: `{{first_name}} — estimate callback coverage`,
              body: `Hello,\n\nHomeowners comparing general contractors rarely leave voicemails. Instant missed-call text-back keeps jobs from calling the next builder. Worth a quick look?`,
            },
            {
              variation_index: 3,
              variant_code: 'C',
              angle_name: 'Operational Opportunity',
              subject: `missed inquiries?`,
              body: `Quick note — noticed ${company} relies on email forms after hours. Happy to send a test number showing instant callback.`,
            },
          ],
        });
      }

      // missing_name_test: AI tries to emit generic greeting & placeholder & guessed name
      return JSON.stringify({
        variations: [
          {
            variation_index: 1,
            variant_code: 'A',
            angle_name: 'Direct Outcome',
            subject: `${company} after-hours coverage`,
            body: `Hi there, noticed ${company} relies on a static form after hours. We handle after-hours call answering and live booking so crews never miss urgent jobs. Worth a look?`,
          },
          {
            variation_index: 2,
            variant_code: 'B',
            angle_name: 'Value First',
            subject: `quick question on calls`,
            body: `Hi [FirstName], missed-call text-back helps roofing crews capture evening storm calls automatically. Let me know what you think.`,
          },
          {
            variation_index: 3,
            variant_code: 'C',
            angle_name: 'Operational Opportunity',
            subject: `after-hours calls?`,
            body: `Hi Alex, noticed ${company} handles emergency repairs with voicemail after 5 PM. Happy to send a quick text example.`,
          },
        ],
      });
    }

    if (agentSlug === 'quality_control' || operation === 'quality_control_score') {
      seenQcPrompts.push(prompt);
      return JSON.stringify({
        selected_variation_index: 1,
        decision_rationale: 'Variant A leads with verified personalization and peer tone.',
        evaluations: [1, 2, 3].map((idx) => ({
          variation_index: idx,
          score: idx === 1 ? 92 : idx === 2 ? 89 : 86,
          compliance_passed: true,
          issues: [],
          evaluation_notes: 'Passes 7-step flow and Tag A/B/C rules.',
          breakdown: {
            personalization: 94,
            research_accuracy: 92,
            relevance: 90,
            natural_language: 92,
            subject_quality: 90,
            clarity: 91,
            value_proposition: 89,
            cta_quality: 90,
            spam_risk_safety: 97,
            compliance: 98,
          },
        })),
      });
    }

    return '{}';
  });

  // TEST 1: Lead 1 (Tyler Rodighiero) — retry fixes initial generic/placeholder/missing greetings cleanly
  seenCopyPrompts.length = 0;
  seenQcPrompts.length = 0;
  mode = 'retry_fixes_name';
  const enr1 = await db.addLeadToCampaign(org.id, campaign.id, createdRealLeads[0].id);
  const res1 = await db.getLeadResearch(org.id, createdRealLeads[0].id);
  const vars1 = await generateAndScoreVariations(org.id, {
    lead: createdRealLeads[0],
    research: res1,
    campaign,
    step: step1,
    previousEmails: [],
  });
  await db.saveEmailVariations(org.id, enr1.record.id, 1, vars1);

  assert.equal(seenCopyPrompts.length, 2, 'Should retry copywriter once when initial draft fails greeting check');
  assert(seenCopyPrompts[0].includes('- First Name: Tyler'));
  assert(seenCopyPrompts[0].includes('- Last Name: Rodighiero'));
  assert(seenCopyPrompts[0].includes('- Full Name: Tyler Rodighiero'));
  assert(seenCopyPrompts[0].includes('- Company Name: Pac Build'));
  assert(seenCopyPrompts[0].includes('- Job Title: Managing Partner'));
  assert(seenCopyPrompts[0].includes('- Email Address: tyler@pacbuildhawaii.com'));
  assert(seenQcPrompts[0].includes('- First Name: Tyler') && seenQcPrompts[0].includes('- Full Name: Tyler Rodighiero'));

  assert.equal(vars1.length, 3);
  for (const v of vars1) {
    assert(v.body.startsWith('Hi Tyler,'), `Variant ${v.variant_code} must start with "Hi Tyler,", got: ${v.body}`);
    const check = validateVariantGreeting({
      subject: v.subject,
      body: v.body,
      firstName: 'Tyler',
      lastName: 'Rodighiero',
      hasFirstName: true,
    });
    assert.equal(check.valid, true, `Variant ${v.variant_code} failed validation: ${check.reason}`);
  }
  // Verify Tag A/B/C subject differentiation stayed intact
  assert.equal(vars1[0].subject, 'Pac Build after-hours calls');
  assert.equal(vars1[1].subject, 'Tyler, estimate response coverage');
  assert.equal(vars1[2].subject, 'after-hours calls?');
  console.log('[PASS] 1. Real lead Tyler Rodighiero: structured prospect info injected into Copywriter + QC, retry fixed A/B/C greetings & kept Tag A/B/C subjects.');

  // TEST 2: Lead 2 (Tyler Knaut, ADX Construction) — stubborn wrong testimonial name ("Hi Armando"), generic "Hello,", missing greeting
  seenCopyPrompts.length = 0;
  seenQcPrompts.length = 0;
  mode = 'stubborn_bad_names';
  const enr2 = await db.addLeadToCampaign(org.id, campaign.id, createdRealLeads[1].id);
  const res2 = await db.getLeadResearch(org.id, createdRealLeads[1].id);
  const vars2 = await generateAndScoreVariations(org.id, {
    lead: createdRealLeads[1],
    research: res2,
    campaign,
    step: step1,
    previousEmails: [],
  });
  await db.saveEmailVariations(org.id, enr2.record.id, 1, vars2);

  assert.equal(seenCopyPrompts.length, 2, 'Should retry once before applying deterministic greeting safety repair');
  for (const v of vars2) {
    assert(v.body.startsWith('Hi Tyler,'), `Variant ${v.variant_code} must start with "Hi Tyler,", got: ${v.body}`);
    assert(!v.body.includes('Armando'), `Variant ${v.variant_code} must NOT contain wrong testimonial name Armando`);
    assert(!v.subject.includes('{{first_name}}'), `Variant ${v.variant_code} subject must resolve {{first_name}}`);
  }
  assert.equal(vars2[1].subject, 'Tyler — estimate callback coverage');
  console.log('[PASS] 2. Real lead Tyler Knaut (ADX Construction): wrong website name "Armando", generic "Hello,", and missing greeting all repaired deterministically to "Hi Tyler,".');

  // TEST 3: Lead 3 (Todd Bedford) via worker `generateStepForCampaignLead`
  mode = 'retry_fixes_name';
  const enr3 = await db.addLeadToCampaign(org.id, campaign.id, createdRealLeads[2].id);
  await generateStepForCampaignLead(org.id, campaign.id, enr3.record.id, 1, true, new Date('2026-12-10T20:00:00.000Z'));
  const savedVars3 = await db.listEmailVariations(org.id, enr3.record.id);
  assert.equal(savedVars3.length, 3);
  for (const v of savedVars3) {
    assert(v.body.startsWith('Hi Todd,'), `Saved Variant ${v.variant_code} must greet "Hi Todd,", got: ${v.body}`);
  }
  const sched3 = (await db.listScheduledEmailsForCampaignLead(org.id, enr3.record.id)).find((s) => s.step_number === 1)!;
  assert(sched3 && sched3.body.startsWith('Hi Todd,'));
  assert.equal(sched3.approval_status, 'approved');
  console.log('[PASS] 3. Real lead Todd Bedford via worker pipeline: A/B/C saved variations and approved scheduled email all open with "Hi Todd,".');

  // TEST 4: Approved & Sent email overwrite guards in worker & db
  const beforeApprovedBody = sched3.body;
  // Calling generateStepForCampaignLead again (both scheduleSendAfter=true and false) must NOT overwrite approved email
  await generateStepForCampaignLead(org.id, campaign.id, enr3.record.id, 1, false);
  await generateStepForCampaignLead(org.id, campaign.id, enr3.record.id, 1, true);
  const afterWorkerGuard = await db.findScheduledEmailById(sched3.id);
  assert.equal(afterWorkerGuard?.body, beforeApprovedBody, 'Approved email must never be overwritten by worker regeneration');

  // Even calling syncPendingScheduledEmailFromVariation without allowApprovedOverride must not touch approved email
  await db.syncPendingScheduledEmailFromVariation(org.id, {
    ...savedVars3[0],
    body: 'OVERWRITTEN BODY SHOULD BE BLOCKED',
  });
  const afterSyncGuard = await db.findScheduledEmailById(sched3.id);
  assert.equal(afterSyncGuard?.body, beforeApprovedBody, 'syncPendingScheduledEmailFromVariation must not overwrite approved scheduled email');

  // Test sent email immutability
  await db.updateScheduledEmail(sched3.id, {
    status: 'sent',
    sent_at: '2026-12-10T20:01:00.000Z',
    sent_snapshot: {
      subject: sched3.subject,
      body: beforeApprovedBody,
      variant_code: sched3.variant_code,
      mailbox_email: mailbox.email,
      sent_at: '2026-12-10T20:01:00.000Z',
      message_id: `<msg-${newId()}@glidemedia.test>`,
    },
  });
  await generateStepForCampaignLead(org.id, campaign.id, enr3.record.id, 1, false);
  const afterSentGuard = await db.findScheduledEmailById(sched3.id);
  assert.equal(afterSentGuard?.body, beforeApprovedBody, 'Sent email must never be overwritten');
  console.log('[PASS] 4. Approved and sent email immutability / overwrite guards verified.');

  // TEST 5: Missing first_name in database -> flagged explicitly, zero fabricated/generic/placeholder names
  mode = 'missing_name_test';
  const { lead: noNameLead } = await db.createLead(org.id, {
    first_name: '',
    last_name: '',
    email: 'info@islandroofing.example',
    company_name: 'Island Roofing LLC',
    industry: 'Roofing',
    timezone: 'America/New_York',
  });
  const ctxMissing = buildStructuredProspectContext(noNameLead);
  assert.equal(ctxMissing.has_first_name, false);
  assert(ctxMissing.missing_fields.includes('first_name'));

  const enrNoName = await db.addLeadToCampaign(org.id, campaign.id, noNameLead.id);
  await generateStepForCampaignLead(org.id, campaign.id, enrNoName.record.id, 1, false);
  const varsNoName = await db.listEmailVariations(org.id, enrNoName.record.id);
  assert.equal(varsNoName.length, 3);
  for (const v of varsNoName) {
    assert(!/\[FirstName\]/i.test(v.body + v.subject), 'Must never emit [FirstName] placeholder');
    assert(!/^hi there\b/i.test(v.body), 'Must never emit generic "Hi there"');
    assert(!/^hi alex\b/i.test(v.body), 'Must never emit guessed/invented name "Hi Alex"');
    assert(
      v.evaluation_breakdown?.issues.some((i) => /missing prospect first_name/i.test(i)),
      'Must flag missing first_name in evaluation_breakdown.issues'
    );
    assert(
      v.evaluation_notes.includes('Missing DB first_name flagged'),
      'Must flag missing first_name in evaluation_notes'
    );
  }
  const missingAct = (await db.listActivityLogs(org.id, 20)).find(
    (a) => a.entity_id === noNameLead.id && a.action === 'missing_first_name'
  );
  assert(missingAct, 'Must log missing_first_name warning activity');
  console.log('[PASS] 5. Missing database first_name flagged cleanly with zero fabricated names, placeholders, or "Hi there".');

  // TEST 6: HTTP API normalization (camelCase firstName/lastName/fullName/jobTitle + CSV import + 409 overwrite guard)
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawnGlideServer({
    PORT: String(port),
    GLIDE_DB_PATH: tempDbPath,
    SUPABASE_URL: '',
    SUPABASE_SECRET_KEY: '',
    GLIDE_TEST_MODE: '1',
    GLIDE_SMTP_DRY_RUN: '1',
    SESSION_SECRET: 'e2e-name-test-session-secret-0123456789',
    ENCRYPTION_KEY: 'e2e-name-test-encryption-secret-01234567',
  });

  try {
    await waitForHealth(baseUrl);
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner@name-test.local', password: 'StrongPass123!' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractSessionCookie(loginRes.headers.get('set-cookie'));

    const postLead = await fetch(`${baseUrl}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookie },
      body: JSON.stringify({
        firstName: 'Sarah',
        lastName: 'Connor',
        email: 'sarah@skylinehvac.example',
        companyName: 'Skyline HVAC',
        jobTitle: 'VP Operations',
      }),
    });
    assert.equal(postLead.status, 201);
    const postData = (await postLead.json()) as { lead: { first_name: string; last_name: string; company_name: string; job_title: string } };
    assert.equal(postData.lead.first_name, 'Sarah');
    assert.equal(postData.lead.last_name, 'Connor');
    assert.equal(postData.lead.company_name, 'Skyline HVAC');
    assert.equal(postData.lead.job_title, 'VP Operations');

    const importLead = await fetch(`${baseUrl}/api/leads/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookie },
      body: JSON.stringify({
        rows: [
          {
            fullName: 'Michael Vance',
            email: 'michael@vanceplumbing.example',
            company: 'Vance Plumbing',
            title: 'Founder',
          },
        ],
      }),
    });
    assert.equal(importLead.status, 200);
    const importedRes = await fetch(`${baseUrl}/api/leads?search=michael@vanceplumbing.example`, {
      headers: { Cookie: cookie },
    });
    const importedList = ((await importedRes.json()) as { leads: Array<{ first_name: string; last_name: string; job_title: string; company_name: string }> }).leads;
    assert.equal(importedList[0].first_name, 'Michael');
    assert.equal(importedList[0].last_name, 'Vance');
    assert.equal(importedList[0].job_title, 'Founder');
    assert.equal(importedList[0].company_name, 'Vance Plumbing');

    // Manual generate endpoint returns 409 on sent/approved step (Todd Bedford)
    const regenBlocked = await fetch(`${baseUrl}/api/campaigns/${campaign.id}/leads/${enr3.record.id}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookie },
      body: JSON.stringify({ stepNumber: 1 }),
    });
    assert.equal(regenBlocked.status, 409, 'Manual generate endpoint must block overwriting sent/approved email with 409');
    console.log('[PASS] 6. HTTP API field normalization (firstName/fullName/jobTitle) & 409 overwrite guard verified.');
  } finally {
    await srv.stop();
  }

  // Print actual Before vs After examples captured from the real test leads
  console.log('\n--- BEFORE vs AFTER EXAMPLES (REAL TEST LEADS) ---');
  console.log('Example 1 — Tyler Rodighiero (Pac Build):');
  console.log('  [BEFORE (simulated legacy draft)] Variant A: "Hi there, I was checking how Pac Build handles project inquiries..."');
  console.log('  [AFTER]                           Variant A:', JSON.stringify(vars1[0].body));
  console.log('  [BEFORE (simulated legacy draft)] Variant B: "Hello [FirstName], Saw Pac Build handles custom builds..."');
  console.log('  [AFTER]                           Variant B:', JSON.stringify(vars1[1].body));
  console.log('  [BEFORE (simulated legacy draft)] Variant C: "Noticed Pac Build\'s website routes evening project requests..."');
  console.log('  [AFTER]                           Variant C:', JSON.stringify(vars1[2].body));

  console.log('Example 2 — Tyler Knaut (ADX Construction, site testimonials mention Armando):');
  console.log('  [BEFORE (wrong/generic/missing)] Variant A: "Hi Armando, noticed ADX Construction showcases..."');
  console.log('  [AFTER]                          Variant A:', JSON.stringify(vars2[0].body));
  console.log('  [BEFORE (wrong/generic/missing)] Variant B: "Hello,\\n\\nHomeowners comparing general contractors..."');
  console.log('  [AFTER]                          Variant B:', JSON.stringify(vars2[1].body));
  console.log('  [BEFORE (wrong/generic/missing)] Variant C: "Quick note — noticed ADX Construction relies on..."');
  console.log('  [AFTER]                          Variant C:', JSON.stringify(vars2[2].body));

  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${tempDbPath}${suffix}`);
    } catch {
      // ignore
    }
  }
  console.log('\nALL 6 NAME PERSONALIZATION E2E TESTS PASSED.');
  process.exit(0);
}

run().catch((err) => {
  console.error('E2E Name Personalization Failed:', err);
  process.exit(1);
});
