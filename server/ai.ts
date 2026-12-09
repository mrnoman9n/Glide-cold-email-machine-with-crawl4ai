import { AsyncLocalStorage } from 'node:async_hooks';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { canDecryptSecret, decryptSecret } from './crypto.ts';
import { db, getSupabaseClient } from './db.ts';
import {
  estimateTokens,
  extractDeterministicWebsiteSignals,
  formatDeterministicSignalsForPrompt,
  sanitizeAndChunkWebsiteMarkdown,
  splitMarkdownIntoResearchChunks,
  type DeterministicWebsiteSignals,
} from './research-sanitize.ts';
import type {
  AgentKeyPoolMode,
  AgentProviderSetting,
  AgentSlug,
  AIProvider,
  Campaign,
  ConfidenceBreakdown,
  EmailSequenceStep,
  EvaluationBreakdown,
  GeminiApiKey,
  GeminiRateLimit,
  Lead,
  LeadResearch,
  LearningInsight,
  ReplyClassification,
  ResearchBusinessProfile,
  ResearchDepth,
  SafeGeminiApiKey,
  UsageAgentSlug,
  VariantCode,
} from './types.ts';
import { broadcastToOrg } from './ws.ts';

export { estimateTokens };

export type TestAiProviderFn = (input: {
  agentSlug: UsageAgentSlug;
  operation: string;
  prompt: string;
  systemInstruction: string;
}) => Promise<string> | string;

let testAiProvider: TestAiProviderFn | null = null;
export function setTestAiProvider(fn: TestAiProviderFn | null): void {
  testAiProvider = fn;
}

export const SUGGESTED_MODELS_BY_PROVIDER: Record<AIProvider, string[]> = {
  gemini: [
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-argon',
  ],
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
  anthropic: ['claude-sonnet-4-5', 'claude-3-5-haiku-latest', 'claude-opus-4-1'],
  openrouter: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct'],
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  custom: [],
};

export const PROVIDER_DEFAULT_BASE_URLS: Record<AIProvider, string> = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com',
  custom: '',
};

export const ENV_GEMINI_KEY_ID = 'env_gemini_api_key';

let rotationCursor = 0;

function normalizeProvider(raw: string | undefined): AIProvider {
  switch ((raw || '').trim().toLowerCase()) {
    case 'gemini':
      return 'gemini';
    case 'openai':
      return 'openai';
    case 'anthropic':
      return 'anthropic';
    case 'openrouter':
      return 'openrouter';
    case 'groq':
      return 'groq';
    case 'deepseek':
      return 'deepseek';
    case 'custom':
      return 'custom';
    default:
      return 'gemini';
  }
}

export function normalizeBaseUrl(provider: AIProvider, rawBaseUrl?: string): string {
  const cleaned = (rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (cleaned) return cleaned;
  return PROVIDER_DEFAULT_BASE_URLS[provider] || '';
}

export function isNonChatModel(modelId: string): boolean {
  const m = (modelId || '').trim().toLowerCase();
  if (!m) return false;
  return /whisper|orpheus|prompt-guard|llama-guard|playai-tts|\btts\b|embedding|rerank|moderation|dall-e|imagen|veo|lyria|distil-whisper/.test(m);
}

export function inferProviderFromModel(model: string): AIProvider | null {
  const m = model.trim().toLowerCase();
  if (!m) return null;
  if (m.startsWith('openai/gpt-oss') || m.startsWith('qwen/') || m.startsWith('moonshotai/')) return 'groq';
  if (m.includes('/')) return 'openrouter';
  if (m.startsWith('gemini')) return 'gemini';
  if (m.startsWith('claude')) return 'anthropic';
  if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4') || m.startsWith('chatgpt-')) {
    return 'openai';
  }
  if (m.startsWith('deepseek')) return 'deepseek';
  if (m.startsWith('llama-') || m.startsWith('llama3') || m.startsWith('llama4') || m.startsWith('mixtral-') || m.startsWith('gemma2-')) {
    return 'groq';
  }
  return null;
}

function createGenAiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function resolveProjectScope(key: {
  id: string;
  provider?: AIProvider;
  base_url?: string;
  google_cloud_project: string;
  isEnv?: boolean;
}): string {
  const provider = key.provider || 'gemini';
  const proj = key.google_cloud_project.trim().toLowerCase();
  if (proj) return provider === 'gemini' ? `gcp:${proj}` : `${provider}:${proj}`;
  if (key.isEnv) return `env:${provider}`;
  return `key:${provider}:${key.id}`;
}

export function toSafeGeminiKey(
  k: GeminiApiKey,
  rateLimits: GeminiRateLimit[] = []
): SafeGeminiApiKey {
  const { key_enc: _enc, key_fingerprint: _fp, ...rest } = k;
  const provider = k.provider || 'gemini';
  const projectScope = resolveProjectScope({
    id: k.id,
    provider,
    base_url: k.base_url,
    google_cloud_project: k.google_cloud_project,
  });
  const nowMs = Date.now();
  const activeCooldowns = rateLimits
    .filter(
      (rl) =>
        rl.project_scope === projectScope &&
        rl.cooldown_until &&
        new Date(rl.cooldown_until).getTime() > nowMs
    )
    .map((rl) => ({
      model: rl.model,
      cooldown_until: rl.cooldown_until!,
      last_status_code: rl.last_status_code,
      last_error: rl.last_error,
    }));

  const hasEncryptedPayload = Boolean(_enc);
  const decryptOk = !hasEncryptedPayload || canDecryptSecret(_enc);

  const effectiveStatus = !k.is_enabled
    ? 'disabled'
    : !decryptOk
    ? 'error'
    : k.status === 'rate_limited' && activeCooldowns.length === 0
    ? 'active'
    : k.status;

  return {
    ...rest,
    provider,
    base_url: k.base_url || '',
    default_model: k.default_model || '',
    status: effectiveStatus,
    last_error: !decryptOk
      ? 'Stored API key could not be decrypted under the current ENCRYPTION_KEY. Re-enter the key or restore ENCRYPTION_KEY.'
      : rest.last_error,
    has_key: hasEncryptedPayload && decryptOk,
    is_decryptable: decryptOk,
    project_scope: projectScope,
    active_cooldowns: activeCooldowns,
  };
}

function getEnvProviderKeys(): Array<{ id: string; provider: AIProvider; name: string; apiKey: string; baseUrl: string }> {
  const list: Array<{ id: string; provider: AIProvider; name: string; apiKey: string; baseUrl: string }> = [];
  const gemini = process.env.GEMINI_API_KEY?.trim();
  if (gemini) {
    list.push({
      id: ENV_GEMINI_KEY_ID,
      provider: 'gemini',
      name: 'Server Environment (GEMINI_API_KEY)',
      apiKey: gemini,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.gemini,
    });
  }
  const openai = process.env.OPENAI_API_KEY?.trim();
  if (openai) {
    list.push({
      id: 'env_openai_api_key',
      provider: 'openai',
      name: 'Server Environment (OPENAI_API_KEY)',
      apiKey: openai,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.openai,
    });
  }
  const anthropic = process.env.ANTHROPIC_API_KEY?.trim();
  if (anthropic) {
    list.push({
      id: 'env_anthropic_api_key',
      provider: 'anthropic',
      name: 'Server Environment (ANTHROPIC_API_KEY)',
      apiKey: anthropic,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.anthropic,
    });
  }
  const openrouter = process.env.OPENROUTER_API_KEY?.trim();
  if (openrouter) {
    list.push({
      id: 'env_openrouter_api_key',
      provider: 'openrouter',
      name: 'Server Environment (OPENROUTER_API_KEY)',
      apiKey: openrouter,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.openrouter,
    });
  }
  const groq = process.env.GROQ_API_KEY?.trim();
  if (groq) {
    list.push({
      id: 'env_groq_api_key',
      provider: 'groq',
      name: 'Server Environment (GROQ_API_KEY)',
      apiKey: groq,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.groq,
    });
  }
  const deepseek = process.env.DEEPSEEK_API_KEY?.trim();
  if (deepseek) {
    list.push({
      id: 'env_deepseek_api_key',
      provider: 'deepseek',
      name: 'Server Environment (DEEPSEEK_API_KEY)',
      apiKey: deepseek,
      baseUrl: PROVIDER_DEFAULT_BASE_URLS.deepseek,
    });
  }
  return list;
}

export async function hasAvailableGeminiKey(organizationId: string): Promise<boolean> {
  if (getEnvProviderKeys().length > 0) return true;
  const keys = await db.listGeminiKeys(organizationId);
  return keys.some((k) => k.is_enabled && canDecryptSecret(k.key_enc));
}

export const hasAvailableAiKey = hasAvailableGeminiKey;

interface KeyCandidate {
  id: string;
  name: string;
  provider: AIProvider;
  baseUrl: string;
  defaultModel: string;
  apiKey: string;
  googleCloudProject: string;
  projectScope: string;
  supportedModels: string[];
  requestCount: number;
  isEnv: boolean;
}

export class HttpStatusError extends Error {
  status: number;
  retryAfterMs?: number;
  isRateLimit?: boolean;
  rawOutput?: string;
  constructor(
    status: number,
    message: string,
    options?: { retryAfterMs?: number; isRateLimit?: boolean; rawOutput?: string }
  ) {
    super(message);
    this.status = status;
    this.retryAfterMs = options?.retryAfterMs;
    this.isRateLimit = options?.isRateLimit;
    this.rawOutput = options?.rawOutput;
  }
}

export class JsonValidationError extends Error {
  rawOutput: string;
  code: string;
  constructor(message: string, options?: { rawOutput?: string; code?: string }) {
    super(message);
    this.name = 'JsonValidationError';
    this.rawOutput = options?.rawOutput || '';
    this.code = options?.code || 'json_validate_failed';
  }
}

function parseGroqDurationMs(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  let totalMs = 0;
  const minMatch = trimmed.match(/(\d+(?:\.\d+)?)m(?!s)/);
  const secMatch = trimmed.match(/(\d+(?:\.\d+)?)s/);
  const msMatch = trimmed.match(/(\d+(?:\.\d+)?)ms/);
  if (minMatch) totalMs += Math.round(Number(minMatch[1]) * 60_000);
  if (secMatch) totalMs += Math.round(Number(secMatch[1]) * 1000);
  if (msMatch) totalMs += Math.round(Number(msMatch[1]));
  if (totalMs > 0) return totalMs;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric * 1000);
  return undefined;
}

function parseRetryAfterMsFromHeaders(headers: Headers): number | undefined {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const secs = Number(retryAfter.trim());
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.max(1000, Math.round(secs * 1000));
    }
    const parsedDate = Date.parse(retryAfter);
    if (!Number.isNaN(parsedDate)) {
      return Math.max(1000, parsedDate - Date.now());
    }
  }
  const resetTokens = parseGroqDurationMs(headers.get('x-ratelimit-reset-tokens'));
  const resetReqs = parseGroqDurationMs(headers.get('x-ratelimit-reset-requests'));
  if (resetTokens && resetReqs) return Math.max(resetTokens, resetReqs);
  return resetTokens || resetReqs;
}

function parseRetryAfterMsFromMessage(msg: string): number | undefined {
  const match = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*(ms|s|m|seconds?|minutes?)/i);
  if (!match) return undefined;
  const val = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(val)) return undefined;
  if (unit === 'ms') return Math.round(val);
  if (unit.startsWith('m')) return Math.round(val * 60_000);
  return Math.round(val * 1000);
}

interface TokenWindowEntry {
  ts: number;
  inputTokens: number;
  outputTokens: number;
}

interface OrgRateState {
  entries: TokenWindowEntry[];
  lastRequestAt: number;
  cooldownUntilMs: number;
  cooldownReason: string;
}

interface ActiveTokenReservation {
  id: string;
  organizationId: string;
  scopeKey: string;
  inputTokens: number;
  outputTokens: number;
  createdAt: number;
}

const ORG_FALLBACK_SCOPE = '__org__';
const orgRateStates = new Map<string, OrgRateState>();
const keyCooldownUntilMs = new Map<string, number>();
const activeTokenReservations = new Map<string, ActiveTokenReservation>();
const currentResearchReservation = new AsyncLocalStorage<string>();
let reservationSeq = 0;

function setKeyInMemoryCooldown(keyId: string, model: string, cooldownMs: number): void {
  if (!keyId || cooldownMs <= 0) return;
  const k = `${keyId}:${model.toLowerCase()}`;
  const until = Date.now() + cooldownMs;
  if (until > (keyCooldownUntilMs.get(k) || 0)) {
    keyCooldownUntilMs.set(k, until);
  }
}

function isKeyInMemoryCooldown(keyId: string, model: string): boolean {
  const k = `${keyId}:${model.toLowerCase()}`;
  const until = keyCooldownUntilMs.get(k) || 0;
  if (until <= Date.now()) {
    if (until > 0) keyCooldownUntilMs.delete(k);
    return false;
  }
  return true;
}

function clearKeyInMemoryCooldown(keyId: string, model: string): void {
  keyCooldownUntilMs.delete(`${keyId}:${model.toLowerCase()}`);
}

export function runWithResearchReservation<T>(
  reservationId: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  if (!reservationId) return fn();
  return currentResearchReservation.run(reservationId, fn);
}

function makeRateStateKey(organizationId: string, scopeKey = ORG_FALLBACK_SCOPE): string {
  return `${organizationId}:${scopeKey}`;
}

function makeProviderScopeKey(provider?: string | null, model?: string | null): string {
  const p = (provider || '').trim().toLowerCase();
  const m = (model || '').trim().toLowerCase();
  if (!p && !m) return ORG_FALLBACK_SCOPE;
  return `${p || 'auto'}:${m || 'default'}`;
}

function getRateStateForKey(organizationId: string, scopeKey = ORG_FALLBACK_SCOPE): OrgRateState {
  const fullKey = makeRateStateKey(organizationId, scopeKey);
  let state = orgRateStates.get(fullKey);
  if (!state) {
    state = { entries: [], lastRequestAt: 0, cooldownUntilMs: 0, cooldownReason: '' };
    orgRateStates.set(fullKey, state);
  }
  const now = Date.now();
  const cutoff = now - 60_000;
  state.entries = state.entries.filter((e) => e.ts > cutoff);
  if (state.cooldownUntilMs > 0 && state.cooldownUntilMs <= now) {
    state.cooldownUntilMs = 0;
    state.cooldownReason = '';
  }
  return state;
}

function pruneExpiredReservations(): void {
  const cutoff = Date.now() - 120_000;
  for (const [id, r] of activeTokenReservations.entries()) {
    if (r.createdAt < cutoff) {
      activeTokenReservations.delete(id);
    }
  }
}

function getActiveReservationTotals(
  organizationId: string,
  scopeKey: string
): { reservedIn: number; reservedOut: number; latestOtherReservedAt: number; activeCount: number } {
  pruneExpiredReservations();
  const selfReservationId = currentResearchReservation.getStore();
  let reservedIn = 0;
  let reservedOut = 0;
  let latestOtherReservedAt = 0;
  let activeCount = 0;
  for (const r of activeTokenReservations.values()) {
    if (r.organizationId !== organizationId) continue;
    if (selfReservationId && r.id === selfReservationId) continue;
    if (scopeKey === ORG_FALLBACK_SCOPE || r.scopeKey === scopeKey || r.scopeKey === ORG_FALLBACK_SCOPE) {
      reservedIn += r.inputTokens;
      reservedOut += r.outputTokens;
      activeCount++;
      if (r.createdAt > latestOtherReservedAt) {
        latestOtherReservedAt = r.createdAt;
      }
    }
  }
  return { reservedIn, reservedOut, latestOtherReservedAt, activeCount };
}

function getCombinedRateWindow(organizationId: string, scopeKey: string, concurrency = 1) {
  const scoped = getRateStateForKey(organizationId, scopeKey);
  const orgFallback = scopeKey === ORG_FALLBACK_SCOPE ? scoped : getRateStateForKey(organizationId, ORG_FALLBACK_SCOPE);
  const now = Date.now();
  const { reservedIn, reservedOut, latestOtherReservedAt, activeCount } = getActiveReservationTotals(organizationId, scopeKey);

  const combinedEntries =
    scopeKey === ORG_FALLBACK_SCOPE
      ? scoped.entries
      : [...scoped.entries, ...orgFallback.entries].sort((a, b) => a.ts - b.ts);

  const usedInWindow = combinedEntries.reduce((acc, e) => acc + e.inputTokens + e.outputTokens, 0);
  const outUsedInWindow = combinedEntries.reduce((acc, e) => acc + e.outputTokens, 0);
  const tpmUsed60s = usedInWindow + reservedIn + reservedOut;
  const otpmUsed60s = outUsedInWindow + reservedOut;
  // Allow parallel worker slots up to `concurrency` without stalling on in-flight reservation timestamps
  const blockOnOtherReservedAt = concurrency <= 1 || activeCount >= concurrency ? latestOtherReservedAt : 0;
  const lastRequestAt = Math.max(scoped.lastRequestAt, orgFallback.lastRequestAt, blockOnOtherReservedAt);
  const cooldownUntilMs = Math.max(scoped.cooldownUntilMs, orgFallback.cooldownUntilMs);
  const cooldownReason =
    scoped.cooldownUntilMs >= orgFallback.cooldownUntilMs
      ? scoped.cooldownReason || orgFallback.cooldownReason
      : orgFallback.cooldownReason;

  return {
    entries: combinedEntries,
    tpmUsed60s,
    otpmUsed60s,
    lastRequestAt,
    activeReservationCount: activeCount,
    cooldownUntilMs: cooldownUntilMs > now ? cooldownUntilMs : 0,
    cooldownReason,
  };
}

export function recordOrganizationTokenUsage(
  organizationId: string,
  inputTokens: number,
  outputTokens: number,
  provider?: string,
  model?: string
): void {
  const selfReservationId = currentResearchReservation.getStore();
  if (selfReservationId) {
    activeTokenReservations.delete(selfReservationId);
  }
  const scopeKey = makeProviderScopeKey(provider, model);
  const state = getRateStateForKey(organizationId, scopeKey);
  const now = Date.now();
  state.lastRequestAt = now;
  state.entries.push({
    ts: now,
    inputTokens: Math.max(0, Math.round(inputTokens)),
    outputTokens: Math.max(0, Math.round(outputTokens)),
  });
}

export function setOrganizationRateCooldown(
  organizationId: string,
  cooldownMs: number,
  reason: string,
  provider?: string,
  model?: string
): void {
  const scopeKey = makeProviderScopeKey(provider, model);
  const state = getRateStateForKey(organizationId, scopeKey);
  const until = Date.now() + Math.max(200, cooldownMs);
  if (until > state.cooldownUntilMs) {
    state.cooldownUntilMs = until;
    state.cooldownReason = reason.slice(0, 240);
  }
}

