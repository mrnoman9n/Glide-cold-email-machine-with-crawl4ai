import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

type MockTableRow = Record<string, unknown>;

function startMockPostgrestServer() {
  const tables: Record<string, MockTableRow[]> = {
    organizations: [],
    users: [],
    user_sessions: [],
    leads: [],
    lead_lists: [],
    lead_list_members: [],
    lead_research: [],
    mailboxes: [],
    campaigns: [],
    email_sequences: [],
    campaign_leads: [],
    email_variations: [],
    scheduled_emails: [],
    email_events: [],
    conversations: [],
    messages: [],
    suppression_records: [],
    knowledge_base: [],
    knowledge_embeddings: [],
    ai_agents: [],
    agent_configurations: [],
    prompt_versions: [],
    background_jobs: [],
    activity_logs: [],
    notifications: [],
    application_settings: [],
    research_jobs: [],
    crawl_cache: [],
    learning_insights: [],
    gemini_api_keys: [],
    gemini_rate_limits: [],
    gemini_usage_logs: [],
  };

  const applyFilter = (rows: MockTableRow[], key: string, rawVal: string): MockTableRow[] => {
    if (key === 'or') {
      // Format: (first_name.ilike.%foo%,email.ilike.%foo%,...)
      const inner = rawVal.replace(/^\(/, '').replace(/\)$/, '');
      const parts = inner.split(',');
      return rows.filter((r) =>
        parts.some((p) => {
          const [col, op, ...rest] = p.split('.');
          const pat = rest.join('.');
          if (op === 'ilike') {
            const needle = pat.replace(/^%/, '').replace(/%$/, '').toLowerCase();
            return String(r[col] || '').toLowerCase().includes(needle);
          }
          if (op === 'eq') {
            return String(r[col] ?? '') === pat;
          }
          if (op === 'is' && pat === 'null') {
            return r[col] === null || r[col] === undefined;
          }
          return false;
        })
      );
    }

    const dotIdx = rawVal.indexOf('.');
    if (dotIdx === -1) return rows;
    const op = rawVal.slice(0, dotIdx);
    const val = rawVal.slice(dotIdx + 1);

    if (op === 'eq') {
      return rows.filter((r) => String(r[key] ?? '') === val);
    }
    if (op === 'neq') {
      return rows.filter((r) => String(r[key] ?? '') !== val);
    }
    if (op === 'gt') {
      return rows.filter((r) => String(r[key] ?? '') > val);
    }
    if (op === 'gte') {
      return rows.filter((r) => String(r[key] ?? '') >= val);
    }
    if (op === 'lt') {
      return rows.filter((r) => String(r[key] ?? '') < val);
    }
    if (op === 'lte') {
      return rows.filter((r) => String(r[key] ?? '') <= val);
    }
    if (op === 'ilike') {
      const needle = val.replace(/^%/, '').replace(/%$/, '').toLowerCase();
      return rows.filter((r) => String(r[key] || '').toLowerCase().includes(needle));
    }
    if (op === 'is' && val === 'null') {
      return rows.filter((r) => r[key] === null || r[key] === undefined);
    }
    if (op === 'not' && val === 'is.null') {
      return rows.filter((r) => r[key] !== null && r[key] !== undefined);
    }
    if (op === 'in') {
      const inner = val.replace(/^\(/, '').replace(/\)$/, '');
      const items = inner
        .split(',')
        .map((s) => s.replace(/^"/, '').replace(/"$/, ''));
      const set = new Set(items);
      return rows.filter((r) => set.has(String(r[key] ?? '')));
    }
    if (op === 'cs') {
      // PostgREST serializes .contains('tags', ['vip']) as cs.{vip} or cs.["vip"]
      let parsed: unknown[];
      if (val.startsWith('{') && val.endsWith('}')) {
        parsed = val
          .slice(1, -1)
          .split(',')
          .map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
          .filter(Boolean);
      } else {
        parsed = JSON.parse(val) as unknown[];
      }
      return rows.filter((r) => {
        const arr = Array.isArray(r[key]) ? (r[key] as unknown[]) : [];
        return parsed.every((item) => arr.includes(item));
      });
    }
    return rows;
  };

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathParts = urlObj.pathname.split('/').filter(Boolean);
    const tableName = pathParts[pathParts.length - 1] || '';

    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (!tables[tableName]) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: `Unknown mock table ${tableName}` }));
        return;
      }

      // Enforce URL safety on large .in() filters just like real PostgREST!
      if ((urlObj.search || '').length > 5000) {
        res.writeHead(414, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'URI Too Long: batch .in() query exceeds 5000 chars' }));
        return;
      }

      const prefer = String(req.headers['prefer'] || '');
      const accept = String(req.headers['accept'] || '');

      if (req.method === 'GET' || req.method === 'HEAD') {
        let rows = [...tables[tableName]];
        for (const [k, v] of urlObj.searchParams.entries()) {
          if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
          rows = applyFilter(rows, k, v);
        }

        const orderParam = urlObj.searchParams.get('order');
        if (orderParam) {
          const specs = orderParam.split(',').map((s) => {
            const [col, dir] = s.split('.');
            return { col, desc: dir === 'desc' };
          });
          rows.sort((a, b) => {
            for (const sp of specs) {
              const av = String(a[sp.col] ?? '');
              const bv = String(b[sp.col] ?? '');
              if (av !== bv) {
                return sp.desc ? bv.localeCompare(av) : av.localeCompare(bv);
              }
            }
            return 0;
          });
        }

        const total = rows.length;

        // Parse Range or limit/offset; default PostgREST hard cap = 1000 rows per request!
        let start = Number(urlObj.searchParams.get('offset') || 0);
        let end = start + Math.min(1000, Number(urlObj.searchParams.get('limit') || 1000)) - 1;
        const rangeHeader = req.headers['range'];
        if (typeof rangeHeader === 'string' && rangeHeader.includes('-')) {
          const [sStr, eStr] = rangeHeader.split('-');
          start = Math.max(0, Number(sStr) || 0);
          const reqEnd = Number(eStr);
          end = Number.isFinite(reqEnd) ? Math.min(start + 999, reqEnd) : start + 999;
        }

        const sliced = rows.slice(start, end + 1);
        const contentRange =
          sliced.length === 0 ? `*/${total}` : `${start}-${start + sliced.length - 1}/${total}`;

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'Content-Range': contentRange,
        };

        if (req.method === 'HEAD') {
          res.writeHead(200, headers);
          res.end();
          return;
        }

        if (accept.includes('application/vnd.pgrst.object+json')) {
          if (sliced.length === 0) {
            res.writeHead(200, headers);
            res.end('null');
            return;
          }
          res.writeHead(200, headers);
          res.end(JSON.stringify(sliced[0]));
          return;
        }

        res.writeHead(200, headers);
        res.end(JSON.stringify(sliced));
        return;
      }

      if (req.method === 'POST') {
        const parsed = body ? JSON.parse(body) : {};
        const items = Array.isArray(parsed) ? parsed : [parsed];
        const inserted: MockTableRow[] = [];
        for (const item of items) {
          const row = { ...(item as MockTableRow) };
          if (prefer.includes('resolution=merge-duplicates') && row.id) {
            const idx = tables[tableName].findIndex((r) => r.id === row.id);
            if (idx >= 0) tables[tableName][idx] = row;
            else tables[tableName].push(row);
          } else {
            tables[tableName].push(row);
          }
          inserted.push(row);
        }
        res.writeHead(201, { 'Content-Type': 'application/json' });
        if (accept.includes('application/vnd.pgrst.object+json')) {
          res.end(JSON.stringify(inserted[0] || null));
        } else {
          res.end(JSON.stringify(prefer.includes('return=representation') ? inserted : inserted));
        }
        return;
      }

      if (req.method === 'PATCH') {
        const patch = body ? (JSON.parse(body) as MockTableRow) : {};
        let matched = [...tables[tableName]];
        for (const [k, v] of urlObj.searchParams.entries()) {
          if (['select', 'order', 'limit'].includes(k)) continue;
          matched = applyFilter(matched, k, v);
        }
        const matchSet = new Set(matched);
        const updated: MockTableRow[] = [];
        tables[tableName] = tables[tableName].map((row) => {
          if (!matchSet.has(row)) return row;
          const next = { ...row, ...patch };
          updated.push(next);
          return next;
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (accept.includes('application/vnd.pgrst.object+json')) {
          res.end(JSON.stringify(updated[0] || null));
        } else {
          res.end(JSON.stringify(updated));
        }
        return;
      }

      if (req.method === 'DELETE') {
        let matched = [...tables[tableName]];
        for (const [k, v] of urlObj.searchParams.entries()) {
          if (['select', 'order', 'limit'].includes(k)) continue;
          matched = applyFilter(matched, k, v);
        }
        const matchSet = new Set(matched);
        tables[tableName] = tables[tableName].filter((row) => !matchSet.has(row));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(matched));
        return;
      }

      res.writeHead(405);
      res.end();
    });
  });

  return { server, tables };
}

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-prod-fixes-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  let crawlCount = 0;
  let crawlMode: 'compact' | 'oversized' = 'compact';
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
        const urls = parsed.urls || ['https://example-hvac.com'];
        const longDetails =
          crawlMode === 'oversized'
            ? Array.from(
                { length: 70 },
                (_, i) =>
                  `Section ${i + 1}: Commercial HVAC preventative maintenance, chiller retrofits, 24/7 emergency dispatch line, online estimate request form without instant callback confirmation in Dallas TX (Service Tier ${i + 1}).`
              ).join('\n\n')
            : 'We provide commercial HVAC maintenance, emergency dispatch, and preventive service agreements. Customers submit an online quote form.';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n${longDetails}`,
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

  const mockSupabase = startMockPostgrestServer();

  await Promise.all([
    new Promise<void>((resolve) => crawlServer.listen(0, '127.0.0.1', () => resolve())),
    new Promise<void>((resolve) => mockSupabase.server.listen(0, '127.0.0.1', () => resolve())),
  ]);

  const crawlAddr = crawlServer.address();
  const supaAddr = mockSupabase.server.address();
  assert(crawlAddr && typeof crawlAddr !== 'string');
  assert(supaAddr && typeof supaAddr !== 'string');
  const crawlBaseUrl = `http://127.0.0.1:${crawlAddr.port}`;
  const mockSupaUrl = `http://127.0.0.1:${supaAddr.port}`;

  const { db, initSupabaseIfAvailable, getDatabaseStatus } = await import('../server/db.ts');
  const {
    checkResearchRateBudget,
    estimateTokens,
    HttpStatusError,
    inferProviderFromModel,
    JsonValidationError,
    parseAndRepairTruncatedJson,
    setTestAiProvider,
    validateResearchPayload,
  } = await import('../server/ai.ts');
  const { researchLeadWebsite } = await import('../server/research.ts');
  const { runResearchWorkerCycle } = await import('../server/researchWorker.ts');
  const { decryptSecret, encryptSecret, hashPassword } = await import('../server/crypto.ts');

  const validResearchJson = (overview = 'Commercial HVAC and emergency dispatch service.') =>
    JSON.stringify({
      company_overview: overview,
      main_services: ['Commercial HVAC', 'Preventive Maintenance'],
      target_audience: 'Facility managers',
      business_positioning: '24/7 rapid response contractor',
      website_observations: ['Quote request form only, no instant callback'],
      operational_challenges: ['Missed after-hours service calls'],
      bottleneck_hypotheses: ['Delayed inbound lead response'],
      opportunities: ['Automated intake & dispatch'],
      personalization_angles: ['Quote form callback latency'],
      recommended_framework: 'B',
      recommended_reason: 'Operational bottleneck aligns with value-first outreach.',
      verified_facts: ['Offers commercial HVAC maintenance'],
      unknown_fields: ['Exact fleet size'],
      confidence_score: 88,
    });

  try {
    // Seed org with openai/gpt-oss-120b on Groq
    const { org, user } = await db.createOrganizationWithOwner({
      orgName: 'Prod Fixes Org',
      fullName: 'Owner Name',
      email: 'owner@prodfix.local',
      passwordHash: hashPassword('StrongPass123!'),
    });

    const initialSettings = await db.getSettings(org.id);
    assert.equal(initialSettings.research_max_completion_tokens, 800);
    assert.equal(initialSettings.research_input_token_budget, 2800);
    assert.equal(initialSettings.research_request_delay_ms, 4000);
    assert.equal(initialSettings.research_tpm_limit, 8000);
    assert.equal(initialSettings.research_otpm_limit, 2000);
    assert.equal(inferProviderFromModel('openai/gpt-oss-120b'), 'groq');

    await db.upsertSettings(org.id, {
      crawl4ai_base_url: crawlBaseUrl,
      research_worker_paused: false,
      research_auto_backfill: true,
      research_concurrency: 1,
      // Deliberately test settings above Groq ceilings to ensure gpt-oss-120b hard caps apply
      research_max_completion_tokens: 2000,
      research_input_token_budget: 6000,
      research_request_delay_ms: 0, // fast unit execution first; pacing checked explicitly below
      research_tpm_limit: 50_000,
      research_otpm_limit: 20_000,
    });

    const researchAgent = await db.getAgentConfigBySlug(org.id, 'research');
    assert(researchAgent);
    await db.updateAgentConfig(org.id, researchAgent.agent.id, {
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      fallback_provider: 'auto',
      fallback_model: '',
      updated_by: user.id,
    });

    await db.createGeminiKey(org.id, {
      name: 'Groq Key',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'openai/gpt-oss-120b',
      key_enc: encryptSecret('gsk_test_key_999'),
      key_hint: 'gsk_...999',
      key_fingerprint: 'fp_prod_fix_groq',
      google_cloud_project: 'groq-prod',
    });

    // TEST 1: Groq openai/gpt-oss-120b token budget <= 2800, prompt compaction, PII stripped, multi-stage split
    let aiBehavior: 'normal' | 'repair_once_success' | 'always_bad_json' | 'rate_limit_413_once' = 'normal';
    const recordedOps: Array<{ operation: string; promptTokens: number; sysTokens: number; prompt: string }> = [];

    setTestAiProvider(async ({ operation, prompt, systemInstruction }) => {
      const promptTokens = estimateTokens(prompt);
      const sysTokens = estimateTokens(systemInstruction);
      recordedOps.push({ operation, promptTokens, sysTokens, prompt });

      // Enforce hard Groq budget on every single call (<= 2800 input tokens)
      assert(
        promptTokens + sysTokens <= 2800,
        `Expected prompt+system <= 2800 tokens for openai/gpt-oss-120b, got ${promptTokens + sysTokens} (op=${operation})`
      );
      assert(
        !prompt.includes('secretperson@') && !prompt.includes('SecretFirst'),
        'Unnecessary PII (lead first_name/email) must not be sent to Groq'
      );

      if (aiBehavior === 'rate_limit_413_once') {
        aiBehavior = 'normal';
        throw new HttpStatusError(413, 'Request too large for model openai/gpt-oss-120b on TPM, Limit 8000', {
          retryAfterMs: 250,
          isRateLimit: true,
        });
      }

      if (operation === 'research_stage_extract') {
        return '- Offers commercial HVAC preventative maintenance & chiller retrofits in Dallas TX.\n- Uses online quote form without instant callback.';
      }

      if (aiBehavior === 'always_bad_json') {
        if (operation === 'research_analysis') {
          throw new JsonValidationError('Groq 400 json_validate_failed', {
            rawOutput: '{"company_overview":"Partial only"',
          });
        }
        if (operation === 'research_analysis_repair') {
          return '{"company_overview":"Still incomplete without required fields"}';
        }
      }

      if (aiBehavior === 'repair_once_success') {
        if (operation === 'research_analysis') {
          throw new JsonValidationError('Groq 400 json_validate_failed', {
            rawOutput: '{"company_overview":"HVAC co","main_services":["HVAC"',
          });
        }
        if (operation === 'research_analysis_repair') {
          return validResearchJson('Recovered via compact single repair retry.');
        }
      }

      return validResearchJson();
    });

    const { lead: bigSiteLead } = await db.createLead(org.id, {
      first_name: 'SecretFirst',
      last_name: 'SecretLast',
      email: 'secretperson@bighvac.com',
      company_name: 'Big HVAC Dallas',
      website: 'https://bighvac.com',
      industry: 'HVAC',
      custom_notes: 'X'.repeat(400),
    });

    crawlMode = 'oversized';
    const bigRes = await researchLeadWebsite(org.id, bigSiteLead.id);
    assert.equal(bigRes.recommended_framework, 'B');
    const stageOps = recordedOps.filter((r) => r.operation === 'research_stage_extract');
    const mainOps = recordedOps.filter((r) => r.operation === 'research_analysis');
    assert(stageOps.length >= 2, `Expected multi-stage splitting (>=2 stage extracts), got ${stageOps.length}`);
    assert.equal(mainOps.length, 1);

    // Explicitly verify 8000 TPM cap and 4000ms pacing check for openai/gpt-oss-120b
    await db.upsertSettings(org.id, { research_request_delay_ms: 4000 });
    const tpmGateCheck = await checkResearchRateBudget(org.id, 2800);
    assert.equal(tpmGateCheck.tpmLimit, 8000, 'gpt-oss-120b TPM limit must be capped at 8000');
    assert.equal(tpmGateCheck.otpmLimit, 2000, 'gpt-oss-120b OTPM limit must be capped at 2000');
    assert.equal(tpmGateCheck.allowed, false, '8000 TPM budget must gate oversized burst');

    const smallDelayCheck = await checkResearchRateBudget(org.id, 300, 100);
    assert.equal(smallDelayCheck.allowed, false, '4000ms pacing must gate consecutive research call');
    assert(smallDelayCheck.waitMs > 0 && smallDelayCheck.waitMs <= 4000);
    console.log('[PASS] 1. Groq openai/gpt-oss-120b enforces <=2800 input, <=8000 TPM, 4000ms delay, PII compaction & multi-stage splitting');

    // TEST 2: Truncated JSON safety + Strict Validation + Single Repair Retry + Queue Retry on json_validate_failed
    const { org: org2, user: user2 } = await db.createOrganizationWithOwner({
      orgName: 'Prod Fixes Org 2',
      fullName: 'Owner Two',
      email: 'owner2@prodfix.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    await db.upsertSettings(org2.id, {
      crawl4ai_base_url: crawlBaseUrl,
      research_worker_paused: false,
      research_auto_backfill: true,
      research_concurrency: 1,
      research_max_completion_tokens: 800,
      research_input_token_budget: 2800,
      research_request_delay_ms: 0,
      research_tpm_limit: 8000,
      research_otpm_limit: 2000,
    });
    const researchAgent2 = await db.getAgentConfigBySlug(org2.id, 'research');
    assert(researchAgent2);
    await db.updateAgentConfig(org2.id, researchAgent2.agent.id, {
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      fallback_provider: 'auto',
      fallback_model: '',
      updated_by: user2.id,
    });
    await db.createGeminiKey(org2.id, {
      name: 'Groq Key 2',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'openai/gpt-oss-120b',
      key_enc: encryptSecret('gsk_test_key_888'),
      key_hint: 'gsk_...888',
      key_fingerprint: 'fp_prod_fix_groq_2',
      google_cloud_project: 'groq-prod-2',
    });

    // 2a. Truncated JSON with all fields closed cleanly
    const fullStr = validResearchJson();
    const truncatedComplete = fullStr.slice(0, -2); // missing "8}" or "}"
    const repairedStruct = parseAndRepairTruncatedJson(truncatedComplete + '8}');
    assert.equal(validateResearchPayload(repairedStruct).valid, true);

    // 2b. Truncated JSON missing fields -> must NEVER pass validation or write to DB
    const partialTruncated = parseAndRepairTruncatedJson('{"company_overview":"Only overview","main_services":["HVAC"');
    const badCheck = validateResearchPayload(partialTruncated);
    assert.equal(badCheck.valid, false);
    await assert.rejects(
      () =>
        db.upsertLeadResearch(org2.id, bigSiteLead.id, {
          company_overview: 'Only overview',
          main_services: [],
          target_audience: '',
          business_positioning: '',
          website_observations: [],
          operational_challenges: [],
          bottleneck_hypotheses: [],
          opportunities: [],
          personalization_angles: [],
          recommended_framework: 'B',
          recommended_reason: '',
          verified_facts: [],
          unknown_fields: [],
          confidence_score: 0,
          source_urls: [],
          raw_markdown: '',
        }),
      /Incomplete or invalid research report/
    );

    // 2c. Single compact repair retry succeeds
    crawlMode = 'compact';
    recordedOps.length = 0;
    aiBehavior = 'repair_once_success';
    const { lead: repairLead } = await db.createLead(org2.id, {
      first_name: 'Repair',
      last_name: 'Lead',
      email: 'rep@repairco.com',
      company_name: 'Repair Co',
      website: 'https://repairco.com',
    });
    const repairRes = await researchLeadWebsite(org2.id, repairLead.id);
    assert.equal(repairRes.company_overview, 'Recovered via compact single repair retry.');
    assert.equal(recordedOps.length, 2, 'Should run 1 initial attempt + 1 repair retry = 2 calls');

    // 2d. Persistent json_validate_failed stops after 1 repair, NEVER marks completed, reschedules in queue, and recovers!
    recordedOps.length = 0;
    aiBehavior = 'always_bad_json';
    const { lead: badJsonLead } = await db.createLead(org2.id, {
      first_name: 'BadJson',
      last_name: 'Lead',
      email: 'bad@jsonco.com',
      company_name: 'Bad JSON Co',
      website: 'https://badjsonco.com',
    });
    await db.enqueueResearchJob(org2.id, { leadId: badJsonLead.id, priority: 90 });
    await runResearchWorkerCycle({ organizationId: org2.id, skipBackfill: true, waitForCompletion: true });

    assert.equal(recordedOps.length, 2, 'Must retry malformed JSON at most ONCE (no unlimited regeneration)');
    const leadMidBad = await db.getLead(org2.id, badJsonLead.id);
    assert.equal(leadMidBad?.research_status, 'pending', 'Incomplete/invalid JSON must NEVER mark lead completed');
    assert.equal(await db.getLeadResearch(org2.id, badJsonLead.id), null, 'Incomplete research must NEVER be saved to DB');
    const errText = leadMidBad?.research_error || '';
    assert(errText.includes('json_validate_failed') || errText.length > 0);
    const snapMid = await db.getResearchQueueSnapshot(org2.id);
    assert.equal(snapMid.retrying, 1, 'Failed JSON validation job must be scheduled for retry');
    assert(snapMid.recentJobs[0].last_error.length > 0, 'Meaningful error must be persisted on job');

    // Now simulate retry succeeding once transient bad output clears
    aiBehavior = 'normal';
    await new Promise((r) => setTimeout(r, 550));
    await runResearchWorkerCycle({ organizationId: org2.id, skipBackfill: true, waitForCompletion: true });
    assert.equal((await db.getLead(org2.id, badJsonLead.id))?.research_status, 'completed');
    assert.notEqual(await db.getLeadResearch(org2.id, badJsonLead.id), null);

    // 2e. 413 TPM exponential backoff recovery
    const { lead: rateLead } = await db.createLead(org2.id, {
      first_name: 'Tpm413',
      last_name: 'Lead',
      email: 'tpm413@co.com',
      company_name: 'TPM 413 Co',
      website: 'https://tpm413co.com',
    });
    await db.enqueueResearchJob(org2.id, { leadId: rateLead.id, priority: 95 });
    aiBehavior = 'rate_limit_413_once';
    await runResearchWorkerCycle({ organizationId: org2.id, skipBackfill: true, waitForCompletion: true });
    assert.equal((await db.getLead(org2.id, rateLead.id))?.research_status, 'pending');
    await new Promise((r) => setTimeout(r, 550));
    await runResearchWorkerCycle({ organizationId: org2.id, skipBackfill: true, waitForCompletion: true });
    assert.equal((await db.getLead(org2.id, rateLead.id))?.research_status, 'completed');
    console.log('[PASS] 2. Strict JSON validation, single repair retry, incomplete blocking, and queue retries verified');

    // TEST 3: Unlimited Leads (>1,000) via Supabase Range Pagination, Counts, Search, Tags & Chunked Deletion
    process.env.SUPABASE_URL = mockSupaUrl;
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_mock_local_test';
    const supaInit = await initSupabaseIfAvailable(decryptSecret);
    assert.equal(supaInit.connected, true);
    assert.equal(getDatabaseStatus().driver, 'supabase');

    const supaOrgId = 'org-supa-scale-1';
    mockSupabase.tables.organizations.push({ id: supaOrgId, name: 'Scale Org', created_at: new Date().toISOString() });
    mockSupabase.tables.application_settings.push({
      id: 'settings-supa-1',
      organization_id: supaOrgId,
      research_auto_backfill: true,
      research_worker_paused: false,
      research_max_completion_tokens: 800,
      research_input_token_budget: 2800,
      research_request_delay_ms: 4000,
      research_tpm_limit: 8000,
      research_otpm_limit: 2000,
    });

    // Seed 2,500 leads in mock Supabase (PostgREST mock strictly enforces 1,000-row cap per request!)
    const baseMs = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 2500; i++) {
      const ts = new Date(baseMs + (2500 - i) * 1000).toISOString();
      mockSupabase.tables.leads.push({
        id: `supa-lead-${String(i).padStart(4, '0')}`,
        organization_id: supaOrgId,
        first_name: `First${i}`,
        last_name: `Last${i}`,
        email: `prospect-${i}@domain-${i % 20}.com`,
        company_name: i >= 1500 ? `Beyond1000 Clinic ${i}` : `Early Corp ${i}`,
        website: `https://domain-${i}.com`,
        industry: i % 2 === 0 ? 'Dental' : 'HVAC',
        location: 'Austin, TX',
        country: 'US',
        timezone: 'America/Chicago',
        phone: '',
        custom_notes: '',
        tags: i >= 1500 ? ['vip-past-1000'] : ['early-batch'],
        research_version: 1,
        research_error: '',
        last_researched_at: i < 500 ? ts : null,
        research_status: i < 500 ? 'completed' : 'pending',
        outreach_status: 'new',
        created_at: ts,
        updated_at: ts,
      });
    }

    // 3a. Exact Overview counts beyond 1,000
    const supaCounts = await db.getLeadCounts(supaOrgId);
    assert.equal(supaCounts.totalLeads, 2500, 'getLeadCounts must return full 2500, not 1000');
    assert.equal(supaCounts.researchedLeads, 500);
    assert.equal(supaCounts.pendingLeads, 2000);

    // 3b. Range-paginated listLeads returns all 2,500
    const allSupaLeads = await db.listLeads(supaOrgId);
    assert.equal(allSupaLeads.length, 2500, 'listLeads must range-paginate past 1000 PostgREST limit');

    // 3c. Paginated query on page 40 (rows 1950-1999) + out-of-range page clamp + tags past row 1000
    const page40 = await db.queryLeadsPaginated(supaOrgId, { page: 40, pageSize: 50 });
    assert.equal(page40.total, 2500);
    assert.equal(page40.totalPages, 50);
    assert.equal(page40.page, 40);
    assert.equal(page40.leads.length, 50);
    assert.equal(page40.counts.all, 2500);
    assert(page40.availableTags.includes('vip-past-1000'), 'Tags past row 1000 must be discovered');

    const clampedPage = await db.queryLeadsPaginated(supaOrgId, { page: 999, pageSize: 50 });
    assert.equal(clampedPage.page, 50);
    assert.equal(clampedPage.leads.length, 50, 'Clamped out-of-range page must re-fetch valid last page');

    // 3d. Search & JSONB tag filter + listMatchingLeadIds across 1000+ boundary
    const tagFiltered = await db.queryLeadsPaginated(supaOrgId, { tag: 'vip-past-1000', pageSize: 50 });
    assert.equal(tagFiltered.total, 1000, 'JSONB .contains tag filter must match all 1000 leads past row 1500');

    const searchRes = await db.queryLeadsPaginated(supaOrgId, { search: 'Beyond1000 Clinic 24', pageSize: 200 });
    assert.equal(searchRes.total, 100, 'Search must find Beyond1000 Clinic 2400..2499');

    const matchedIds = await db.listMatchingLeadIds(supaOrgId, { tag: 'vip-past-1000' });
    assert.equal(matchedIds.length, 1000, 'listMatchingLeadIds must return all matching IDs via range pagination');

    // 3e. Backfill discovers and enqueues >1000 leads across range pages
    const supaBackfill = await db.runResearchBackfill(supaOrgId, 1400);
    assert.equal(supaBackfill.enqueued, 1400, 'Backfill must enqueue >1000 pending leads across range pages');

    const supaQueueSnap = await db.getResearchQueueSnapshot(supaOrgId);
    assert.equal(supaQueueSnap.waiting, 1400, 'Queue snapshot must count >1000 waiting jobs accurately');

    // 3f. Bulk delete 250 leads (>100 batch URI limit!) from beyond row 1500 + verify exact DB totals
    const idsToDelete = matchedIds.slice(0, 250);
    const supaDeleted = await db.bulkDeleteLeads(supaOrgId, idsToDelete);
    assert.equal(supaDeleted, 250, 'Chunked bulkDeleteLeads must delete all 250 leads across pages');
    const postDeleteCounts = await db.getLeadCounts(supaOrgId);
    assert.equal(postDeleteCounts.totalLeads, 2250, 'Total lead count must reflect exact deletion');
    assert.equal(
      mockSupabase.tables.research_jobs.filter((j) => idsToDelete.includes(String(j.lead_id))).length,
      0,
      'Dependent research_jobs must be deleted'
    );

    console.log('[PASS] 3. Unlimited Supabase range pagination (>1000 leads), exact counts, search/tag filters, backfill & chunked bulk deletion verified');
    console.log(`\nALL PRODUCTION FIX VERIFICATION TESTS PASSED (crawlCalls=${crawlCount}).`);
  } finally {
    setTestAiProvider(null);
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
    await initSupabaseIfAvailable(decryptSecret).catch(() => {});
    await Promise.all([
      new Promise<void>((resolve) => crawlServer.close(() => resolve())),
      new Promise<void>((resolve) => mockSupabase.server.close(() => resolve())),
    ]);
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
