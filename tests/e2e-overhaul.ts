import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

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

function validResearchPayload(companyOverview: string) {
  return JSON.stringify({
    company_overview: companyOverview,
    main_services: ['Commercial HVAC', 'Preventive Maintenance'],
    target_audience: 'Facility & operations managers',
    business_positioning: '24/7 rapid-response commercial contractor',
    website_observations: ['Website uses a static contact form without instant dispatch confirmation'],
    operational_challenges: ['Delayed after-hours callback turnaround'],
    bottleneck_hypotheses: ['Manual triage slows urgent commercial dispatch'],
    opportunities: ['Instant triage & automated scheduling confirmation'],
    personalization_angles: ['After-hours quote form response latency'],
    recommended_framework: 'B',
    recommended_reason: 'Strong fit for operational dispatch bottleneck outreach.',
    verified_facts: ['Provides commercial HVAC maintenance and emergency service'],
    unknown_fields: ['Exact technician headcount'],
    confidence_score: 89,
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function waitForCondition<T>(
  fn: () => Promise<T | null | false>,
  timeoutMs = 20_000,
  intervalMs = 150
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for condition');
}

function spawnGlideServer(env: Record<string, string>): {
  proc: ChildProcess;
  stop: () => Promise<void>;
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

  proc.once('exit', (code) => {
    if (code && code !== 0 && code !== 143) {
      // eslint-disable-next-line no-console
      console.error('Child server exited unexpectedly:', code, logs.slice(-10).join(''));
    }
  });

  return { proc, stop };
}

function extractSessionCookie(setCookieHeader: string | null): string {
  assert(setCookieHeader, 'Expected Set-Cookie header from auth endpoint');
  const match = setCookieHeader.match(/glide_session=([^;]+)/);
  assert(match, `Expected glide_session cookie in "${setCookieHeader}"`);
  return `glide_session=${match[1]}`;
}

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-overhaul-${Date.now()}.db`);
  const scaleDbPath = path.join(os.tmpdir(), `glide-overhaul-scale-${Date.now()}.db`);
  const cleanupFiles = [
    tempDbPath,
    `${tempDbPath}-shm`,
    `${tempDbPath}-wal`,
    scaleDbPath,
    `${scaleDbPath}-shm`,
    `${scaleDbPath}-wal`,
  ];

  let crawlMode: 'compact' | 'large' = 'compact';
  let crawlFailRemaining = 0;
  let crawlCalls = 0;

  const mockCrawl = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/crawl' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        crawlCalls++;
        if (crawlFailRemaining > 0) {
          crawlFailRemaining--;
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Temporary Crawl4AI 503 outage' }));
          return;
        }
        const parsed = JSON.parse(body || '{}') as { urls?: string[] };
        const urls = parsed.urls || ['https://example.com'];
        const mdBody =
          crawlMode === 'large'
            ? Array.from(
                { length: 55 },
                (_, i) =>
                  `Section ${i + 1}: Commercial HVAC preventative maintenance, 24/7 emergency dispatch, roof-top chiller retrofits, service call intake form without live scheduling confirmation.`
              ).join('\n\n')
            : 'Commercial HVAC maintenance, emergency dispatch, preventive service agreements, and online estimate intake.';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            results: urls.map((u) => ({
              url: u,
              success: true,
              markdown: `# ${u}\n\n${mdBody}`,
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

  let primaryMode: 'normal' | '413_if_large' | 'always_429' = 'normal';
  let primaryCalls = 0;
  let primary413Count = 0;

  const mockAiPrimary = http.createServer((req, res) => {
    if (req.url?.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'custom-fast-1' }] }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      primaryCalls++;
      const parsed = JSON.parse(body || '{}') as {
        messages?: Array<{ role: string; content: string }>;
      };
      const totalChars = (parsed.messages || []).reduce((acc, m) => acc + (m.content?.length || 0), 0);

      if (primaryMode === 'always_429') {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        res.end(JSON.stringify({ error: { message: 'Rate limit exceeded (429)' } }));
        return;
      }
      if (primaryMode === '413_if_large' && totalChars > 3800) {
        primary413Count++;
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Request too large for TPM budget (${totalChars} chars)` } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: validResearchPayload(
                  primary413Count > 0
                    ? 'Recovered after 413 TPM context shrink without re-crawling.'
                    : 'Primary OpenAI-compatible research analysis complete.'
                ),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 420, completion_tokens: 180 },
        })
      );
    });
  });

  let backupCalls = 0;
  const mockAiBackup = http.createServer((req, res) => {
    if (req.url?.endsWith('/models') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      backupCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: validResearchPayload('Completed via automatic cross-provider failover.') },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 380, completion_tokens: 170 },
        })
      );
    });
  });

  await Promise.all([
    new Promise<void>((r) => mockCrawl.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => mockAiPrimary.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => mockAiBackup.listen(0, '127.0.0.1', () => r())),
  ]);

  const crawlPort = (mockCrawl.address() as net.AddressInfo).port;
  const aiPrimaryPort = (mockAiPrimary.address() as net.AddressInfo).port;
  const aiBackupPort = (mockAiBackup.address() as net.AddressInfo).port;

  const crawlBaseUrl = `http://127.0.0.1:${crawlPort}`;
  const aiPrimaryBaseUrl = `http://127.0.0.1:${aiPrimaryPort}/v1`;
  const aiBackupBaseUrl = `http://127.0.0.1:${aiBackupPort}/v1`;

  let activeServer: ReturnType<typeof spawnGlideServer> | null = null;

  try {
    const serverPort1 = await getFreePort();
    const baseUrl1 = `http://127.0.0.1:${serverPort1}`;
    const sharedEnv = {
      GLIDE_DB_PATH: tempDbPath,
      GLIDE_TEST_MODE: '1',
      GLIDE_SMTP_DRY_RUN: '1',
      SESSION_SECRET: 'overhaul-test-session-secret-0123456789abcdef',
      ENCRYPTION_KEY: 'overhaul-test-encryption-secret-0123456789abcdef',
      SUPABASE_URL: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      SUPABASE_ANON_KEY: '',
    };

    // 1. BOOT SERVER #1 -> AUTH SETUP, COOKIE, CSRF, WS, FULL WORKSPACE CONFIG
    activeServer = spawnGlideServer({ ...sharedEnv, PORT: String(serverPort1) });
    await waitForHealth(baseUrl1);

    const setupRes = await fetch(`${baseUrl1}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        orgName: 'Overhaul Persistence Org',
        fullName: 'Overhaul Owner',
        email: 'owner@overhaul.local',
        password: 'StrongPassword123!',
      }),
    });
    assert(setupRes.ok, `Setup failed: ${setupRes.status}`);
    const sessionCookie = extractSessionCookie(setupRes.headers.get('set-cookie'));

    // Cookie-only GET /api/auth/me (no Bearer token needed!)
    const meRes = await fetch(`${baseUrl1}/api/auth/me`, {
      headers: { Cookie: sessionCookie },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { user: { email: string } };
    assert.equal(meJson.user.email, 'owner@overhaul.local');

    // CSRF rejection when mutating via cookie without X-Requested-With or same-host Origin
    const csrfRejectRes = await fetch(`${baseUrl1}/api/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ email: 'csrf@test.com', company_name: 'CSRF Blocked' }),
    });
    assert.equal(csrfRejectRes.status, 403, 'Cookie POST without CSRF header/Origin must be rejected with 403');

    // WebSocket connects using HttpOnly cookie
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${serverPort1}/ws`, {
        headers: { Cookie: sessionCookie },
      });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WS cookie auth timeout'));
      }, 6000);
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { event?: string };
        if (msg.event === 'ws:connected') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const api = async (base: string, pathname: string, init: RequestInit = {}, cookie = sessionCookie) => {
      const res = await fetch(`${base}${pathname}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: cookie,
          ...(init.headers || {}),
        },
      });
      const json = (await res.json()) as Record<string, unknown>;
      assert(res.ok, `${init.method || 'GET'} ${pathname} failed (${res.status}): ${JSON.stringify(json)}`);
      return json;
    };

    // Configure ALL 7 AI providers (encrypted at rest, zero secret leak in responses)
    const providerPayloads = [
      { name: 'Gemini Prod', provider: 'gemini', apiKey: 'AIzaSyTestOverhaulKey111', default_model: 'gemini-3.1-flash-lite', autoTest: false },
      { name: 'Groq Prod', provider: 'groq', apiKey: 'gsk_overhaul_test_key_222', default_model: 'openai/gpt-oss-120b', autoTest: false },
      { name: 'OpenAI Prod', provider: 'openai', apiKey: 'sk-overhaul-test-key-333', default_model: 'gpt-4.1-mini', autoTest: false },
      { name: 'Anthropic Prod', provider: 'anthropic', apiKey: 'sk-ant-overhaul-test-key-444', default_model: 'claude-3-5-haiku-latest', autoTest: false },
      { name: 'OpenRouter Prod', provider: 'openrouter', apiKey: 'sk-or-overhaul-test-key-555', default_model: 'openai/gpt-4.1-mini', autoTest: false },
      { name: 'DeepSeek Mock', provider: 'deepseek', base_url: aiBackupBaseUrl, apiKey: 'sk-ds-overhaul-test-key-666', default_model: 'deepseek-chat', autoTest: false },
      { name: 'Custom Primary Mock', provider: 'custom', base_url: aiPrimaryBaseUrl, apiKey: 'sk-custom-overhaul-key-777', default_model: 'custom-fast-1', autoTest: false },
    ];
    for (const p of providerPayloads) {
      await api(baseUrl1, '/api/ai-keys', { method: 'POST', body: JSON.stringify(p) });
    }

    // Update Settings (Crawl4AI, Discord, sending defaults, research settings)
    await api(baseUrl1, '/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        crawl4ai_base_url: crawlBaseUrl,
        crawl4ai_api_token: 'crawl-secret-token-xyz',
        discord_webhook_url: 'https://discord.com/api/webhooks/123456/secret-hook',
        default_daily_limit: 55,
        default_timezone: 'America/Chicago',
        research_worker_paused: false,
        research_concurrency: 2,
        research_tpm_limit: 8000,
        research_otpm_limit: 2000,
        research_request_delay_ms: 0,
        research_input_token_budget: 2800,
        research_max_completion_tokens: 800,
      }),
    });

    // Update research & copywriter agent configs
    const agentsRes1 = (await api(baseUrl1, '/api/agents')) as {
      agents: Array<{ id: string; slug: string; model: string }>;
    };
    const researchAgent1 = agentsRes1.agents.find((a) => a.slug === 'research');
    const copyAgent1 = agentsRes1.agents.find((a) => a.slug === 'copywriter');
    assert(researchAgent1 && copyAgent1);
    await api(baseUrl1, `/api/agents/${researchAgent1.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        provider: 'custom',
        model: 'custom-fast-1',
        fallback_provider: 'deepseek',
        fallback_model: 'deepseek-chat',
        system_instructions: 'Persistent research system instruction v2',
      }),
    });
    await api(baseUrl1, `/api/agents/${copyAgent1.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4.1-mini',
        system_instructions: 'Persistent copywriter instruction v2',
      }),
    });

    // Add Mailbox & Knowledge Base document
    await api(baseUrl1, '/api/mailboxes', {
      method: 'POST',
      body: JSON.stringify({
        email: 'outreach@overhaul.local',
        display_name: 'Outreach Box',
        smtp_host: 'mail.spacemail.com',
        smtp_port: 465,
        smtp_pass: 'mailbox-secret-pass-999',
        daily_limit: 45,
      }),
    });
    await api(baseUrl1, '/api/knowledge', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Overhaul Playbook',
        category: 'offer',
        content: 'We deploy 24/7 dispatch intake automation for commercial HVAC contractors.',
      }),
    });

    // Stop server #1 completely and restart server #2 on a new port + SAME DB!
    await activeServer.stop();
    activeServer = null;

    const serverPort2 = await getFreePort();
    const baseUrl2 = `http://127.0.0.1:${serverPort2}`;
    activeServer = spawnGlideServer({ ...sharedEnv, PORT: String(serverPort2) });
    await waitForHealth(baseUrl2);

    // Existing session cookie must survive server restart without re-login!
    const meAfterRestart = await api(baseUrl2, '/api/auth/me');
    assert.equal((meAfterRestart.user as { email: string }).email, 'owner@overhaul.local');

    // Fresh login also works and must NOT clobber persisted configs
    const loginRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'owner@overhaul.local', password: 'StrongPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const freshCookie = extractSessionCookie(loginRes.headers.get('set-cookie'));

    const keysAfter = (await api(baseUrl2, '/api/ai-keys', {}, freshCookie)) as {
      keys: Array<{ id: string; provider: string; key_hint: string; apiKey?: string; key_enc?: string }>;
    };
    assert.equal(keysAfter.keys.length, 7, 'All 7 AI provider keys must persist across restart');
    for (const k of keysAfter.keys) {
      assert.equal(k.apiKey, undefined, 'Plaintext apiKey must never leak in API response');
      assert.equal(k.key_enc, undefined, 'Encrypted key_enc must never leak in API response');
    }
    const customKeyObj = keysAfter.keys.find((k) => k.provider === 'custom');
    const deepseekKeyObj = keysAfter.keys.find((k) => k.provider === 'deepseek');
    assert(customKeyObj && deepseekKeyObj);

    const settingsAfter = (await api(baseUrl2, '/api/settings', {}, freshCookie)) as {
      settings: Record<string, unknown>;
    };
    assert.equal(settingsAfter.settings.crawl4aiBaseUrl, crawlBaseUrl);
    assert.equal(settingsAfter.settings.crawl4aiTokenConfigured, true);
    assert.equal(settingsAfter.settings.discordConfigured, true);
    assert.equal(settingsAfter.settings.crawl4ai_token_enc, undefined);
    assert.equal(settingsAfter.settings.default_daily_limit, 55);
    assert.equal(settingsAfter.settings.default_timezone, 'America/Chicago');

    const agentsAfter = (await api(baseUrl2, '/api/agents', {}, freshCookie)) as {
      agents: Array<{
        slug: string;
        config: { provider: string; model: string; system_instructions: string };
      }>;
    };
    const rAgentAfter = agentsAfter.agents.find((a) => a.slug === 'research');
    assert.equal(rAgentAfter?.config?.provider, 'custom');
    assert.equal(rAgentAfter?.config?.model, 'custom-fast-1');
    assert.equal(rAgentAfter?.config?.system_instructions, 'Persistent research system instruction v2');

    const mbAfter = (await api(baseUrl2, '/api/mailboxes', {}, freshCookie)) as {
      mailboxes: Array<{ email: string; daily_limit: number; smtp_pass?: string; smtp_pass_enc?: string }>;
    };
    assert.equal(mbAfter.mailboxes.length, 1);
    assert.equal(mbAfter.mailboxes[0].email, 'outreach@overhaul.local');
    assert.equal(mbAfter.mailboxes[0].smtp_pass, undefined);
    assert.equal(mbAfter.mailboxes[0].smtp_pass_enc, undefined);

    const kbAfter = (await api(baseUrl2, '/api/knowledge', {}, freshCookie)) as {
      entries: Array<{ title: string }>;
    };
    assert(kbAfter.entries.some((d) => d.title === 'Overhaul Playbook'));
    console.log('[PASS] 1. Cookie auth, CSRF protection, WS cookie auth, zero-secret-leak & full persistence across server restart verified');

    // 2. SINGLE-LEAD PRIORITY RESEARCH VIA REAL API + REAL WORKER + REAL HTTP MOCKS
    const singleLeadRes = (await api(
      baseUrl2,
      '/api/leads',
      {
        method: 'POST',
        body: JSON.stringify({
          first_name: 'Single',
          last_name: 'Lead',
          email: 'single@acmehvac.com',
          company_name: 'Acme HVAC',
          website: 'https://acmehvac.com',
        }),
      },
      freshCookie
    )) as { lead: { id: string } };

    const triggerRes = await api(
      baseUrl2,
      `/api/leads/${singleLeadRes.lead.id}/research`,
      { method: 'POST', body: JSON.stringify({}) },
      freshCookie
    );
    assert.equal(triggerRes.queued, true, 'Single-lead trigger should enqueue priority job');

    const singleDetail = await waitForCondition(async () => {
      const detail = (await api(baseUrl2, `/api/leads/${singleLeadRes.lead.id}/detail`, {}, freshCookie)) as {
        lead: { research_status: string };
        research: { company_overview: string; is_partial?: boolean; verified_facts: string[] } | null;
      };
      return detail.lead.research_status === 'completed' && detail.research ? detail : null;
    });
    assert.equal(singleDetail.research?.is_partial, false);
    assert(singleDetail.research!.verified_facts.length > 0);
    console.log('[PASS] 2. Priority single-lead research endpoint drains asynchronously via worker with full quality report');

    // 3. FAULT INJECTION OVER REAL HTTP
    // 3a. 413 TPM context shrink + cached crawl reuse (no re-crawl on retry!)
    await api(
      baseUrl2,
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify({
          research_tpm_limit: 40_000,
          research_otpm_limit: 10_000,
        }),
      },
      freshCookie
    );
    await api(
      baseUrl2,
      `/api/agents/${researchAgent1.id}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          provider: 'custom',
          model: 'custom-fast-1',
          fallback_provider: 'auto',
          fallback_model: 'none',
          key_pool_mode: 'specific_keys',
          assigned_key_ids: [customKeyObj.id],
        }),
      },
      freshCookie
    );

    crawlMode = 'large';
    primaryMode = '413_if_large';
    primary413Count = 0;
    const crawlCallsBefore3a = crawlCalls;

    const lead413Res = (await api(
      baseUrl2,
      '/api/leads',
      {
        method: 'POST',
        body: JSON.stringify({
          first_name: 'Big',
          last_name: 'Site',
          email: 'big@sitehvac.com',
          company_name: 'Big Site HVAC',
          website: 'https://bigsitehvac.com',
        }),
      },
      freshCookie
    )) as { lead: { id: string } };
    await api(baseUrl2, `/api/leads/${lead413Res.lead.id}/research`, { method: 'POST', body: JSON.stringify({}) }, freshCookie);

    const detail413 = await waitForCondition(async () => {
      const detail = (await api(baseUrl2, `/api/leads/${lead413Res.lead.id}/detail`, {}, freshCookie)) as {
        lead: { research_status: string };
        research: { company_overview: string } | null;
      };
      return detail.lead.research_status === 'completed' && detail.research ? detail : null;
    }, 25_000);
    assert(primary413Count >= 1, 'Expected simulated 413 TPM error before shrunk retry succeeded');
    assert(detail413.research!.company_overview.includes('without re-crawling'));
    assert.equal(crawlCalls - crawlCallsBefore3a, 1, 'Retry after 413 must reuse cached_crawl_json without re-crawling');

    // 3b. 429 Cross-provider automatic failover (custom -> deepseek)
    await api(
      baseUrl2,
      `/api/agents/${researchAgent1.id}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          provider: 'custom',
          model: 'custom-fast-1',
          fallback_provider: 'auto',
          fallback_model: 'none',
          key_pool_mode: 'specific_keys',
          assigned_key_ids: [customKeyObj.id, deepseekKeyObj.id],
        }),
      },
      freshCookie
    );
    crawlMode = 'compact';
    primaryMode = 'always_429';
    backupCalls = 0;
    const leadFailoverRes = (await api(
      baseUrl2,
      '/api/leads',
      {
        method: 'POST',
        body: JSON.stringify({
          first_name: 'Fail',
          last_name: 'Over',
          email: 'failover@hvac.com',
          company_name: 'Failover HVAC',
          website: 'https://failoverhvac.com',
        }),
      },
      freshCookie
    )) as { lead: { id: string } };
    await api(baseUrl2, `/api/leads/${leadFailoverRes.lead.id}/research`, { method: 'POST', body: JSON.stringify({}) }, freshCookie);

    const detailFailover = await waitForCondition(async () => {
      const detail = (await api(baseUrl2, `/api/leads/${leadFailoverRes.lead.id}/detail`, {}, freshCookie)) as {
        lead: { research_status: string };
        research: { company_overview: string } | null;
      };
      return detail.lead.research_status === 'completed' && detail.research ? detail : null;
    }, 25_000);
    assert(backupCalls >= 1, 'Expected backup DeepSeek provider to handle failover');
    assert(detailFailover.research!.company_overview.includes('cross-provider failover'));

    // 3c. Crawl4AI 503 outage recovery + invalid private URL permanent fail
    primaryMode = 'normal';
    crawlFailRemaining = 3; // Crawl batch retries once internally (2 calls) + worker retry recovers
    const leadOutageRes = (await api(
      baseUrl2,
      '/api/leads',
      {
        method: 'POST',
        body: JSON.stringify({
          first_name: 'Outage',
          last_name: 'Recover',
          email: 'outage@hvac.com',
          company_name: 'Outage Recover HVAC',
          website: 'https://outagerecover.com',
        }),
      },
      freshCookie
    )) as { lead: { id: string } };
    await api(baseUrl2, `/api/leads/${leadOutageRes.lead.id}/research`, { method: 'POST', body: JSON.stringify({}) }, freshCookie);

    const detailOutage = await waitForCondition(async () => {
      const detail = (await api(baseUrl2, `/api/leads/${leadOutageRes.lead.id}/detail`, {}, freshCookie)) as {
        lead: { research_status: string };
        research: { company_overview: string } | null;
      };
      return detail.lead.research_status === 'completed' && detail.research ? detail : null;
    }, 25_000);
    assert(detailOutage.research);

    const leadBadUrlRes = (await api(
      baseUrl2,
      '/api/leads',
      {
        method: 'POST',
        body: JSON.stringify({
          first_name: 'Private',
          last_name: 'Blocked',
          email: 'priv@blocked.com',
          company_name: 'Private URL Co',
          website: 'http://127.0.0.1/internal',
        }),
      },
      freshCookie
    )) as { lead: { id: string } };
    await api(baseUrl2, `/api/leads/${leadBadUrlRes.lead.id}/research`, { method: 'POST', body: JSON.stringify({}) }, freshCookie);
    const badUrlDetail = await waitForCondition(async () => {
      const detail = (await api(baseUrl2, `/api/leads/${leadBadUrlRes.lead.id}/detail`, {}, freshCookie)) as {
        lead: { research_status: string; research_error: string };
      };
      return detail.lead.research_status === 'failed' ? detail : null;
    }, 15_000);
    assert(badUrlDetail.lead.research_error.length > 0);
    console.log('[PASS] 3. Fault injection verified: 413 shrink+no-recrawl, 429 cross-provider failover, Crawl4AI 503 recovery & private URL rejection');

    // Stop server #2 before in-process 20-lead & 100-lead scale/restart tests
    await activeServer.stop();
    activeServer = null;

    // 4. CONCURRENT 20-LEAD TIGHT TPM DRAIN + 100-LEAD RESTART RECOVERY
    process.env.GLIDE_DB_PATH = scaleDbPath;
    process.env.GLIDE_TEST_MODE = '1';
    process.env.GLIDE_SMTP_DRY_RUN = '1';
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_SECRET_KEY = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    process.env.SUPABASE_ANON_KEY = '';
    primaryMode = 'normal';
    crawlMode = 'compact';
    crawlFailRemaining = 0;

    const { db } = await import('../server/db.ts');
    const { encryptSecret, hashPassword } = await import('../server/crypto.ts');
    const { runResearchWorkerCycle } = await import('../server/researchWorker.ts');
    const { releaseResearchTokenReservation, reserveResearchTokenBudget, setTestAiProvider } = await import('../server/ai.ts');

    setTestAiProvider(async () => validResearchPayload('High-scale autonomous queue completion.'));

    const { org: scaleOrg, user: scaleUser } = await db.createOrganizationWithOwner({
      orgName: 'Scale Queue Org',
      fullName: 'Scale Owner',
      email: 'scale@overhaul.local',
      passwordHash: hashPassword('StrongPassword123!'),
    });
    await db.upsertSettings(scaleOrg.id, {
      crawl4ai_base_url: crawlBaseUrl,
      research_worker_paused: false,
      research_auto_backfill: false,
      research_concurrency: 3,
      research_tpm_limit: 8000,
      research_otpm_limit: 2000,
      research_request_delay_ms: 0,
      research_input_token_budget: 2800,
      research_max_completion_tokens: 800,
    });
    const scaleAgent = await db.getAgentConfigBySlug(scaleOrg.id, 'research');
    assert(scaleAgent);
    await db.updateAgentConfig(scaleOrg.id, scaleAgent.agent.id, {
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      updated_by: scaleUser.id,
    });
    await db.createGeminiKey(scaleOrg.id, {
      name: 'Groq Scale Key',
      provider: 'groq',
      base_url: 'https://api.groq.com/openai/v1',
      default_model: 'openai/gpt-oss-120b',
      key_enc: encryptSecret('gsk_scale_test_key'),
      key_hint: 'gsk_...test',
      key_fingerprint: 'fp_scale_test',
      google_cloud_project: 'scale-proj',
    });

    // Verify synchronous slot reservation prevents >2 concurrent bursts under 8000 TPM
    const r1 = await reserveResearchTokenBudget(scaleOrg.id, 2800, 800);
    const r2 = await reserveResearchTokenBudget(scaleOrg.id, 2800, 800);
    const r3 = await reserveResearchTokenBudget(scaleOrg.id, 2800, 800);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false, '3rd concurrent slot must be blocked under 8000 TPM cap');
    releaseResearchTokenReservation(r1.reservationId);
    releaseResearchTokenReservation(r2.reservationId);

    // 4a. 20 concurrent leads with concurrency=3
    await db.upsertSettings(scaleOrg.id, {
      research_tpm_limit: 50_000,
      research_otpm_limit: 20_000,
    });
    await db.updateAgentConfig(scaleOrg.id, scaleAgent.agent.id, {
      provider: 'openai',
      model: 'gpt-4.1-mini',
      updated_by: scaleUser.id,
    });
    await db.createGeminiKey(scaleOrg.id, {
      name: 'OpenAI Scale Key',
      provider: 'openai',
      base_url: aiPrimaryBaseUrl,
      default_model: 'gpt-4.1-mini',
      key_enc: encryptSecret('sk_scale_openai_key'),
      key_hint: 'sk_...key',
      key_fingerprint: 'fp_scale_openai',
      google_cloud_project: 'scale-openai',
    });
    const batch20Ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const { lead } = await db.createLead(scaleOrg.id, {
        first_name: `Batch${i}`,
        last_name: 'Lead',
        email: `batch20_${i}@scale.com`,
        company_name: `Batch20 Co ${i}`,
        website: `https://batch20-${i}.com`,
      });
      batch20Ids.push(lead.id);
    }
    await db.bulkEnqueueResearchJobs(scaleOrg.id, batch20Ids, { priority: 70 });

    let loops = 0;
    while (loops < 30) {
      loops++;
      await runResearchWorkerCycle({ organizationId: scaleOrg.id, skipBackfill: true, waitForCompletion: true });
      const snap = await db.getResearchQueueSnapshot(scaleOrg.id);
      if (snap.waiting + snap.processing + snap.retrying === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const snap20 = await db.getResearchQueueSnapshot(scaleOrg.id);
    assert.equal(snap20.completed, 20, `Expected 20/20 completed, got ${JSON.stringify(snap20)}`);
    assert.equal(snap20.failed, 0);

    // 4b. 100-lead queue + simulated mid-run crash recovery
    // Raise TPM ceiling for fast 100-lead stress test in <5s while testing queue drain & crash recovery
    await db.upsertSettings(scaleOrg.id, {
      research_concurrency: 5,
      research_tpm_limit: 500_000,
      research_otpm_limit: 120_000,
    });

    const batch100Ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      const { lead } = await db.createLead(scaleOrg.id, {
        first_name: `Mass${i}`,
        last_name: 'Lead',
        email: `mass100_${i}@scale.com`,
        company_name: `Mass100 Co ${i}`,
        website: `https://mass100-${i}.com`,
      });
      batch100Ids.push(lead.id);
    }
    const bulk100 = await db.bulkEnqueueResearchJobs(scaleOrg.id, batch100Ids, { priority: 60 });
    assert.equal(bulk100.enqueued, 100);

    // Drain first batch, then simulate mid-run server restart by claiming 5 jobs and force-recovering stale processing jobs
    await runResearchWorkerCycle({ organizationId: scaleOrg.id, skipBackfill: true, waitForCompletion: true });
    for (let c = 0; c < 5; c++) {
      await db.claimNextResearchJob('crashed-worker-sim', 120_000, scaleOrg.id);
    }
    const recoveredCount = await db.recoverStaleResearchJobs(true);
    assert(recoveredCount >= 5, `Expected >=5 interrupted jobs recovered on restart, got ${recoveredCount}`);

    let drainLoops = 0;
    while (drainLoops < 60) {
      drainLoops++;
      await runResearchWorkerCycle({ organizationId: scaleOrg.id, skipBackfill: true, waitForCompletion: true });
      const snap = await db.getResearchQueueSnapshot(scaleOrg.id);
      if (snap.waiting + snap.processing + snap.retrying === 0) break;
    }
    const snap100 = await db.getResearchQueueSnapshot(scaleOrg.id);
    assert.equal(snap100.completed, 120, `Expected all 20+100=120 leads completed, got ${JSON.stringify(snap100)}`);
    assert.equal(snap100.failed, 0);
    assert.equal(snap100.waiting, 0);
    assert.equal(snap100.processing, 0);
    console.log('[PASS] 4. Concurrent 20-lead tight-TPM queue + 100-lead queue drain with mid-run restart recovery verified (120/120)');
    console.log(`ALL OVERHAUL E2E VERIFICATION TESTS PASSED (crawlCalls=${crawlCalls}, primaryAiCalls=${primaryCalls}, backupAiCalls=${backupCalls}).`);
  } finally {
    if (activeServer) {
      await activeServer.stop();
    }
    await new Promise<void>((r) => mockCrawl.close(() => r()));
    await new Promise<void>((r) => mockAiPrimary.close(() => r()));
    await new Promise<void>((r) => mockAiBackup.close(() => r()));
    for (const f of cleanupFiles) {
      fs.rmSync(f, { force: true });
    }
  }
}

main().catch((err) => {
  console.error('OVERHAUL TEST FAILED:', err);
  process.exit(1);
});