export async function checkResearchRateBudget(
  organizationId: string,
  estimatedInputTokens = 2800,
  estimatedOutputTokens?: number
): Promise<{
  allowed: boolean;
  waitMs: number;
  reason: string;
  tpmUsed60s: number;
  tpmLimit: number;
  otpmUsed60s: number;
  otpmLimit: number;
  inCooldown: boolean;
  cooldownUntil: string | null;
}> {
  const settings = await db.getSettings(organizationId);
  const runtime = await getAgentRuntime(organizationId, 'research').catch(() => null);
  const now = Date.now();

  const concurrency = Math.max(1, Math.min(10, Number(settings.research_concurrency ?? 1)));
  let resolvedPrimaryPool: Awaited<ReturnType<typeof resolveCandidates>> | null = null;
  if (runtime) {
    resolvedPrimaryPool = await resolveCandidates(organizationId, {
      provider: runtime.provider,
      model: runtime.model,
      keyPoolMode: runtime.keyPoolMode,
      assignedKeyIds: runtime.assignedKeyIds,
    });
  }

  const resolvedProvider =
    resolvedPrimaryPool?.resolvedProvider ||
    (runtime
      ? runtime.provider && runtime.provider !== 'auto'
        ? runtime.provider
        : inferProviderFromModel(runtime.model) || 'groq'
      : 'groq');
  const eligibleKeyCount = Math.max(1, resolvedPrimaryPool?.eligible.length || 1);
  const multiKeyCapacityFactor = Math.min(15, eligibleKeyCount);
  const scopeKey = runtime ? makeProviderScopeKey(resolvedProvider, runtime.model) : ORG_FALLBACK_SCOPE;
  const state = getCombinedRateWindow(organizationId, scopeKey, concurrency);

  const modelLower = (runtime?.model || '').toLowerCase();
  const isGptOss = modelLower.includes('gpt-oss');
  const isGroqProvider = resolvedProvider === 'groq';
  const configuredTpm = Math.max(1000, settings.research_tpm_limit || 8000);
  const configuredOtpm = Math.max(500, settings.research_otpm_limit || 2000);

  // Groq free tier has tight TPM/OTPM limits per key; aggregate pool scales across distinct eligible keys
  const baseTpmLimit = isGroqProvider
    ? isGptOss
      ? Math.min(8000, configuredTpm)
      : configuredTpm
    : configuredTpm <= 10_000
    ? Math.max(configuredTpm, 120_000)
    : configuredTpm;
  const baseOtpmLimit = isGroqProvider
    ? isGptOss
      ? Math.min(2000, configuredOtpm)
      : configuredOtpm
    : configuredOtpm <= 4_000
    ? Math.max(configuredOtpm, 40_000)
    : configuredOtpm;

  const tpmLimit = baseTpmLimit * multiKeyCapacityFactor;
  const otpmLimit = baseOtpmLimit * multiKeyCapacityFactor;

  const rawDelayMs = Math.max(0, settings.research_request_delay_ms ?? 4000);
  const perKeyAdjustedDelay =
    multiKeyCapacityFactor > 1 && rawDelayMs > 0
      ? Math.max(120, Math.round(rawDelayMs / multiKeyCapacityFactor))
      : rawDelayMs;
  const pacingDelayMs =
    concurrency > 1
      ? isGroqProvider
        ? Math.min(perKeyAdjustedDelay, multiKeyCapacityFactor >= 3 ? 250 : 500)
        : Math.min(perKeyAdjustedDelay, 120)
      : isGroqProvider
      ? multiKeyCapacityFactor >= 3
        ? Math.min(perKeyAdjustedDelay, 600)
        : perKeyAdjustedDelay
      : Math.min(perKeyAdjustedDelay, 400);
  const configuredOut = Math.max(250, settings.research_max_completion_tokens || 800);
  const reservedOutputTokens = estimatedOutputTokens !== undefined
    ? Math.max(50, estimatedOutputTokens)
    : isGptOss
    ? Math.min(1150, Math.max(configuredOut, 950))
    : configuredOut;

  const { tpmUsed60s, otpmUsed60s } = state;

  let activePoolAvailable = true;
  let dbEarliestRecoveryMs = 0;
  let hasAlternateAvailable = false;

  if (runtime && resolvedPrimaryPool) {
    const resolved = resolvedPrimaryPool;
    const primaryInMemoryCooldown = state.cooldownUntilMs > now;
    const approachingBudget =
      (state.entries.length > 0 || tpmUsed60s > 0) &&
      (tpmUsed60s + estimatedInputTokens + reservedOutputTokens > tpmLimit ||
        otpmUsed60s + reservedOutputTokens > otpmLimit);

    if ((resolved.allConfiguredCount > 0 && resolved.eligible.length === 0) || primaryInMemoryCooldown || approachingBudget) {
      // Check if an explicit fallback or another enabled provider key can take over before declaring cooldown
      const fbModel = (runtime.fallbackModel || '').trim();
      if (fbModel && fbModel !== 'none' && fbModel !== runtime.model) {
        const expectedFbProvider =
          runtime.fallbackProvider && runtime.fallbackProvider !== 'auto'
            ? normalizeProvider(runtime.fallbackProvider)
            : inferProviderFromModel(fbModel);
        const fbResolved = await resolveCandidates(organizationId, {
          provider: runtime.fallbackProvider,
          model: fbModel,
          keyPoolMode: runtime.keyPoolMode,
          assignedKeyIds: runtime.assignedKeyIds,
        });
        const fbProvider = fbResolved.resolvedProvider || expectedFbProvider || 'groq';
        const fbExplicitlySupported = fbResolved.eligible.some(
          (k) => k.defaultModel === fbModel || k.supportedModels.includes(fbModel)
        );
        const fbModelCompatibleWithProvider =
          fbExplicitlySupported ||
          !expectedFbProvider ||
          fbProvider === expectedFbProvider ||
          fbProvider === 'openrouter' ||
          fbProvider === 'custom';
        const primaryKeyIds = new Set(resolved.eligible.map((k) => k.id));
        const fbHasIndependentPool =
          fbProvider !== resolved.resolvedProvider ||
          fbResolved.eligible.some((k) => !primaryKeyIds.has(k.id));
        if (fbResolved.eligible.length > 0 && fbModelCompatibleWithProvider) {
          const fbState = getRateStateForKey(organizationId, makeProviderScopeKey(fbProvider, fbModel));
          if ((!approachingBudget || fbHasIndependentPool) && fbState.cooldownUntilMs <= now) {
            hasAlternateAvailable = true;
          }
        }
      }
      if (!hasAlternateAvailable) {
        const altTargets = await discoverAlternateProviderTargets(organizationId, {
          excludeProviders: resolved.resolvedProvider ? [resolved.resolvedProvider] : [],
          keyPoolMode: runtime.keyPoolMode,
          assignedKeyIds: runtime.assignedKeyIds,
        });
        hasAlternateAvailable = altTargets.length > 0;
      }
      if (resolved.allConfiguredCount > 0 && resolved.eligible.length === 0 && !hasAlternateAvailable) {
        activePoolAvailable = false;
        const futureCooldowns = resolved.rateLimits
          .filter((rl) => rl.model === runtime.model && rl.cooldown_until)
          .map((rl) => new Date(rl.cooldown_until!).getTime() - now)
          .filter((ms) => ms > 0);
        dbEarliestRecoveryMs = futureCooldowns.length > 0 ? Math.min(...futureCooldowns) : 15_000;
      }
    }
  }

  if (!activePoolAvailable) {
    const waitMs = Math.max(1500, dbEarliestRecoveryMs);
    return {
      allowed: false,
      waitMs,
      reason: 'All configured research API keys are cooling down after rate-limit responses.',
      tpmUsed60s,
      tpmLimit,
      otpmUsed60s,
      otpmLimit,
      inCooldown: true,
      cooldownUntil: new Date(now + waitMs).toISOString(),
    };
  }

  if (state.cooldownUntilMs > now && !hasAlternateAvailable) {
    const waitMs = state.cooldownUntilMs - now;
    return {
      allowed: false,
      waitMs,
      reason: state.cooldownReason || 'Provider cooldown active.',
      tpmUsed60s,
      tpmLimit,
      otpmUsed60s,
      otpmLimit,
      inCooldown: true,
      cooldownUntil: new Date(state.cooldownUntilMs).toISOString(),
    };
  }

  // Rolling 60s TPM / OTPM budget check (skip blocking if alternate model/provider has free capacity)
  if (
    !hasAlternateAvailable &&
    (state.entries.length > 0 || tpmUsed60s > 0) &&
    tpmUsed60s + estimatedInputTokens + reservedOutputTokens > tpmLimit
  ) {
    const oldest = state.entries[0];
    const waitMs = oldest ? Math.max(500, oldest.ts + 60_500 - now) : 5_000;
    return {
      allowed: false,
      waitMs,
      reason: `Approaching 60s TPM budget (${tpmUsed60s}/${tpmLimit} tokens). Pacing next request.`,
      tpmUsed60s,
      tpmLimit,
      otpmUsed60s,
      otpmLimit,
      inCooldown: true,
      cooldownUntil: new Date(now + waitMs).toISOString(),
    };
  }

  if (
    !hasAlternateAvailable &&
    (state.entries.length > 0 || otpmUsed60s > 0) &&
    otpmUsed60s + reservedOutputTokens > otpmLimit
  ) {
    const oldest = state.entries[0];
    const waitMs = oldest ? Math.max(500, oldest.ts + 60_500 - now) : 5_000;
    return {
      allowed: false,
      waitMs,
      reason: `Approaching 60s OTPM output budget (${otpmUsed60s}/${otpmLimit} output tokens). Pacing next request.`,
      tpmUsed60s,
      tpmLimit,
      otpmUsed60s,
      otpmLimit,
      inCooldown: true,
      cooldownUntil: new Date(now + waitMs).toISOString(),
    };
  }

  // Request pacing check (skipped when multiple distinct keys or parallel concurrency slots are free)
  if (
    pacingDelayMs > 0 &&
    state.lastRequestAt > 0 &&
    (concurrency <= 1 || state.activeReservationCount >= concurrency)
  ) {
    const elapsed = now - state.lastRequestAt;
    if (elapsed < pacingDelayMs) {
      return {
        allowed: false,
        waitMs: pacingDelayMs - elapsed,
        reason: `Request pacing (${pacingDelayMs}ms interval)`,
        tpmUsed60s,
        tpmLimit,
        otpmUsed60s,
        otpmLimit,
        inCooldown: false,
        cooldownUntil: null,
      };
    }
  }

  return {
    allowed: true,
    waitMs: 0,
    reason: 'Ready',
    tpmUsed60s,
    tpmLimit,
    otpmUsed60s,
    otpmLimit,
    inCooldown: false,
    cooldownUntil: null,
  };
}

export async function reserveResearchTokenBudget(
  organizationId: string,
  estimatedInputTokens = 2800,
  estimatedOutputTokens?: number
): Promise<{
  allowed: boolean;
  reservationId?: string;
  waitMs: number;
  reason: string;
  inCooldown: boolean;
}> {
  const budget = await checkResearchRateBudget(organizationId, estimatedInputTokens, estimatedOutputTokens);
  if (!budget.allowed) {
    return {
      allowed: false,
      waitMs: budget.waitMs,
      reason: budget.reason,
      inCooldown: budget.inCooldown,
    };
  }
  const runtime = await getAgentRuntime(organizationId, 'research').catch(() => null);
  let resolvedProvider: string = 'groq';
  if (runtime) {
    if (runtime.provider && runtime.provider !== 'auto') {
      resolvedProvider = runtime.provider;
    } else {
      const resolvedPool = await resolveCandidates(organizationId, {
        provider: runtime.provider,
        model: runtime.model,
        keyPoolMode: runtime.keyPoolMode,
        assignedKeyIds: runtime.assignedKeyIds,
      });
      resolvedProvider = resolvedPool.resolvedProvider || inferProviderFromModel(runtime.model) || 'groq';
    }
  }
  const scopeKey = runtime ? makeProviderScopeKey(resolvedProvider, runtime.model) : ORG_FALLBACK_SCOPE;
  const settings = await db.getSettings(organizationId);
  const configuredOut = Math.max(250, settings.research_max_completion_tokens || 800);
  const isGptOss = (runtime?.model || '').toLowerCase().includes('gpt-oss');
  const defaultOut = isGptOss ? Math.min(800, configuredOut) : configuredOut;
  const estOut = estimatedOutputTokens ?? Math.min(defaultOut, budget.otpmLimit);
  const reservationId = `res_${Date.now()}_${++reservationSeq}`;

  // Synchronous reservation prevents concurrent slots in the same tick from bursting
  activeTokenReservations.set(reservationId, {
    id: reservationId,
    organizationId,
    scopeKey,
    inputTokens: Math.max(0, Math.round(estimatedInputTokens)),
    outputTokens: Math.max(50, Math.min(2000, Math.round(estOut))),
    createdAt: Date.now(),
  });

  return {
    allowed: true,
    reservationId,
    waitMs: 0,
    reason: 'Reserved',
    inCooldown: false,
  };
}

export function releaseResearchTokenReservation(reservationId?: string): void {
  if (!reservationId) return;
  activeTokenReservations.delete(reservationId);
}

export async function waitForResearchRateBudget(
  organizationId: string,
  estimatedInputTokens: number,
  estimatedOutputTokens: number,
  maxInlineWaitMs = 15_000
): Promise<void> {
  const deadline = Date.now() + maxInlineWaitMs;
  while (true) {
    const budget = await checkResearchRateBudget(
      organizationId,
      estimatedInputTokens,
      estimatedOutputTokens
    );
    if (budget.allowed) return;

    const remainingInline = deadline - Date.now();
    if (budget.waitMs > remainingInline) {
      throw new HttpStatusError(429, budget.reason, {
        retryAfterMs: budget.waitMs,
        isRateLimit: true,
      });
    }
    await new Promise((r) => setTimeout(r, Math.max(50, Math.min(budget.waitMs, remainingInline))));
  }
}

export async function getProviderRateStatuses(organizationId: string): Promise<
  Array<{
    provider: string;
    model: string;
    inCooldown: boolean;
    cooldownUntil: string | null;
    tpmUsed60s: number;
    tpmLimit: number;
  }>
> {
  const [settings, dbKeys, rateLimits, runtime] = await Promise.all([
    db.getSettings(organizationId),
    db.listGeminiKeys(organizationId),
    db.listRateLimits(organizationId),
    getAgentRuntime(organizationId, 'research').catch(() => null),
  ]);
  const defaultTpmLimit = Math.max(1000, settings.research_tpm_limit || 8000);
  const now = Date.now();
  const seen = new Set<string>();
  const statuses: Array<{
    provider: string;
    model: string;
    inCooldown: boolean;
    cooldownUntil: string | null;
    tpmUsed60s: number;
    tpmLimit: number;
  }> = [];

  const addEntry = (provider: AIProvider, model: string) => {
    const key = `${provider}:${model}`;
    if (seen.has(key)) return;
    seen.add(key);
    const scopeKey = makeProviderScopeKey(provider, model);
    const windowState = getCombinedRateWindow(organizationId, scopeKey);
    const dbCooldowns = rateLimits
      .filter(
        (rl) =>
          rl.project_scope.startsWith(provider === 'gemini' ? 'gcp:' : `${provider}:`) &&
          rl.model === model &&
          rl.cooldown_until &&
          new Date(rl.cooldown_until).getTime() > now
      )
      .map((rl) => new Date(rl.cooldown_until!).getTime());
    const earliestDbUntil = dbCooldowns.length > 0 ? Math.min(...dbCooldowns) : 0;
    const untilMs = Math.max(windowState.cooldownUntilMs, earliestDbUntil);
    const isGptOss = model.toLowerCase().includes('gpt-oss');
    statuses.push({
      provider,
      model,
      inCooldown: untilMs > now,
      cooldownUntil: untilMs > now ? new Date(untilMs).toISOString() : null,
      tpmUsed60s: windowState.tpmUsed60s,
      tpmLimit: isGptOss ? Math.min(8000, defaultTpmLimit) : defaultTpmLimit,
    });
  };

  if (runtime) {
    const p =
      runtime.provider && runtime.provider !== 'auto'
        ? normalizeProvider(runtime.provider)
        : inferProviderFromModel(runtime.model) || 'gemini';
    addEntry(p, runtime.model);
  }
  for (const k of dbKeys) {
    if (!k.is_enabled) continue;
    if (!canDecryptSecret(k.key_enc)) continue;
    const p = k.provider || 'gemini';
    const validSupported = (k.supported_models || []).find((sm) => sm.trim() && !isNonChatModel(sm));
    const m = k.default_model || validSupported || SUGGESTED_MODELS_BY_PROVIDER[p]?.[0] || 'default';
    addEntry(p, m);
  }
  for (const envEntry of getEnvProviderKeys()) {
    const m = SUGGESTED_MODELS_BY_PROVIDER[envEntry.provider]?.[0] || 'default';
    addEntry(envEntry.provider, m);
  }
  return statuses;
}

export async function getResearchRateLimitStatus(organizationId: string): Promise<{
  inCooldown: boolean;
  cooldownUntil: string | null;
  cooldownReason: string;
  tpmUsed60s: number;
  tpmLimit: number;
  otpmUsed60s: number;
  otpmLimit: number;
  activeKeysAvailable: number;
  totalConfiguredKeys: number;
  undecryptableKeys: number;
}> {
  const budget = await checkResearchRateBudget(organizationId, 0);
  const runtime = await getAgentRuntime(organizationId, 'research').catch(() => null);
  let activeKeysAvailable = 0;
  let totalConfiguredKeys = 0;
  let undecryptableKeys = 0;
  if (runtime) {
    const resolved = await resolveCandidates(organizationId, {
      provider: runtime.provider,
      model: runtime.model,
      keyPoolMode: runtime.keyPoolMode,
      assignedKeyIds: runtime.assignedKeyIds,
    });
    activeKeysAvailable = resolved.eligible.length;
    totalConfiguredKeys = resolved.allConfiguredCount + resolved.undecryptableCount;
    undecryptableKeys = resolved.undecryptableCount;
  } else {
    const keys = await db.listGeminiKeys(organizationId);
    undecryptableKeys = keys.filter((k) => k.is_enabled && k.key_enc && !canDecryptSecret(k.key_enc)).length;
    totalConfiguredKeys = keys.filter((k) => k.is_enabled).length + getEnvProviderKeys().length;
    activeKeysAvailable = Math.max(0, totalConfiguredKeys - undecryptableKeys);
  }
  return {
    inCooldown: budget.inCooldown,
    cooldownUntil: budget.cooldownUntil,
    cooldownReason: budget.inCooldown ? budget.reason : '',
    tpmUsed60s: budget.tpmUsed60s,
    tpmLimit: budget.tpmLimit,
    otpmUsed60s: budget.otpmUsed60s,
    otpmLimit: budget.otpmLimit,
    activeKeysAvailable,
    totalConfiguredKeys,
    undecryptableKeys,
  };
}

export async function getResearchAgentConfigSummary(organizationId: string): Promise<{
  provider: string;
  model: string;
  fallbackProvider: string;
  fallbackModel: string;
}> {
  try {
    const runtime = await getAgentRuntime(organizationId, 'research');
    const resolved = await resolveCandidates(organizationId, {
      provider: runtime.provider,
      model: runtime.model,
      keyPoolMode: runtime.keyPoolMode,
      assignedKeyIds: runtime.assignedKeyIds,
    });
    return {
      provider: resolved.resolvedProvider || (runtime.provider === 'auto' ? 'groq' : runtime.provider),
      model: runtime.model,
      fallbackProvider: runtime.fallbackProvider,
      fallbackModel: runtime.fallbackModel,
    };
  } catch {
    return {
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      fallbackProvider: 'auto',
      fallbackModel: '',
    };
  }
}

export function classifyAiError(err: unknown): {
  status: 'rate_limited' | 'unavailable' | 'error';
  httpStatus: number | null;
  isTransient: boolean;
  isAuthError: boolean;
  isJsonValidation?: boolean;
  retryAfterMs?: number;
  message: string;
} {
  const msg = err instanceof Error ? err.message : String(err);
  const statusProp =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  const errRetryAfter =
    typeof err === 'object' && err !== null && 'retryAfterMs' in err
      ? Number((err as { retryAfterMs?: unknown }).retryAfterMs)
      : NaN;
  const retryAfterMs =
    Number.isFinite(errRetryAfter) && errRetryAfter > 0
      ? errRetryAfter
      : parseRetryAfterMsFromMessage(msg);

  // Groq 413 Request Too Large / TPM / OTPM exceeded MUST be treated as transient rate-limit, never permanent key failure!
  if (
    statusProp === 413 ||
    /\b413\b|request too large|tokens per minute|output tokens per minute|\bTPM\b|\bOTPM\b/i.test(msg)
  ) {
    return {
      status: 'rate_limited',
      httpStatus: 413,
      isTransient: true,
      isAuthError: false,
      retryAfterMs,
      message: msg,
    };
  }

  if (
    statusProp === 429 ||
    /\b429\b|RESOURCE_EXHAUSTED|rate limit|rate_limit|quota exceeded|too many requests/i.test(msg)
  ) {
    return {
      status: 'rate_limited',
      httpStatus: 429,
      isTransient: true,
      isAuthError: false,
      retryAfterMs,
      message: msg,
    };
  }
  if (
    statusProp === 502 ||
    statusProp === 503 ||
    statusProp === 504 ||
    statusProp === 529 ||
    /\b502\b|\b503\b|\b504\b|\b529\b|UNAVAILABLE|high demand|overloaded|timed out|TimeoutError|AbortError|aborted|ECONNRESET|ETIMEDOUT/i.test(
      msg
    )
  ) {
    return {
      status: 'unavailable',
      httpStatus: Number.isFinite(statusProp) ? statusProp : 503,
      isTransient: true,
      isAuthError: false,
      retryAfterMs,
      message: msg,
    };
  }
  if (
    statusProp === 401 ||
    statusProp === 403 ||
    /\b401\b|\b403\b|API_KEY_INVALID|API key not valid|invalid_api_key|authentication_error|PERMISSION_DENIED|Unauthorized/i.test(
      msg
    )
  ) {
    return {
      status: 'error',
      httpStatus: Number.isFinite(statusProp) ? statusProp : 401,
      isTransient: false,
      isAuthError: true,
      message: msg,
    };
  }

  if (
    err instanceof JsonValidationError ||
    /json_validate_failed|Invalid research JSON|did not return valid JSON|truncated at max_completion_tokens/i.test(msg)
  ) {
    return {
      status: 'error',
      httpStatus: Number.isFinite(statusProp) ? statusProp : 422,
      isTransient: true,
      isAuthError: false,
      isJsonValidation: true,
      message: msg,
    };
  }

  return {
    status: 'error',
    httpStatus: Number.isFinite(statusProp) ? statusProp : null,
    isTransient: false,
    isAuthError: false,
    isJsonValidation: false,
    message: msg,
  };
}

function buildOpenAIChatUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function buildOpenAIModelsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/models`;
  }
  return `${clean}/models`;
}

function buildOpenAIEmbeddingsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) {
    return `${clean.slice(0, -'/chat/completions'.length)}/embeddings`;
  }
  return `${clean}/embeddings`;
}

async function resolveCandidates(
  organizationId: string,
  options: {
    provider?: AgentProviderSetting;
    model: string;
    keyPoolMode?: AgentKeyPoolMode;
    assignedKeyIds?: string[];
  }
): Promise<{
  eligible: KeyCandidate[];
  allConfiguredCount: number;
  undecryptableCount: number;
  rateLimits: GeminiRateLimit[];
  resolvedProvider: AIProvider | null;
}> {
  const [dbKeys, rateLimits] = await Promise.all([
    db.listGeminiKeys(organizationId),
    db.listRateLimits(organizationId),
  ]);

  const poolMode = options.keyPoolMode || 'all_eligible';
  const assignedSet = new Set(options.assignedKeyIds || []);

  const allCandidates: KeyCandidate[] = [];
  let undecryptableCount = 0;

  for (const k of dbKeys) {
    if (!k.is_enabled) continue;
    if (poolMode === 'specific_keys' && assignedSet.size > 0 && !assignedSet.has(k.id)) continue;
    const rawKey = decryptSecret(k.key_enc);
    if (!rawKey) {
      if (k.key_enc) undecryptableCount++;
      continue;
    }
    const provider = k.provider || 'gemini';
    const baseUrl = normalizeBaseUrl(provider, k.base_url);
    allCandidates.push({
      id: k.id,
      name: k.name,
      provider,
      baseUrl,
      defaultModel: k.default_model || '',
      apiKey: rawKey,
      googleCloudProject: k.google_cloud_project,
      projectScope: resolveProjectScope({
        id: k.id,
        provider,
        base_url: baseUrl,
        google_cloud_project: k.google_cloud_project,
      }),
      supportedModels: k.supported_models || [],
      requestCount: k.request_count || 0,
      isEnv: false,
    });
  }

  for (const envEntry of getEnvProviderKeys()) {
    const shouldIncludeEnv =
      poolMode === 'all_eligible' ||
      assignedSet.size === 0 ||
      assignedSet.has(envEntry.id);
    if (!shouldIncludeEnv) continue;
    allCandidates.push({
      id: envEntry.id,
      name: envEntry.name,
      provider: envEntry.provider,
      baseUrl: envEntry.baseUrl,
      defaultModel: '',
      apiKey: envEntry.apiKey,
      googleCloudProject: 'env-default',
      projectScope: resolveProjectScope({
        id: envEntry.id,
        provider: envEntry.provider,
        google_cloud_project: 'env-default',
        isEnv: true,
      }),
      supportedModels: [],
      requestCount: 0,
      isEnv: true,
    });
  }

  if (allCandidates.length === 0) {
    return { eligible: [], allConfiguredCount: 0, undecryptableCount, rateLimits, resolvedProvider: null };
  }

  // Determine target provider
  let targetProvider: AIProvider | null =
    options.provider && options.provider !== 'auto' ? normalizeProvider(options.provider) : null;

  if (!targetProvider) {
    // 1. Check if a configured key explicitly lists this model or sets it as defaultModel
    const matchingKey = allCandidates.find(
      (c) => c.defaultModel === options.model || c.supportedModels.includes(options.model)
    );
    if (matchingKey) {
      targetProvider = matchingKey.provider;
    } else {
      // 2. Infer from model name ONLY if at least one candidate belongs to that provider
      const inferred = inferProviderFromModel(options.model);
      if (inferred && allCandidates.some((c) => c.provider === inferred)) {
        targetProvider = inferred;
      } else if (inferred && allCandidates.some((c) => c.provider === 'openrouter' || c.provider === 'custom')) {
        // OpenRouter or Custom proxy can serve models with standard names too
        targetProvider = allCandidates.find((c) => c.provider === 'openrouter')?.provider || 'custom';
      } else {
        // 3. Fall back to the provider of configured workspace keys (never lock onto an unconfigured provider!)
        const nonEnvPreferred = allCandidates.find((c) => !c.isEnv);
        targetProvider = (nonEnvPreferred || allCandidates[0]).provider;
      }
    }
  }

  const providerFiltered = targetProvider
    ? allCandidates.filter((c) => c.provider === targetProvider)
    : allCandidates;

  const effectivePool = providerFiltered;
  if (effectivePool.length === 0) {
    return {
      eligible: [],
      allConfiguredCount: allCandidates.length,
      undecryptableCount,
      rateLimits,
      resolvedProvider: targetProvider,
    };
  }

  const nowMs = Date.now();
  const isInCooldown = (c: KeyCandidate, model: string): boolean => {
    if (isKeyInMemoryCooldown(c.id, model)) return true;
    const rl = rateLimits.find((r) => r.project_scope === c.projectScope && r.model === model);
    if (!rl || !rl.cooldown_until) return false;
    return new Date(rl.cooldown_until).getTime() > nowMs;
  };

  const nonCooling = effectivePool.filter((c) => !isInCooldown(c, options.model));

  const supportsModelScore = (c: KeyCandidate): number => {
    if (c.defaultModel && c.defaultModel === options.model) return 3;
    if (c.supportedModels.length === 0) return 1;
    if (c.supportedModels.includes(options.model)) return 2;
    return 0;
  };

  const cursor = rotationCursor++;
  const sorted = [...nonCooling].sort((a, b) => {
    const supDiff = supportsModelScore(b) - supportsModelScore(a);
    if (supDiff !== 0) return supDiff;
    if (a.isEnv !== b.isEnv) return a.isEnv ? 1 : -1;
    const reqDiff = a.requestCount - b.requestCount;
    if (reqDiff !== 0) return reqDiff;
    return (
      ((effectivePool.indexOf(a) + cursor) % effectivePool.length) -
      ((effectivePool.indexOf(b) + cursor) % effectivePool.length)
    );
  });

  return {
    eligible: sorted,
    allConfiguredCount: allCandidates.length,
    undecryptableCount,
    rateLimits,
    resolvedProvider: targetProvider,
  };
}

export function parseAndRepairTruncatedJson(raw: string): Record<string, unknown> {
  // Strip <think>...</think> reasoning blocks emitted by Qwen3 / DeepSeek / OSS reasoning models
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<\/think>/gi, ' ')
    .trim();
  const trimmed = withoutThink || raw.trim();
  if (!trimmed) {
    throw new JsonValidationError('json_validate_failed: Model returned empty output', { rawOutput: raw });
  }

  const tryParseObj = (candidate: string): Record<string, unknown> | null => {
    try {
      const val = JSON.parse(candidate) as unknown;
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, unknown>;
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryParseObj(trimmed);
  if (direct) return direct;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const working = (fenced?.[1] || trimmed).trim();
  const fencedParsed = tryParseObj(working);
  if (fencedParsed) return fencedParsed;

  const firstBrace = working.indexOf('{');
  if (firstBrace === -1) {
    throw new JsonValidationError(`json_validate_failed: Model did not return JSON object: ${trimmed.slice(0, 160)}`, {
      rawOutput: raw,
    });
  }

  const lastBrace = working.lastIndexOf('}');
  if (lastBrace > firstBrace) {
    const sliced = tryParseObj(working.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }

  // Safely attempt structural bracket closure on truncated JSON (never fabricates fields)
  const slice = working.slice(firstBrace);
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let output = '';

  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    output += ch;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') {
        if (stack[stack.length - 1] === ch) stack.pop();
      }
    }
  }

  if (escaped) output = output.slice(0, -1);
  if (inString) output += '"';

  // Trim dangling key-value colon or trailing comma before closing brackets
  output = output.replace(/,\s*"[^"]*"\s*:\s*$/s, '');
  output = output.replace(/,\s*"[^"]*"\s*$/s, '');
  output = output.replace(/,\s*$/s, '');
  output = output.replace(/:\s*$/s, ': null');

  while (stack.length > 0) {
    output += stack.pop();
  }

  const repaired = tryParseObj(output);
  if (repaired) return repaired;

  throw new JsonValidationError(`json_validate_failed: Unrecoverable malformed/truncated JSON: ${trimmed.slice(0, 160)}`, {
    rawOutput: raw,
  });
}

function parseJsonFromModelText(raw: string): Record<string, unknown> {
  return parseAndRepairTruncatedJson(raw);
}

export function validateResearchPayload(
  parsed: unknown
):
  | {
      valid: true;
      data: {
        company_overview: string;
        main_services: string[];
        target_audience: string;
        business_positioning: string;
        website_observations: string[];
        operational_challenges: string[];
        bottleneck_hypotheses: string[];
        opportunities: string[];
        personalization_angles: string[];
        recommended_framework: VariantCode;
        recommended_reason: string;
        verified_facts: string[];
        unknown_fields: string[];
        confidence_score: number;
        supporting_evidence?: string[];
        contradictions?: string[];
        business_profile?: ResearchBusinessProfile | null;
        raw_had_breakdown?: boolean;
        raw_confidence_breakdown?: ConfidenceBreakdown | null;
      };
    }
  | { valid: false; errors: string[] } {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, errors: ['Response root must be a JSON object'] };
  }
  const obj = parsed as Record<string, unknown>;
  const errors: string[] = [];

  const reqStr = (key: string, minLen: number): string => {
    const val = obj[key];
    if (typeof val !== 'string' || val.trim().length < minLen) {
      errors.push(`${key} must be a non-empty string (>= ${minLen} chars)`);
      return '';
    }
    return val.trim();
  };

  const reqStrArray = (key: string, minItems = 0): string[] => {
    const val = obj[key];
    if (!Array.isArray(val)) {
      errors.push(`${key} must be an array of strings`);
      return [];
    }
    const items: string[] = [];
    for (const item of val) {
      if (typeof item !== 'string') {
        errors.push(`${key} must contain only strings`);
        return [];
      }
      const trimmed = item.trim();
      if (trimmed) items.push(trimmed);
    }
    if (items.length < minItems) {
      errors.push(`${key} must contain at least ${minItems} item(s)`);
    }
    return items;
  };

  const optStrArray = (key: string): string[] => {
    const val = obj[key];
    if (!Array.isArray(val)) return [];
    return val
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  };

  const company_overview = reqStr('company_overview', 8);
  const main_services = reqStrArray('main_services', 0);
  const target_audience = reqStr('target_audience', 2);
  const business_positioning = reqStr('business_positioning', 2);
  const website_observations = reqStrArray('website_observations', 0);
  const operational_challenges = reqStrArray('operational_challenges', 0);
  const bottleneck_hypotheses = reqStrArray('bottleneck_hypotheses', 0);
  const opportunities = reqStrArray('opportunities', 0);
  const personalization_angles = reqStrArray('personalization_angles', 0);

  const fwRaw = typeof obj.recommended_framework === 'string' ? obj.recommended_framework.trim().toUpperCase() : 'A';
  const fwMatch = fwRaw.match(/\b([ABC])\b/)?.[1];
  const recommended_framework: VariantCode =
    fwRaw === 'A' || fwRaw === 'B' || fwRaw === 'C'
      ? (fwRaw as VariantCode)
      : fwMatch
      ? (fwMatch as VariantCode)
      : 'A';
  const recommended_reason =
    typeof obj.recommended_reason === 'string' && obj.recommended_reason.trim().length >= 3
      ? obj.recommended_reason.trim()
      : `Recommended framework ${recommended_framework} based on observed business profile and inbound channels.`;
  const verified_facts = reqStrArray('verified_facts', 0);
  const unknown_fields = reqStrArray('unknown_fields', 0);

  const rawScore = typeof obj.confidence_score === 'string' ? Number(obj.confidence_score) : obj.confidence_score;
  const confidence_score =
    typeof rawScore === 'number' && Number.isFinite(rawScore) ? Math.max(0, Math.min(100, rawScore)) : 50;

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  let business_profile: ResearchBusinessProfile | null = null;
  if (obj.business_profile && typeof obj.business_profile === 'object' && !Array.isArray(obj.business_profile)) {
    const bp = obj.business_profile as Record<string, unknown>;
    const dmRaw = bp.decision_maker && typeof bp.decision_maker === 'object' ? (bp.decision_maker as Record<string, unknown>) : {};
    const focusRaw = typeof bp.customer_focus === 'string' ? bp.customer_focus.toLowerCase().trim() : 'unknown';
    const customer_focus: ResearchBusinessProfile['customer_focus'] =
      focusRaw === 'residential' || focusRaw === 'commercial' || focusRaw === 'both' ? focusRaw : 'unknown';
    business_profile = {
      verified_business_name: typeof bp.verified_business_name === 'string' ? bp.verified_business_name.trim() : '',
      official_website: typeof bp.official_website === 'string' ? bp.official_website.trim() : '',
      location: typeof bp.location === 'string' ? bp.location.trim() : '',
      service_areas: Array.isArray(bp.service_areas) ? bp.service_areas.map((x) => String(x).trim()).filter(Boolean) : [],
      customer_focus,
      decision_maker: {
        name: typeof dmRaw.name === 'string' ? dmRaw.name.trim() : '',
        role: typeof dmRaw.role === 'string' ? dmRaw.role.trim() : '',
        email: typeof dmRaw.email === 'string' ? dmRaw.email.trim() : '',
        source: typeof dmRaw.source === 'string' ? dmRaw.source.trim() : '',
      },
      direct_phone: typeof bp.direct_phone === 'string' ? bp.direct_phone.trim() : '',
      public_email: typeof bp.public_email === 'string' ? bp.public_email.trim() : '',
      website_contact_forms: Array.isArray(bp.website_contact_forms) ? bp.website_contact_forms.map((x) => String(x).trim()).filter(Boolean) : [],
      booking_or_chat_tools: Array.isArray(bp.booking_or_chat_tools) ? bp.booking_or_chat_tools.map((x) => String(x).trim()).filter(Boolean) : [],
      gbp_presence: typeof bp.gbp_presence === 'string' ? bp.gbp_presence.trim() : '',
      review_signals: Array.isArray(bp.review_signals) ? bp.review_signals.map((x) => String(x).trim()).filter(Boolean) : [],
      hours_or_emergency_coverage: typeof bp.hours_or_emergency_coverage === 'string' ? bp.hours_or_emergency_coverage.trim() : '',
    };
  }

  return {
    valid: true,
    data: {
      company_overview,
      main_services,
      target_audience,
      business_positioning,
      website_observations,
      operational_challenges,
      bottleneck_hypotheses,
      opportunities,
      personalization_angles,
      recommended_framework,
      recommended_reason,
      verified_facts,
      unknown_fields,
      confidence_score: Math.round(confidence_score),
      supporting_evidence: optStrArray('supporting_evidence'),
      contradictions: optStrArray('contradictions'),
      business_profile,
      raw_had_breakdown: Boolean(obj.confidence_breakdown),
      raw_confidence_breakdown:
        obj.confidence_breakdown && typeof obj.confidence_breakdown === 'object'
          ? (obj.confidence_breakdown as ConfidenceBreakdown)
          : null,
    },
  };
}

function mapThinkingLevel(level: string | undefined, model: string): ThinkingLevel | undefined {
  const m = model.trim().toLowerCase();
  if (m === 'gemini-3.1-flash-lite' || m.startsWith('gemini-1.') || m.startsWith('gemini-2.0')) {
    return undefined;
  }
  if (level === 'HIGH') return ThinkingLevel.HIGH;
  if (level === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.LOW;
}

async function invokeGeminiModel(
  candidate: KeyCandidate,
  params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    temperature?: number;
    thinkingLevel?: string;
    maxCompletionTokens?: number;
    responseFormat: 'json' | 'text';
    geminiSchema?: unknown;
    organizationId?: string;
    trackResearchRateUsage?: boolean;
  }
): Promise<string> {
  const ai = createGenAiClient(candidate.apiKey);
  const config: Record<string, unknown> = {
    systemInstruction: params.systemInstruction,
    abortSignal: AbortSignal.timeout(35000),
  };
  if (params.temperature !== undefined) {
    config.temperature = params.temperature;
  }
  if (params.maxCompletionTokens) {
    config.maxOutputTokens = Math.max(250, Math.min(4096, params.maxCompletionTokens));
  }
  const mappedThinking = mapThinkingLevel(params.thinkingLevel, params.model);
  if (mappedThinking) {
    config.thinkingConfig = { thinkingLevel: mappedThinking };
  }
  if (params.responseFormat === 'json') {
    config.responseMimeType = 'application/json';
    if (params.geminiSchema) {
      config.responseSchema = params.geminiSchema;
    }
  }

  const res = await ai.models.generateContent({
    model: params.model,
    contents: params.prompt,
    config: config as Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
  });
  const text = res.text || '';
  if (params.organizationId && params.trackResearchRateUsage) {
    const usageMeta = (res as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } })
      .usageMetadata;
    const inTok = usageMeta?.promptTokenCount ?? estimateTokens(`${params.systemInstruction}\n${params.prompt}`);
    const outTok = usageMeta?.candidatesTokenCount ?? estimateTokens(text);
    recordOrganizationTokenUsage(params.organizationId, inTok, outTok, candidate.provider, params.model);
  }
  return text;
}

async function invokeOpenAICompatibleModel(
  candidate: KeyCandidate,
  params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    temperature?: number;
    maxCompletionTokens?: number;
    responseFormat: 'json' | 'text';
    jsonSchemaHint?: string;
    organizationId?: string;
    trackResearchRateUsage?: boolean;
  }
): Promise<string> {
  if (!candidate.baseUrl) {
    throw new Error(`API base URL is missing for key "${candidate.name}" (${candidate.provider}).`);
  }
  const url = buildOpenAIChatUrl(candidate.baseUrl);
  const systemText =
    params.responseFormat === 'json' && params.jsonSchemaHint
      ? `${params.systemInstruction}\n\nCRITICAL OUTPUT FORMAT: Respond with ONLY a valid JSON object matching this schema (no markdown prose outside JSON):\n${params.jsonSchemaHint}`
      : params.systemInstruction;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${candidate.apiKey}`,
  };
  if (candidate.provider === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'https://glidemedia.info';
    headers['X-Title'] = 'GLIDE AI';
  }

  const configuredMaxTokens = params.maxCompletionTokens
    ? Math.max(150, Math.min(4096, params.maxCompletionTokens))
    : 2048;

  const modelLower = params.model.trim().toLowerCase();
  const isGroqGptOss =
    candidate.provider === 'groq' && modelLower.includes('gpt-oss');
  const isGroqReasoning =
    isGroqGptOss || (candidate.provider === 'groq' && (modelLower.includes('qwen') || modelLower.includes('deepseek')));
  // Reasoning models consume completion tokens on internal thinking before emitting JSON
  const effectiveMaxTokens =
    params.responseFormat === 'json' && isGroqReasoning
      ? Math.min(4096, Math.max(configuredMaxTokens, 2400))
      : configuredMaxTokens;

  const sendOnce = async (useResponseFormat: boolean, currentPrompt = params.prompt, maxTokens = effectiveMaxTokens) => {
    const body: Record<string, unknown> = {
      model: params.model,
      max_completion_tokens: maxTokens,
      messages: [
        { role: 'system', content: systemText },
        { role: 'user', content: currentPrompt },
      ],
    };
    if (isGroqGptOss) {
      body.reasoning_effort = 'low';
    }
    if (params.temperature !== undefined && !/^o[134]/i.test(params.model)) {
      body.temperature = params.temperature;
    }
    if (useResponseFormat && params.responseFormat === 'json') {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(50000),
    });

    const retryAfterMs = parseRetryAfterMsFromHeaders(res.headers);

    if (!res.ok) {
      const txt = await res.text();
      const msgRetryMs = retryAfterMs || parseRetryAfterMsFromMessage(txt);
      if (
        res.status === 413 ||
        /413|too large|TPM|OTPM|tokens per minute|output tokens per minute/i.test(txt)
      ) {
        if (params.organizationId && params.trackResearchRateUsage) {
          recordOrganizationTokenUsage(
            params.organizationId,
            estimateTokens(`${systemText}\n${currentPrompt}`),
            0,
            candidate.provider,
            params.model
          );
        }
        throw new HttpStatusError(
          413,
          `${candidate.provider} 413 Request Too Large / TPM/OTPM limit exceeded: ${txt.slice(0, 220)}`,
          { retryAfterMs: msgRetryMs, isRateLimit: true }
        );
      }
      if (res.status === 429) {
        throw new HttpStatusError(429, `${candidate.provider} returned 429: ${txt.slice(0, 220)}`, {
          retryAfterMs: msgRetryMs,
          isRateLimit: true,
        });
      }
      if (res.status === 400 && /json_validate_failed|failed_generation|max completion tokens reached/i.test(txt)) {
        let failedGen = '';
        try {
          const parsedErr = JSON.parse(txt) as { error?: { failed_generation?: string } };
          failedGen = parsedErr?.error?.failed_generation || '';
        } catch {
          failedGen = '';
        }
        if (params.organizationId && params.trackResearchRateUsage) {
          recordOrganizationTokenUsage(
            params.organizationId,
            estimateTokens(`${systemText}\n${currentPrompt}`),
            failedGen ? estimateTokens(failedGen) : 250,
            candidate.provider,
            params.model
          );
        }
        throw new JsonValidationError(
          `json_validate_failed (${candidate.provider}/${params.model}): ${txt.slice(0, 200)}`,
          { rawOutput: failedGen }
        );
      }
      throw new HttpStatusError(res.status, `${candidate.provider} returned ${res.status}: ${txt.slice(0, 260)}`, {
        retryAfterMs: msgRetryMs,
      });
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | Array<{ type?: string; text?: string }> };
        finish_reason?: string;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
      };
    };

    if (params.organizationId && params.trackResearchRateUsage) {
      const inTok = json.usage?.prompt_tokens ?? estimateTokens(`${systemText}\n${currentPrompt}`);
      const outTok = json.usage?.completion_tokens ?? 350;
      recordOrganizationTokenUsage(params.organizationId, inTok, outTok, candidate.provider, params.model);
    }

    const choice = json.choices?.[0];
    const content = choice?.message?.content;

    let textContent = '';
    if (typeof content === 'string') textContent = content;
    else if (Array.isArray(content)) textContent = content.map((p) => p.text || '').join('\n');

    if (choice?.finish_reason === 'length') {
      if (params.responseFormat === 'json') {
        throw new JsonValidationError('json_validate_failed: Model reached max_completion_tokens before completing JSON.', {
          rawOutput: textContent,
          code: 'truncated_json',
        });
      }
    }

    if (params.responseFormat === 'json') {
      parseAndRepairTruncatedJson(textContent);
    }

    return textContent;
  };

  try {
    return await sendOnce(params.responseFormat === 'json', params.prompt, effectiveMaxTokens);
  } catch (err) {
    if (params.responseFormat === 'json' && err instanceof JsonValidationError) {
      if (err.rawOutput) {
        try {
          const repaired = parseAndRepairTruncatedJson(err.rawOutput);
          if (Object.keys(repaired).length >= 3) {
            return JSON.stringify(repaired);
          }
        } catch {
          // Raw failed_generation could not be repaired directly; retry once without strict json_object validator
        }
      }
      const retryTokens = Math.min(4096, Math.max(effectiveMaxTokens + 600, 1800));
      return await sendOnce(false, params.prompt, retryTokens);
    }
    if (
      params.responseFormat === 'json' &&
      err instanceof HttpStatusError &&
      err.status === 400 &&
      /response_format|json_object/i.test(err.message)
    ) {
      return await sendOnce(false, params.prompt, effectiveMaxTokens);
    }
    throw err;
  }
}

