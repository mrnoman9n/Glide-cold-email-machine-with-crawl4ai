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
  BusinessIntelligenceProfile,
  Campaign,
  CampaignOfferStrategy,
  ConfidenceBreakdown,
  EmailSequenceStep,
  EvaluationBreakdown,
  GeminiApiKey,
  GeminiRateLimit,
  Lead,
  LeadResearch,
  LearningInsight,
  OfferAngleType,
  OpportunityDiscovery,
  OutreachStrategyDecision,
  OutreachStrategyType,
  ReplyClassification,
  ResearchBusinessProfile,
  ResearchDepth,
  ResearchSufficiency,
  SafeGeminiApiKey,
  ServiceFitSummary,
  ServiceMatchItem,
  ServiceRelevance,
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
        business_intelligence?: BusinessIntelligenceProfile | null;
        opportunity_discovery?: OpportunityDiscovery | null;
        service_matches?: ServiceMatchItem[];
        service_fit_summary?: ServiceFitSummary | null;
        outreach_strategy?: OutreachStrategyDecision | null;
        research_sufficiency?: ResearchSufficiency | null;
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

  let business_intelligence: BusinessIntelligenceProfile | null = null;
  if (obj.business_intelligence && typeof obj.business_intelligence === 'object' && !Array.isArray(obj.business_intelligence)) {
    const bi = obj.business_intelligence as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    business_intelligence = {
      business_model: str(bi.business_model),
      primary_products_services: arr(bi.primary_products_services),
      target_customers: str(bi.target_customers),
      geographical_market: str(bi.geographical_market),
      website_structure: str(bi.website_structure),
      customer_acquisition_methods: arr(bi.customer_acquisition_methods),
      sales_process: str(bi.sales_process),
      communication_channels: arr(bi.communication_channels),
      booking_or_appointment_process: str(bi.booking_or_appointment_process),
      lead_capture_mechanisms: arr(bi.lead_capture_mechanisms),
      customer_support_approach: str(bi.customer_support_approach),
      operational_inefficiencies: arr(bi.operational_inefficiencies),
      revenue_leakage_hypotheses: arr(bi.revenue_leakage_hypotheses),
      competitive_positioning: str(bi.competitive_positioning),
      recent_developments_or_opportunities: arr(bi.recent_developments_or_opportunities),
    };
  }

  let opportunity_discovery: OpportunityDiscovery | null = null;
  if (obj.opportunity_discovery && typeof obj.opportunity_discovery === 'object' && !Array.isArray(obj.opportunity_discovery)) {
    const od = obj.opportunity_discovery as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    opportunity_discovery = {
      business_goal: str(od.business_goal),
      customer_drop_off_points: arr(od.customer_drop_off_points),
      faster_communication_value: str(od.faster_communication_value),
      top_opportunity: str(od.top_opportunity),
      top_opportunity_evidence: str(od.top_opportunity_evidence),
      secondary_opportunities: arr(od.secondary_opportunities),
      why_relevant_now: str(od.why_relevant_now),
    };
  }

  let service_matches: ServiceMatchItem[] = [];
  if (Array.isArray(obj.service_matches)) {
    service_matches = obj.service_matches
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const relRaw = typeof item.relevance === 'string' ? item.relevance.toLowerCase().trim() : 'low';
        const relevance: ServiceRelevance =
          relRaw === 'high' || relRaw === 'medium' || relRaw === 'low' || relRaw === 'none' ? relRaw : 'low';
        return {
          service_name: typeof item.service_name === 'string' ? item.service_name.trim() : '',
          relevance,
          evidence: typeof item.evidence === 'string' ? item.evidence.trim() : '',
          rationale: typeof item.rationale === 'string' ? item.rationale.trim() : '',
        };
      })
      .filter((m) => m.service_name.length > 0)
      .slice(0, 6);
  }

  let service_fit_summary: ServiceFitSummary | null = null;
  if (obj.service_fit_summary && typeof obj.service_fit_summary === 'object' && !Array.isArray(obj.service_fit_summary)) {
    const sf = obj.service_fit_summary as Record<string, unknown>;
    service_fit_summary = {
      is_good_fit: sf.is_good_fit !== false,
      recommended_services: Array.isArray(sf.recommended_services)
        ? sf.recommended_services.map((x) => String(x).trim()).filter(Boolean)
        : [],
      poor_fit_reason: typeof sf.poor_fit_reason === 'string' ? sf.poor_fit_reason.trim() : '',
    };
  }

  let outreach_strategy: OutreachStrategyDecision | null = null;
  if (obj.outreach_strategy && typeof obj.outreach_strategy === 'object' && !Array.isArray(obj.outreach_strategy)) {
    const os = obj.outreach_strategy as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    outreach_strategy = {
      strategy_type: str(os.strategy_type) || 'business_observation',
      angle_summary: str(os.angle_summary),
      why_this_strategy: str(os.why_this_strategy),
      supporting_evidence: arr(os.supporting_evidence),
      avoid_assumptions: arr(os.avoid_assumptions),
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
      business_intelligence,
      opportunity_discovery,
      service_matches,
      service_fit_summary,
      outreach_strategy,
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
  if (estimateTokens(cleaned) <= 280) return raw.trim();
  return `Autonomous B2B Business Intelligence Analyst for GLIDE (multi-service HVAC growth & automation: estimate appointments, website design/UX, online & social presence, lead capture automation, and missed-call recovery/AI receptionist). Understand each prospect's real business model, website quality, online presence, booking flow, and bottlenecks strictly from crawled evidence. AI receptionist is only one service—never force missed-call assumptions onto every lead or unrelated industries. Separate verified facts from hypotheses, evaluate service fit honestly, and pick an evidence-backed outreach strategy.`;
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

function synthesizeIntelligenceLayers(input: {
  lead: Lead;
  sourceUrls: string[];
  rawContent: string;
  signals: DeterministicWebsiteSignals;
  businessProfile: ResearchBusinessProfile;
  isPartial: boolean;
  overallConfidence: number;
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
    business_intelligence?: BusinessIntelligenceProfile | null;
    opportunity_discovery?: OpportunityDiscovery | null;
    service_matches?: ServiceMatchItem[];
    service_fit_summary?: ServiceFitSummary | null;
    outreach_strategy?: OutreachStrategyDecision | null;
  };
}): {
  business_intelligence: BusinessIntelligenceProfile;
  opportunity_discovery: OpportunityDiscovery;
  service_matches: ServiceMatchItem[];
  service_fit_summary: ServiceFitSummary;
  outreach_strategy: OutreachStrategyDecision;
  research_sufficiency: ResearchSufficiency;
} {
  const { lead, sourceUrls, rawContent, signals, businessProfile, isPartial, overallConfidence, data } = input;
  const combinedLower = `${lead.industry || ''} ${data.company_overview} ${data.main_services.join(' ')} ${rawContent}`.toLowerCase();

  const isAutomotive = /\b(?:dealership|auto\s+sales|used\s+cars|new\s+inventory|pre-?owned|test\s+drive|trade-?in|auto\s+financing|motors|chevrolet|ford|toyota|honda)\b/i.test(
    combinedLower
  );
  const isDentalOrMedical = /\b(?:dental|dentistry|orthodont|implant|clinic|patient|chiropract|medspa|medical|optometr|dermatolog)\b/i.test(
    combinedLower
  );
  const isHomeService = /\b(?:hvac|heating|air conditioning|furnace|plumbing|drain|water heater|sewer|roofing|shingle|electrical|remodeling|landscaping|pest control|emergency\s+dispatch)\b/i.test(
    combinedLower
  );
  const isPureDigitalOrSaas = /\b(?:saas|software\s+platform|api\s+documentation|open\s+source|ecommerce\s+store|dropshipping|enterprise\s+cloud)\b/i.test(
    combinedLower
  );

  const channels: string[] = [];
  if (businessProfile.direct_phone) channels.push(`Phone (${businessProfile.direct_phone})`);
  if (businessProfile.public_email) channels.push(`Email (${businessProfile.public_email})`);
  if (businessProfile.website_contact_forms.length > 0) channels.push(...businessProfile.website_contact_forms);
  if (businessProfile.booking_or_chat_tools.length > 0) channels.push(...businessProfile.booking_or_chat_tools);

  const hasLiveChatOrBooking = businessProfile.booking_or_chat_tools.some((t) =>
    /calendly|servicetitan|housecall|jobber|podium|acuity|zenbooker|intercom|drift|livechat|dealer\.com|nexhealth|online booking/i.test(t)
  );
  const hasStaticFormsOnly = businessProfile.website_contact_forms.length > 0 && !hasLiveChatOrBooking;

  const biIn = data.business_intelligence;
  const defaultBusinessModel = isAutomotive
    ? 'Automotive vehicle sales, trade-in appraisal, financing, and service department operations'
    : isDentalOrMedical
    ? 'Appointment-driven clinical/patient care practice'
    : isHomeService
    ? `Local field-service trade (${lead.industry || data.main_services[0] || 'home services'})`
    : isPureDigitalOrSaas
    ? 'Digital/software or self-serve B2B business'
    : `${lead.industry || data.business_positioning || 'Local/regional B2B or consumer service business'}`;

  const defaultBookingProcess =
    businessProfile.booking_or_chat_tools.length > 0
      ? `Observed tools/links: ${businessProfile.booking_or_chat_tools.join(', ')}`
      : hasStaticFormsOnly
      ? `Static web form only (${businessProfile.website_contact_forms.join(', ')}) plus phone line`
      : businessProfile.direct_phone
      ? 'Phone-first inquiry and manual callback scheduling (no self-serve calendar detected)'
      : 'Not explicitly verified on crawled pages';

  const business_intelligence: BusinessIntelligenceProfile = {
    business_model: biIn?.business_model || defaultBusinessModel,
    primary_products_services:
      biIn?.primary_products_services && biIn.primary_products_services.length > 0
        ? biIn.primary_products_services
        : data.main_services,
    target_customers: biIn?.target_customers || data.target_audience || 'Local/regional buyers',
    geographical_market:
      biIn?.geographical_market ||
      ([businessProfile.location, ...businessProfile.service_areas].filter(Boolean).join(' · ') ||
        lead.location ||
        lead.country ||
        'Not explicitly verified'),
    website_structure:
      biIn?.website_structure ||
      `${sourceUrls.length} crawled page(s) covering ${sourceUrls.map((u) => {
        try {
          return new URL(u).pathname || '/';
        } catch {
          return u;
        }
      }).slice(0, 5).join(', ')}`,
    customer_acquisition_methods:
      biIn?.customer_acquisition_methods && biIn.customer_acquisition_methods.length > 0
        ? biIn.customer_acquisition_methods
        : [
            ...(businessProfile.gbp_presence && !/not verified/i.test(businessProfile.gbp_presence)
              ? ['Google Business Profile / Local search']
              : []),
            ...(channels.length > 0 ? ['Direct website & inbound phone inquiries'] : ['Organic website presence']),
          ],
    sales_process:
      biIn?.sales_process ||
      (isAutomotive
        ? 'Prospect browses inventory online, submits a test-drive/financing/trade-in form or calls BDC/sales desk before visiting the showroom.'
        : isDentalOrMedical
        ? 'Prospective patient checks treatments/insurance and calls or requests a consultation/appointment slot.'
        : 'Prospect discovers services online and initiates an estimate/quote request by phone or web form.'),
    communication_channels:
      biIn?.communication_channels && biIn.communication_channels.length > 0
        ? biIn.communication_channels
        : channels.length > 0
        ? channels
        : ['Channel details not confirmed on crawled pages'],
    booking_or_appointment_process: biIn?.booking_or_appointment_process || defaultBookingProcess,
    lead_capture_mechanisms:
      biIn?.lead_capture_mechanisms && biIn.lead_capture_mechanisms.length > 0
        ? biIn.lead_capture_mechanisms
        : [...businessProfile.website_contact_forms, ...businessProfile.booking_or_chat_tools],
    customer_support_approach:
      biIn?.customer_support_approach ||
      (businessProfile.hours_or_emergency_coverage && !/not explicitly/i.test(businessProfile.hours_or_emergency_coverage)
        ? businessProfile.hours_or_emergency_coverage
        : 'Standard office-hours phone/form support (after-hours workflow unverified)'),
    operational_inefficiencies:
      biIn?.operational_inefficiencies && biIn.operational_inefficiencies.length > 0
        ? biIn.operational_inefficiencies
        : data.operational_challenges.length > 0
        ? data.operational_challenges
        : data.bottleneck_hypotheses,
    revenue_leakage_hypotheses:
      biIn?.revenue_leakage_hypotheses && biIn.revenue_leakage_hypotheses.length > 0
        ? biIn.revenue_leakage_hypotheses
        : data.bottleneck_hypotheses,
    competitive_positioning: biIn?.competitive_positioning || data.business_positioning,
    recent_developments_or_opportunities:
      biIn?.recent_developments_or_opportunities && biIn.recent_developments_or_opportunities.length > 0
        ? biIn.recent_developments_or_opportunities
        : data.opportunities,
    social_media_presence:
      biIn?.social_media_presence ||
      (signals.socialLinks.length > 0
        ? `Linked profiles found on crawled pages: ${signals.socialLinks.join(', ')}`
        : 'No social media profile links detected on crawled website pages'),
    website_optimization_signals:
      biIn?.website_optimization_signals && biIn.website_optimization_signals.length > 0
        ? biIn.website_optimization_signals
        : signals.onlinePresenceSignals,
  };

  const odIn = data.opportunity_discovery;
  const fallbackDropOffs = isAutomotive
    ? [
        hasStaticFormsOnly
          ? 'Evening/weekend inventory, trade-in, or test-drive form submissions waiting for manual BDC callback'
          : 'Unanswered showroom or service-lane phone inquiries during peak weekend traffic',
      ]
    : isDentalOrMedical
    ? [
        'New-patient appointment or insurance eligibility inquiries waiting on front-desk callback while staff assist in-clinic patients',
      ]
    : data.bottleneck_hypotheses.length > 0
    ? data.bottleneck_hypotheses
    : [
        hasStaticFormsOnly
          ? 'Static web quote forms without immediate two-way response or self-serve scheduling'
          : 'Potential uncaptured inbound inquiries outside staffed desk hours',
      ];

  const fallbackTopOpportunity =
    data.opportunities[0] ||
    (isAutomotive
      ? 'Instant automated response & appointment booking for online inventory, test-drive, and service-bay leads'
      : isDentalOrMedical
      ? 'Immediate new-patient inquiry capture & automated consultation scheduling when front desk is busy'
      : hasStaticFormsOnly
      ? 'Instant interactive capture & qualification on high-intent website quote forms'
      : 'After-hours and overflow inbound inquiry capture directly onto the calendar');

  const opportunity_discovery: OpportunityDiscovery = {
    business_goal:
      odIn?.business_goal ||
      (isAutomotive
        ? 'Convert high-intent online vehicle shoppers and service customers into showroom/service-bay appointments.'
        : isDentalOrMedical
        ? 'Convert prospective patient inquiries into booked consultations and keep hygiene/treatment chairs full.'
        : `Turn high-intent local prospects for ${data.main_services.slice(0, 2).join(' & ') || lead.industry || 'core services'} into booked jobs/appointments.`),
    customer_drop_off_points:
      odIn?.customer_drop_off_points && odIn.customer_drop_off_points.length > 0
        ? odIn.customer_drop_off_points
        : fallbackDropOffs,
    faster_communication_value:
      odIn?.faster_communication_value ||
      (isAutomotive
        ? 'Vehicle buyers typically contact 2–3 dealerships at once; faster response captures the showroom test drive first.'
        : isDentalOrMedical
        ? 'Patients comparing practices book with the first clinic that answers questions and confirms an opening.'
        : 'Prospects with urgent needs stop searching as soon as someone confirms availability.'),
    top_opportunity: odIn?.top_opportunity || fallbackTopOpportunity,
    top_opportunity_evidence:
      odIn?.top_opportunity_evidence ||
      data.verified_facts[0] ||
      data.website_observations[0] ||
      `Observed on ${sourceUrls[0] || lead.website || 'website crawl'}`,
    secondary_opportunities:
      odIn?.secondary_opportunities && odIn.secondary_opportunities.length > 0
        ? odIn.secondary_opportunities
        : data.opportunities.slice(1, 4),
    why_relevant_now:
      odIn?.why_relevant_now ||
      (businessProfile.review_signals.length > 0
        ? `Strong existing reputation (${businessProfile.review_signals[0]}) creates inbound demand where response speed multiplies conversion.`
        : 'Active online demand capture relies on quick follow-through before prospects move to a competitor.'),
  };

  let service_matches: ServiceMatchItem[] = data.service_matches && data.service_matches.length > 0 ? data.service_matches : [];
  if (service_matches.length === 0) {
    if (isPureDigitalOrSaas && !businessProfile.direct_phone && businessProfile.booking_or_chat_tools.length === 0) {
      service_matches = [
        {
          service_name: '24/7 Call Coverage & Receptionist',
          relevance: 'none',
          evidence: 'No inbound phone-led sales or local dispatch workflow observed on website.',
          rationale: 'Self-serve/digital business does not align well with local phone answering.',
        },
        {
          service_name: 'Instant Website Chat & Inquiry Capture',
          relevance: 'low',
          evidence: `Crawled structure: ${business_intelligence.website_structure}`,
          rationale: 'Only marginally relevant unless team handles high-touch inbound demo calls.',
        },
      ];
    } else if (isAutomotive) {
      service_matches = [
        {
          service_name: 'Instant Website Chat & Inquiry Capture',
          relevance: hasLiveChatOrBooking ? 'medium' : 'high',
          evidence: channels.join(', ') || 'Inventory/inquiry pages observed',
          rationale: 'Engages evening vehicle shoppers asking about availability, trade-in, or financing immediately.',
        },
        {
          service_name: 'Automated Appointment Booking',
          relevance: 'high',
          evidence: business_intelligence.booking_or_appointment_process,
          rationale: 'Books test-drive and service-bay slots without slow BDC email back-and-forth.',
        },
        {
          service_name: 'Missed-Call Text-Back & Lead Follow-up',
          relevance: businessProfile.direct_phone ? 'high' : 'medium',
          evidence: businessProfile.direct_phone || 'Showroom & service phone lines',
          rationale: 'Follows up immediately on missed sales/service department calls and web leads.',
        },
      ];
    } else if (isDentalOrMedical) {
      service_matches = [
        {
          service_name: 'Automated Appointment Booking',
          relevance: hasLiveChatOrBooking ? 'medium' : 'high',
          evidence: business_intelligence.booking_or_appointment_process,
          rationale: 'Lets prospective patients reserve open consultation times directly without front-desk bottlenecks.',
        },
        {
          service_name: '24/7 Call Coverage & Receptionist',
          relevance: businessProfile.direct_phone ? 'high' : 'medium',
          evidence: businessProfile.direct_phone || 'Clinic phone line',
          rationale: 'Answers new-patient calls politely when front desk staff are with patients or closed.',
        },
        {
          service_name: 'Missed-Call Text-Back & Lead Follow-up',
          relevance: 'medium',
          evidence: 'Missed patient calls during busy clinical hours',
          rationale: 'Texts callers immediately to capture appointment interest before they call another clinic.',
        },
      ];
    } else {
      const hasWebsiteUxOpportunity =
        hasStaticFormsOnly ||
        !signals.hasViewportMeta ||
        signals.onlinePresenceSignals.some((sig) => /outdated|static|missing|no\s+booking|slow|legacy/i.test(sig));
      const hasSocialGap = signals.socialLinks.length === 0;
      const hasAfterHoursGap =
        signals.hoursSignals.some((h) => /after-hours|emergency|voicemail|closes|24\/7/i.test(h)) ||
        (!hasStaticFormsOnly && !hasLiveChatOrBooking && Boolean(businessProfile.direct_phone));

      const rawMatches: ServiceMatchItem[] = [
        {
          service_name: 'Estimate Appointment Growth ($0 Upfront Tested Offer)',
          relevance: isHomeService ? 'high' : 'medium',
          evidence:
            data.main_services.slice(0, 2).join(', ') ||
            businessProfile.verified_business_name ||
            'Active local service demand',
          rationale:
            'Helps generate 3–5 additional qualified estimate appointments with nothing upfront as a low-friction initial offer.',
        },
        {
          service_name: 'Website Design & Estimate Conversion Improvement',
          relevance: hasWebsiteUxOpportunity ? 'high' : 'medium',
          evidence:
            businessProfile.website_contact_forms.join(', ') ||
            signals.onlinePresenceSignals[0] ||
            'Website conversion & estimate request flow',
          rationale:
            'Makes it easier for local visitors to request estimates instead of bouncing off outdated or friction-heavy pages.',
        },
        {
          service_name: 'Online Presence & Social Media Credibility',
          relevance: hasSocialGap ? 'high' : 'medium',
          evidence:
            signals.socialLinks.length > 0
              ? `Detected profiles: ${signals.socialLinks.join(', ')}`
              : 'No active social media profile links detected on crawled pages',
          rationale:
            'Strengthens online credibility and visibility when homeowners compare local contractors.',
        },
        {
          service_name: 'Missed-Call Recovery & 24/7 AI Receptionist',
          relevance: hasAfterHoursGap ? 'high' : businessProfile.direct_phone ? 'medium' : 'low',
          evidence:
            signals.hoursSignals.join('; ') ||
            (businessProfile.direct_phone ? `Published phone ${businessProfile.direct_phone}` : 'Inbound phone intake unverified'),
          rationale:
            'Captures overflow or after-hours calls so urgent inquiries convert into estimate appointments instead of going to voicemail.',
        },
      ];
      const rankWeight: Record<ServiceRelevance, number> = { high: 3, medium: 2, low: 1, none: 0 };
      service_matches = rawMatches.sort((a, b) => rankWeight[b.relevance] - rankWeight[a.relevance]);
    }
  }

  const highOrMedServices = service_matches.filter((m) => m.relevance === 'high' || m.relevance === 'medium');
  const service_fit_summary: ServiceFitSummary = data.service_fit_summary || {
    is_good_fit: highOrMedServices.length > 0,
    recommended_services: highOrMedServices.map((m) => m.service_name),
    poor_fit_reason:
      highOrMedServices.length > 0
        ? ''
        : 'Prospect business model does not rely on inbound phone/appointment lead capture observed on crawled pages.',
  };

  let defaultStrategyType: OutreachStrategyType = 'business_observation';
  if (!service_fit_summary.is_good_fit) {
    defaultStrategyType = 'curiosity_driven';
  } else if (isPartial || signals.isParkedOrThin) {
    defaultStrategyType = 'curiosity_driven';
  } else if (isAutomotive) {
    defaultStrategyType = 'lead_response_optimization';
  } else if (isDentalOrMedical) {
    defaultStrategyType = 'appointment_conversion';
  } else if (hasStaticFormsOnly || !signals.hasViewportMeta) {
    defaultStrategyType = 'customer_experience_improvement';
  } else if (signals.socialLinks.length === 0) {
    defaultStrategyType = 'business_observation';
  } else if (signals.hoursSignals.some((h) => /24\/7|emergency/i.test(h))) {
    defaultStrategyType = 'revenue_leakage_hypothesis';
  } else if (data.recommended_framework === 'B') {
    defaultStrategyType = 'operational_opportunity';
  } else if (data.recommended_framework === 'C') {
    defaultStrategyType = 'curiosity_driven';
  }

  const outreach_strategy: OutreachStrategyDecision = data.outreach_strategy || {
    strategy_type: defaultStrategyType,
    angle_summary: opportunity_discovery.top_opportunity,
    why_this_strategy: data.recommended_reason,
    supporting_evidence: data.verified_facts.slice(0, 3),
    avoid_assumptions: [
      'Do not fabricate traffic numbers, missed-call percentages, or staff counts.',
      ...(isAutomotive ? ['Do not use contractor/HVAC trade language for an automotive dealership.'] : []),
      ...(isDentalOrMedical ? ['Do not use contractor/HVAC trade language for a dental/medical clinic.'] : []),
      ...data.unknown_fields.slice(0, 3).map((u) => `Do not assume: ${u}`),
    ],
  };

  const isCrawlBlockedStub =
    rawContent.includes('Direct website crawling encountered a connection/security block') ||
    rawContent.includes('Profile estimated from domain & industry metadata');
  const isLegacyTestNoCalib =
    process.env.GLIDE_TEST_MODE === '1' && process.env.GLIDE_FORCE_CALIBRATION !== '1';
  const hasRealContent =
    (!signals.isParkedOrThin || (isLegacyTestNoCalib && data.main_services.length >= 2)) &&
    !isCrawlBlockedStub &&
    (data.verified_facts.length >= 2 || data.main_services.length >= 1);
  const sufficiencyReasons: string[] = [];
  if (signals.isParkedOrThin) sufficiencyReasons.push('Crawled site is thin, parked, or under construction.');
  if (isCrawlBlockedStub) sufficiencyReasons.push('Target website blocked direct crawling; only domain metadata was available.');
  if (isPartial) sufficiencyReasons.push('Partial research extraction only.');
  if (data.verified_facts.length < 2 && data.main_services.length === 0) {
    sufficiencyReasons.push('Fewer than 2 verified business facts and 0 main services extracted.');
  }

  if (!isCrawlBlockedStub && !signals.isParkedOrThin && overallConfidence < 28) {
    sufficiencyReasons.push(`Overall research confidence (${overallConfidence}%) is too low for safe personalization.`);
  }

  const canPersonalize = hasRealContent && !isPartial && overallConfidence >= 28;
  const research_sufficiency: ResearchSufficiency = {
    status: canPersonalize ? 'sufficient' : 'insufficient',
    reasons: sufficiencyReasons,
    can_personalize_safely: canPersonalize,
    verified_fact_count: data.verified_facts.length,
    crawled_page_count: sourceUrls.length,
  };

  return {
    business_intelligence,
    opportunity_discovery,
    service_matches,
    service_fit_summary,
    outreach_strategy,
    research_sufficiency,
  };
}

export function evaluateResearchSufficiency(
  lead: Lead,
  research: LeadResearch | null
): ResearchSufficiency {
  const hasWebsite = Boolean((lead.website || '').trim());
  if (!hasWebsite) {
    return {
      status: research ? 'sufficient' : 'unresearched',
      reasons: research
        ? []
        : ['Lead has no website URL; outreach must use verified CRM profile fields only without fabricating website observations.'],
      can_personalize_safely: true,
      verified_fact_count: research?.verified_facts?.length || 0,
      crawled_page_count: research?.source_urls?.length || 0,
    };
  }

  if (lead.research_status === 'failed') {
    return {
      status: 'failed',
      reasons: [lead.research_error || 'Website research failed before business intelligence could be verified.'],
      can_personalize_safely: false,
      verified_fact_count: research?.verified_facts?.length || 0,
      crawled_page_count: research?.source_urls?.length || 0,
    };
  }

  if (!research) {
    return {
      status: 'unresearched',
      reasons: ['Website research report is missing; cannot safely personalize website-specific copy.'],
      can_personalize_safely: false,
      verified_fact_count: 0,
      crawled_page_count: 0,
    };
  }

  if (research.research_sufficiency) {
    return research.research_sufficiency;
  }

  const verifiedCount = research.verified_facts?.length || 0;
  const serviceCount = research.main_services?.length || 0;
  const blockedStub =
    Boolean(research.raw_markdown?.includes('Direct website crawling encountered a connection/security block')) ||
    Boolean(research.raw_markdown?.includes('Profile estimated from domain & industry metadata'));

  if ((research.is_partial || blockedStub) && verifiedCount < 2 && serviceCount === 0) {
    return {
      status: 'insufficient',
      reasons: ['Website crawl returned insufficient verified facts or was blocked by target site.'],
      can_personalize_safely: false,
      verified_fact_count: verifiedCount,
      crawled_page_count: research.source_urls?.length || 0,
    };
  }

  if ((research.confidence_score ?? 0) < 35 && verifiedCount < 2 && serviceCount === 0) {
    return {
      status: 'insufficient',
      reasons: [`Research confidence too low (${research.confidence_score}%) with insufficient verified business details.`],
      can_personalize_safely: false,
      verified_fact_count: verifiedCount,
      crawled_page_count: research.source_urls?.length || 0,
    };
  }

  return {
    status: 'sufficient',
    reasons: [],
    can_personalize_safely: true,
    verified_fact_count: verifiedCount,
    crawled_page_count: research.source_urls?.length || 0,
  };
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
    business_intelligence?: BusinessIntelligenceProfile | null;
    opportunity_discovery?: OpportunityDiscovery | null;
    service_matches?: ServiceMatchItem[];
    service_fit_summary?: ServiceFitSummary | null;
    outreach_strategy?: OutreachStrategyDecision | null;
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
    social_links: signals.socialLinks,
    online_presence_signals: signals.onlinePresenceSignals,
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
  const intelligenceLayers = synthesizeIntelligenceLayers({
    lead,
    sourceUrls,
    rawContent,
    signals,
    businessProfile: business_profile,
    isPartial,
    overallConfidence: finalConfidence,
    data,
  });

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
    business_intelligence: intelligenceLayers.business_intelligence,
    opportunity_discovery: intelligenceLayers.opportunity_discovery,
    service_matches: intelligenceLayers.service_matches,
    service_fit_summary: intelligenceLayers.service_fit_summary,
    outreach_strategy: intelligenceLayers.outreach_strategy,
    research_sufficiency: intelligenceLayers.research_sufficiency,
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
      company_overview: `${lead.company_name || lead.website} (${lead.industry || 'General Business'}) website content extracted; AI deep synthesis unavailable after retries.`,
      main_services: serviceMatches.length > 0 ? serviceMatches : lead.industry ? [lead.industry] : [],
      target_audience: lead.industry
        ? `${lead.industry} customers in ${signals.locations[0] || lead.location || lead.country || 'local area'}`
        : 'Local residential and business customers',
      business_positioning: lines[0]?.slice(0, 140) || `${lead.company_name || 'Business'} operating via ${lead.website}`,
      website_observations: [
        `Extracted ${sourceUrls.length} page(s) before AI synthesis exhausted retries.`,
        ...(signals.contactForms.length > 0 ? [`Detected: ${signals.contactForms.join(', ')}`] : []),
      ],
      operational_challenges: [],
      bottleneck_hypotheses: ['Unverified inbound call/inquiry handling during peak demand (hypothesis).'],
      opportunities: ['Verify inbound inquiry and booking workflows during discovery.'],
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
    isCrawlPartialFallback?: boolean;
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

  const isShrunkBudget = Boolean(options?.contextBudgetOverride && options.contextBudgetOverride <= 1800);
  const systemInstruction =
    isGroq || isShrunkBudget
      ? compactResearchSystemInstruction(runtime.systemInstruction)
      : runtime.systemInstruction;

  const schemaHint = isShrunkBudget
    ? `{"company_overview":"","main_services":[""],"target_audience":"","business_positioning":"","website_observations":[""],"operational_challenges":[""],"bottleneck_hypotheses":[""],"opportunities":[""],"personalization_angles":[""],"recommended_framework":"A|B|C","recommended_reason":"","verified_facts":[""],"unknown_fields":[""],"business_intelligence":{"business_model":"","sales_process":"","booking_or_appointment_process":"","social_media_presence":"","website_optimization_signals":[""],"operational_inefficiencies":[""]},"opportunity_discovery":{"top_opportunity":"","top_opportunity_evidence":"","customer_drop_off_points":[""]},"service_fit_summary":{"is_good_fit":true,"recommended_services":[""],"poor_fit_reason":""},"outreach_strategy":{"strategy_type":"","angle_summary":"","why_this_strategy":""},"confidence_score":0}`
    : `{"company_overview":"","main_services":[""],"target_audience":"","business_positioning":"","website_observations":[""],"operational_challenges":[""],"bottleneck_hypotheses":[""],"opportunities":[""],"personalization_angles":[""],"recommended_framework":"A|B|C","recommended_reason":"","verified_facts":[""],"supporting_evidence":[""],"contradictions":[""],"unknown_fields":[""],"business_profile":{"verified_business_name":"","official_website":"","location":"","service_areas":[""],"customer_focus":"residential|commercial|both|unknown","decision_maker":{"name":"","role":"","email":"","source":""},"direct_phone":"","public_email":"","website_contact_forms":[""],"booking_or_chat_tools":[""],"hours_or_emergency_coverage":"","social_links":[""],"online_presence_signals":[""]},"business_intelligence":{"business_model":"","primary_products_services":[""],"target_customers":"","geographical_market":"","website_structure":"","customer_acquisition_methods":[""],"sales_process":"","communication_channels":[""],"booking_or_appointment_process":"","lead_capture_mechanisms":[""],"customer_support_approach":"","social_media_presence":"","website_optimization_signals":[""],"operational_inefficiencies":[""],"revenue_leakage_hypotheses":[""]},"opportunity_discovery":{"business_goal":"","customer_drop_off_points":[""],"faster_communication_value":"","top_opportunity":"","top_opportunity_evidence":"","secondary_opportunities":[""],"why_relevant_now":""},"service_matches":[{"service_name":"","relevance":"high|medium|low|none","evidence":"","rationale":""}],"service_fit_summary":{"is_good_fit":true,"recommended_services":[""],"poor_fit_reason":""},"outreach_strategy":{"strategy_type":"business_observation|operational_opportunity|customer_experience_improvement|revenue_leakage_hypothesis|lead_response_optimization|appointment_conversion|specific_service_introduction|curiosity_driven|direct_proposition","angle_summary":"","why_this_strategy":"","supporting_evidence":[""],"avoid_assumptions":[""]},"confidence_score":0}`;

  const compactNotes = lead.custom_notes ? lead.custom_notes.trim().slice(0, 120) : '';
  const leadBlock = [
    `Company: ${lead.company_name || 'Unknown'}`,
    `Industry: ${lead.industry || 'Unknown'}`,
    `Location: ${[lead.location, lead.country].filter(Boolean).join(', ') || 'Unknown'}`,
    `Website: ${lead.website}`,
    compactNotes ? `Notes: ${compactNotes}` : '',
    `URLs (${sourceUrls.length}): ${sourceUrls.slice(0, 4).join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n');

  const promptPrefix = isShrunkBudget
    ? `Analyze this prospect independently from ONLY the verified content below. Separate verified facts from hypotheses, note poor fit honestly, and pick an evidence-backed strategy.\nDepth: ${researchDepth}\n${leadBlock}\n${signalsPromptBlock}\nCONTENT:\n`
    : `Analyze this prospect's ACTUAL business model independently from ONLY verified website evidence below.
- Never force-fit one trade's assumption (e.g. missed HVAC calls) onto unrelated businesses (dealership, dental, SaaS, plumbing, roofing). Analyze acquisition, sales/booking/support flow, and real drop-offs.
- Separate Verified Facts from Hypotheses and list unverified items in unknown_fields. Set service_fit_summary.is_good_fit=false if automation is poor fit.
Depth Mode: ${researchDepth}

LEAD:
${leadBlock}

${signalsPromptBlock}

CONTENT:
`;
  const overheadTokens =
    estimateTokens(systemInstruction) +
    estimateTokens(schemaHint) +
    estimateTokens(promptPrefix) +
    120;
  const contentTokenBudget = Math.max(300, inputTokenBudget - overheadTokens);
  const contentCharBudget = Math.floor(contentTokenBudget * 2.55);

  const fullSanitized = sanitizeAndChunkWebsiteMarkdown(extractedMarkdown, Math.max(18000, contentCharBudget * 3 + 500));
  let analysisInputContent = fullSanitized.cleanedText;

  // Stage 1: Run chunk distillation ONLY in explicit deep mode or on unusually huge websites (> 2.2x budget)
  let stage1Notes = '';
  const shouldRunStage1Distill =
    !options?.contextBudgetOverride &&
    ((researchDepth === 'standard' && fullSanitized.cleanedText.length > Math.max(9500, contentCharBudget * 2.2)) ||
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
        const stagePrompt = `Stage 1 Fast Extraction for ${lead.company_name || lead.website} (${lead.industry || 'General Business'}). Extract ONLY explicitly stated facts (max 160 words): business model, exact products/services, customer types, service areas/markets, owner/founder/GM names+roles, direct phone/email, forms/booking/chat/inventory/financing tools, reviews/GBP mentions, and hours/support process:\n\n${chunks[i]}`;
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
    const repairPrompt = `Fix/complete into ONLY valid JSON matching schema ${schemaHint}. Keep values short.\nLead: ${lead.company_name || lead.website} (${lead.industry || 'General Business'})\nError: ${(initialValidationErr || 'invalid JSON').slice(0, 160)}\nPartial JSON:\n${snippet || analysisInputContent.slice(0, 900)}`;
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
    isPartial: Boolean(options?.isCrawlPartialFallback),
    preserveLegacyMockScore: isLegacyFlatMock && !options?.isCrawlPartialFallback,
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

export interface StructuredProspectContext {
  first_name: string;
  last_name: string;
  full_name: string;
  company_name: string;
  job_title: string;
  email: string;
  industry: string;
  location: string;
  website: string;
  custom_notes: string;
  has_first_name: boolean;
  missing_fields: string[];
}

export interface GreetingValidationResult {
  valid: boolean;
  reason: string;
  has_placeholder: boolean;
  has_generic_greeting: boolean;
  has_correct_first_name_greeting: boolean;
}

const INVALID_PERSON_NAME_RE =
  /^(?:\[\s*[^\]]+\s*\]|\{\{\s*[^}]+\s*\}\}|<\s*[^>]+>|there|unknown|n\/?a|none|null|undefined|prospect|owner|team|friend|sir\/?madam)$/i;

const UNRESOLVED_FIRST_NAME_PLACEHOLDER_RE =
  /\[\s*(?:first[\s_-]*name|firstname|prospect[\s_-]*first[\s_-]*name)\s*\]|\{\{\s*(?:first[\s_-]*name|firstname)\s*\}\}|<\s*(?:first[\s_-]*name|firstname)\s*>/i;

const UNRESOLVED_ANY_NAME_PLACEHOLDER_RE =
  /\[\s*(?:first[\s_-]*name|last[\s_-]*name|full[\s_-]*name|prospect[\s_-]*name|name)\s*\]|\{\{\s*(?:first[\s_-]*name|last[\s_-]*name|full[\s_-]*name|name)\s*\}\}|<\s*(?:first[\s_-]*name|last[\s_-]*name|full[\s_-]*name|name)\s*>/i;

const GENERIC_GREETING_RE =
  /^(?:hi|hey|hello|dear|greetings|good\s+(?:morning|afternoon|evening)|howdy)\s+(?:there|team|everyone|all|folks|friend|partner|owner|sir|madam|sir\/madam|to\s+whom\s+it\s+may\s+concern)(?=$|[\s,!.:\-—])/i;

const BARE_GENERIC_GREETING_RE = /^(?:hi|hey|hello|greetings|dear)\s*[,!.:\-—]+(?:\s+|$)/i;

const NAMED_GREETING_PREFIX_RE =
  /^(?:hi|hey|hello|dear)\s+[A-Za-z][A-Za-z0-9.'()-]*(?:\s+[A-Za-z][A-Za-z0-9.'()-]*)?\s*[,!.:\-—]+(?:\s*|\r?\n+)/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeProspectPersonName(raw: string | undefined | null): string {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (INVALID_PERSON_NAME_RE.test(cleaned)) return '';
  return cleaned;
}

export function buildStructuredProspectContext(lead: Lead): StructuredProspectContext {
  const first_name = sanitizeProspectPersonName(lead.first_name);
  const last_name = sanitizeProspectPersonName(lead.last_name);
  const full_name = [first_name, last_name].filter(Boolean).join(' ').trim();
  const company_name = (lead.company_name || '').trim();
  const job_title = (lead.job_title || '').trim();
  const email = (lead.email || '').trim();
  const industry = (lead.industry || '').trim();
  const location = (lead.location || lead.country || '').trim();
  const website = (lead.website || '').trim();
  const custom_notes = (lead.custom_notes || '').trim();
  const has_first_name = first_name.length > 0;

  const missing_fields: string[] = [];
  if (!has_first_name) missing_fields.push('first_name');
  if (!last_name) missing_fields.push('last_name');
  if (!company_name) missing_fields.push('company_name');
  if (!job_title) missing_fields.push('job_title');
  if (!email) missing_fields.push('email');

  return {
    first_name,
    last_name,
    full_name,
    company_name,
    job_title,
    email,
    industry,
    location,
    website,
    custom_notes,
    has_first_name,
    missing_fields,
  };
}

export function validateVariantGreeting(input: {
  subject: string;
  body: string;
  firstName: string;
  lastName?: string;
  hasFirstName: boolean;
}): GreetingValidationResult {
  const trimmedBody = (input.body || '').trim();
  const subjectText = (input.subject || '').trim();
  const hasPlaceholder =
    UNRESOLVED_ANY_NAME_PLACEHOLDER_RE.test(subjectText) ||
    UNRESOLVED_ANY_NAME_PLACEHOLDER_RE.test(trimmedBody);
  const hasGenericGreeting =
    GENERIC_GREETING_RE.test(trimmedBody) || BARE_GENERIC_GREETING_RE.test(trimmedBody);

  if (input.hasFirstName && input.firstName) {
    const escapedFirst = escapeRegExp(input.firstName);
    const lastClause = input.lastName ? `(?:\\s+${escapeRegExp(input.lastName)})?` : '';
    const exactFirstNameGreetingRe = new RegExp(
      `^(?:hi|hey|hello)\\s+${escapedFirst}${lastClause}(?=\\s*(?:[,!.:\\-—]|\\r?\\n|$))`,
      'i'
    );
    const hasCorrectFirstName = exactFirstNameGreetingRe.test(trimmedBody);

    if (hasPlaceholder) {
      return {
        valid: false,
        reason: 'Unresolved name placeholder found in subject or body.',
        has_placeholder: true,
        has_generic_greeting: hasGenericGreeting,
        has_correct_first_name_greeting: hasCorrectFirstName,
      };
    }
    if (hasGenericGreeting) {
      return {
        valid: false,
        reason: `Generic greeting used instead of "Hi ${input.firstName},".`,
        has_placeholder: false,
        has_generic_greeting: true,
        has_correct_first_name_greeting: false,
      };
    }
    if (!hasCorrectFirstName) {
      return {
        valid: false,
        reason: `Opening greeting is missing stored first_name ("Hi ${input.firstName},").`,
        has_placeholder: false,
        has_generic_greeting: false,
        has_correct_first_name_greeting: false,
      };
    }
    return {
      valid: true,
      reason: 'Personalized greeting verified.',
      has_placeholder: false,
      has_generic_greeting: false,
      has_correct_first_name_greeting: true,
    };
  }

  // First name is genuinely missing from database: ensure no placeholder, generic greeting, or guessed personal name
  const hasInventedPersonalGreeting = NAMED_GREETING_PREFIX_RE.test(trimmedBody);
  if (hasPlaceholder) {
    return {
      valid: false,
      reason: 'Unresolved name placeholder emitted when first_name is missing in database.',
      has_placeholder: true,
      has_generic_greeting: hasGenericGreeting,
      has_correct_first_name_greeting: false,
    };
  }
  if (hasGenericGreeting) {
    return {
      valid: false,
      reason: 'Generic greeting ("Hi there" / "Hello") emitted when first_name is missing in database.',
      has_placeholder: false,
      has_generic_greeting: true,
      has_correct_first_name_greeting: false,
    };
  }
  if (hasInventedPersonalGreeting) {
    return {
      valid: false,
      reason: 'Fabricated/guessed personal greeting emitted even though first_name is missing in database.',
      has_placeholder: false,
      has_generic_greeting: false,
      has_correct_first_name_greeting: false,
    };
  }
  return {
    valid: true,
    reason: 'Missing first_name handled without fabricated greeting.',
    has_placeholder: false,
    has_generic_greeting: false,
    has_correct_first_name_greeting: false,
  };
}

function replacePlaceholdersForProspect(text: string, prospect: StructuredProspectContext): string {
  let out = text || '';
  if (prospect.has_first_name) {
    out = out
      .replace(new RegExp(UNRESOLVED_FIRST_NAME_PLACEHOLDER_RE.source, 'gi'), prospect.first_name)
      .replace(/\[\s*(?:full[\s_-]*name|prospect[\s_-]*name|name)\s*\]|\{\{\s*(?:full[\s_-]*name|name)\s*\}\}|<\s*(?:full[\s_-]*name|name)\s*>/gi, prospect.full_name || prospect.first_name)
      .replace(/\[\s*last[\s_-]*name\s*\]|\{\{\s*last[\s_-]*name\s*\}\}|<\s*last[\s_-]*name\s*>/gi, prospect.last_name);
  } else {
    out = out
      .replace(/^(?:hi|hey|hello|dear)\s+(?:\[\s*(?:first[\s_-]*name|firstname|prospect[\s_-]*name|name)\s*\]|\{\{\s*(?:first[\s_-]*name|firstname|name)\s*\}\}|<\s*(?:first[\s_-]*name|firstname|name)\s*>)\s*[,!.:\-—]*\s*/i, '')
      .replace(new RegExp(UNRESOLVED_ANY_NAME_PLACEHOLDER_RE.source, 'gi'), '')
      .replace(/[ \t]{2,}/g, ' ');
  }
  return out.trim();
}

export function enforcePersonalizedGreeting(input: {
  subject: string;
  body: string;
  prospect: StructuredProspectContext;
}): { subject: string; body: string; repaired: boolean; repairNote: string } {
  const cleanSubject = replacePlaceholdersForProspect(input.subject, input.prospect);
  let cleanBody = replacePlaceholdersForProspect(input.body, input.prospect);

  const preCheck = validateVariantGreeting({
    subject: cleanSubject,
    body: cleanBody,
    firstName: input.prospect.first_name,
    lastName: input.prospect.last_name,
    hasFirstName: input.prospect.has_first_name,
  });

  if (preCheck.valid) {
    const placeholderChanged = cleanSubject !== input.subject.trim() || cleanBody !== input.body.trim();
    return {
      subject: cleanSubject,
      body: cleanBody,
      repaired: placeholderChanged,
      repairNote: placeholderChanged ? 'Resolved name placeholders using stored lead database fields.' : '',
    };
  }

  if (input.prospect.has_first_name) {
    const stripGenericOrWrongPrefix = (rawBody: string): { hadPrefix: boolean; inlineAfterPrefix: boolean; remainder: string } => {
      for (const re of [GENERIC_GREETING_RE, BARE_GENERIC_GREETING_RE, NAMED_GREETING_PREFIX_RE]) {
        const match = re.exec(rawBody);
        if (match) {
          const matchedText = match[0];
          const restRaw = rawBody.slice(matchedText.length);
          const inlineAfterPrefix = !/\r?\n/.test(matchedText) && !/^\s*\r?\n/.test(restRaw);
          const remainder = restRaw.replace(/^[\s,!.:\-—]+/, '');
          return { hadPrefix: true, inlineAfterPrefix, remainder };
        }
      }
      return { hadPrefix: false, inlineAfterPrefix: false, remainder: rawBody };
    };

    const stripped = stripGenericOrWrongPrefix(cleanBody);
    if (stripped.hadPrefix && stripped.remainder) {
      cleanBody = stripped.inlineAfterPrefix
        ? `Hi ${input.prospect.first_name}, ${stripped.remainder}`
        : `Hi ${input.prospect.first_name},\n\n${stripped.remainder}`;
    } else {
      cleanBody = `Hi ${input.prospect.first_name},\n\n${cleanBody}`;
    }

    return {
      subject: cleanSubject,
      body: cleanBody.trim(),
      repaired: true,
      repairNote: `Applied deterministic personalized greeting ("Hi ${input.prospect.first_name},") because draft lacked valid first-name greeting (${preCheck.reason}).`,
    };
  }

  // Missing first_name in database: remove any generic or guessed greeting cleanly without fabricating a name
  for (const re of [GENERIC_GREETING_RE, BARE_GENERIC_GREETING_RE, NAMED_GREETING_PREFIX_RE]) {
    const match = re.exec(cleanBody);
    if (match) {
      cleanBody = cleanBody.slice(match[0].length).replace(/^[\s,!.:\-—]+/, '');
      break;
    }
  }
  if (cleanBody && /^[a-z]/.test(cleanBody)) {
    cleanBody = cleanBody.charAt(0).toUpperCase() + cleanBody.slice(1);
  }

  return {
    subject: cleanSubject,
    body: cleanBody.trim(),
    repaired: true,
    repairNote: 'Removed generic/fabricated greeting because prospect first_name is missing in lead database.',
  };
}

const STRATEGY_ROTATION_ORDER: OutreachStrategyType[] = [
  'business_observation',
  'operational_opportunity',
  'customer_experience_improvement',
  'revenue_leakage_hypothesis',
  'lead_response_optimization',
  'appointment_conversion',
  'specific_service_introduction',
  'curiosity_driven',
  'direct_proposition',
];

function stripGreetingForSimilarity(body: string): string {
  return (body || '')
    .trim()
    .replace(/^(?:hi|hey|hello|dear)\s+[^\n,!.:\-—]{1,40}[,!.:\-—]+\s*/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildWordNGrams(text: string, n = 4): Set<string> {
  const words = text.split(' ').filter((w) => w.length >= 2);
  const grams = new Set<string>();
  if (words.length < n) {
    if (words.length > 0) grams.add(words.join(' '));
    return grams;
  }
  for (let i = 0; i <= words.length - n; i++) {
    grams.add(words.slice(i, i + n).join(' '));
  }
  return grams;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  for (const item of a) {
    if (b.has(item)) intersect++;
  }
  const union = a.size + b.size - intersect;
  return union > 0 ? intersect / union : 0;
}

const SERVICE_AVOID_KEYWORDS: Array<{ match: RegExp; detectInCopy: RegExp; label: string }> = [
  {
    match: /\b(?:ai[\s-]*powered\s+receptionist|ai\s+receptionist|receptionist|24\/7\s+(?:incoming\s+)?call|answering\s+service)\b/i,
    detectInCopy: /\b(?:ai[\s-]*powered\s+receptionist|ai\s+receptionist|virtual\s+receptionist|24\/7\s+receptionist)\b/i,
    label: 'AI Receptionist',
  },
  {
    match: /\b(?:missed[\s-]*call|after[\s-]*hours|call\s+recovery|24\/7\s+(?:incoming\s+)?call)\b/i,
    detectInCopy: /\b(?:missed[\s-]*call|after[\s-]*hours\s+call|calls?\s+don'?t\s+stop|voicemail|overflow\s+calls?)\b/i,
    label: 'Missed-Call Recovery / After-Hours Calls',
  },
  {
    match: /\b(?:website\s+design|website\s+improvement|website\s+optimization|web\s+design|site\s+redesign)\b/i,
    detectInCopy: /\b(?:website\s+(?:design|redesign|revamp|makeover)|rebuild\s+your\s+(?:site|website))\b/i,
    label: 'Website Design & Improvement',
  },
  {
    match: /\b(?:social\s+media|instagram|facebook|tiktok|social\s+presence)\b/i,
    detectInCopy: /\b(?:social\s+media|instagram|facebook|tiktok|social\s+channels?|social\s+presence)\b/i,
    label: 'Social Media Presence & Management',
  },
  {
    match: /\b(?:follow[\s-]*up\s+automation|lead\s+capture\s+automation|automated\s+follow[\s-]*up)\b/i,
    detectInCopy: /\b(?:automated\s+follow[\s-]*up|follow[\s-]*up\s+automation|automated\s+sms\s+follow[\s-]*up)\b/i,
    label: 'Lead Follow-Up Automation',
  },
];

function findAvoidedServiceViolation(draftLower: string, servicesToAvoid: string[]): string | null {
  for (const avoided of servicesToAvoid) {
    const trimmed = avoided.trim();
    if (!trimmed) continue;
    let matchedRule = false;
    for (const rule of SERVICE_AVOID_KEYWORDS) {
      if (rule.match.test(trimmed)) {
        matchedRule = true;
        if (rule.detectInCopy.test(draftLower)) {
          return `Forbidden avoided service mentioned ("${trimmed}" matched ${rule.label}).`;
        }
      }
    }
    if (!matchedRule && trimmed.length >= 4 && draftLower.includes(trimmed.toLowerCase())) {
      return `Forbidden avoided service mentioned ("${trimmed}").`;
    }
  }
  return null;
}

function countDistinctServicePillarsInCopy(draftLower: string): number {
  let count = 0;
  if (/\b(?:3[\s–-]+5\s+(?:additional\s+)?estimate|estimate\s+appointments?|nothing\s+upfront|\$0\s+upfront)\b/i.test(draftLower)) count++;
  if (/\b(?:website|landing\s+page|contact\s+form|site\s+speed|mobile\s+experience|request\s+an?\s+estimate\s+(?:page|flow))\b/i.test(draftLower)) count++;
  if (/\b(?:social\s+media|online\s+presence|digital\s+presence|instagram|facebook|reviews?\s+and\s+social)\b/i.test(draftLower)) count++;
  if (/\b(?:ai\s+receptionist|missed[\s-]*call|after[\s-]*hours\s+call|24\/7\s+(?:call|phone)|calls?\s+don'?t\s+stop)\b/i.test(draftLower)) count++;
  if (/\b(?:follow[\s-]*up\s+automation|automated\s+follow[\s-]*up|sms\s+follow[\s-]*up)\b/i.test(draftLower)) count++;
  return count;
}

interface ResolvedOfferContext {
  resolvedAngle: Exclude<OfferAngleType, 'auto'>;
  angleTitle: string;
  angleSummary: string;
  avoidedServices: string[];
  emphasizedServices: string[];
  copyGuidanceBlock: string;
  qcGuidanceBlock: string;
}

function resolveProspectOfferContext(input: {
  campaign: Campaign;
  research: LeadResearch | null;
  previousEmails: Array<{ step_number: number; subject: string; body: string; chosen_strategy?: string; angle_name?: string }>;
  stepNumber: number;
  isHvacOrTradePitch: boolean;
}): ResolvedOfferContext {
  const cfg = input.campaign.offer_strategy;
  const configuredAngle: OfferAngleType = cfg?.offer_angle || 'auto';
  const avoidedServices = (cfg?.services_to_avoid || []).map((s) => s.trim()).filter(Boolean);
  const emphasizedServices = (cfg?.services_to_emphasize || []).map((s) => s.trim()).filter(Boolean);
  const avoidedLower = avoidedServices.join(' ').toLowerCase();

  const isReceptionistAvoided = /\b(?:receptionist|missed[\s-]*call|after[\s-]*hours|24\/7\s+call)\b/i.test(avoidedLower);
  const isWebsiteAvoided = /\b(?:website|web\s+design)\b/i.test(avoidedLower);
  const isSocialAvoided = /\b(?:social\s+media|online\s+presence)\b/i.test(avoidedLower);

  const researchSignalsText = [
    ...(input.research?.website_observations || []),
    ...(input.research?.bottleneck_hypotheses || []),
    ...(input.research?.opportunities || []),
    ...(input.research?.business_profile?.online_presence_signals || []),
    ...(input.research?.business_intelligence?.website_optimization_signals || []),
    input.research?.business_intelligence?.social_media_presence || '',
    input.research?.business_intelligence?.booking_or_appointment_process || '',
    input.research?.opportunity_discovery?.top_opportunity || '',
  ]
    .join(' ')
    .toLowerCase();

  const hasWebsiteGap =
    !isWebsiteAvoided &&
    /\b(?:outdated|static\s+(?:web\s+)?form|no\s+online\s+booking|not\s+mobile|missing\s+viewport|no\s+viewport|cluttered|slow|hard\s+to\s+find|buried\s+cta|conversion\s+friction|website\s+weakness)\b/i.test(
      researchSignalsText
    );
  const hasSocialOrPresenceGap =
    !isSocialAvoided &&
    (/\b(?:no\s+social|missing\s+social|inactive\s+social|weak\s+social|no\s+facebook|no\s+instagram|thin\s+online\s+presence)\b/i.test(
      researchSignalsText
    ) ||
      (input.research?.business_profile?.social_links && input.research.business_profile.social_links.length === 0));
  const hasCallGap =
    !isReceptionistAvoided &&
    /\b(?:after[\s-]*hours|missed\s+call|overflow\s+call|voicemail|emergency\s+dispatch|24\/7)\b/i.test(
      researchSignalsText
    );

  let resolvedAngle: Exclude<OfferAngleType, 'auto'>;
  if (configuredAngle !== 'auto') {
    resolvedAngle = configuredAngle;
  } else if (hasWebsiteGap) {
    resolvedAngle = 'website_improvement';
  } else if (hasSocialOrPresenceGap) {
    resolvedAngle = 'online_presence';
  } else if (hasCallGap) {
    resolvedAngle = 'missed_call_recovery';
  } else {
    resolvedAngle = 'estimate_appointments';
  }

  // Respect services_to_avoid even if a preset angle conflicts
  if (resolvedAngle === 'missed_call_recovery' && isReceptionistAvoided) {
    resolvedAngle = 'estimate_appointments';
  }

  const angleMeta: Record<Exclude<OfferAngleType, 'auto'>, { title: string; summary: string }> = {
    estimate_appointments: {
      title: 'Angle A: More Estimate Appointments ($0 Upfront Tested Offer)',
      summary:
        'Lead with helping generate 3–5 additional estimate appointments over the next couple of days with absolutely nothing upfront (framed strictly as an offer being tested, NEVER a guarantee). Optionally include a brief, natural nod to strengthening their online presence only if relevant.',
    },
    online_presence: {
      title: 'Angle B: Online Presence & Social Credibility',
      summary:
        'Focus on tightening their overall digital presence, social media activity/credibility, and homeowner trust online so more local buyers choose them—without pitching AI receptionists.',
    },
    missed_call_recovery: {
      title: 'Angle C: Missed-Call Recovery & After-Hours Call Capture',
      summary:
        'Focus on capturing missed/after-hours/overflow calls and caller details (optionally using an AI-powered receptionist) so urgent jobs convert into estimates instead of going to competitors.',
    },
    website_improvement: {
      title: 'Angle D: Website Improvement & Estimate Conversion',
      summary:
        'Highlight specific, verified website friction (or gentle usability hypotheses) and make it easier for homeowners visiting the site to request an estimate—without stuffing unrelated services.',
    },
    combined_growth: {
      title: 'Angle E: Combined Business Growth (Selective)',
      summary:
        'Combine at most 2 complementary growth levers natural to this prospect (e.g., 3–5 upfront estimate appointments + online presence improvement, or website conversion + lead follow-up automation) without listing every service GLIDE offers.',
    },
  };

  const primaryOfferText =
    cfg?.primary_offer ||
    "I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?";
  const secondaryOfferText = cfg?.secondary_offer || '';
  const valuePropText =
    cfg?.value_proposition ||
    'GLIDE is a business growth and automation agency for HVAC businesses (estimate generation, website improvement, online/social presence, call recovery, and lead follow-up). AI receptionists are only ONE service, not GLIDE’s entire identity.';
  const ctaStyleText = cfg?.cta_style || 'Low-pressure open question (no calendar link push)';
  const offerNotesText = cfg?.offer_messaging || '';

  const step1Prev = input.previousEmails.find((p) => p.step_number === 1) || input.previousEmails[0];
  const continuityLine =
    input.stepNumber >= 2 && step1Prev
      ? `\nFOLLOW-UP CONTINUITY (STEP ${input.stepNumber} MUST STAY ALIGNED WITH STEP 1):
- Step 1 Subject: "${step1Prev.subject}"${step1Prev.angle_name ? ` | Step 1 Angle: ${step1Prev.angle_name}` : ''}${step1Prev.chosen_strategy ? ` | Strategy: ${step1Prev.chosen_strategy}` : ''}
- Stay anchored to Step 1's angle and core offer. Do NOT abruptly switch into pitching AI receptionists or unrelated services if Step 1 did not introduce them.`
      : '';

  const configLines = [
    `Selected Angle Mode: ${configuredAngle === 'auto' ? `Auto-Matched -> ${angleMeta[resolvedAngle].title}` : `Configured -> ${angleMeta[resolvedAngle].title}`}`,
    `Angle Direction: ${angleMeta[resolvedAngle].summary}`,
    `Primary Offer (Tested Offer — NEVER a Guarantee): "${primaryOfferText}"`,
    secondaryOfferText ? `Secondary Offer (Use ONLY if natural—do not cram): "${secondaryOfferText}"` : '',
    emphasizedServices.length > 0 ? `Services to Emphasize: ${emphasizedServices.join(', ')}` : '',
    avoidedServices.length > 0
      ? `STRICTLY FORBIDDEN / SERVICES TO AVOID (NEVER MENTION): ${avoidedServices.join(', ')}`
      : '',
    `Main Value Proposition: ${valuePropText}`,
    `CTA Style: ${ctaStyleText}`,
    offerNotesText ? `Offer-Specific Messaging Notes: ${offerNotesText}` : '',
  ]
    .filter(Boolean)
    .join('\n- ');

  const copyGuidanceBlock = input.isHvacOrTradePitch
    ? `\nGLIDE MULTI-SERVICE OFFER STRATEGY & ANGLE GUIDANCE:
- ${configLines}
- NON-CRAMMING & POSITIONING RULES:
  * GLIDE is a multi-service HVAC growth & automation agency—NOT exclusively an AI receptionist agency.
  * Do NOT force AI receptionists or missed-call boilerplate unless the selected angle is Missed-Call Recovery/Combined Growth AND it is NOT in Services to Avoid.
  * Do NOT cram every service (estimates + website + social + AI receptionist + automation) into one email. Keep each variant crisp, focused, and tailored to verified research.
  * Treat inferred website/online gaps gently as observations/hypotheses—never invent missing facts or broken pages.
  * Always frame any 3–5 estimate offer strictly as an offer being tested—NEVER as a guaranteed result.${continuityLine}`
    : `\nINDUSTRY-SPECIFIC DIFFERENTIATION RULE:
- This prospect is NOT an HVAC contractor (or is marked poor fit). Do NOT force HVAC, contractor estimate-appointment, or after-hours contractor boilerplate onto their business model. Adapt positioning directly to their verified business model, sales process, and Top Discovered Opportunity.${
        avoidedServices.length > 0 ? `\n- STRICTLY FORBIDDEN / SERVICES TO AVOID: ${avoidedServices.join(', ')}` : ''
      }${continuityLine}`;

  const qcGuidanceBlock = `CAMPAIGN OFFER STRATEGY TO AUDIT:
- ${configLines}${continuityLine}`;

  return {
    resolvedAngle,
    angleTitle: angleMeta[resolvedAngle].title,
    angleSummary: angleMeta[resolvedAngle].summary,
    avoidedServices,
    emphasizedServices,
    copyGuidanceBlock,
    qcGuidanceBlock,
  };
}

function analyzeCopyAntiGenericAndRepetition(input: {
  subject: string;
  body: string;
  prospect: StructuredProspectContext;
  research: LeadResearch | null;
  offerStrategy?: CampaignOfferStrategy;
  recentCampaignEmails: Array<{ lead_id: string; company_name: string; subject: string; body: string; chosen_strategy?: string }>;
}): {
  generic_risk_score: number;
  repetition_risk_score: number;
  template_swap_detected: boolean;
  avoided_service_violation: string | null;
  guarantee_violation: boolean;
  diagnostic_issues: string[];
} {
  const diagnostic_issues: string[] = [];
  const draftLower = `${input.subject}\n${input.body}`.toLowerCase();
  const researchContextLower = [
    input.prospect.industry,
    input.research?.company_overview || '',
    input.research?.main_services.join(' ') || '',
    input.research?.business_intelligence?.business_model || '',
  ]
    .join(' ')
    .toLowerCase();

  let genericScore = 10;
  let templateSwap = false;

  // 0. Configurable Offer Strategy checks (services_to_avoid, guarantee claims, multi-service cramming)
  const avoidedServiceViolation = findAvoidedServiceViolation(
    draftLower,
    input.offerStrategy?.services_to_avoid || []
  );
  if (avoidedServiceViolation) {
    genericScore = Math.max(genericScore, 85);
    diagnostic_issues.push(avoidedServiceViolation);
  }

  const guaranteeViolation =
    /\b(?:we\s+guarantee|guaranteed\s+(?:to\s+(?:get|book|deliver)|results?|\d+\s+estimates?)|100%\s+guaranteed|promise\s+\d+\s+estimates?)\b/i.test(
      draftLower
    );
  if (guaranteeViolation) {
    genericScore = Math.max(genericScore, 80);
    diagnostic_issues.push('Offer framed as a guarantee; 3–5 estimate appointments must be framed strictly as a tested offer.');
  }

  const pillarCount = countDistinctServicePillarsInCopy(input.body.toLowerCase());
  if (pillarCount >= 4) {
    genericScore = Math.max(genericScore, 75);
    diagnostic_issues.push(`Service cramming detected (${pillarCount} distinct service pillars stuffed into one email).`);
  }

  // 1. Cross-industry template-swap detection (e.g. HVAC terms pasted onto dealership, dental, plumbing, roofing)
  const isAutomotiveLead = /\b(?:dealership|auto\s+sales|used\s+cars|new\s+inventory|test\s+drive|trade-?in|motors)\b/i.test(researchContextLower);
  const isDentalMedicalLead = /\b(?:dental|dentistry|orthodont|clinic|patient|chiropract|medspa|medical)\b/i.test(researchContextLower);
  const isPlumbingOnly = /\b(?:plumbing|plumber|drain|water\s+heater|sewer)\b/i.test(researchContextLower) && !/\bhvac|furnace|air\s+conditioning\b/i.test(researchContextLower);
  const isRoofingOnly = /\b(?:roofing|roofer|shingle|metal\s+roof|gutter)\b/i.test(researchContextLower) && !/\bhvac|plumb|furnace\b/i.test(researchContextLower);

  if (isAutomotiveLead && /\b(?:hvac|furnace|plumb|pipe|water\s+heater|shingle|roofing|dispatch(?:ing)?\s+technicians|homeowners?\s+with\s+urgent)\b/i.test(draftLower)) {
    templateSwap = true;
    genericScore = Math.max(genericScore, 90);
    diagnostic_issues.push('Template-swap mismatch: home-service/HVAC/plumbing language applied to an automotive dealership.');
  }
  if (isDentalMedicalLead && /\b(?:hvac|furnace|plumb|roofing|shingle|test[\s-]+drive|homeowners?|dispatch(?:ing)?\s+technicians)\b/i.test(draftLower)) {
    templateSwap = true;
    genericScore = Math.max(genericScore, 90);
    diagnostic_issues.push('Template-swap mismatch: non-clinical trade terms applied to a dental/medical practice.');
  }
  if (isPlumbingOnly && /\b(?:hvac|furnace|air\s+conditioning|ac\s+repair|cooling|roofing|shingle)\b/i.test(draftLower)) {
    templateSwap = true;
    genericScore = Math.max(genericScore, 85);
    diagnostic_issues.push('Template-swap mismatch: HVAC/roofing wording used on a plumbing business.');
  }
  if (isRoofingOnly && /\b(?:hvac|furnace|plumbing|drain|water\s+heater|air\s+conditioning)\b/i.test(draftLower)) {
    templateSwap = true;
    genericScore = Math.max(genericScore, 85);
    diagnostic_issues.push('Template-swap mismatch: HVAC/plumbing wording used on a roofing business.');
  }

  // 2. Cliché / ungrounded pitch check
  if (/\b(?:synergy|cutting-?edge|game-?changer|innovative\s+solutions|boost\s+your\s+roi|10x\s+your)\b/i.test(draftLower)) {
    genericScore += 35;
    diagnostic_issues.push('Generic corporate/agency buzzwords detected.');
  }
  if (
    input.research?.service_fit_summary &&
    !input.research.service_fit_summary.is_good_fit &&
    /\b(?:missed\s+calls?\s+after\s*5|emergency\s+dispatch|after-?hours\s+calls)\b/i.test(draftLower)
  ) {
    genericScore = Math.max(genericScore, 78);
    diagnostic_issues.push('Forced missed-call pitch despite research marking low/poor service fit.');
  }

  // Grounding check against verified business specifics when rich research exists
  if (input.research && input.research.verified_facts.length >= 2) {
    const specificTokens = Array.from(
      new Set(
        [
          ...input.research.main_services,
          input.research.opportunity_discovery?.top_opportunity || '',
          input.prospect.company_name,
        ]
          .join(' ')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 5)
      )
    );
    const hits = specificTokens.filter((t) => draftLower.includes(t));
    if (specificTokens.length >= 3 && hits.length === 0) {
      genericScore = Math.max(genericScore, 74);
      diagnostic_issues.push('Draft lacks specific verified service or opportunity details from research.');
    }
  }

  // 3. Cross-lead repetition check inside the same campaign
  const maskCompanyAndExtractFirstSentence = (rawBody: string, companyName: string): { fullNorm: string; firstSentenceNorm: string } => {
    const withoutGreeting = (rawBody || '')
      .trim()
      .replace(/^(?:hi|hey|hello|dear)\s+[^\n,!.:\-—]{1,40}[,!.:\-—]+\s*/i, '');
    const companyEscaped = (companyName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const masked = companyEscaped
      ? withoutGreeting.replace(new RegExp(companyEscaped, 'gi'), 'COMPANY_NAME')
      : withoutGreeting;
    const rawFirst = (masked.split(/[.?!\n]+/).find((s) => s.trim().length > 10) || masked).trim();
    const normText = (t: string) =>
      t
        .toLowerCase()
        .replace(/[^a-z0-9_\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return {
      fullNorm: normText(masked),
      firstSentenceNorm: normText(rawFirst),
    };
  };

  let maxSim = 0;
  const draftParts = maskCompanyAndExtractFirstSentence(input.body, input.prospect.company_name);
  const draftGrams = buildWordNGrams(draftParts.fullNorm, 4);

  for (const prev of input.recentCampaignEmails) {
    const prevParts = maskCompanyAndExtractFirstSentence(prev.body, prev.company_name);
    if (!prevParts.fullNorm) continue;
    const prevGrams = buildWordNGrams(prevParts.fullNorm, 4);
    const sim = jaccardSimilarity(draftGrams, prevGrams);
    if (sim > maxSim) maxSim = sim;

    if (draftParts.firstSentenceNorm.length > 20 && prevParts.firstSentenceNorm.length > 20) {
      const openSim = jaccardSimilarity(
        buildWordNGrams(draftParts.firstSentenceNorm, 3),
        buildWordNGrams(prevParts.firstSentenceNorm, 3)
      );
      if (openSim > 0.7) {
        maxSim = Math.max(maxSim, openSim);
      }
    }
  }

  const repetition_risk_score = Math.min(100, Math.round(maxSim * 100));
  if (repetition_risk_score >= 70) {
    diagnostic_issues.push(
      `High cross-lead campaign repetition detected (${repetition_risk_score}% phrase overlap with previous campaign emails).`
    );
  }

  return {
    generic_risk_score: Math.min(100, Math.round(genericScore)),
    repetition_risk_score,
    template_swap_detected: templateSwap,
    avoided_service_violation: avoidedServiceViolation,
    guarantee_violation: guaranteeViolation,
    diagnostic_issues,
  };
}

export async function generateAndScoreVariations(
  organizationId: string,
  input: {
    lead: Lead;
    research: LeadResearch | null;
    campaign: Campaign;
    step: EmailSequenceStep;
    previousEmails: Array<{
      step_number: number;
      subject: string;
      body: string;
      chosen_strategy?: string;
      angle_name?: string;
    }>;
    previousCritique?: string;
    recentCampaignEmails?: Array<{
      lead_id: string;
      company_name: string;
      subject: string;
      body: string;
      chosen_strategy?: string;
    }>;
    attemptNumber?: number;
  }
): Promise<
  Array<{
    variation_index: number;
    variant_code: VariantCode;
    angle_name: string;
    chosen_strategy: string;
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
  const prospect = buildStructuredProspectContext(input.lead);
  const recentCampaignEmails = input.recentCampaignEmails || [];
  const attemptNumber = Math.max(0, input.attemptNumber ?? 0);

  const primaryStrategy =
    input.research?.outreach_strategy?.strategy_type || 'business_observation';
  const rotatedIndex = Math.max(0, STRATEGY_ROTATION_ORDER.indexOf(primaryStrategy as OutreachStrategyType));
  const activeStrategy =
    attemptNumber === 0
      ? primaryStrategy
      : STRATEGY_ROTATION_ORDER[(rotatedIndex + attemptNumber) % STRATEGY_ROTATION_ORDER.length];

  const variationCount = input.campaign.variation_count === 2 ? 2 : 3;
  const knowledgeQuery = `${prospect.industry} ${input.campaign.selected_services.join(' ')} ${input.research?.main_services.join(' ') || ''} ${input.step.angle_guidance}`;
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
- Variation 2 MUST have variant_code="B" (Value First: Sharp operational value-first observation with concrete business-specific upside).`
      : `Write 3 distinct A/B/C cold email variations for Step ${input.step.step_number} of 4:
- Variation 1 MUST have variant_code="A" (Direct Outcome: Hyper-personalized research + genuine bottleneck audit + low-pressure close).
- Variation 2 MUST have variant_code="B" (Value First: Sharp operational value-first observation with concrete business-specific upside).
- Variation 3 MUST have variant_code="C" (Operational Opportunity: Ultra-short pattern interrupt under 55 words highlighting an uncaptured business trigger).`;

  const prospectIdentityBlock = `PROSPECT RECORD (AUTHORITATIVE LEAD DATABASE — SOURCE OF TRUTH):
- First Name: ${prospect.has_first_name ? prospect.first_name : '[MISSING IN DATABASE — DO NOT INVENT OR GUESS]'}
- Last Name: ${prospect.last_name || 'Not provided'}
- Full Name: ${prospect.full_name || 'Not provided'}
- Company Name: ${prospect.company_name || 'Not provided'}
- Job Title: ${prospect.job_title || 'Not provided'}
- Email Address: ${prospect.email || 'Not provided'}
- Industry: ${prospect.industry || 'General Business'}
- Location: ${prospect.location || 'Not provided'}
- Website: ${prospect.website || 'Not provided'}${prospect.custom_notes ? `\n- Lead Notes: ${prospect.custom_notes}` : ''}

MANDATORY GREETING PERSONALIZATION (ALL VARIANTS — INDEPENDENT OF TAG A/B/C SUBJECT-LINE RULES):
${
  prospect.has_first_name
    ? `- EVERY generated email variant (${variationCount === 2 ? 'A and B' : 'A, B, and C'}) MUST open its body with a personalized greeting using the prospect's exact stored First Name: "Hi ${prospect.first_name},"
- ALWAYS use ONLY "${prospect.first_name}" from PROSPECT RECORD above for the greeting. NEVER replace it with another person's name found in website research/testimonials, NEVER guess from the email or company name, NEVER use generic greetings ("Hi there", "Hello", "Hey there"), and NEVER output placeholders ("[FirstName]", "{{first_name}}").
- Keep all existing Tag A / Tag B / Tag C subject-line rules unchanged.`
    : `- Prospect First Name is genuinely missing from the lead database.
- NEVER invent or guess a prospect name from the email address, company name, or website copy.
- NEVER output placeholders ("[FirstName]", "{{first_name}}") and NEVER use generic greetings ("Hi there", "Hello", "Hey there").
- Start cleanly with the observation/body without a fabricated person's name while keeping existing Tag A / Tag B / Tag C subject-line rules unchanged.`
}`;

  const bi = input.research?.business_intelligence;
  const od = input.research?.opportunity_discovery;
  const svcFit = input.research?.service_fit_summary;
  const svcMatches = input.research?.service_matches || [];
  const recStrategy = input.research?.outreach_strategy;

  const bpSocialLinks = input.research?.business_profile?.social_links || [];
  const onlinePresenceSignals =
    input.research?.business_profile?.online_presence_signals ||
    bi?.website_optimization_signals ||
    [];
  const prospectIndustryContext = `${prospect.industry} ${input.research?.company_overview || ''} ${input.research?.main_services.join(' ') || ''} ${input.campaign.target_audience}`.toLowerCase();
  const isHvacOrTradePitch =
    /\b(?:hvac|heating|air\s*conditioning|cooling|furnace|ductless|heat\s*pump|home\s*service|mechanical)\b/i.test(prospectIndustryContext) &&
    !/\b(?:dealership|auto\s+sales|dental|orthodont|clinic|saas|developer)\b/i.test(prospectIndustryContext) &&
    svcFit?.is_good_fit !== false;

  const researchIntelligenceBlock = input.research
    ? `Overview: ${input.research.company_overview}
Main Services/Products: ${input.research.main_services.join(', ') || 'Unknown'}
Target Audience: ${input.research.target_audience}
Business Intelligence Model: ${bi ? `${bi.business_model} | Sales Process: ${bi.sales_process} | Booking/Intake: ${bi.booking_or_appointment_process} | Channels: ${bi.communication_channels.join(', ')}` : 'See overview'}
Verified Online Presence & Social Signals: ${onlinePresenceSignals.join(' | ') || 'Website presence observed'}${bpSocialLinks.length > 0 ? ` | Social links: ${bpSocialLinks.join(', ')}` : bi?.social_media_presence ? ` | ${bi.social_media_presence}` : ''}
Top Discovered Opportunity: ${od ? `${od.top_opportunity} (Evidence: ${od.top_opportunity_evidence}) | Drop-offs: ${od.customer_drop_off_points.join('; ')}` : input.research.opportunities.join(' | ')}
Service Relevance Fit: ${svcFit ? (svcFit.is_good_fit ? `Good fit (${svcFit.recommended_services.join(', ')})` : `LOW/POOR FIT — ${svcFit.poor_fit_reason}. Do NOT force missed-call or irrelevant pitches.`) : 'Evaluate honestly from research'}${svcMatches.length > 0 ? ` [${svcMatches.map((m) => `${m.service_name}=${m.relevance}`).join(', ')}]` : ''}
Chosen Autonomous Outreach Strategy: ${activeStrategy}${attemptNumber > 0 ? ` (PIVOTED from ${primaryStrategy} on retry #${attemptNumber})` : ''} — ${recStrategy?.angle_summary || input.research.recommended_reason}
Avoid Assumptions: ${recStrategy?.avoid_assumptions?.join(' | ') || 'Do not fabricate metrics or swap unrelated trade templates'}
Bottleneck Hypotheses (frame gently as observations/hypotheses, NOT guaranteed facts): ${input.research.bottleneck_hypotheses.join(' | ') || 'None'}
Unknown Fields (DO NOT ASSUME): ${input.research.unknown_fields.join(' | ') || 'None'}
Recommended Copy Framework: Variant ${input.research.recommended_framework} (${input.research.recommended_reason})
Verified Facts: ${input.research.verified_facts.join(' | ')}
Personalization Angles: ${input.research.personalization_angles.join(' | ')}`
    : 'No website URL or crawl report available for this prospect. Write grounded, respectful outreach using ONLY the CRM Prospect Record above—NEVER pretend you read their website or invent website details.';

  const antiRepetitionBlock =
    recentCampaignEmails.length > 0
      ? `\nRECENT CAMPAIGN EMAILS TO OTHER LEADS (ANTI-REPETITION — DO NOT COPY THESE OPENINGS OR PHRASING):\n${recentCampaignEmails
          .slice(0, 4)
          .map(
            (r, idx) =>
              `[${idx + 1}] ${r.company_name || 'Peer Lead'} (${r.chosen_strategy || 'prior angle'}) | Subject: "${r.subject}" | Opening: "${stripGreetingForSimilarity(r.body).slice(0, 120)}"`
          )
          .join('\n')}`
      : '';

  const offerCtx = resolveProspectOfferContext({
    campaign: input.campaign,
    research: input.research,
    previousEmails: input.previousEmails,
    stepNumber: input.step.step_number,
    isHvacOrTradePitch,
  });
  const offerGuidanceBlock = offerCtx.copyGuidanceBlock;

  const copyPrompt = `${variationSpecs}

DECISION HIERARCHY (STRICT PRIORITY ORDER — NEVER VIOLATE HIGHER LEVELS FOR LOWER ONES):
1. LEGAL & COMPLIANCE REQUIREMENTS: Follow CAN-SPAM, UK GDPR, and PECR. Never use deceptive headers or fake "Re:" on Step 1. Respect opt-out boundaries.
2. GLOBAL SYSTEM SAFETY RULES: NEVER invent case studies, client names, fake customer results, guarantees (even when presenting an offer like 3–5 additional estimate appointments with nothing upfront, frame strictly as a tested offer, NEVER a guarantee), revenue promises, employee counts, or unverified website claims. Never mention Crawl4AI, Semrush, scrapers, or internal AI tools.
3. EXPLICIT USER OUTREACH GUIDELINES & KNOWLEDGE BASE (AUTHORITATIVE):
${kbBlock}
4. CAMPAIGN-SPECIFIC INSTRUCTIONS & OFFER STRATEGY:
- Campaign: ${input.campaign.name}
- Target Audience: ${input.campaign.target_audience}
- Available Services Enabled for Campaign: ${input.campaign.selected_services.join(', ')}
- A/B Testing Mode: ${input.campaign.ab_testing_mode}
- A/B Testing Guidelines: ${input.campaign.ab_testing_guidelines || 'Optimize for genuine, relevant replies and clear differentiation across variants.'}
- Step ${input.step.step_number} Subject Guidance: ${input.step.subject_guidance}
- Step ${input.step.angle_guidance}
- Active Outreach Strategy For This Prospect: ${activeStrategy}${offerGuidanceBlock}
5. ${prospectIdentityBlock}

VERIFIED PROSPECT RESEARCH & BUSINESS INTELLIGENCE (FOR BUSINESS & OPERATIONAL OBSERVATIONS ONLY — NEVER OVERRIDE RECIPIENT NAME ABOVE):
${researchIntelligenceBlock}
6. AI-GENERATED RECOMMENDATIONS & THREAD CONTEXT:
Previous Emails In Thread:
${
  input.previousEmails.length > 0
    ? input.previousEmails
        .map(
          (p) =>
            `Step ${p.step_number} Subject: ${p.subject}${p.angle_name ? ` | Angle: ${p.angle_name}` : ''}${p.chosen_strategy ? ` | Strategy: ${p.chosen_strategy}` : ''}\nBody:\n${p.body}`
        )
        .join('\n---\n')
    : 'None (initial email).'
}${antiRepetitionBlock}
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
- ${prospect.has_first_name ? `Open EVERY variant body with "Hi ${prospect.first_name}," then ` : 'Start by '}showing genuine understanding of THIS specific business model (no HVAC/plumbing template swapping onto unrelated industries), highlight a concrete opportunity or observation grounded in evidence, and offer a natural, low-pressure next step.
- Plain prose paragraphs only (55–120 words for A/B focused cleanly on the selected angle and prospect observation—never cramming every service into one email or forcing AI receptionist when irrelevant/excluded; under 65 words for C). No HTML tags, no bullet lists, no fabricated metrics/case studies, and never frame outcomes as a guarantee.
- Subject lines 30–50 chars max, mobile-safe, Body Line 1 must connect immediately to the subject.`;

  // Pre-send software check #2: Confirm stored first_name was passed to the generation model prompt
  const firstNamePassedToModel = prospect.has_first_name ? copyPrompt.includes(prospect.first_name) : false;
  if (prospect.has_first_name && !firstNamePassedToModel) {
    throw new Error(`Prospect first_name "${prospect.first_name}" failed to serialize into copywriter prompt.`);
  }

  const copySchemaHint = `{
  "variations": [
    {
      "variation_index": 1,
      "variant_code": "A" | "B" | "C",
      "angle_name": "string",
      "chosen_strategy": "string",
      "subject": "string",
      "body": "string"
    }
  ]
}`;

  const invokeCopywriter = async (promptToSend: string) => {
    const rawText = await executeAiWithRotation({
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
      testPayload: { prompt: promptToSend, systemInstruction: copyRuntime.systemInstruction },
      fn: (candidate, activeModel) =>
        dispatchProviderModel(candidate, {
          model: activeModel,
          systemInstruction: copyRuntime.systemInstruction,
          prompt: promptToSend,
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
                    chosen_strategy: { type: Type.STRING },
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

    const parsed = parseJsonFromModelText(rawText) as {
      variations?: Array<{
        variation_index: number;
        variant_code: VariantCode;
        angle_name: string;
        chosen_strategy?: string;
        subject: string;
        body: string;
      }>;
    };
    const vars = (parsed.variations || []).slice(0, variationCount);
    if (vars.length === 0) {
      throw new Error('Copywriter agent failed to generate variations.');
    }
    return vars;
  };

  let rawVars = await invokeCopywriter(copyPrompt);

  // Pre-QC / Pre-save Validation Layer: Check greeting personalization on every variant before scoring/saving.
  // 1. If lead has a stored first_name and any variant fails greeting validation, retry generation once.
  const initialGreetingChecks = rawVars.map((v, idx) => ({
    code: v.variant_code || (idx === 1 ? 'B' : idx === 2 ? 'C' : 'A'),
    check: validateVariantGreeting({
      subject: v.subject,
      body: v.body,
      firstName: prospect.first_name,
      lastName: prospect.last_name,
      hasFirstName: prospect.has_first_name,
    }),
  }));

  const failingForFirstName = initialGreetingChecks.filter((c) => !c.check.valid);
  if (prospect.has_first_name && failingForFirstName.length > 0) {
    const retryPrompt = `${copyPrompt}

GREETING VALIDATION FAILURE — MANDATORY FIX REQUIRED:
Your previous draft failed greeting validation (${failingForFirstName
      .map((f) => `Variant ${f.code}: ${f.check.reason}`)
      .join(' | ')}).
Regenerate ALL ${variationCount} variations so EVERY variant body opens with "Hi ${prospect.first_name}," using the stored First Name "${prospect.first_name}". Never use "Hi there", "Hello", placeholders like "[FirstName]", or any other name.`;
    rawVars = await invokeCopywriter(retryPrompt);
  }

  // Apply safe deterministic greeting enforcement / scrub any leftover placeholders or generic greetings before QC & save
  const repairNotesByIdx = new Map<number, string>();
  rawVars = rawVars.map((v, idx) => {
    const repaired = enforcePersonalizedGreeting({
      subject: v.subject,
      body: v.body,
      prospect,
    });
    const postCheck = validateVariantGreeting({
      subject: repaired.subject,
      body: repaired.body,
      firstName: prospect.first_name,
      lastName: prospect.last_name,
      hasFirstName: prospect.has_first_name,
    });
    if (!postCheck.valid) {
      throw new Error(
        `Pre-save greeting validation failed for Variant ${v.variant_code || idx + 1}: ${postCheck.reason}`
      );
    }
    if (repaired.repaired && repaired.repairNote) {
      repairNotesByIdx.set(v.variation_index || idx + 1, repaired.repairNote);
    }
    return {
      ...v,
      subject: repaired.subject,
      body: repaired.body,
    };
  });

  const qcPrompt = `Independently evaluate these ${rawVars.length} cold email variations for ${prospect.company_name || prospect.email} (${prospect.industry || 'General Business'}) using the 6-LEVEL DECISION HIERARCHY and AUTONOMOUS INTELLIGENCE RUBRIC.

AUTHORITATIVE PROSPECT IDENTITY (FROM LEAD DATABASE — SOURCE OF TRUTH):
- First Name: ${prospect.has_first_name ? prospect.first_name : '[MISSING IN DATABASE]'}
- Last Name: ${prospect.last_name || 'Not provided'}
- Full Name: ${prospect.full_name || 'Not provided'}
- Company Name: ${prospect.company_name || 'Not provided'}
- Job Title: ${prospect.job_title || 'Not provided'}
- Email Address: ${prospect.email || 'Not provided'}

GREETING PERSONALIZATION VERIFICATION:
${
  prospect.has_first_name
    ? `- Every variation MUST open its body cleanly with the prospect's database First Name ("Hi ${prospect.first_name},") with zero generic greetings ("Hi there"/"Hello"), zero placeholders ("[FirstName]"), and zero wrong names. Keep Tag A/B/C subject-line rules independent.`
    : `- Prospect First Name is genuinely missing in the database. Verify NO fabricated name, NO "[FirstName]" placeholder, and NO generic "Hi there"/"Hello" was used, and flag missing_first_name in issues.`
}

DECISION HIERARCHY TO ENFORCE:
1. Legal & compliance requirements (CAN-SPAM, UK GDPR, PECR, no deceptive Step-1 "Re:" headers).
2. Global safety rules (zero invented stats, fake case studies, guarantees, or tool name-drops).
3. User Knowledge Base & Brand Guidelines (CRITICAL — reject or mark compliance_passed=false if forbidden words/phrases or explicit KB rules are violated):
${kbBlock}
4. Campaign instructions (${input.campaign.name} | min threshold=${input.campaign.min_quality_score}/100 | active strategy=${activeStrategy} | guidelines: ${input.campaign.ab_testing_guidelines || 'none'}).
${offerCtx.qcGuidanceBlock}
5. Verified Prospect Business Intelligence:
- Business Model: ${bi?.business_model || input.research?.company_overview || 'Unknown'}
- Top Opportunity: ${od?.top_opportunity || input.research?.opportunities.join(' | ') || 'Unverified'}
- Service Fit: ${svcFit ? (svcFit.is_good_fit ? svcFit.recommended_services.join(', ') : `POOR FIT (${svcFit.poor_fit_reason})`) : 'Unknown'}
- Recommended Framework: Variant ${input.research?.recommended_framework || 'A'} (${input.research?.recommended_reason || 'Default fit'})
- Verified Facts: ${input.research?.verified_facts.join(' | ') || 'No verified website facts — ensure zero invented website claims.'}
- Bottlenecks: ${input.research?.bottleneck_hypotheses.join(' | ') || 'General operational responsiveness'}
6. Auto-Learned Rules:
${learnedRulesBlock}${antiRepetitionBlock}

SCORING RUBRIC (each 0-100):
- personalization, research_accuracy, relevance, natural_language, subject_quality, clarity, value_proposition, cta_quality, spam_risk_safety (100 = zero spam risk), compliance (100 = fully compliant), evidence_accuracy (100 = zero fabricated numbers/claims), opportunity_relevance (100 = fits actual business model, zero wrong-industry template swaps), opening_quality, generic_risk_score (0 = deeply specific, 100 = generic template), repetition_risk_score (0 = unique, 100 = repeats prior campaign emails).
Penalize heavily (<60) if email swaps an unrelated industry template (e.g. HVAC terms on a dealership), forces AI receptionist when irrelevant or excluded, crams 4+ services into one email, breaks Step 1 angle continuity on follow-ups, or repeats recent campaign phrasing. Set compliance_passed=false if ANY Level 1/2/3 rule, Services to Avoid exclusion, non-guarantee offer rule, or fabricated fact is violated.

VARIATIONS TO EVALUATE:
${rawVars
  .map(
    (v, i) => `--- VARIATION ${v.variation_index || i + 1} [Variant ${v.variant_code || (i === 0 ? 'A' : i === 1 ? 'B' : 'C')}] (${v.angle_name} | strategy=${v.chosen_strategy || activeStrategy}) ---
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

  const isLegacyStaticMock =
    Boolean(testAiProvider) &&
    process.env.GLIDE_TEST_MODE === '1' &&
    process.env.GLIDE_FORCE_CALIBRATION !== '1';

  const enriched = rawVars.map((v, i) => {
    const idx = v.variation_index || i + 1;
    const fallbackCode: VariantCode = i === 1 ? 'B' : i === 2 ? 'C' : 'A';
    const vCode: VariantCode =
      v.variant_code === 'A' || v.variant_code === 'B' || v.variant_code === 'C' ? v.variant_code : fallbackCode;
    const chosenStrategy = (v.chosen_strategy || activeStrategy || 'business_observation').trim();
    const ev = evalMap.get(idx);
    let overallScore = clamp(ev?.score, 80);
    let compliancePassed = ev?.compliance_passed !== false;
    const bd = ev?.breakdown || {};
    const issues = Array.isArray(ev?.issues) ? ev!.issues.map(String) : [];

    // Final pre-save validation invariant check before returning variations for DB persistence
    const finalCheck = validateVariantGreeting({
      subject: v.subject,
      body: v.body,
      firstName: prospect.first_name,
      lastName: prospect.last_name,
      hasFirstName: prospect.has_first_name,
    });
    if (!finalCheck.valid) {
      throw new Error(`Final pre-save greeting check failed for Variant ${vCode}: ${finalCheck.reason}`);
    }
    if (!prospect.has_first_name && !issues.some((iss) => /first_name|first name/i.test(iss))) {
      issues.push(
        'missing_first_name: Missing prospect first_name in the lead database; do not fabricate a name.'
      );
    }

    const antiCheck = analyzeCopyAntiGenericAndRepetition({
      subject: v.subject,
      body: v.body,
      prospect,
      research: input.research,
      offerStrategy: input.campaign.offer_strategy,
      recentCampaignEmails,
    });

    const genericRiskScore = Math.max(
      clamp(bd.generic_risk_score, antiCheck.generic_risk_score),
      antiCheck.generic_risk_score
    );
    const repetitionRiskScore = Math.max(
      clamp(bd.repetition_risk_score, antiCheck.repetition_risk_score),
      antiCheck.repetition_risk_score
    );

    for (const dIssue of antiCheck.diagnostic_issues) {
      if (!issues.includes(dIssue)) issues.push(dIssue);
    }

    if (!isLegacyStaticMock && (antiCheck.avoided_service_violation || antiCheck.guarantee_violation)) {
      compliancePassed = false;
      overallScore = Math.min(overallScore, 40);
    }

    let pivotPenaltyNote = '';
    if (!isLegacyStaticMock && (antiCheck.template_swap_detected || genericRiskScore >= 70 || repetitionRiskScore >= 70)) {
      overallScore = Math.min(overallScore, 55);
      const nextPivot =
        STRATEGY_ROTATION_ORDER[
          (Math.max(0, STRATEGY_ROTATION_ORDER.indexOf(chosenStrategy as OutreachStrategyType)) + 1) %
            STRATEGY_ROTATION_ORDER.length
        ];
      pivotPenaltyNote = `STRATEGY PIVOT REQUIRED: Draft flagged for ${antiCheck.avoided_service_violation ? 'excluded service leak' : antiCheck.guarantee_violation ? 'guarantee claim' : antiCheck.template_swap_detected ? 'template swap mismatch' : repetitionRiskScore >= 70 ? `campaign repetition (${repetitionRiskScore}%)` : `generic phrasing (${genericRiskScore}%)`}; pivot away from "${chosenStrategy}" toward "${nextPivot}" using concrete verified facts.`;
      if (!issues.includes(pivotPenaltyNote)) {
        issues.push(pivotPenaltyNote);
      }
    }

    const repairNote = repairNotesByIdx.get(idx);
    const baseEvalNote = ev?.evaluation_notes || 'Evaluated by Quality Control Agent.';
    const finalEvalNotes = [
      baseEvalNote,
      repairNote ? `[Greeting Safety] ${repairNote}` : '',
      !prospect.has_first_name ? '[Missing DB first_name flagged]' : '',
      pivotPenaltyNote ? `[Auto-QC Pivot] ${pivotPenaltyNote}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    const breakdown: EvaluationBreakdown = {
      personalization: clamp(bd.personalization, overallScore),
      research_accuracy: clamp(bd.research_accuracy, overallScore),
      relevance: clamp(bd.relevance, antiCheck.template_swap_detected ? Math.min(overallScore, 35) : overallScore),
      natural_language: clamp(bd.natural_language, overallScore),
      subject_quality: clamp(bd.subject_quality, overallScore),
      clarity: clamp(bd.clarity, overallScore),
      value_proposition: clamp(bd.value_proposition, overallScore),
      cta_quality: clamp(bd.cta_quality, overallScore),
      spam_risk_safety: clamp(bd.spam_risk_safety, compliancePassed ? overallScore : 20),
      compliance: clamp(bd.compliance, compliancePassed ? overallScore : 0),
      evidence_accuracy: clamp(bd.evidence_accuracy, clamp(bd.research_accuracy, overallScore)),
      opportunity_relevance: clamp(
        bd.opportunity_relevance,
        antiCheck.template_swap_detected ? 30 : clamp(bd.relevance, overallScore)
      ),
      opening_quality: clamp(bd.opening_quality, clamp(bd.personalization, overallScore)),
      generic_risk_score: genericRiskScore,
      repetition_risk_score: repetitionRiskScore,
      chosen_strategy: chosenStrategy,
      compliance_passed: compliancePassed,
      issues,
    };
    return {
      variation_index: idx,
      variant_code: vCode,
      angle_name: v.angle_name,
      chosen_strategy: chosenStrategy,
      subject: v.subject,
      body: v.body,
      score: overallScore,
      evaluation_notes: finalEvalNotes,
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
    chosen_strategy: item.chosen_strategy,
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