async function invokeAnthropicModel(
  candidate: KeyCandidate,
  params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    temperature?: number;
    maxCompletionTokens?: number;
    responseFormat: 'json' | 'text';
    jsonSchemaHint?: string;
    organizationId?: string;
    trackResearchRateUsage?: boolean;
  }
): Promise<string> {
  const base = (candidate.baseUrl || PROVIDER_DEFAULT_BASE_URLS.anthropic).replace(/\/+$/, '');
  const url = base.endsWith('/messages') ? base : `${base}/messages`;
  const systemText =
    params.responseFormat === 'json' && params.jsonSchemaHint
      ? `${params.systemInstruction}\n\nCRITICAL OUTPUT FORMAT: Respond with ONLY a valid JSON object matching this schema (no markdown or commentary):\n${params.jsonSchemaHint}`
      : params.systemInstruction;

  const body: Record<string, unknown> = {
    model: params.model,
    max_tokens: params.maxCompletionTokens ? Math.max(250, Math.min(4096, params.maxCompletionTokens)) : 4096,
    system: systemText,
    messages: [{ role: 'user', content: params.prompt }],
  };
  if (params.temperature !== undefined) {
    body.temperature = params.temperature;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': candidate.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });

  if (!res.ok) {
    const txt = await res.text();
    const retryAfterMs = parseRetryAfterMsFromHeaders(res.headers) || parseRetryAfterMsFromMessage(txt);
    throw new HttpStatusError(res.status, `anthropic returned ${res.status}: ${txt.slice(0, 260)}`, {
      retryAfterMs,
      isRateLimit: res.status === 429 || res.status === 413,
    });
  }

  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  if (params.organizationId && params.trackResearchRateUsage) {
    recordOrganizationTokenUsage(
      params.organizationId,
      json.usage?.input_tokens ?? estimateTokens(`${systemText}\n${params.prompt}`),
      json.usage?.output_tokens ?? 450,
      candidate.provider,
      params.model
    );
  }
  return (json.content || [])
    .filter((b) => b.type === 'text' || typeof b.text === 'string')
    .map((b) => b.text || '')
    .join('\n');
}

async function runSingleAttemptWithModel<T>(input: {
  organizationId: string;
  agentSlug: UsageAgentSlug;
  provider?: AgentProviderSetting;
  model: string;
  operation: string;
  keyPoolMode?: AgentKeyPoolMode;
  assignedKeyIds?: string[];
  maxRetries: number;
  retryBackoffMs: number;
  onAttempt?: (info: { provider: AIProvider; model: string; keyId: string; keyName: string }) => Promise<void> | void;
  fn: (candidate: KeyCandidate, activeModel: string) => Promise<T>;
}): Promise<{ result: T; usedKeyId: string; usedKeyName: string; usedModel: string; usedProvider: AIProvider }> {
  const { eligible, allConfiguredCount, undecryptableCount, rateLimits, resolvedProvider } = await resolveCandidates(
    input.organizationId,
    {
      provider: input.provider,
      model: input.model,
      keyPoolMode: input.keyPoolMode,
      assignedKeyIds: input.assignedKeyIds,
    }
  );

  if (allConfiguredCount === 0) {
    if (undecryptableCount > 0) {
      throw new Error(
        `${undecryptableCount} stored AI API key(s) could not be decrypted under the current ENCRYPTION_KEY. Restore ENCRYPTION_KEY or re-save the keys in Settings → AI Provider & API Key Management.`
      );
    }
    throw new Error(
      'No enabled AI API keys found. Add an API key in Settings → AI Provider & API Key Management.'
    );
  }

  if (eligible.length === 0) {
    if (resolvedProvider) {
      throw new Error(
        `No eligible enabled '${resolvedProvider}' API key is available (either none configured for '${resolvedProvider}' or all are in cooldown for model '${input.model}').`
      );
    }
    throw new Error(
      `All configured AI API keys are currently in rate-limit cooldown for model '${input.model}'.`
    );
  }

  // Group by distinct key/project scope so every configured key (e.g. glide..glide6) can participate in rotation
  const distinctCandidates: KeyCandidate[] = [];
  const seenKeys = new Set<string>();
  for (const c of eligible) {
    if (!seenKeys.has(c.id)) {
      seenKeys.add(c.id);
      distinctCandidates.push(c);
    }
  }

  const maxAttempts = Math.min(10, Math.max(distinctCandidates.length, Math.max(1, input.maxRetries + 1)));
  let lastError: unknown;

  const canRetrySameKeyOn503 = distinctCandidates.length === 1 && input.maxRetries > 0;
  const loopLimit = canRetrySameKeyOn503 ? Math.min(4, input.maxRetries + 1) : maxAttempts;

  for (let attempt = 0; attempt < loopLimit; attempt++) {
    const candidate = distinctCandidates[attempt % distinctCandidates.length];
    const startedAt = Date.now();
    await input.onAttempt?.({
      provider: candidate.provider,
      model: input.model,
      keyId: candidate.id,
      keyName: candidate.name,
    });

    try {
      const result = await input.fn(candidate, input.model);
      const latencyMs = Date.now() - startedAt;

      clearKeyInMemoryCooldown(candidate.id, input.model);
      await db.clearRateLimit(input.organizationId, candidate.projectScope, input.model);
      if (!candidate.isEnv) {
        await db.incrementGeminiKeyStats(input.organizationId, candidate.id, 'success');
      }
      await db.logGeminiUsage({
        organization_id: input.organizationId,
        key_id: candidate.id,
        key_name: candidate.name,
        provider: candidate.provider,
        google_cloud_project: candidate.googleCloudProject,
        agent_slug: input.agentSlug,
        model: input.model,
        operation: input.operation,
        status: 'success',
        http_status: 200,
        latency_ms: latencyMs,
        error_message: '',
      });

      return {
        result,
        usedKeyId: candidate.id,
        usedKeyName: candidate.name,
        usedModel: input.model,
        usedProvider: candidate.provider,
      };
    } catch (err) {
      lastError = err;
      const latencyMs = Date.now() - startedAt;
      const classified = classifyAiError(err);

      if (!candidate.isEnv) {
        await db.incrementGeminiKeyStats(input.organizationId, candidate.id, classified.status, classified.message);
      }

      await db.logGeminiUsage({
        organization_id: input.organizationId,
        key_id: candidate.id,
        key_name: candidate.name,
        provider: candidate.provider,
        google_cloud_project: candidate.googleCloudProject,
        agent_slug: input.agentSlug,
        model: input.model,
        operation: input.operation,
        status: classified.status,
        http_status: classified.httpStatus,
        latency_ms: latencyMs,
        error_message: classified.message,
      });

      if (classified.status === 'rate_limited' || classified.status === 'unavailable') {
        const prev = rateLimits.find(
          (r) => r.project_scope === candidate.projectScope && r.model === input.model
        );
        const nextErrCount = (prev?.consecutive_errors || 0) + 1;

        if (classified.status === 'rate_limited') {
          const is413Payload = classified.httpStatus === 413;
          const isTestMode = process.env.GLIDE_TEST_MODE === '1';
          const baseMs = is413Payload
            ? isTestMode
              ? 200
              : 1_500
            : isTestMode
            ? 500
            : 30_000 * Math.pow(2, Math.min(3, nextErrCount - 1));
          const jitterMs = isTestMode ? Math.floor(Math.random() * 150) : Math.floor(Math.random() * 4000);
          const cooldownMs = is413Payload
            ? Math.min(10_000, Math.max(classified.retryAfterMs || 0, baseMs) + jitterMs)
            : Math.min(10 * 60_000, Math.max(classified.retryAfterMs || 0, baseMs) + jitterMs);

          setKeyInMemoryCooldown(candidate.id, input.model, cooldownMs);
          if (!is413Payload) {
            await db.upsertRateLimit({
              organization_id: input.organizationId,
              project_scope: candidate.projectScope,
              model: input.model,
              cooldown_until: new Date(Date.now() + cooldownMs).toISOString(),
              consecutive_errors: nextErrCount,
              last_status_code: classified.httpStatus || 429,
              last_error: classified.message,
            });
          }
          // Only put the entire organization model scope into cooldown when all distinct keys are exhausted
          if (distinctCandidates.length === 1 || attempt + 1 >= loopLimit) {
            setOrganizationRateCooldown(
              input.organizationId,
              cooldownMs,
              classified.message,
              candidate.provider,
              input.model
            );
          }
          if (lastError instanceof HttpStatusError) {
            lastError.retryAfterMs = cooldownMs;
            lastError.isRateLimit = true;
          } else if (typeof lastError === 'object' && lastError !== null) {
            (lastError as { retryAfterMs?: number; isRateLimit?: boolean }).retryAfterMs = cooldownMs;
            (lastError as { retryAfterMs?: number; isRateLimit?: boolean }).isRateLimit = true;
          }
          if (distinctCandidates.length === 1) break;
        } else {
          const cooldownMs = Math.min(120_000, 15_000 * nextErrCount);
          setKeyInMemoryCooldown(candidate.id, input.model, cooldownMs);
          if (distinctCandidates.length > 1) {
            await db.upsertRateLimit({
              organization_id: input.organizationId,
              project_scope: candidate.projectScope,
              model: input.model,
              cooldown_until: new Date(Date.now() + cooldownMs).toISOString(),
              consecutive_errors: nextErrCount,
              last_status_code: classified.httpStatus || 503,
              last_error: classified.message,
            });
          } else if (attempt + 1 < loopLimit) {
            const delayMs = Math.min(6000, Math.max(250, input.retryBackoffMs) * Math.pow(2, attempt));
            await new Promise((r) => setTimeout(r, delayMs));
          }
        }
        continue;
      }

      if (classified.isAuthError) {
        // Immediately cool down bad key for 2 minutes so it isn't hammered across consecutive leads
        setKeyInMemoryCooldown(candidate.id, input.model, 120_000);
        if (attempt + 1 < loopLimit) {
          continue;
        }
      }

      break;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'AI API request failed.'));
}

async function discoverAlternateProviderTargets(
  organizationId: string,
  options: {
    excludeProviders?: string[];
    keyPoolMode?: AgentKeyPoolMode;
    assignedKeyIds?: string[];
  }
): Promise<Array<{ provider: AIProvider; model: string }>> {
  const [dbKeys, rateLimits] = await Promise.all([
    db.listGeminiKeys(organizationId),
    db.listRateLimits(organizationId),
  ]);
  const poolMode = options.keyPoolMode || 'all_eligible';
  const assignedSet = new Set(options.assignedKeyIds || []);
  const excluded = new Set((options.excludeProviders || []).map((p) => p.toLowerCase()));
  const nowMs = Date.now();

  const targets: Array<{ provider: AIProvider; model: string }> = [];
  const seenProvider = new Set<string>();

  const consider = (
    keyId: string,
    provider: AIProvider,
    projectScope: string,
    defaultModel: string,
    supportedModels: string[]
  ) => {
    if (excluded.has(provider) || seenProvider.has(provider)) return;
    const validSupported = (supportedModels || []).find((sm) => sm.trim() && !isNonChatModel(sm))?.trim();
    const model =
      ((defaultModel || '').trim() && !isNonChatModel(defaultModel) ? defaultModel.trim() : '') ||
      validSupported ||
      SUGGESTED_MODELS_BY_PROVIDER[provider]?.[0] ||
      '';
    if (!model) return;
    if (isKeyInMemoryCooldown(keyId, model)) return;
    const cooling = rateLimits.some(
      (rl) =>
        rl.project_scope === projectScope &&
        rl.model === model &&
        rl.cooldown_until &&
        new Date(rl.cooldown_until).getTime() > nowMs
    );
    if (cooling) return;
    const scopedState = getRateStateForKey(organizationId, makeProviderScopeKey(provider, model));
    if (scopedState.cooldownUntilMs > nowMs) return;
    seenProvider.add(provider);
    targets.push({ provider, model });
  };

  for (const k of dbKeys) {
    if (!k.is_enabled) continue;
    if (poolMode === 'specific_keys' && assignedSet.size > 0 && !assignedSet.has(k.id)) continue;
    if (!decryptSecret(k.key_enc)) continue;
    const provider = k.provider || 'gemini';
    const baseUrl = normalizeBaseUrl(provider, k.base_url);
    const scope = resolveProjectScope({
      id: k.id,
      provider,
      base_url: baseUrl,
      google_cloud_project: k.google_cloud_project,
    });
    consider(k.id, provider, scope, k.default_model || '', k.supported_models || []);
  }

  for (const envEntry of getEnvProviderKeys()) {
    const scope = resolveProjectScope({
      id: envEntry.id,
      provider: envEntry.provider,
      google_cloud_project: 'env-default',
      isEnv: true,
    });
    consider(envEntry.id, envEntry.provider, scope, '', []);
  }

  return targets;
}

async function executeAiWithRotation<T>(input: {
  organizationId: string;
  agentSlug: UsageAgentSlug;
  primaryProvider?: AgentProviderSetting;
  primaryModel: string;
  fallbackProvider?: AgentProviderSetting;
  fallbackModel?: string;
  keyPoolMode?: AgentKeyPoolMode;
  assignedKeyIds?: string[];
  maxRetries?: number;
  retryBackoffMs?: number;
  disableCrossProviderFailover?: boolean;
  operation: string;
  testPayload?: { prompt: string; systemInstruction: string };
  onAttempt?: (info: { provider: AIProvider; model: string; keyId: string; keyName: string }) => Promise<void> | void;
  fn: (candidate: KeyCandidate, activeModel: string, isFallback: boolean) => Promise<T>;
}): Promise<T> {
  const out = await executeAiWithRotationMeta(input);
  return out.result;
}

async function executeAiWithRotationMeta<T>(input: {
  organizationId: string;
  agentSlug: UsageAgentSlug;
  primaryProvider?: AgentProviderSetting;
  primaryModel: string;
  fallbackProvider?: AgentProviderSetting;
  fallbackModel?: string;
  keyPoolMode?: AgentKeyPoolMode;
  assignedKeyIds?: string[];
  maxRetries?: number;
  retryBackoffMs?: number;
  disableCrossProviderFailover?: boolean;
  operation: string;
  testPayload?: { prompt: string; systemInstruction: string };
  onAttempt?: (info: { provider: AIProvider; model: string; keyId: string; keyName: string }) => Promise<void> | void;
  fn: (candidate: KeyCandidate, activeModel: string, isFallback: boolean) => Promise<T>;
}): Promise<{ result: T; usedKeyId: string; usedKeyName: string; usedModel: string; usedProvider: AIProvider }> {
  if (process.env.GLIDE_TEST_MODE === '1' && testAiProvider && input.testPayload) {
    try {
      const mocked = await testAiProvider({
        agentSlug: input.agentSlug,
        operation: input.operation,
        prompt: input.testPayload.prompt,
        systemInstruction: input.testPayload.systemInstruction,
      });
      if (input.agentSlug === 'research') {
        const inTok = estimateTokens(`${input.testPayload.systemInstruction}\n${input.testPayload.prompt}`);
        const outTok = estimateTokens(String(mocked || ''));
        recordOrganizationTokenUsage(input.organizationId, inTok, outTok);
      }
      return {
        result: mocked as unknown as T,
        usedKeyId: 'test-mock-key',
        usedKeyName: 'test-mock-key',
        usedModel: input.primaryModel,
        usedProvider: (input.primaryProvider && input.primaryProvider !== 'auto'
          ? normalizeProvider(input.primaryProvider)
          : inferProviderFromModel(input.primaryModel) || 'groq') as AIProvider,
      };
    } catch (err) {
      const classified = classifyAiError(err);
      if (classified.status === 'rate_limited') {
        const retryMs = classified.retryAfterMs || 2500;
        setOrganizationRateCooldown(input.organizationId, retryMs, classified.message);
        throw new HttpStatusError(classified.httpStatus || 429, classified.message, {
          retryAfterMs: retryMs,
          isRateLimit: true,
        });
      }
      throw err;
    }
  }

  const maxRetries = Math.min(8, Math.max(0, input.maxRetries ?? 2));
  const retryBackoffMs = Math.min(10000, Math.max(250, input.retryBackoffMs ?? 1200));

  const triedProviders = new Set<string>();
  const resolvedPrimaryProvider =
    input.primaryProvider && input.primaryProvider !== 'auto'
      ? normalizeProvider(input.primaryProvider)
      : inferProviderFromModel(input.primaryModel);
  if (resolvedPrimaryProvider) triedProviders.add(resolvedPrimaryProvider);

  let lastFailure: unknown;

  try {
    return await runSingleAttemptWithModel({
      organizationId: input.organizationId,
      agentSlug: input.agentSlug,
      provider: input.primaryProvider,
      model: input.primaryModel,
      operation: input.operation,
      keyPoolMode: input.keyPoolMode,
      assignedKeyIds: input.assignedKeyIds,
      maxRetries,
      retryBackoffMs,
      onAttempt: input.onAttempt,
      fn: (candidate, m) => input.fn(candidate, m, false),
    });
  } catch (primaryErr) {
    lastFailure = primaryErr;
    const fbModel = (input.fallbackModel || '').trim();
    const fbProvider = input.fallbackProvider || 'auto';
    const classified = classifyAiError(primaryErr);
    const sameTarget =
      fbModel === input.primaryModel && fbProvider === (input.primaryProvider || 'auto');
    const isFailoverEligible =
      classified.isTransient ||
      classified.isAuthError ||
      classified.isJsonValidation ||
      classified.httpStatus === 400 ||
      classified.httpStatus === 404 ||
      /cooldown|no eligible enabled/i.test(classified.message);

    if (Boolean(fbModel && fbModel !== 'none') && !sameTarget && isFailoverEligible) {
      const resolvedFb =
        fbProvider !== 'auto' ? normalizeProvider(fbProvider) : inferProviderFromModel(fbModel);
      if (resolvedFb) triedProviders.add(resolvedFb);
      try {
        return await runSingleAttemptWithModel({
          organizationId: input.organizationId,
          agentSlug: input.agentSlug,
          provider: fbProvider,
          model: fbModel,
          operation: `${input.operation}:fallback`,
          keyPoolMode: input.keyPoolMode,
          assignedKeyIds: input.assignedKeyIds,
          maxRetries: Math.max(2, maxRetries),
          retryBackoffMs,
          onAttempt: input.onAttempt,
          fn: (candidate, m) => input.fn(candidate, m, true),
        });
      } catch (fbErr) {
        lastFailure = fbErr;
      }
    }

    // Automatic cross-provider failover: try any other enabled configured provider in workspace
    const lastClassified = classifyAiError(lastFailure);
    const allowCrossProvider =
      lastClassified.isTransient ||
      lastClassified.isAuthError ||
      lastClassified.isJsonValidation ||
      lastClassified.httpStatus === 400 ||
      lastClassified.httpStatus === 404 ||
      /cooldown|no eligible enabled/i.test(lastClassified.message);

    if (allowCrossProvider && !input.disableCrossProviderFailover) {
      const alternateTargets = await discoverAlternateProviderTargets(input.organizationId, {
        excludeProviders: Array.from(triedProviders),
        keyPoolMode: input.keyPoolMode,
        assignedKeyIds: input.assignedKeyIds,
      });
      for (const alt of alternateTargets) {
        triedProviders.add(alt.provider);
        try {
          return await runSingleAttemptWithModel({
            organizationId: input.organizationId,
            agentSlug: input.agentSlug,
            provider: alt.provider,
            model: alt.model,
            operation: `${input.operation}:autofailover:${alt.provider}`,
            keyPoolMode: input.keyPoolMode,
            assignedKeyIds: input.assignedKeyIds,
            maxRetries: 2,
            retryBackoffMs,
            onAttempt: input.onAttempt,
            fn: (candidate, m) => input.fn(candidate, m, true),
          });
        } catch (altErr) {
          lastFailure = altErr;
        }
      }
    }

    throw lastFailure instanceof Error ? lastFailure : new Error(String(lastFailure || 'AI request failed.'));
  }
}

async function dispatchProviderModel(
  candidate: KeyCandidate,
  params: {
    model: string;
    systemInstruction: string;
    prompt: string;
    temperature?: number;
    thinkingLevel?: string;
    maxCompletionTokens?: number;
    responseFormat: 'json' | 'text';
    geminiSchema?: unknown;
    jsonSchemaHint?: string;
    organizationId?: string;
    trackResearchRateUsage?: boolean;
  }
): Promise<string> {
  if (candidate.provider === 'gemini') {
    return invokeGeminiModel(candidate, params);
  }
  if (candidate.provider === 'anthropic') {
    return invokeAnthropicModel(candidate, params);
  }
  return invokeOpenAICompatibleModel(candidate, params);
}

export async function testGeminiApiKey(
  organizationId: string,
  keyId: string
): Promise<{
  ok: boolean;
  key: SafeGeminiApiKey;
  supportedModels: string[];
  projectDetected: boolean;
  message: string;
}> {
  const key = await db.getGeminiKey(organizationId, keyId);
  if (!key) throw new Error('API key not found.');
  const rawKey = decryptSecret(key.key_enc);
  if (!rawKey) throw new Error('Unable to decrypt stored API key.');

  const provider = key.provider || 'gemini';
  const baseUrl = normalizeBaseUrl(provider, key.base_url);
  const startedAt = Date.now();
  const now = new Date().toISOString();

  try {
    const discovered: string[] = [];

    if (provider === 'gemini') {
      const ai = createGenAiClient(rawKey);
      const pager = await ai.models.list({ config: { pageSize: 50 } });
      for await (const m of pager) {
        const short = (m.name || '').replace(/^models\//, '').trim();
        if (short && !discovered.includes(short)) {
          discovered.push(short);
        }
        if (discovered.length >= 80) break;
      }
    } else if (provider === 'anthropic') {
      const modelsUrl = `${baseUrl.replace(/\/+$/, '')}/models`;
      const res = await fetch(modelsUrl, {
        method: 'GET',
        headers: {
          'x-api-key': rawKey,
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new HttpStatusError(res.status, `anthropic returned ${res.status}: ${txt.slice(0, 220)}`);
      }
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      for (const m of data.data || []) {
        if (m.id && !discovered.includes(m.id)) discovered.push(m.id);
      }
    } else {
      if (!baseUrl) {
        throw new Error('Base URL is required for custom OpenAI-compatible providers.');
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${rawKey}`,
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = process.env.APP_URL || 'https://glidemedia.info';
        headers['X-Title'] = 'GLIDE AI';
      }
      const modelsUrl = buildOpenAIModelsUrl(baseUrl);
      const res = await fetch(modelsUrl, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const data = (await res.json()) as { data?: Array<{ id?: string }> };
        for (const m of (data.data || []).slice(0, 120)) {
          if (m.id && !discovered.includes(m.id)) discovered.push(m.id);
        }
      } else if ((res.status === 404 || res.status === 405) && key.default_model) {
        // Fallback probe for custom endpoints that only expose /chat/completions
        const probeRes = await fetch(buildOpenAIChatUrl(baseUrl), {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: key.default_model,
            messages: [{ role: 'user', content: 'ping' }],
            max_tokens: 4,
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!probeRes.ok) {
          const txt = await probeRes.text();
          throw new HttpStatusError(probeRes.status, `${provider} returned ${probeRes.status}: ${txt.slice(0, 220)}`);
        }
        discovered.push(key.default_model);
      } else {
        const txt = await res.text();
        throw new HttpStatusError(res.status, `${provider} returned ${res.status}: ${txt.slice(0, 220)}`);
      }
    }

    if (key.default_model && !discovered.includes(key.default_model)) {
      discovered.unshift(key.default_model);
    }

    const latencyMs = Date.now() - startedAt;
    const updated = await db.updateGeminiKey(organizationId, keyId, {
      status: key.is_enabled ? 'active' : 'disabled',
      supported_models: discovered,
      last_error: '',
      last_tested_at: now,
    });

    await db.logGeminiUsage({
      organization_id: organizationId,
      key_id: key.id,
      key_name: key.name,
      provider,
      google_cloud_project: key.google_cloud_project,
      agent_slug: 'system_test',
      model: 'models.list',
      operation: 'key_test',
      status: 'success',
      http_status: 200,
      latency_ms: latencyMs,
      error_message: '',
    });

    const rateLimits = await db.listRateLimits(organizationId);
    return {
      ok: true,
      key: toSafeGeminiKey(updated || key, rateLimits),
      supportedModels: discovered,
      projectDetected: Boolean(key.google_cloud_project.trim()),
      message: `Connected to ${provider.toUpperCase()} successfully (${discovered.length} model(s) discovered in ${latencyMs}ms).`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const classified = classifyAiError(err);
    const updated = await db.updateGeminiKey(organizationId, keyId, {
      status: classified.status === 'rate_limited' ? 'rate_limited' : 'error',
      last_error: classified.message.slice(0, 500),
      last_tested_at: now,
    });

    await db.logGeminiUsage({
      organization_id: organizationId,
      key_id: key.id,
      key_name: key.name,
      provider,
      google_cloud_project: key.google_cloud_project,
      agent_slug: 'system_test',
      model: 'models.list',
      operation: 'key_test',
      status: classified.status,
      http_status: classified.httpStatus,
      latency_ms: latencyMs,
      error_message: classified.message,
    });

    const rateLimits = await db.listRateLimits(organizationId);
    return {
      ok: false,
      key: toSafeGeminiKey(updated || key, rateLimits),
      supportedModels: updated?.supported_models || [],
      projectDetected: Boolean(key.google_cloud_project.trim()),
      message: classified.message,
    };
  }
}

export const testAiApiKey = testGeminiApiKey;

export async function verifyAgentModels(
  organizationId: string,
  agentId: string,
  preferredModel: string,
  fallbackModel?: string,
  preferredProvider: AgentProviderSetting = 'auto',
  fallbackProvider: AgentProviderSetting = 'auto'
): Promise<{
  ok: boolean;
  checkedWithKeyName: string;
  checkedAt: string;
  primary: {
    model: string;
    provider?: string;
    available: boolean;
    displayName?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
    error?: string;
  };
  fallback?: {
    model: string;
    provider?: string;
    available: boolean;
    displayName?: string;
    error?: string;
  };
}> {
  const agents = await db.listAgentsWithConfigs(organizationId);
  const agent = agents.find((a) => a.id === agentId);
  if (!agent) throw new Error('Agent not found.');
  if (!preferredModel.trim()) {
    throw new Error('Primary model ID cannot be empty.');
  }

  const fb = fallbackModel && fallbackModel !== 'none' ? fallbackModel.trim() : '';
  const checkedAt = new Date().toISOString();

  const checkOne = async (
    modelName: string,
    providerSetting: AgentProviderSetting
  ): Promise<{
    model: string;
    provider?: string;
    available: boolean;
    displayName?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
    error?: string;
    checkedWithKeyName: string;
  }> => {
    const { eligible, allConfiguredCount, resolvedProvider } = await resolveCandidates(organizationId, {
      provider: providerSetting,
      model: modelName,
      keyPoolMode: agent.config.key_pool_mode,
      assignedKeyIds: agent.config.assigned_key_ids,
    });

    if (allConfiguredCount === 0 || eligible.length === 0) {
      return {
        model: modelName,
        provider: resolvedProvider || undefined,
        available: false,
        checkedWithKeyName: 'None',
        error: `No eligible enabled API key found for ${resolvedProvider || 'this model'}.`,
      };
    }

    const candidate = eligible[0];
    const started = Date.now();
    try {
      if (candidate.provider === 'gemini') {
        const ai = createGenAiClient(candidate.apiKey);
        const info = await ai.models.get({ model: modelName });
        await db.logGeminiUsage({
          organization_id: organizationId,
          key_id: candidate.id,
          key_name: candidate.name,
          provider: 'gemini',
          google_cloud_project: candidate.googleCloudProject,
          agent_slug: agent.slug,
          model: modelName,
          operation: 'models.get',
          status: 'success',
          http_status: 200,
          latency_ms: Date.now() - started,
          error_message: '',
        });
        return {
          model: modelName,
          provider: 'gemini',
          available: true,
          displayName: info.displayName || modelName,
          inputTokenLimit: info.inputTokenLimit,
          outputTokenLimit: info.outputTokenLimit,
          checkedWithKeyName: candidate.name,
        };
      }

      if (candidate.provider === 'anthropic') {
        const base = (candidate.baseUrl || PROVIDER_DEFAULT_BASE_URLS.anthropic).replace(/\/+$/, '');
        const res = await fetch(`${base}/models`, {
          headers: {
            'x-api-key': candidate.apiKey,
            'anthropic-version': '2023-06-01',
          },
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          const txt = await res.text();
          throw new HttpStatusError(res.status, `anthropic returned ${res.status}: ${txt.slice(0, 180)}`);
        }
        const data = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
        const found = (data.data || []).find((m) => m.id === modelName);
        if (!found && (data.data || []).length > 0) {
          throw new Error(`Model '${modelName}' not listed on Anthropic account.`);
        }
        await db.logGeminiUsage({
          organization_id: organizationId,
          key_id: candidate.id,
          key_name: candidate.name,
          provider: 'anthropic',
          google_cloud_project: candidate.googleCloudProject,
          agent_slug: agent.slug,
          model: modelName,
          operation: 'models.get',
          status: 'success',
          http_status: 200,
          latency_ms: Date.now() - started,
          error_message: '',
        });
        return {
          model: modelName,
          provider: 'anthropic',
          available: true,
          displayName: found?.display_name || modelName,
          checkedWithKeyName: candidate.name,
        };
      }

      // OpenAI-compatible: check /models, or run a minimal chat probe if /models doesn't enumerate the custom model
      const headers: Record<string, string> = {
        Authorization: `Bearer ${candidate.apiKey}`,
      };
      if (candidate.provider === 'openrouter') {
        headers['HTTP-Referer'] = process.env.APP_URL || 'https://glidemedia.info';
        headers['X-Title'] = 'GLIDE AI';
      }
      const modelsRes = await fetch(buildOpenAIModelsUrl(candidate.baseUrl), {
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (modelsRes.ok) {
        const data = (await modelsRes.json()) as { data?: Array<{ id?: string }> };
        const listed = (data.data || []).map((m) => m.id).filter(Boolean) as string[];
        if (listed.length > 0 && !listed.includes(modelName)) {
          // Verify with a tiny 1-token chat completion in case /models is incomplete on proxies
          await invokeOpenAICompatibleModel(candidate, {
            model: modelName,
            systemInstruction: 'Reply OK.',
            prompt: 'OK',
            responseFormat: 'text',
          });
        }
      } else {
        await invokeOpenAICompatibleModel(candidate, {
          model: modelName,
          systemInstruction: 'Reply OK.',
          prompt: 'OK',
          responseFormat: 'text',
        });
      }

      await db.logGeminiUsage({
        organization_id: organizationId,
        key_id: candidate.id,
        key_name: candidate.name,
        provider: candidate.provider,
        google_cloud_project: candidate.googleCloudProject,
        agent_slug: agent.slug,
        model: modelName,
        operation: 'models.get',
        status: 'success',
        http_status: 200,
        latency_ms: Date.now() - started,
        error_message: '',
      });
      return {
        model: modelName,
        provider: candidate.provider,
        available: true,
        displayName: modelName,
        checkedWithKeyName: candidate.name,
      };
    } catch (err) {
      const classified = classifyAiError(err);
      await db.logGeminiUsage({
        organization_id: organizationId,
        key_id: candidate.id,
        key_name: candidate.name,
        provider: candidate.provider,
        google_cloud_project: candidate.googleCloudProject,
        agent_slug: agent.slug,
        model: modelName,
        operation: 'models.get',
        status: classified.status,
        http_status: classified.httpStatus,
        latency_ms: Date.now() - started,
        error_message: classified.message,
      });
      return {
        model: modelName,
        provider: candidate.provider,
        available: false,
        error: classified.message,
        checkedWithKeyName: candidate.name,
      };
    }
  };

  const primaryRes = await checkOne(preferredModel.trim(), preferredProvider);
  const fallbackRes =
    fb && (fb !== preferredModel.trim() || fallbackProvider !== preferredProvider)
      ? await checkOne(fb, fallbackProvider)
      : undefined;

  const ok = primaryRes.available && (!fallbackRes || fallbackRes.available);
  const checkStatus = primaryRes.available
    ? fallbackRes && !fallbackRes.available
      ? 'primary_verified_fallback_error'
      : 'verified'
    : `unavailable: ${primaryRes.error?.slice(0, 120) || 'check failed'}`;

  await db.updateAgentConfig(organizationId, agentId, {
    last_model_check_status: checkStatus,
    last_model_checked_at: checkedAt,
    updated_by: 'model_verifier',
  });

  const { checkedWithKeyName, ...primary } = primaryRes;
  const fallback = fallbackRes
    ? {
        model: fallbackRes.model,
        provider: fallbackRes.provider,
        available: fallbackRes.available,
        displayName: fallbackRes.displayName,
        error: fallbackRes.error,
      }
    : undefined;

  return {
    ok,
    checkedWithKeyName,
    checkedAt,
    primary,
    ...(fallback ? { fallback } : {}),
  };
}

function normalizeVector768(values: number[]): number[] {
  const padded = new Array<number>(768).fill(0);
  for (let i = 0; i < Math.min(768, values.length); i++) {
    padded[i] = values[i];
  }
  const norm = Math.sqrt(padded.reduce((acc, v) => acc + v * v, 0)) || 1;
  return padded.map((v) => v / norm);
}

function computeLocalTextVector(text: string): number[] {
  const vec = new Array<number>(768).fill(0);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % 768;
    vec[idx] += 1;
  }
  return normalizeVector768(vec);
}

function lexicalSimilarity(query: string, doc: string): number {
  const qTokens = new Set(
    query
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
  if (qTokens.size === 0) return 0.1;
  const dLower = doc.toLowerCase();
  let hits = 0;
  for (const t of qTokens) {
    if (dLower.includes(t)) hits++;
  }
  return hits / qTokens.size;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

function chunkText(text: string, maxChars = 900): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buffer = '';
  for (const p of paragraphs) {
    if ((buffer + '\n\n' + p).length > maxChars && buffer.length > 0) {
      chunks.push(buffer.trim());
      buffer = p;
    } else {
      buffer = buffer ? `${buffer}\n\n${p}` : p;
    }
  }
  if (buffer.trim()) chunks.push(buffer.trim());
  return chunks.length > 0 ? chunks : [text.slice(0, maxChars)];
}

export async function embedText(
  text: string,
  organizationId?: string
): Promise<{ vector: number[]; mode: 'neural' | 'lexical' }> {
  if (organizationId) {
    const geminiPool = await resolveCandidates(organizationId, {
      provider: 'gemini',
      model: 'gemini-embedding-2',
    });
    if (geminiPool.eligible.length > 0) {
      try {
        const vector = await executeAiWithRotation({
          organizationId,
          agentSlug: 'knowledge_embedding',
          primaryProvider: 'gemini',
          primaryModel: 'gemini-embedding-2',
          fallbackModel: '',
          maxRetries: 1,
          retryBackoffMs: 1000,
          disableCrossProviderFailover: true,
          operation: 'embedContent',
          fn: async (candidate, activeModel) => {
            const ai = createGenAiClient(candidate.apiKey);
            const result = await ai.models.embedContent({
              model: activeModel,
              contents: text,
              config: { outputDimensionality: 768 },
            });
            const values = result.embeddings?.[0]?.values || [];
            if (values.length === 0) throw new Error('Embedding model returned empty vector.');
            return normalizeVector768(values);
          },
        });
        return { vector, mode: 'neural' };
      } catch {
        // Fall through to OpenAI or lexical fallback
      }
    }

    const openaiPool = await resolveCandidates(organizationId, {
      provider: 'openai',
      model: 'text-embedding-3-small',
    });
    if (openaiPool.eligible.length > 0) {
      try {
        const vector = await executeAiWithRotation({
          organizationId,
          agentSlug: 'knowledge_embedding',
          primaryProvider: 'openai',
          primaryModel: 'text-embedding-3-small',
          fallbackModel: '',
          maxRetries: 1,
          retryBackoffMs: 1000,
          disableCrossProviderFailover: true,
          operation: 'embedContent',
          fn: async (candidate, activeModel) => {
            const res = await fetch(buildOpenAIEmbeddingsUrl(candidate.baseUrl), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${candidate.apiKey}`,
              },
              body: JSON.stringify({
                model: activeModel,
                input: text,
                dimensions: 768,
              }),
              signal: AbortSignal.timeout(20000),
            });
            if (!res.ok) {
              const txt = await res.text();
              throw new HttpStatusError(res.status, `openai embeddings ${res.status}: ${txt.slice(0, 160)}`);
            }
            const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
            const values = json.data?.[0]?.embedding || [];
            if (values.length === 0) throw new Error('OpenAI embedding returned empty vector.');
            return normalizeVector768(values);
          },
        });
        return { vector, mode: 'neural' };
      } catch {
        // Fall through to lexical fallback
      }
    }

    return { vector: computeLocalTextVector(text), mode: 'lexical' };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { vector: computeLocalTextVector(text), mode: 'lexical' };
  }
  const ai = createGenAiClient(apiKey);
  const result = await ai.models.embedContent({
    model: 'gemini-embedding-2',
    contents: text,
    config: { outputDimensionality: 768 },
  });
  const values = result.embeddings?.[0]?.values || [];
  if (values.length === 0) {
    return { vector: computeLocalTextVector(text), mode: 'lexical' };
  }
  return { vector: normalizeVector768(values), mode: 'neural' };
}

export async function indexKnowledgeEntry(organizationId: string, knowledgeId: string): Promise<number> {
  const entries = await db.listKnowledge(organizationId);
  const entry = entries.find((e) => e.id === knowledgeId);
  if (!entry) throw new Error('Knowledge entry not found.');

  const chunks = chunkText(`${entry.title}\nCategory: ${entry.category}\n\n${entry.content}`);
  const embeddedChunks: Array<{ chunk_index: number; chunk_text: string; embedding: number[] }> = [];

  for (let i = 0; i < chunks.length; i++) {
    const { vector } = await embedText(chunks[i], organizationId);
    embeddedChunks.push({
      chunk_index: i,
      chunk_text: chunks[i],
      embedding: vector,
    });
  }

  await db.replaceKnowledgeEmbeddings(organizationId, knowledgeId, embeddedChunks);
  await db.updateKnowledgeEntry(organizationId, knowledgeId, {
    status: 'indexed',
    chunk_count: embeddedChunks.length,
  });
  return embeddedChunks.length;
}

export async function retrieveRelevantKnowledge(
  organizationId: string,
  query: string,
  topK = 4
): Promise<Array<{ chunk_text: string; similarity: number }>> {
  const { vector: queryVec, mode } = await embedText(query, organizationId);
  const supa = getSupabaseClient();

  if (supa && mode === 'neural') {
    const { data, error } = await supa.rpc('match_knowledge_embeddings', {
      query_embedding: queryVec,
      match_organization_id: organizationId,
      match_count: topK,
    });
    if (!error && Array.isArray(data) && data.length > 0) {
      return data.map((d: { chunk_text: string; similarity: number }) => ({
        chunk_text: d.chunk_text,
        similarity: Number(d.similarity || 0),
      }));
    }
  }

  const allEmbeddings = await db.listKnowledgeEmbeddings(organizationId);
  if (allEmbeddings.length === 0 || mode === 'lexical') {
    const entries = await db.listKnowledge(organizationId);
    return entries
      .map((e) => {
        const text = `${e.title}\n${e.content}`;
        return { chunk_text: text, similarity: lexicalSimilarity(query, text) };
      })
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);
  }

  return allEmbeddings
    .map((row) => ({
      chunk_text: row.chunk_text,
      similarity: cosineSimilarity(queryVec, row.embedding),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK);
}

async function getAgentRuntime(organizationId: string, slug: AgentSlug) {
  const rec = await db.getAgentConfigBySlug(organizationId, slug);
  if (!rec) {
    throw new Error(`AI agent '${slug}' configuration missing.`);
  }
  if (!rec.agent.is_enabled) {
    throw new Error(`AI agent '${rec.agent.name}' is currently disabled in AI Agent Studio.`);
  }
  return {
    provider: (rec.config.provider || 'auto') as AgentProviderSetting,
    model: rec.config.model || 'gemini-4-hydrogen',
    fallbackProvider: (rec.config.fallback_provider || 'auto') as AgentProviderSetting,
    fallbackModel: rec.config.fallback_model || '',
    keyPoolMode: rec.config.key_pool_mode,
    assignedKeyIds: rec.config.assigned_key_ids,
    maxRetries: rec.config.max_retries,
    retryBackoffMs: rec.config.retry_backoff_ms,
    systemInstruction: rec.config.system_instructions,
    thinkingLevel: rec.config.thinking_level,
    temperature: rec.config.temperature,
  };
}

function compactResearchSystemInstruction(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (estimateTokens(cleaned) <= 240) return raw.trim();
  return `B2B Prospect Research Analyst for GLIDE Media (24/7 call answering, missed-call text-back, website chat, automated booking). Never invent facts; separate verified facts from bottleneck hypotheses; put unverified items in unknown_fields. Recommend framework A (bottleneck audit), B (high-volume emergency 24/7 speed-to-lead), or C (thin site/short question).`;
}

function resolveResearchTierModel(
  _provider: AIProvider,
  primaryModel: string,
  _tier: 'fast' | 'deep'
): string {
  // Always honor the exact model configured in Settings / Agent Studio (never override with hardcoded models)
  return primaryModel;
}

function clampScore(val: number): number {
  return Math.max(0, Math.min(100, Math.round(val)));
}

function buildCalibratedResearchResult(input: {
  lead: Lead;
  sourceUrls: string[];
  rawContent: string;
  signals: DeterministicWebsiteSignals;
  researchDepth: ResearchDepth;
  isPartial: boolean;
  preserveLegacyMockScore?: boolean;
  data: {
    company_overview: string;
    main_services: string[];
    target_audience: string;
    business_positioning: string;
    website_observations: string[];
    operational_challenges: string[];
    bottleneck_hypotheses: string[];
    opportunities: string[];
    personalization_angles: string[];
    recommended_framework: VariantCode;
    recommended_reason: string;
    verified_facts: string[];
    unknown_fields: string[];
    confidence_score: number;
    supporting_evidence?: string[];
    contradictions?: string[];
    business_profile?: ResearchBusinessProfile | null;
  };
}): Omit<LeadResearch, 'id' | 'organization_id' | 'lead_id' | 'created_at' | 'updated_at'> {
  const { lead, sourceUrls, rawContent, signals, researchDepth, isPartial, data } = input;
  const rawLower = rawContent.toLowerCase();
  const normDigits = (s: string) => s.replace(/\D/g, '');

  const bpIn = data.business_profile || null;
  const unknownSet = new Set<string>(data.unknown_fields.filter(Boolean));
  const contradictionsSet = new Set<string>([
    ...signals.contradictions,
    ...(data.contradictions || []).filter(Boolean),
  ]);
  const evidenceSet = new Set<string>((data.supporting_evidence || []).filter(Boolean));

  // Strict zero-fabrication grounding for contacts & decision-maker
  let dmName = bpIn?.decision_maker?.name || '';
  let dmRole = bpIn?.decision_maker?.role || '';
  let dmEmail = bpIn?.decision_maker?.email || '';
  let dmSource = bpIn?.decision_maker?.source || '';

  if (dmName) {
    const leadFull = `${lead.first_name || ''} ${lead.last_name || ''}`.trim().toLowerCase();
    const inCrawl = rawLower.includes(dmName.toLowerCase());
    const inHints = signals.decisionMakerHints.some((d) => d.name.toLowerCase() === dmName.toLowerCase());
    const matchesLeadName = leadFull.length >= 4 && dmName.toLowerCase() === leadFull;
    if (!inCrawl && !inHints && !matchesLeadName) {
      dmName = '';
      dmRole = '';
      dmEmail = '';
      dmSource = '';
    }
  }
  if (!dmName && signals.decisionMakerHints.length > 0) {
    dmName = signals.decisionMakerHints[0].name;
    dmRole = signals.decisionMakerHints[0].role;
    dmSource = signals.decisionMakerHints[0].source;
  }

  let publicEmail = bpIn?.public_email || '';
  if (publicEmail && !rawLower.includes(publicEmail.toLowerCase()) && publicEmail.toLowerCase() !== (lead.email || '').toLowerCase()) {
    publicEmail = '';
  }
  if (!publicEmail && signals.emails.length > 0) {
    publicEmail = signals.emails[0];
  }
  if (dmEmail && !rawLower.includes(dmEmail.toLowerCase()) && dmEmail.toLowerCase() !== (lead.email || '').toLowerCase()) {
    dmEmail = '';
  }
  if (!dmEmail && dmName && publicEmail && !/^(?:info|contact|support|hello|office|admin)@/i.test(publicEmail)) {
    dmEmail = publicEmail;
  }

  let directPhone = bpIn?.direct_phone || '';
  if (directPhone) {
    const digits = normDigits(directPhone);
    const inSite = digits.length >= 10 && normDigits(rawContent).includes(digits.slice(-10));
    const matchesLead = digits.length >= 10 && lead.phone && normDigits(lead.phone).slice(-10) === digits.slice(-10);
    if (!inSite && !matchesLead) {
      directPhone = '';
    }
  }
  if (!directPhone && signals.phones.length > 0) {
    directPhone = signals.phones[0];
  }

  const verifiedName =
    bpIn?.verified_business_name ||
    signals.verifiedBusinessNames[0] ||
    lead.company_name ||
    '';
  const officialWebsite = bpIn?.official_website || lead.website || sourceUrls[0] || '';
  const location = bpIn?.location || signals.locations[0] || lead.location || '';
  const serviceAreas = Array.from(
    new Set([...(bpIn?.service_areas || []), ...signals.serviceAreas])
  ).slice(0, 6);
  const customerFocus: ResearchBusinessProfile['customer_focus'] =
    bpIn?.customer_focus && bpIn.customer_focus !== 'unknown' ? bpIn.customer_focus : signals.customerFocus;
  const websiteContactForms = Array.from(
    new Set([...(bpIn?.website_contact_forms || []), ...signals.contactForms])
  ).slice(0, 4);
  const bookingOrChatTools = Array.from(
    new Set([...(bpIn?.booking_or_chat_tools || []), ...signals.bookingOrChatTools])
  ).slice(0, 4);
  const reviewSignals = Array.from(
    new Set([...(bpIn?.review_signals || []), ...signals.reviewSignals])
  ).slice(0, 4);
  const gbpPresence =
    bpIn?.gbp_presence ||
    (signals.gbpUrls.length > 0
      ? `Linked on website (${signals.gbpUrls[0]})`
      : signals.hasGbpSignals
      ? 'Google reviews/profile referenced on website'
      : 'Not verified from crawled pages');
  const hoursCoverage =
    bpIn?.hours_or_emergency_coverage ||
    signals.hoursSignals.join('; ') ||
    'Not explicitly listed on crawled pages';

  if (!dmName) unknownSet.add('Business owner / decision-maker name not publicly listed on crawled pages');
  if (!dmEmail && !publicEmail) unknownSet.add('Public business email not listed on crawled pages');
  if (!directPhone) unknownSet.add('Direct business phone number not detected on crawled pages');
  if (!signals.hasGbpSignals && !bpIn?.gbp_presence) unknownSet.add('Google Business Profile presence not directly verifiable from website crawl alone');

  // Populate supporting evidence from verified deterministic detections
  if (verifiedName) evidenceSet.add(`Business identity confirmed: ${verifiedName}`);
  if (location) evidenceSet.add(`Location detected on site/profile: ${location}`);
  if (directPhone) evidenceSet.add(`Direct business phone detected: ${directPhone}`);
  if (publicEmail) evidenceSet.add(`Public email detected: ${publicEmail}`);
  if (dmName) evidenceSet.add(`Decision-maker identified: ${dmName}${dmRole ? ` (${dmRole})` : ''}${dmSource ? ` via ${dmSource}` : ''}`);
  if (websiteContactForms.length > 0 || bookingOrChatTools.length > 0) {
    evidenceSet.add(`Lead capture tools: ${[...websiteContactForms, ...bookingOrChatTools].join(', ')}`);
  }
  if (reviewSignals.length > 0) evidenceSet.add(`Review signals: ${reviewSignals.join('; ')}`);

  const business_profile: ResearchBusinessProfile = {
    verified_business_name: verifiedName,
    official_website: officialWebsite,
    location,
    service_areas: serviceAreas,
    customer_focus: customerFocus,
    decision_maker: {
      name: dmName,
      role: dmRole,
      email: dmEmail,
      source: dmSource,
    },
    direct_phone: directPhone,
    public_email: publicEmail,
    website_contact_forms: websiteContactForms,
    booking_or_chat_tools: bookingOrChatTools,
    gbp_presence: gbpPresence,
    review_signals: reviewSignals,
    hours_or_emergency_coverage: hoursCoverage,
  };

  // Programmatic 6-Dimension Evidence-Calibrated Confidence Breakdown
  const hasName = Boolean(verifiedName);
  const hasLocation = Boolean(location);
  const hasMultiplePages = sourceUrls.length >= 2;
  const hasRichPages = sourceUrls.length >= 4;
  const hasSubstantiveText = signals.cleanWordCount >= 120;
  const contradictionsList = Array.from(contradictionsSet).slice(0, 6);

  let idScore = 25;
  if (hasName) idScore += 28;
  if (hasLocation) idScore += 22;
  if (customerFocus !== 'unknown') idScore += 12;
  if (hasSubstantiveText) idScore += 8;
  if (signals.isParkedOrThin) idScore -= 25;
  if (contradictionsList.some((c) => /name|location/i.test(c))) idScore -= 18;
  idScore = clampScore(idScore);

  let webScore = 18;
  if (sourceUrls.length >= 1) webScore += 14;
  if (hasSubstantiveText) webScore += 28;
  if (hasMultiplePages) webScore += 18;
  if (hasRichPages) webScore += 12;
  if (signals.verifiedBusinessNames.length > 0) webScore += 6;
  if (signals.isParkedOrThin) webScore -= 38;
  if (contradictionsList.some((c) => /domain|parked/i.test(c))) webScore -= 22;
  webScore = clampScore(webScore);

  let contactScore = 12;
  if (directPhone) contactScore += 30;
  if (publicEmail) contactScore += 24;
  if (websiteContactForms.length > 0 || bookingOrChatTools.length > 0) contactScore += 20;
  if (signals.hoursSignals.length > 0 || signals.hasGbpSignals) contactScore += 10;
  if (contradictionsList.some((c) => /phone|email/i.test(c))) contactScore -= 16;
  contactScore = clampScore(contactScore);

  let dmScore = 16;
  if (dmName && dmRole && dmEmail) dmScore = 92;
  else if (dmName && dmRole) dmScore = 78;
  else if (dmName) dmScore = 66;
  else if (lead.first_name && lead.last_name && publicEmail) dmScore = 44;
  else if (publicEmail || directPhone) dmScore = 28;
  if (signals.isParkedOrThin) dmScore = Math.min(dmScore, 22);
  dmScore = clampScore(dmScore);

  let svcScore = 18;
  const svcCount = data.main_services.length;
  if (svcCount >= 1) svcScore += 24;
  if (svcCount >= 2) svcScore += 18;
  if (svcCount >= 4) svcScore += 14;
  if (data.target_audience && data.target_audience.length >= 8) svcScore += 12;
  if (serviceAreas.length > 0) svcScore += 8;
  if (signals.isParkedOrThin) svcScore = Math.min(svcScore, 36);
  svcScore = clampScore(svcScore);

  let overallScore = Math.round(
    idScore * 0.22 + webScore * 0.22 + contactScore * 0.20 + dmScore * 0.14 + svcScore * 0.22
  );
  if (contradictionsList.length > 0) {
    overallScore -= Math.min(24, contradictionsList.length * 8);
  }
  if (isPartial || signals.isParkedOrThin) {
    overallScore = Math.min(overallScore, 38);
  }
  overallScore = clampScore(overallScore);

  const confidence_breakdown: ConfidenceBreakdown = {
    business_identity: {
      score: idScore,
      explanation: `${verifiedName ? `Verified name "${verifiedName}"` : 'Business name unverified'}${location ? `; location ${location}` : '; location missing'}.`,
    },
    website_verification: {
      score: webScore,
      explanation: `${sourceUrls.length} page(s) crawled (~${signals.cleanWordCount} clean words)${signals.isParkedOrThin ? '; site looks thin or parked' : ''}.`,
    },
    contact_information: {
      score: contactScore,
      explanation: [
        directPhone ? 'Direct phone found' : 'No site phone',
        publicEmail ? 'Public email found' : 'No site email',
        websiteContactForms.length || bookingOrChatTools.length ? 'Form/booking detected' : 'No form/booking tool',
      ].join(' · '),
    },
    decision_maker_identification: {
      score: dmScore,
      explanation: dmName
        ? `Identified ${dmName}${dmRole ? ` (${dmRole})` : ''}${dmEmail ? ' with email' : ' (no direct email found)'}.`
        : 'No verified owner, founder, or executive name found on crawled pages.',
    },
    business_services: {
      score: svcScore,
      explanation: `${svcCount} service(s) verified${customerFocus !== 'unknown' ? ` · ${customerFocus} focus` : ''}${serviceAreas.length ? ` · ${serviceAreas.length} service area(s)` : ''}.`,
    },
    overall: {
      score: overallScore,
      explanation:
        overallScore >= 90
          ? 'Strong evidence across identity, website, contacts, services, and leadership.'
          : overallScore >= 70
          ? 'Solid website & service verification; some leadership or channel details remain unconfirmed.'
          : overallScore >= 40
          ? 'Moderate evidence — key contact, service, or decision-maker fields require verification.'
          : 'Weak or incomplete evidence (thin/parked crawl or missing core business details).',
    },
  };

  const finalConfidence = input.preserveLegacyMockScore ? data.confidence_score : overallScore;

  return {
    company_overview: data.company_overview,
    main_services: data.main_services,
    target_audience: data.target_audience,
    business_positioning: data.business_positioning,
    website_observations: data.website_observations,
    operational_challenges: data.operational_challenges,
    bottleneck_hypotheses: data.bottleneck_hypotheses,
    opportunities: data.opportunities,
    personalization_angles: data.personalization_angles,
    recommended_framework: data.recommended_framework,
    recommended_reason: data.recommended_reason,
    verified_facts: Array.from(new Set(data.verified_facts)).slice(0, 10),
    unknown_fields: Array.from(unknownSet).slice(0, 8),
    confidence_score: finalConfidence,
    source_urls: sourceUrls,
    raw_markdown: rawContent.slice(0, 20000),
    is_partial: isPartial,
    research_depth: researchDepth,
    business_profile,
    supporting_evidence: Array.from(evidenceSet).slice(0, 8),
    contradictions: contradictionsList,
    confidence_breakdown,
  };
}

function buildPartialResearchFallback(
  lead: Lead,
  sourceUrls: string[],
  extractedMarkdown: string,
  researchDepth: ResearchDepth = 'standard'
): Omit<LeadResearch, 'id' | 'organization_id' | 'lead_id' | 'created_at' | 'updated_at'> {
  const signals = extractDeterministicWebsiteSignals(extractedMarkdown, sourceUrls, lead);
  const lines = extractedMarkdown
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .filter((l) => l.length >= 8 && !l.startsWith('### SOURCE:') && !l.startsWith('[META:') && !l.startsWith('[Key Business Signals]'));
  const serviceMatches = Array.from(
    new Set(
      [
        ...signals.serviceHints,
        ...lines
          .filter((l) => /\b(service|repair|install|maintenance|hvac|plumbing|roofing|electrical|commercial|residential|emergency)\b/i.test(l))
          .map((l) => l.slice(0, 90)),
      ]
    )
  ).slice(0, 5);
  const verifiedFacts: string[] = [
    `Website crawled (${sourceUrls.slice(0, 3).join(', ')})`,
    ...signals.phones.map((p) => `Listed phone: ${p}`),
    ...signals.emails.map((e) => `Listed email: ${e}`),
    ...lines.slice(0, 3).map((l) => l.slice(0, 120)),
  ];
  return buildCalibratedResearchResult({
    lead,
    sourceUrls,
    rawContent: extractedMarkdown,
    signals,
    researchDepth,
    isPartial: true,
    data: {
      company_overview: `${lead.company_name || lead.website} (${lead.industry || 'Home Services'}) website content extracted; AI deep synthesis unavailable after retries.`,
      main_services: serviceMatches.length > 0 ? serviceMatches : [lead.industry || 'Home Services'],
      target_audience: lead.industry
        ? `${lead.industry} customers in ${signals.locations[0] || lead.location || lead.country || 'local area'}`
        : 'Local residential and commercial customers',
      business_positioning: lines[0]?.slice(0, 140) || `${lead.company_name || 'Business'} operating via ${lead.website}`,
      website_observations: [
        `Extracted ${sourceUrls.length} page(s) before AI synthesis exhausted retries.`,
        ...(signals.contactForms.length > 0 ? [`Detected: ${signals.contactForms.join(', ')}`] : []),
      ],
      operational_challenges: [],
      bottleneck_hypotheses: ['Unverified automated call/inquiry handling during peak demand (hypothesis).'],
      opportunities: ['Verify inbound call and booking workflows during discovery.'],
      personalization_angles: serviceMatches.slice(0, 2),
      recommended_framework: 'C',
      recommended_reason: 'Partial website extraction only; use concise low-friction outreach framework C.',
      verified_facts: verifiedFacts.slice(0, 6),
      unknown_fields: ['Full AI bottleneck analysis', 'Leadership decision-maker structure'],
      confidence_score: 35,
    },
  });
}

export async function runResearchAnalysisWithMeta(
  organizationId: string,
  lead: Lead,
  sourceUrls: string[],
  extractedMarkdown: string,
  options?: {
    contextBudgetOverride?: number;
    onProviderAttempt?: (provider: string, model: string, keyId?: string, keyName?: string) => Promise<void> | void;
    allowPartialFallback?: boolean;
    researchDepth?: ResearchDepth;
    rawContentForSignals?: string;
  }
): Promise<{
  research: Omit<LeadResearch, 'id' | 'organization_id' | 'lead_id' | 'created_at' | 'updated_at'>;
  providerUsed: string;
  modelUsed: string;
  keyIdUsed: string;
  keyNameUsed: string;
}> {
  const [runtime, settings] = await Promise.all([
    getAgentRuntime(organizationId, 'research'),
    db.getSettings(organizationId),
  ]);

  const researchDepth: ResearchDepth = options?.researchDepth || settings.research_depth || 'standard';
  const resolvedPrimary = await resolveCandidates(organizationId, {
    provider: runtime.provider,
    model: runtime.model,
    keyPoolMode: runtime.keyPoolMode,
    assignedKeyIds: runtime.assignedKeyIds,
  });
  const effectiveProvider: AIProvider =
    resolvedPrimary.resolvedProvider ||
    (runtime.provider && runtime.provider !== 'auto'
      ? normalizeProvider(runtime.provider)
      : inferProviderFromModel(runtime.model) || 'groq');
  const isGroq = effectiveProvider === 'groq';
  const isGptOss = isGroq && runtime.model.toLowerCase().includes('gpt-oss');

  const signals = extractDeterministicWebsiteSignals(
    options?.rawContentForSignals || extractedMarkdown,
    sourceUrls,
    lead
  );
  const signalsPromptBlock = formatDeterministicSignalsForPrompt(signals);

  const configuredBudget = options?.contextBudgetOverride
    ? Math.max(750, options.contextBudgetOverride)
    : settings.research_input_token_budget || 2800;

  const depthMultiplier = researchDepth === 'deep' ? 1.35 : researchDepth === 'fast' ? 0.75 : 1;
  const inputTokenBudget = isGroq
    ? Math.min(2800, Math.max(750, Math.round(configuredBudget * (researchDepth === 'fast' ? 0.8 : 1))))
    : Math.max(750, Math.min(14000, Math.round(configuredBudget * depthMultiplier)));
  const maxCompletionTokens = isGptOss
    ? Math.min(1150, Math.max(950, settings.research_max_completion_tokens || 1050))
    : isGroq
    ? Math.min(2800, Math.max(950, settings.research_max_completion_tokens || 1100))
    : Math.max(400, Math.min(4096, Math.round((settings.research_max_completion_tokens || 1100) * (researchDepth === 'deep' ? 1.4 : 1))));

  const fastTierModel = resolveResearchTierModel(effectiveProvider, runtime.model, 'fast');
  const deepTierModel = resolveResearchTierModel(effectiveProvider, runtime.model, 'deep');

  const systemInstruction = isGroq
    ? compactResearchSystemInstruction(runtime.systemInstruction)
    : runtime.systemInstruction;

  const schemaHint = `{"company_overview":"string","main_services":["string"],"target_audience":"string","business_positioning":"string","website_observations":["string"],"operational_challenges":["string"],"bottleneck_hypotheses":["string"],"opportunities":["string"],"personalization_angles":["string"],"recommended_framework":"A|B|C","recommended_reason":"string","verified_facts":["string"],"supporting_evidence":["string"],"contradictions":["string"],"unknown_fields":["string"],"business_profile":{"verified_business_name":"string","official_website":"string","location":"string","service_areas":["string"],"customer_focus":"residential|commercial|both|unknown","decision_maker":{"name":"string","role":"string","email":"string","source":"string"},"direct_phone":"string","public_email":"string","website_contact_forms":["string"],"booking_or_chat_tools":["string"],"gbp_presence":"string","review_signals":["string"],"hours_or_emergency_coverage":"string"},"confidence_score":0}`;

  const compactNotes = lead.custom_notes ? lead.custom_notes.trim().slice(0, 120) : '';
  const leadBlock = [
    `Company: ${lead.company_name || 'Unknown'}`,
    `Industry: ${lead.industry || 'Unknown'}`,
    `Location: ${[lead.location, lead.country].filter(Boolean).join(', ') || 'Unknown'}`,
    `Website: ${lead.website}`,
    compactNotes ? `Notes: ${compactNotes}` : '',
    `Crawled URLs (${sourceUrls.length}): ${sourceUrls.slice(0, 5).join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');

  const promptPrefix = `Analyze this B2B prospect using ONLY verified website evidence below. Never fabricate owners, emails, reviews, or operational issues; put unverified data in unknown_fields and separate verified_facts/supporting_evidence from bottleneck_hypotheses.\nDepth Mode: ${researchDepth}\n\nLEAD:\n${leadBlock}\n\n${signalsPromptBlock}\n\nCONTENT:\n`;
  const overheadTokens =
    estimateTokens(systemInstruction) +
    estimateTokens(schemaHint) +
    estimateTokens(promptPrefix) +
    120;
  const contentTokenBudget = Math.max(300, inputTokenBudget - overheadTokens);
  const contentCharBudget = Math.floor(contentTokenBudget * 2.55);

  const fullSanitized = sanitizeAndChunkWebsiteMarkdown(extractedMarkdown, contentCharBudget * 3 + 500);
  let analysisInputContent = fullSanitized.cleanedText;

  // Stage 1: Run chunk distillation ONLY in explicit deep mode or on unusually huge websites (> 2.2x budget)
  let stage1Notes = '';
  const shouldRunStage1Distill =
    !options?.contextBudgetOverride &&
    ((researchDepth === 'standard' && fullSanitized.cleanedText.length > Math.max(14000, contentCharBudget * 2.2)) ||
      (!testAiProvider &&
        researchDepth === 'deep' &&
        (signals.cleanWordCount >= 180 || fullSanitized.cleanedText.length > Math.round(contentCharBudget * 1.4))));

  if (shouldRunStage1Distill) {
    const chunkCharLimit = Math.min(contentCharBudget, Math.max(1200, contentCharBudget - 200));
    const ratePreview = isGptOss ? await checkResearchRateBudget(organizationId, 0, 0).catch(() => null) : null;
    const tightTpm = Boolean(isGptOss && (!ratePreview || ratePreview.tpmLimit <= 8000));
    const maxStageChunks = tightTpm ? 2 : researchDepth === 'deep' ? 4 : 3;
    const chunks = splitMarkdownIntoResearchChunks(extractedMarkdown, chunkCharLimit, maxStageChunks);
    if (chunks.length > 0) {
      await options?.onProviderAttempt?.(effectiveProvider, fastTierModel);
      console.log(
        `[ResearchEngine] Stage 1 (fast=${fastTierModel}) extracting ${chunks.length} chunk(s) for ${lead.company_name || lead.website}`
      );
      const stageResults: string[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const stagePrompt = `Stage 1 Fast Extraction for ${lead.company_name || lead.website} (${lead.industry || 'Home Services'}). Extract ONLY explicitly stated facts (max 160 words): business name, exact services, residential vs commercial focus, service areas, owner/founder/CEO names+roles, direct phone/email, contact forms/booking tools, reviews/GBP mentions, and hours/24-7 emergency info:\n\n${chunks[i]}`;
        const stageInTok = estimateTokens(`${systemInstruction}\n${stagePrompt}`);
        const stageOutTok = Math.min(280, maxCompletionTokens);
        try {
          await waitForResearchRateBudget(organizationId, stageInTok, stageOutTok);
          const stageRes = await executeAiWithRotationMeta({
            organizationId,
            agentSlug: 'research',
            primaryProvider: runtime.provider,
            primaryModel: fastTierModel,
            fallbackProvider: runtime.fallbackProvider,
            fallbackModel: runtime.fallbackModel,
            keyPoolMode: runtime.keyPoolMode,
            assignedKeyIds: runtime.assignedKeyIds,
            maxRetries: Math.max(1, runtime.maxRetries ?? 2),
            retryBackoffMs: runtime.retryBackoffMs,
            operation: 'research_stage_extract',
            testPayload: { prompt: stagePrompt, systemInstruction },
            onAttempt: async (info) => {
              await options?.onProviderAttempt?.(info.provider, info.model, info.keyId, info.keyName);
            },
            fn: (candidate, activeModel) =>
              dispatchProviderModel(candidate, {
                organizationId,
                trackResearchRateUsage: true,
                model: activeModel,
                systemInstruction: 'Extract concrete factual business intelligence bullets concisely. Never invent data.',
                prompt: stagePrompt,
                temperature: 0.1,
                thinkingLevel: runtime.thinkingLevel,
                maxCompletionTokens: stageOutTok,
                responseFormat: 'text',
              }),
          });
          if (stageRes.result && stageRes.result.trim()) {
            stageResults.push(`[Stage 1 Extract ${i + 1}]\n${stageRes.result.trim()}`);
          }
        } catch (stageErr) {
          // Propagate rate-limit / transient failures cleanly when no partial chunks succeeded yet
          if (stageResults.length === 0) throw stageErr;
          break;
        }
      }
      if (stageResults.length > 0) {
        stage1Notes = stageResults.join('\n\n');
        analysisInputContent = sanitizeAndChunkWebsiteMarkdown(stage1Notes, contentCharBudget).cleanedText;
      } else {
        analysisInputContent = sanitizeAndChunkWebsiteMarkdown(fullSanitized.cleanedText, contentCharBudget).cleanedText;
      }
    }
  } else if (analysisInputContent.length > contentCharBudget) {
    analysisInputContent = sanitizeAndChunkWebsiteMarkdown(fullSanitized.cleanedText, contentCharBudget).cleanedText;
  }

  // Model selection: always honor configured synthesis model without hardcoded model overrides
  const useFastForSynthesis =
    !testAiProvider &&
    (researchDepth === 'fast' ||
      (researchDepth === 'standard' &&
        signals.cleanWordCount < 140 &&
        signals.verifiedBusinessNames.length > 0 &&
        signals.contradictions.length === 0));
  const synthesisModel = useFastForSynthesis ? fastTierModel : deepTierModel;

  await options?.onProviderAttempt?.(effectiveProvider, synthesisModel);

  const prompt = `${promptPrefix}${analysisInputContent}`;
  const mainInputTokens = estimateTokens(`${systemInstruction}\n${schemaHint}\n${prompt}`);
  await waitForResearchRateBudget(organizationId, mainInputTokens, maxCompletionTokens);

  let rawResultText = '';
  let finalProviderUsed: string = effectiveProvider;
  let finalModelUsed = synthesisModel;
  let finalKeyIdUsed = '';
  let finalKeyNameUsed = '';
  let initialValidationErr: string | null = null;

  try {
    const out = await executeAiWithRotationMeta({
      organizationId,
      agentSlug: 'research',
      primaryProvider: runtime.provider,
      primaryModel: synthesisModel,
      fallbackProvider: runtime.fallbackProvider,
      fallbackModel: runtime.fallbackModel,
      keyPoolMode: runtime.keyPoolMode,
      assignedKeyIds: runtime.assignedKeyIds,
      maxRetries: Math.max(1, runtime.maxRetries ?? 2),
      retryBackoffMs: runtime.retryBackoffMs,
      operation: 'research_analysis',
      testPayload: { prompt, systemInstruction },
      onAttempt: async (info) => {
        finalProviderUsed = info.provider;
        finalModelUsed = info.model;
        finalKeyIdUsed = info.keyId;
        finalKeyNameUsed = info.keyName;
        await options?.onProviderAttempt?.(info.provider, info.model, info.keyId, info.keyName);
      },
      fn: (candidate, activeModel) =>
        dispatchProviderModel(candidate, {
          organizationId,
          trackResearchRateUsage: true,
          model: activeModel,
          systemInstruction,
          prompt,
          temperature: runtime.temperature,
          thinkingLevel: runtime.thinkingLevel,
          maxCompletionTokens,
          responseFormat: 'json',
          jsonSchemaHint: schemaHint,
          geminiSchema: {
            type: Type.OBJECT,
            properties: {
              company_overview: { type: Type.STRING },
              main_services: { type: Type.ARRAY, items: { type: Type.STRING } },
              target_audience: { type: Type.STRING },
              business_positioning: { type: Type.STRING },
              website_observations: { type: Type.ARRAY, items: { type: Type.STRING } },
              operational_challenges: { type: Type.ARRAY, items: { type: Type.STRING } },
              bottleneck_hypotheses: { type: Type.ARRAY, items: { type: Type.STRING } },
              opportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
              personalization_angles: { type: Type.ARRAY, items: { type: Type.STRING } },
              recommended_framework: { type: Type.STRING, enum: ['A', 'B', 'C'] },
              recommended_reason: { type: Type.STRING },
              verified_facts: { type: Type.ARRAY, items: { type: Type.STRING } },
              supporting_evidence: { type: Type.ARRAY, items: { type: Type.STRING } },
              contradictions: { type: Type.ARRAY, items: { type: Type.STRING } },
              unknown_fields: { type: Type.ARRAY, items: { type: Type.STRING } },
              confidence_score: { type: Type.INTEGER },
            },
            required: [
              'company_overview',
              'main_services',
              'target_audience',
              'business_positioning',
              'website_observations',
              'operational_challenges',
              'bottleneck_hypotheses',
              'opportunities',
              'personalization_angles',
              'recommended_framework',
              'recommended_reason',
              'verified_facts',
              'unknown_fields',
              'confidence_score',
            ],
          },
        }),
    });
    rawResultText = out.result;
    finalProviderUsed = out.usedProvider;
    finalModelUsed = out.usedModel;
    finalKeyIdUsed = out.usedKeyId;
    finalKeyNameUsed = out.usedKeyName;
  } catch (err) {
    if (err instanceof JsonValidationError) {
      rawResultText = err.rawOutput || '';
      initialValidationErr = err.message;
    } else {
      throw err;
    }
  }

  let validated: ReturnType<typeof validateResearchPayload> | null = null;
  if (rawResultText) {
    try {
      const candidateObj = parseAndRepairTruncatedJson(rawResultText);
      const check = validateResearchPayload(candidateObj);
      if (check.valid) {
        validated = check;
      } else {
        initialValidationErr = `json_validate_failed: Missing or invalid fields (${check.errors.join('; ')})`;
      }
    } catch (parseErr) {
      initialValidationErr = parseErr instanceof Error ? parseErr.message : String(parseErr);
    }
  } else if (!initialValidationErr) {
    initialValidationErr = 'json_validate_failed: Empty response from research model';
  }

  // Retry malformed/incomplete JSON AT MOST ONCE using a compact repair prompt
  if (!validated || !validated.valid) {
    const snippet = (rawResultText || '').slice(0, 900);
    const repairPrompt = `Fix/complete into ONLY valid JSON matching schema ${schemaHint}. Keep values short.\nLead: ${lead.company_name || lead.website} (${lead.industry || 'Home Services'})\nError: ${(initialValidationErr || 'invalid JSON').slice(0, 160)}\nPartial JSON:\n${snippet || analysisInputContent.slice(0, 900)}`;
    const repairInTok = estimateTokens(`${systemInstruction}\n${repairPrompt}`);
    await waitForResearchRateBudget(organizationId, repairInTok, maxCompletionTokens);

    try {
      const repairOut = await executeAiWithRotationMeta({
        organizationId,
        agentSlug: 'research',
        primaryProvider: runtime.provider,
        primaryModel: synthesisModel,
        fallbackProvider: runtime.fallbackProvider,
        fallbackModel: runtime.fallbackModel,
        keyPoolMode: runtime.keyPoolMode,
        assignedKeyIds: runtime.assignedKeyIds,
        maxRetries: Math.max(1, runtime.maxRetries ?? 2),
        retryBackoffMs: runtime.retryBackoffMs,
        operation: 'research_analysis_repair',
        testPayload: { prompt: repairPrompt, systemInstruction },
        onAttempt: async (info) => {
          finalProviderUsed = info.provider;
          finalModelUsed = info.model;
          finalKeyIdUsed = info.keyId;
          finalKeyNameUsed = info.keyName;
          await options?.onProviderAttempt?.(info.provider, info.model, info.keyId, info.keyName);
        },
        fn: (candidate, activeModel) =>
          dispatchProviderModel(candidate, {
            organizationId,
            trackResearchRateUsage: true,
            model: activeModel,
            systemInstruction: 'Return ONLY a compact valid JSON object matching the requested schema.',
            prompt: repairPrompt,
            temperature: 0.1,
            thinkingLevel: runtime.thinkingLevel,
            maxCompletionTokens,
            responseFormat: 'json',
            jsonSchemaHint: schemaHint,
          }),
      });
      finalProviderUsed = repairOut.usedProvider;
      finalModelUsed = repairOut.usedModel;
      finalKeyIdUsed = repairOut.usedKeyId;
      finalKeyNameUsed = repairOut.usedKeyName;
      const repairedObj = parseAndRepairTruncatedJson(repairOut.result);
      const recheck = validateResearchPayload(repairedObj);
      if (!recheck.valid) {
        throw new JsonValidationError(
          `json_validate_failed: Incomplete research JSON after repair (${recheck.errors.join('; ')})`,
          { rawOutput: repairOut.result }
        );
      }
      validated = recheck;
    } catch (repairErr) {
      const classifiedRepair = classifyAiError(repairErr);
      if (repairErr instanceof HttpStatusError && (repairErr.status === 413 || repairErr.status === 429)) {
        throw repairErr;
      }
      if (!(repairErr instanceof JsonValidationError) && !classifiedRepair.isJsonValidation) {
        throw repairErr;
      }
      if (repairErr instanceof JsonValidationError && repairErr.rawOutput) {
        try {
          const recovered = parseAndRepairTruncatedJson(repairErr.rawOutput);
          const recoveredCheck = validateResearchPayload(recovered);
          if (recoveredCheck.valid) {
            validated = recoveredCheck;
          } else if (options?.allowPartialFallback && extractedMarkdown.trim().length >= 80 && sourceUrls.length > 0) {
            return {
              providerUsed: finalProviderUsed,
              modelUsed: finalModelUsed,
              keyIdUsed: finalKeyIdUsed,
              keyNameUsed: finalKeyNameUsed,
              research: buildPartialResearchFallback(
                lead,
                sourceUrls,
                options?.rawContentForSignals || extractedMarkdown,
                researchDepth
              ),
            };
          } else {
            throw new JsonValidationError(
              `json_validate_failed: Incomplete research JSON after repair (${recoveredCheck.errors.join('; ')})`
            );
          }
        } catch (finalParseErr) {
          if (options?.allowPartialFallback && extractedMarkdown.trim().length >= 80 && sourceUrls.length > 0) {
            return {
              providerUsed: finalProviderUsed,
              modelUsed: finalModelUsed,
              keyIdUsed: finalKeyIdUsed,
              keyNameUsed: finalKeyNameUsed,
              research: buildPartialResearchFallback(
                lead,
                sourceUrls,
                options?.rawContentForSignals || extractedMarkdown,
                researchDepth
              ),
            };
          }
          throw finalParseErr instanceof JsonValidationError
            ? finalParseErr
            : new JsonValidationError(
                `json_validate_failed: Invalid research JSON after repair (${finalParseErr instanceof Error ? finalParseErr.message : String(finalParseErr)})`
              );
        }
      } else {
        if (options?.allowPartialFallback && extractedMarkdown.trim().length >= 80 && sourceUrls.length > 0) {
          return {
            providerUsed: finalProviderUsed,
            modelUsed: finalModelUsed,
            keyIdUsed: finalKeyIdUsed,
            keyNameUsed: finalKeyNameUsed,
            research: buildPartialResearchFallback(
              lead,
              sourceUrls,
              options?.rawContentForSignals || extractedMarkdown,
              researchDepth
            ),
          };
        }
        throw new JsonValidationError(
          `json_validate_failed: ${repairErr instanceof Error ? repairErr.message : String(repairErr)}`
        );
      }
    }
  }

  await options?.onProviderAttempt?.(finalProviderUsed, finalModelUsed, finalKeyIdUsed, finalKeyNameUsed);

  const isLegacyFlatMock =
    Boolean(testAiProvider) &&
    process.env.GLIDE_TEST_MODE === '1' &&
    process.env.GLIDE_FORCE_CALIBRATION !== '1' &&
    !validated.data.business_profile &&
    !validated.data.raw_had_breakdown &&
    (validated.data.supporting_evidence?.length ?? 0) === 0;

  const calibratedResearch = buildCalibratedResearchResult({
    lead,
    sourceUrls,
    rawContent: options?.rawContentForSignals || analysisInputContent,
    signals,
    researchDepth,
    isPartial: false,
    preserveLegacyMockScore: isLegacyFlatMock,
    data: validated.data,
  });

  return {
    providerUsed: finalProviderUsed,
    modelUsed: finalModelUsed,
    keyIdUsed: finalKeyIdUsed,
    keyNameUsed: finalKeyNameUsed,
    research: calibratedResearch,
  };
}

export async function runResearchAnalysis(
  organizationId: string,
  lead: Lead,
  sourceUrls: string[],
  extractedMarkdown: string
): Promise<Omit<LeadResearch, 'id' | 'organization_id' | 'lead_id' | 'created_at' | 'updated_at'>> {
  const { research } = await runResearchAnalysisWithMeta(organizationId, lead, sourceUrls, extractedMarkdown);
  return research;
}

export async function generateAndScoreVariations(
  organizationId: string,
  input: {
    lead: Lead;
    research: LeadResearch | null;
    campaign: Campaign;
    step: EmailSequenceStep;
    previousEmails: Array<{ step_number: number; subject: string; body: string }>;
    previousCritique?: string;
  }
): Promise<
  Array<{
    variation_index: number;
    variant_code: VariantCode;
    angle_name: string;
    subject: string;
    body: string;
    score: number;
    evaluation_notes: string;
    evaluation_breakdown: EvaluationBreakdown;
    selection_reason: string;
    is_selected: boolean;
  }>
> {
  const copyRuntime = await getAgentRuntime(organizationId, 'copywriter');
  const qcRuntime = await getAgentRuntime(organizationId, 'quality_control');

  const variationCount = input.campaign.variation_count === 2 ? 2 : 3;
  const knowledgeQuery = `${input.lead.industry} ${input.campaign.selected_services.join(' ')} ${input.research?.main_services.join(' ') || ''} ${input.step.angle_guidance}`;
  let knowledgeChunks: Array<{ chunk_text: string; similarity: number }> = [];
  const allKbEntries = await db.listKnowledge(organizationId);
  try {
    knowledgeChunks = await retrieveRelevantKnowledge(organizationId, knowledgeQuery, 6);
  } catch {
    knowledgeChunks = [];
  }
  // Ensure any recently added or updated Knowledge Base entries immediately inform both generation and QC
  const chunkTextSet = new Set(knowledgeChunks.map((c) => c.chunk_text));
  for (const entry of allKbEntries.slice(0, 6)) {
    const summaryBlock = `${entry.title} (${entry.category})\n${entry.content}`;
    if (![...chunkTextSet].some((existing) => existing.includes(entry.title))) {
      knowledgeChunks.push({ chunk_text: summaryBlock, similarity: 0.75 });
      chunkTextSet.add(summaryBlock);
    }
  }

  const kbBlock =
    knowledgeChunks.length > 0
      ? knowledgeChunks.slice(0, 8).map((k, idx) => `[KB #${idx + 1}] ${k.chunk_text}`).join('\n\n')
      : 'No custom knowledge base entries uploaded yet; follow standard B2B respect and factual accuracy.';

  const [learnedRules, variantStats] = await Promise.all([
    db.listLearningInsights(organizationId, true),
    db.getVariantPerformance(organizationId),
  ]);

  const learnedRulesBlock =
    learnedRules.length > 0
      ? learnedRules
          .slice(0, 12)
          .map(
            (r) =>
              `- [${r.insight_type.toUpperCase()} | Framework ${r.framework_code} | Conf ${r.confidence}%] ${r.title}: ${r.rule_text}`
          )
          .join('\n')
      : 'No historical auto-learned rules recorded yet—follow the core GLIDE Copywriting Playbook strictly.';

  const variantStatsBlock = variantStats
    .map(
      (v) =>
        `Variant ${v.variant_code} (${v.framework_name}): sent=${v.sent}, delivered=${v.delivered}, replies=${v.replies} (${v.reply_rate}%), positive=${v.positive_replies} (${v.positive_rate}%), negative=${v.negative_replies}, bounces=${v.bounces} (${v.bounce_rate}%), sample_sufficient=${v.is_statistically_significant ? 'yes' : `no (<${v.min_sample_size})`}`
    )
    .join('\n');

  const variationSpecs =
    variationCount === 2
      ? `Write 2 distinct A/B cold email variations for Step ${input.step.step_number} of 4:
- Variation 1 MUST have variant_code="A" (Direct Outcome: Hyper-personalized research + genuine bottleneck audit + low-pressure close).
- Variation 2 MUST have variant_code="B" (Value First: Sharp operational value-first observation with concrete trade-specific upside).`
      : `Write 3 distinct A/B/C cold email variations for Step ${input.step.step_number} of 4:
- Variation 1 MUST have variant_code="A" (Direct Outcome: Hyper-personalized research + genuine bottleneck audit + low-pressure close).
- Variation 2 MUST have variant_code="B" (Value First: Sharp operational value-first observation with concrete trade-specific upside).
- Variation 3 MUST have variant_code="C" (Operational Opportunity: Ultra-short pattern interrupt under 55 words highlighting an uncaptured operational trigger).`;

  const copyPrompt = `${variationSpecs}

DECISION HIERARCHY (STRICT PRIORITY ORDER — NEVER VIOLATE HIGHER LEVELS FOR LOWER ONES):
1. LEGAL & COMPLIANCE REQUIREMENTS: Follow CAN-SPAM, UK GDPR, and PECR. Never use deceptive headers or fake "Re:" on Step 1. Respect opt-out boundaries.
2. GLOBAL SYSTEM SAFETY RULES: NEVER invent case studies, client names, fake customer results, guarantees, revenue promises, or unverified website claims. Never mention Crawl4AI, Semrush, scrapers, or internal AI tools.
3. EXPLICIT USER OUTREACH GUIDELINES & KNOWLEDGE BASE (AUTHORITATIVE):
${kbBlock}
4. CAMPAIGN-SPECIFIC INSTRUCTIONS:
- Campaign: ${input.campaign.name}
- Target Audience: ${input.campaign.target_audience}
- Services to highlight: ${input.campaign.selected_services.join(', ')}
- A/B Testing Mode: ${input.campaign.ab_testing_mode}
- A/B Testing Guidelines: ${input.campaign.ab_testing_guidelines || 'Optimize for genuine, relevant replies and clear differentiation across variants.'}
- Step ${input.step.step_number} Subject Guidance: ${input.step.subject_guidance}
- Step ${input.step.angle_guidance}
5. VERIFIED PROSPECT RESEARCH:
- Prospect: ${input.lead.first_name || 'there'} ${input.lead.last_name} | Company: ${input.lead.company_name || 'your team'} | Industry: ${input.lead.industry || 'Home Services'} | Location: ${input.lead.location || input.lead.country} | Website: ${input.lead.website || 'Not provided'}
${
  input.research
    ? `Overview: ${input.research.company_overview}
Main Services: ${input.research.main_services.join(', ') || 'Unknown'}
Target Audience: ${input.research.target_audience}
Bottleneck Hypotheses: ${input.research.bottleneck_hypotheses.join(' | ') || 'None'}
Recommended Copy Framework: Variant ${input.research.recommended_framework} (${input.research.recommended_reason})
Verified Facts: ${input.research.verified_facts.join(' | ')}
Opportunities: ${input.research.opportunities.join(' | ')}
Personalization Angles: ${input.research.personalization_angles.join(' | ')}`
    : 'No website crawl report available. Keep observations general to their trade without pretending you read their website.'
}
6. AI-GENERATED RECOMMENDATIONS & THREAD CONTEXT:
Previous Emails In Thread:
${
  input.previousEmails.length > 0
    ? input.previousEmails.map((p) => `Step ${p.step_number} Subject: ${p.subject}\nBody:\n${p.body}`).join('\n---\n')
    : 'None (initial email).'
}
Auto-Learned Insights:
${learnedRulesBlock}
Historical Variant Stats:
${variantStatsBlock}
${
  input.previousCritique
    ? `\nPREVIOUS QUALITY CONTROL REJECTION CRITIQUE — YOU MUST RESOLVE ALL POINTS BELOW:\n${input.previousCritique}`
    : ''
}

Formatting & Tone Constraints:
- Start by showing genuine understanding of the prospect's business, point out a concrete operational/website problem, explain why it matters, and naturally introduce how we help.
- Plain prose paragraphs only (50-100 words for A/B, under 55 words for C). No HTML tags, no bullet lists, no fabricated metrics/case studies.
- Subject lines 30-50 chars max, mobile-safe, Body Line 1 must connect immediately to the subject.`;

  const copySchemaHint = `{
  "variations": [
    {
      "variation_index": 1,
      "variant_code": "A" | "B" | "C",
      "angle_name": "string",
      "subject": "string",
      "body": "string"
    }
  ]
}`;

  const copyRawText = await executeAiWithRotation({
    organizationId,
    agentSlug: 'copywriter',
    primaryProvider: copyRuntime.provider,
    primaryModel: copyRuntime.model,
    fallbackProvider: copyRuntime.fallbackProvider,
    fallbackModel: copyRuntime.fallbackModel,
    keyPoolMode: copyRuntime.keyPoolMode,
    assignedKeyIds: copyRuntime.assignedKeyIds,
    maxRetries: copyRuntime.maxRetries,
    retryBackoffMs: copyRuntime.retryBackoffMs,
    operation: 'generate_variations',
    testPayload: { prompt: copyPrompt, systemInstruction: copyRuntime.systemInstruction },
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: copyRuntime.systemInstruction,
        prompt: copyPrompt,
        temperature: copyRuntime.temperature,
        thinkingLevel: copyRuntime.thinkingLevel,
        responseFormat: 'json',
        jsonSchemaHint: copySchemaHint,
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            variations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  variation_index: { type: Type.INTEGER },
                  variant_code: { type: Type.STRING, enum: ['A', 'B', 'C'] },
                  angle_name: { type: Type.STRING },
                  subject: { type: Type.STRING },
                  body: { type: Type.STRING },
                },
                required: ['variation_index', 'variant_code', 'angle_name', 'subject', 'body'],
              },
            },
          },
          required: ['variations'],
        },
      }),
  });

  const copyParsed = parseJsonFromModelText(copyRawText) as {
    variations?: Array<{
      variation_index: number;
      variant_code: VariantCode;
      angle_name: string;
      subject: string;
      body: string;
    }>;
  };
  const rawVars = (copyParsed.variations || []).slice(0, variationCount);
  if (rawVars.length === 0) {
    throw new Error('Copywriter agent failed to generate variations.');
  }

  const qcPrompt = `Independently evaluate these ${rawVars.length} cold email variations for ${input.lead.company_name || input.lead.email} (${input.lead.industry || 'Home Services'}) using the 6-LEVEL DECISION HIERARCHY and 10-CRITERIA QUALITY RUBRIC.

DECISION HIERARCHY TO ENFORCE:
1. Legal & compliance requirements (CAN-SPAM, UK GDPR, PECR, no deceptive Step-1 "Re:" headers).
2. Global safety rules (zero invented stats, fake case studies, guarantees, or tool name-drops).
3. User Knowledge Base & Brand Guidelines (CRITICAL — reject or mark compliance_passed=false if forbidden words/phrases or explicit KB rules are violated):
${kbBlock}
4. Campaign instructions (${input.campaign.name} | min threshold=${input.campaign.min_quality_score}/100 | guidelines: ${input.campaign.ab_testing_guidelines || 'none'}).
5. Verified Prospect Research:
- Recommended Framework: Variant ${input.research?.recommended_framework || 'A'} (${input.research?.recommended_reason || 'Default fit'})
- Verified Facts: ${input.research?.verified_facts.join(' | ') || 'No verified website facts — ensure zero invented website claims.'}
- Bottlenecks: ${input.research?.bottleneck_hypotheses.join(' | ') || 'General operational responsiveness'}
6. Auto-Learned Rules:
${learnedRulesBlock}

10-CRITERIA SCORING RUBRIC (each 0-100):
- personalization, research_accuracy, relevance, natural_language, subject_quality, clarity, value_proposition, cta_quality, spam_risk_safety (100 = zero spam risk), compliance (100 = fully compliant).
Set compliance_passed=false if ANY Level 1/2/3 rule or fabricated fact is violated.

VARIATIONS TO EVALUATE:
${rawVars
  .map(
    (v, i) => `--- VARIATION ${v.variation_index || i + 1} [Variant ${v.variant_code || (i === 0 ? 'A' : i === 1 ? 'B' : 'C')}] (${v.angle_name}) ---
Subject: ${v.subject}
Body:
${v.body}`
  )
  .join('\n\n')}`;

  const qcSchemaHint = `{
  "selected_variation_index": 1,
  "decision_rationale": "string",
  "evaluations": [
    {
      "variation_index": 1,
      "score": 0..100,
      "compliance_passed": true,
      "issues": ["string"],
      "evaluation_notes": "string",
      "breakdown": {
        "personalization": 0..100,
        "research_accuracy": 0..100,
        "relevance": 0..100,
        "natural_language": 0..100,
        "subject_quality": 0..100,
        "clarity": 0..100,
        "value_proposition": 0..100,
        "cta_quality": 0..100,
        "spam_risk_safety": 0..100,
        "compliance": 0..100
      }
    }
  ]
}`;

  const qcRawText = await executeAiWithRotation({
    organizationId,
    agentSlug: 'quality_control',
    primaryProvider: qcRuntime.provider,
    primaryModel: qcRuntime.model,
    fallbackProvider: qcRuntime.fallbackProvider,
    fallbackModel: qcRuntime.fallbackModel,
    keyPoolMode: qcRuntime.keyPoolMode,
    assignedKeyIds: qcRuntime.assignedKeyIds,
    maxRetries: qcRuntime.maxRetries,
    retryBackoffMs: qcRuntime.retryBackoffMs,
    operation: 'quality_control_score',
    testPayload: { prompt: qcPrompt, systemInstruction: qcRuntime.systemInstruction },
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: qcRuntime.systemInstruction,
        prompt: qcPrompt,
        temperature: qcRuntime.temperature,
        thinkingLevel: qcRuntime.thinkingLevel,
        responseFormat: 'json',
        jsonSchemaHint: qcSchemaHint,
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            selected_variation_index: { type: Type.INTEGER },
            decision_rationale: { type: Type.STRING },
            evaluations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  variation_index: { type: Type.INTEGER },
                  score: { type: Type.INTEGER },
                  compliance_passed: { type: Type.BOOLEAN },
                  issues: { type: Type.ARRAY, items: { type: Type.STRING } },
                  evaluation_notes: { type: Type.STRING },
                  breakdown: {
                    type: Type.OBJECT,
                    properties: {
                      personalization: { type: Type.INTEGER },
                      research_accuracy: { type: Type.INTEGER },
                      relevance: { type: Type.INTEGER },
                      natural_language: { type: Type.INTEGER },
                      subject_quality: { type: Type.INTEGER },
                      clarity: { type: Type.INTEGER },
                      value_proposition: { type: Type.INTEGER },
                      cta_quality: { type: Type.INTEGER },
                      spam_risk_safety: { type: Type.INTEGER },
                      compliance: { type: Type.INTEGER },
                    },
                  },
                },
                required: ['variation_index', 'score', 'evaluation_notes'],
              },
            },
          },
          required: ['selected_variation_index', 'decision_rationale', 'evaluations'],
        },
      }),
  });

  const qcParsed = parseJsonFromModelText(qcRawText) as {
    selected_variation_index?: number;
    decision_rationale?: string;
    evaluations?: Array<{
      variation_index: number;
      score: number;
      compliance_passed?: boolean;
      issues?: string[];
      evaluation_notes: string;
      breakdown?: Partial<EvaluationBreakdown>;
    }>;
  };

  const evalMap = new Map((qcParsed.evaluations || []).map((e) => [e.variation_index, e]));
  const clamp = (n: unknown, fallback: number) => Math.min(100, Math.max(0, Math.round(Number(n ?? fallback))));

  const enriched = rawVars.map((v, i) => {
    const idx = v.variation_index || i + 1;
    const fallbackCode: VariantCode = i === 1 ? 'B' : i === 2 ? 'C' : 'A';
    const vCode: VariantCode =
      v.variant_code === 'A' || v.variant_code === 'B' || v.variant_code === 'C' ? v.variant_code : fallbackCode;
    const ev = evalMap.get(idx);
    const overallScore = clamp(ev?.score, 80);
    const compliancePassed = ev?.compliance_passed !== false;
    const bd = ev?.breakdown || {};
    const breakdown: EvaluationBreakdown = {
      personalization: clamp(bd.personalization, overallScore),
      research_accuracy: clamp(bd.research_accuracy, overallScore),
      relevance: clamp(bd.relevance, overallScore),
      natural_language: clamp(bd.natural_language, overallScore),
      subject_quality: clamp(bd.subject_quality, overallScore),
      clarity: clamp(bd.clarity, overallScore),
      value_proposition: clamp(bd.value_proposition, overallScore),
      cta_quality: clamp(bd.cta_quality, overallScore),
      spam_risk_safety: clamp(bd.spam_risk_safety, compliancePassed ? overallScore : 20),
      compliance: clamp(bd.compliance, compliancePassed ? overallScore : 0),
      compliance_passed: compliancePassed,
      issues: Array.isArray(ev?.issues) ? ev!.issues.map(String) : [],
    };
    return {
      variation_index: idx,
      variant_code: vCode,
      angle_name: v.angle_name,
      subject: v.subject,
      body: v.body,
      score: overallScore,
      evaluation_notes: ev?.evaluation_notes || 'Evaluated by Quality Control Agent.',
      evaluation_breakdown: breakdown,
      compliance_passed: compliancePassed,
    };
  });

  // Always prefer highest-scoring compliant variation; honor QC selection if it ties or is compliant highest
  const compliant = enriched.filter((e) => e.compliance_passed);
  const pool = compliant.length > 0 ? compliant : enriched;
  const sortedPool = [...pool].sort((a, b) => b.score - a.score);
  const topCandidate = sortedPool[0];
  const qcChosen = enriched.find((e) => e.variation_index === qcParsed.selected_variation_index);
  const winner =
    qcChosen && qcChosen.compliance_passed && qcChosen.score >= topCandidate.score
      ? qcChosen
      : topCandidate;

  const rationale = qcParsed.decision_rationale || `Selected Variant ${winner.variant_code} (highest compliant score: ${winner.score}/100).`;

  return enriched.map((item) => ({
    variation_index: item.variation_index,
    variant_code: item.variant_code,
    angle_name: item.angle_name,
    subject: item.subject,
    body: item.body,
    score: item.score,
    evaluation_notes: item.variation_index === winner.variation_index ? `AI Auto-Pick: ${rationale} — ${item.evaluation_notes}` : item.evaluation_notes,
    evaluation_breakdown: item.evaluation_breakdown,
    selection_reason: item.variation_index === winner.variation_index ? rationale : '',
    is_selected: item.variation_index === winner.variation_index,
  }));
}

export async function classifyInboundReply(
  organizationId: string,
  input: {
    fromEmail: string;
    subject: string;
    bodyText: string;
    previousOutbound?: string;
  }
): Promise<{
  classification: ReplyClassification;
  confidence: number;
  reason: string;
}> {
  const runtime = await getAgentRuntime(organizationId, 'reply_classifier');

  const prompt = `Classify this incoming email reply:
From: ${input.fromEmail}
Subject: ${input.subject}
Body:
${input.bodyText.slice(0, 6000)}

Previous outbound context:
${(input.previousOutbound || 'Not available').slice(0, 1500)}`;

  const schemaHint = `{
  "classification": "Interested" | "Positive" | "Meeting request" | "Question" | "Not interested" | "Objection" | "Out of office" | "Unsubscribe" | "Bounce" | "Other",
  "confidence": 0..100,
  "reason": "string"
}`;

  const rawText = await executeAiWithRotation({
    organizationId,
    agentSlug: 'reply_classifier',
    primaryProvider: runtime.provider,
    primaryModel: runtime.model,
    fallbackProvider: runtime.fallbackProvider,
    fallbackModel: runtime.fallbackModel,
    keyPoolMode: runtime.keyPoolMode,
    assignedKeyIds: runtime.assignedKeyIds,
    maxRetries: runtime.maxRetries,
    retryBackoffMs: runtime.retryBackoffMs,
    operation: 'classify_reply',
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: runtime.systemInstruction,
        prompt,
        temperature: runtime.temperature,
        thinkingLevel: runtime.thinkingLevel,
        responseFormat: 'json',
        jsonSchemaHint: schemaHint,
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            classification: {
              type: Type.STRING,
              enum: [
                'Interested',
                'Positive',
                'Meeting request',
                'Question',
                'Not interested',
                'Objection',
                'Out of office',
                'Unsubscribe',
                'Bounce',
                'Other',
              ],
            },
            confidence: { type: Type.INTEGER },
            reason: { type: Type.STRING },
          },
          required: ['classification', 'confidence', 'reason'],
        },
      }),
  });

  const parsed = parseJsonFromModelText(rawText) as {
    classification?: ReplyClassification;
    confidence?: number;
    reason?: string;
  };

  return {
    classification: parsed.classification || 'Other',
    confidence: Math.min(100, Math.max(0, Number(parsed.confidence ?? 75))),
    reason: parsed.reason || 'Classified by Reply Classification Agent.',
  };
}

export async function generateCampaignInsights(
  organizationId: string,
  metricsSnapshot: Record<string, unknown>
): Promise<{
  headline: string;
  insights: Array<{ area: string; finding: string; recommendation: string }>;
}> {
  const runtime = await getAgentRuntime(organizationId, 'optimizer');

  const prompt = `Analyze these real database outreach analytics and provide grounded optimization insights. If send volume is zero or very low, state that honestly and advise what initial setup or tests to run next—never fabricate performance trends.

DATABASE METRICS SNAPSHOT:
${JSON.stringify(metricsSnapshot, null, 2)}`;

  const schemaHint = `{
  "headline": "string",
  "insights": [{ "area": "string", "finding": "string", "recommendation": "string" }]
}`;

  const rawText = await executeAiWithRotation({
    organizationId,
    agentSlug: 'optimizer',
    primaryProvider: runtime.provider,
    primaryModel: runtime.model,
    fallbackProvider: runtime.fallbackProvider,
    fallbackModel: runtime.fallbackModel,
    keyPoolMode: runtime.keyPoolMode,
    assignedKeyIds: runtime.assignedKeyIds,
    maxRetries: runtime.maxRetries,
    retryBackoffMs: runtime.retryBackoffMs,
    operation: 'campaign_insights',
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: runtime.systemInstruction,
        prompt,
        temperature: runtime.temperature,
        thinkingLevel: runtime.thinkingLevel,
        responseFormat: 'json',
        jsonSchemaHint: schemaHint,
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            headline: { type: Type.STRING },
            insights: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  area: { type: Type.STRING },
                  finding: { type: Type.STRING },
                  recommendation: { type: Type.STRING },
                },
                required: ['area', 'finding', 'recommendation'],
              },
            },
          },
          required: ['headline', 'insights'],
        },
      }),
  });

  const parsed = parseJsonFromModelText(rawText) as {
    headline?: string;
    insights?: Array<{ area: string; finding: string; recommendation: string }>;
  };

  return {
    headline: parsed.headline || 'Optimization Analysis',
    insights: parsed.insights || [],
  };
}

export async function runAutoLearnCycle(organizationId: string): Promise<{
  createdCount: number;
  insights: LearningInsight[];
}> {
  const runtime = await getAgentRuntime(organizationId, 'optimizer');

  const [variantPerf, conversations, events, scheduled, existingInsights] = await Promise.all([
    db.getVariantPerformance(organizationId),
    db.listConversations(organizationId),
    db.listEmailEvents(organizationId, 500),
    db.listScheduledEmails(organizationId),
    db.listLearningInsights(organizationId, false),
  ]);

  const replySamples = conversations.slice(0, 20).map((c) => ({
    classification: c.classification,
    subject: c.subject,
    reason: c.classification_reason,
  }));

  const failedOrBounced = events
    .filter((e) => e.event_type === 'bounced' || e.event_type === 'failed' || e.event_type === 'unsubscribed')
    .slice(0, 15)
    .map((e) => ({
      event_type: e.event_type,
      metadata: e.metadata,
    }));

  const sentSubjects = scheduled
    .filter((s) => s.status === 'sent')
    .slice(0, 20)
    .map((s) => ({ variant_code: s.variant_code, step: s.step_number, subject: s.subject }));

  const existingTitles = new Set(existingInsights.map((i) => i.title.trim().toLowerCase()));

  const prompt = `Perform an Auto-Learning audit of GLIDE AI outreach outcomes to derive concrete copywriting rules and mistake-prevention guardrails.
If live send volume is still low/zero, extract high-value baseline guardrails from the GLIDE playbook & current campaign setup, and clearly mark evidence honestly without fabricating campaign numbers.

A/B VARIANT PERFORMANCE:
${JSON.stringify(variantPerf, null, 2)}

RECENT REPLY CLASSIFICATIONS:
${JSON.stringify(replySamples, null, 2)}

RECENT BOUNCES / UNSUBSCRIBES / FAILURES:
${JSON.stringify(failedOrBounced, null, 2)}

RECENT SENT SUBJECTS:
${JSON.stringify(sentSubjects, null, 2)}

EXISTING LEARNED RULES (DO NOT DUPLICATE):
${existingInsights.map((i) => `- ${i.title}: ${i.rule_text}`).join('\n') || 'None yet.'}

Output 2 to 3 crisp, actionable rules.`;

  const schemaHint = `{
  "new_rules": [
    {
      "insight_type": "winning_pattern" | "mistake_to_avoid" | "subject_rule" | "cta_rule",
      "framework_code": "A" | "B" | "C" | "ALL",
      "title": "string",
      "rule_text": "string",
      "evidence_summary": "string",
      "confidence": 20..100
    }
  ]
}`;

  const rawText = await executeAiWithRotation({
    organizationId,
    agentSlug: 'optimizer',
    primaryProvider: runtime.provider,
    primaryModel: runtime.model,
    fallbackProvider: runtime.fallbackProvider,
    fallbackModel: runtime.fallbackModel,
    keyPoolMode: runtime.keyPoolMode,
    assignedKeyIds: runtime.assignedKeyIds,
    maxRetries: runtime.maxRetries,
    retryBackoffMs: runtime.retryBackoffMs,
    operation: 'auto_learn_cycle',
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: runtime.systemInstruction,
        prompt,
        temperature: runtime.temperature,
        thinkingLevel: runtime.thinkingLevel,
        responseFormat: 'json',
        jsonSchemaHint: schemaHint,
        geminiSchema: {
          type: Type.OBJECT,
          properties: {
            new_rules: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  insight_type: {
                    type: Type.STRING,
                    enum: ['winning_pattern', 'mistake_to_avoid', 'subject_rule', 'cta_rule'],
                  },
                  framework_code: { type: Type.STRING, enum: ['A', 'B', 'C', 'ALL'] },
                  title: { type: Type.STRING },
                  rule_text: { type: Type.STRING },
                  evidence_summary: { type: Type.STRING },
                  confidence: { type: Type.INTEGER },
                },
                required: ['insight_type', 'framework_code', 'title', 'rule_text', 'evidence_summary', 'confidence'],
              },
            },
          },
          required: ['new_rules'],
        },
      }),
  });

  const parsed = parseJsonFromModelText(rawText) as {
    new_rules?: Array<{
      insight_type: LearningInsight['insight_type'];
      framework_code: LearningInsight['framework_code'];
      title: string;
      rule_text: string;
      evidence_summary: string;
      confidence: number;
    }>;
  };

  let createdCount = 0;
  for (const r of (parsed.new_rules || []).slice(0, 4)) {
    const key = (r.title || '').trim().toLowerCase();
    if (!key || existingTitles.has(key)) continue;
    existingTitles.add(key);
    await db.createLearningInsight(organizationId, {
      insight_type: r.insight_type || 'winning_pattern',
      framework_code: r.framework_code || 'ALL',
      title: r.title.trim(),
      rule_text: r.rule_text.trim(),
      evidence_summary: r.evidence_summary.trim(),
      confidence: Math.min(100, Math.max(20, Number(r.confidence || 75))),
      is_active: true,
    });
    createdCount++;
  }

  const insights = await db.listLearningInsights(organizationId, false);
  broadcastToOrg(organizationId, 'learning:updated', { createdCount, total: insights.length });
  return { createdCount, insights };
}

export async function testAgentPrompt(input: {
  organizationId: string;
  agentId?: string;
  agentSlug?: UsageAgentSlug;
  provider?: AgentProviderSetting;
  model: string;
  fallbackProvider?: AgentProviderSetting;
  fallbackModel?: string;
  keyPoolMode?: AgentKeyPoolMode;
  assignedKeyIds?: string[];
  maxRetries?: number;
  retryBackoffMs?: number;
  systemInstructions: string;
  thinkingLevel: string;
  temperature?: number;
  testInput: string;
}): Promise<string> {
  const model = (input.model || '').trim() || 'gemini-4-hydrogen';
  const fallbackModel = (input.fallbackModel || '').trim();

  let poolMode = input.keyPoolMode;
  let assignedIds = input.assignedKeyIds;
  let maxRetries = input.maxRetries;
  let retryBackoffMs = input.retryBackoffMs;
  let provider = input.provider || 'auto';
  let fallbackProvider = input.fallbackProvider || 'auto';
  let slug: UsageAgentSlug = input.agentSlug || 'system_test';

  if (input.agentId) {
    const agents = await db.listAgentsWithConfigs(input.organizationId);
    const found = agents.find((a) => a.id === input.agentId);
    if (found) {
      slug = found.slug;
      poolMode = poolMode ?? found.config.key_pool_mode;
      assignedIds = assignedIds ?? found.config.assigned_key_ids;
      maxRetries = maxRetries ?? found.config.max_retries;
      retryBackoffMs = retryBackoffMs ?? found.config.retry_backoff_ms;
      provider = input.provider ?? found.config.provider ?? 'auto';
      fallbackProvider = input.fallbackProvider ?? found.config.fallback_provider ?? 'auto';
    }
  }

  return executeAiWithRotation({
    organizationId: input.organizationId,
    agentSlug: slug,
    primaryProvider: provider,
    primaryModel: model,
    fallbackProvider,
    fallbackModel,
    keyPoolMode: poolMode,
    assignedKeyIds: assignedIds,
    maxRetries,
    retryBackoffMs,
    operation: 'agent_sandbox_test',
    fn: (candidate, activeModel) =>
      dispatchProviderModel(candidate, {
        model: activeModel,
        systemInstruction: input.systemInstructions,
        prompt: input.testInput,
        temperature: input.temperature,
        thinkingLevel: input.thinkingLevel,
        responseFormat: 'text',
      }),
  });
}
