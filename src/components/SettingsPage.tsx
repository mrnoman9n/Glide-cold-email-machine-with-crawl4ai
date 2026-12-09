import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Database,
  KeyRound,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  UserPlus,
  Webhook,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { AIProvider, ResearchDepth, SafeGeminiApiKey } from '../types.ts';

const AI_PROVIDERS: Array<{
  id: AIProvider;
  label: string;
  defaultBaseUrl: string;
  keyPlaceholder: string;
  modelPlaceholder: string;
}> = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    keyPlaceholder: 'AIza...',
    modelPlaceholder: 'gemini-4-hydrogen',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-...',
    modelPlaceholder: 'gpt-4o-mini',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-...',
    modelPlaceholder: 'claude-sonnet-4-5',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    keyPlaceholder: 'sk-or-...',
    modelPlaceholder: 'openai/gpt-4o-mini',
  },
  {
    id: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    keyPlaceholder: 'gsk_...',
    modelPlaceholder: 'llama-3.3-70b-versatile',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    keyPlaceholder: 'sk-...',
    modelPlaceholder: 'deepseek-chat',
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    defaultBaseUrl: '',
    keyPlaceholder: 'Any API key or bearer token',
    modelPlaceholder: 'e.g. llama3.2 or custom-model',
  },
];

interface SettingsPayload {
  settings: {
    default_timezone: string;
    default_daily_limit: number;
    sending_window_start: string;
    sending_window_end: string;
    research_worker_paused?: boolean;
    research_auto_backfill?: boolean;
    research_concurrency?: number;
    research_max_completion_tokens?: number;
    research_input_token_budget?: number;
    research_request_delay_ms?: number;
    research_tpm_limit?: number;
    research_otpm_limit?: number;
    research_depth?: ResearchDepth;
    crawl4aiConfigured: boolean;
    crawl4aiBaseUrl: string;
    crawl4aiTokenConfigured: boolean;
    discordConfigured: boolean;
    geminiConfigured: boolean;
    encryptionConfigured: boolean;
    database: {
      driver: 'sqlite' | 'supabase';
      supabaseConfigured: boolean;
      supabaseUrl: string;
      message: string;
    };
  };
  teamUsers: Array<{
    id: string;
    email: string;
    full_name: string;
    role: string;
    created_at: string;
  }>;
}

interface GeminiKeysPayload {
  keys: SafeGeminiApiKey[];
  envKeyConfigured: boolean;
  envKeyId: string;
  envKeyHint: string | null;
  projectMetadataNote: string;
}

export function SettingsPage() {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [geminiKeysData, setGeminiKeysData] = useState<GeminiKeysPayload | null>(null);

  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyProvider, setNewKeyProvider] = useState<AIProvider>('gemini');
  const [newKeyBaseUrl, setNewKeyBaseUrl] = useState('https://generativelanguage.googleapis.com');
  const [newKeyDefaultModel, setNewKeyDefaultModel] = useState('');
  const [newKeySecret, setNewKeySecret] = useState('');
  const [newKeyProject, setNewKeyProject] = useState('');
  const [autoTestKey, setAutoTestKey] = useState(true);
  const [addingKey, setAddingKey] = useState(false);
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [editingProjectKeyId, setEditingProjectKeyId] = useState<string | null>(null);
  const [editingProjectValue, setEditingProjectValue] = useState('');
  const [expandedModelsKeyId, setExpandedModelsKeyId] = useState<string | null>(null);

  const [defaultTz, setDefaultTz] = useState('America/New_York');
  const [defaultLimit, setDefaultLimit] = useState(40);
  const [winStart, setWinStart] = useState('08:30');
  const [winEnd, setWinEnd] = useState('17:00');
  const [crawl4aiBaseUrl, setCrawl4aiBaseUrl] = useState('');
  const [crawl4aiApiToken, setCrawl4aiApiToken] = useState('');
  const [discordWebhook, setDiscordWebhook] = useState('');
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [supabaseSecret, setSupabaseSecret] = useState('');

  const [researchAutoBackfill, setResearchAutoBackfill] = useState(true);
  const [researchConcurrency, setResearchConcurrency] = useState(1);
  const [researchMaxCompletionTokens, setResearchMaxCompletionTokens] = useState(800);
  const [researchInputTokenBudget, setResearchInputTokenBudget] = useState(2800);
  const [researchRequestDelayMs, setResearchRequestDelayMs] = useState(4000);
  const [researchTpmLimit, setResearchTpmLimit] = useState(8000);
  const [researchOtpmLimit, setResearchOtpmLimit] = useState(2000);
  const [researchDepth, setResearchDepth] = useState<ResearchDepth>('standard');
  const [savingResearchSettings, setSavingResearchSettings] = useState(false);

  const [schemaSql, setSchemaSql] = useState('');
  const [showSchema, setShowSchema] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const [teamName, setTeamName] = useState('');
  const [teamEmail, setTeamEmail] = useState('');
  const [teamPass, setTeamPass] = useState('');
  const [teamRole, setTeamRole] = useState<'member' | 'admin'>('member');

  const [loaded, setLoaded] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    try {
      const [res, keysRes] = await Promise.all([
        apiFetch<SettingsPayload>('/api/settings'),
        apiFetch<GeminiKeysPayload>('/api/gemini-keys'),
      ]);
      setData(res);
      setGeminiKeysData(keysRes);
      setDefaultTz(res.settings.default_timezone);
      setDefaultLimit(res.settings.default_daily_limit);
      setWinStart(res.settings.sending_window_start);
      setWinEnd(res.settings.sending_window_end);
      setCrawl4aiBaseUrl(res.settings.crawl4aiBaseUrl || '');
      setSupabaseUrl(res.settings.database.supabaseUrl || '');
      setResearchAutoBackfill(res.settings.research_auto_backfill ?? true);
      setResearchConcurrency(res.settings.research_concurrency ?? 1);
      setResearchMaxCompletionTokens(res.settings.research_max_completion_tokens ?? 800);
      setResearchInputTokenBudget(res.settings.research_input_token_budget ?? 2800);
      setResearchRequestDelayMs(res.settings.research_request_delay_ms ?? 4000);
      setResearchTpmLimit(res.settings.research_tpm_limit ?? 8000);
      setResearchOtpmLimit(res.settings.research_otpm_limit ?? 2000);
      setResearchDepth(res.settings.research_depth || 'standard');
      setLoaded(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load saved settings.' });
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleProviderChange = (prov: AIProvider) => {
    setNewKeyProvider(prov);
    const meta = AI_PROVIDERS.find((p) => p.id === prov);
    setNewKeyBaseUrl(meta?.defaultBaseUrl || '');
  };

  const handleAddGeminiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim() || !newKeySecret.trim()) return;
    setAddingKey(true);
    setBanner(null);
    try {
      const res = await apiFetch<{
        key: SafeGeminiApiKey;
        testResult?: { ok: boolean; message: string };
      }>('/api/gemini-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: newKeyName.trim(),
          provider: newKeyProvider,
          base_url: newKeyBaseUrl.trim(),
          default_model: newKeyDefaultModel.trim(),
          apiKey: newKeySecret.trim(),
          google_cloud_project: newKeyProject.trim(),
          autoTest: autoTestKey,
        }),
      });
      setNewKeyName('');
      setNewKeySecret('');
      setNewKeyProject('');
      setNewKeyDefaultModel('');
      await load();
      if (res.testResult) {
        setBanner({
          type: res.testResult.ok ? 'ok' : 'err',
          text: res.testResult.ok
            ? `Added "${res.key.name}" (${res.key.key_hint}): ${res.testResult.message}`
            : `Saved "${res.key.name}" (${res.key.key_hint}), but test failed: ${res.testResult.message}`,
        });
      } else {
        setBanner({ type: 'ok', text: `API key "${res.key.name}" saved encrypted.` });
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add API key.' });
    } finally {
      setAddingKey(false);
    }
  };

  const handleTestGeminiKey = async (id: string) => {
    setTestingKeyId(id);
    setBanner(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; key: SafeGeminiApiKey }>(
        `/api/gemini-keys/${id}/test`,
        { method: 'POST' }
      );
      await load();
      setBanner({
        type: res.ok ? 'ok' : 'err',
        text: `${res.key?.name || 'Key'}: ${res.message}`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Key test failed.' });
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleToggleGeminiKey = async (k: SafeGeminiApiKey) => {
    setBanner(null);
    try {
      await apiFetch(`/api/gemini-keys/${k.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_enabled: !k.is_enabled }),
      });
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to toggle key.' });
    }
  };

  const handleSaveProjectLabel = async (id: string) => {
    setBanner(null);
    try {
      await apiFetch(`/api/gemini-keys/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ google_cloud_project: editingProjectValue.trim() }),
      });
      setEditingProjectKeyId(null);
      setEditingProjectValue('');
      await load();
      setBanner({ type: 'ok', text: 'Updated Google Cloud Project grouping.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update project.' });
    }
  };

  const handleDeleteGeminiKey = async (k: SafeGeminiApiKey) => {
    setBanner(null);
    try {
      await apiFetch(`/api/gemini-keys/${k.id}`, { method: 'DELETE' });
      await load();
      setBanner({ type: 'ok', text: `Removed Gemini API key "${k.name}".` });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove key.' });
    }
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_timezone: defaultTz,
          default_daily_limit: defaultLimit,
          sending_window_start: winStart,
          sending_window_end: winEnd,
          crawl4ai_base_url: crawl4aiBaseUrl.trim(),
          ...(crawl4aiApiToken.trim() ? { crawl4ai_api_token: crawl4aiApiToken.trim() } : {}),
          ...(discordWebhook.trim() ? { discord_webhook_url: discordWebhook.trim() } : {}),
        }),
      });
      setCrawl4aiApiToken('');
      setDiscordWebhook('');
      await load();
      setBanner({ type: 'ok', text: 'Application settings saved and encrypted on server.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Save failed.' });
    }
  };

  const handleSaveResearchSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingResearchSettings(true);
    setBanner(null);
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          research_auto_backfill: researchAutoBackfill,
          research_concurrency: researchConcurrency,
          research_max_completion_tokens: researchMaxCompletionTokens,
          research_input_token_budget: researchInputTokenBudget,
          research_request_delay_ms: researchRequestDelayMs,
          research_tpm_limit: researchTpmLimit,
          research_otpm_limit: researchOtpmLimit,
          research_depth: researchDepth,
        }),
      });
      await load();
      setBanner({
        type: 'ok',
        text: 'Autonomous research worker concurrency, token budgets, and rate-limit settings updated.',
      });
    } catch (err) {
      setBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save research engine settings.',
      });
    } finally {
      setSavingResearchSettings(false);
    }
  };

  const handleTestCrawl4AI = async () => {
    setBanner(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/settings/test-crawl4ai', {
        method: 'POST',
        body: JSON.stringify({
          baseUrl: crawl4aiBaseUrl.trim() || undefined,
          apiToken: crawl4aiApiToken.trim() || undefined,
        }),
      });
      setCrawl4aiApiToken('');
      await load();
      setBanner({ type: res.ok ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Crawl4AI test failed.' });
    }
  };

  const handleTestDiscord = async () => {
    setBanner(null);
    try {
      const res = await apiFetch<{ sent: boolean; error?: string }>('/api/settings/test-discord', {
        method: 'POST',
        body: JSON.stringify({ webhookUrl: discordWebhook.trim() || undefined }),
      });
      setDiscordWebhook('');
      await load();
      setBanner({
        type: res.sent ? 'ok' : 'err',
        text: res.sent ? 'Discord test alert delivered.' : res.error || 'Discord webhook test failed.',
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Discord webhook test failed.' });
    }
  };

  const handleVerifySupabase = async () => {
    setBanner(null);
    try {
      const res = await apiFetch<{ connected: boolean; driver: string; message: string }>('/api/settings/supabase', {
        method: 'POST',
        body: JSON.stringify({
          supabaseUrl: supabaseUrl.trim() || undefined,
          supabaseSecretKey: supabaseSecret.trim() || undefined,
        }),
      });
      setSupabaseSecret('');
      await load();
      setBanner({ type: res.connected ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Supabase verification failed.' });
    }
  };

  const handleLoadSchema = async () => {
    try {
      if (!schemaSql) {
        const res = await apiFetch<{ sql: string }>('/api/settings/supabase-schema');
        setSchemaSql(res.sql);
      }
      setShowSchema((v) => !v);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load SQL schema.' });
    }
  };

  const handleCopySql = () => {
    navigator.clipboard.writeText(schemaSql);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
  };

  const handleAddTeamUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    try {
      await apiFetch('/api/team/users', {
        method: 'POST',
        body: JSON.stringify({
          fullName: teamName,
          email: teamEmail,
          password: teamPass,
          role: teamRole,
        }),
      });
      setTeamName('');
      setTeamEmail('');
      setTeamPass('');
      await load();
      setBanner({ type: 'ok', text: `Team member ${teamEmail} added.` });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add member.' });
    }
  };

  const keys = geminiKeysData?.keys || [];
  const projectCounts = keys.reduce<Record<string, number>>((acc, k) => {
    const p = k.google_cloud_project.trim().toLowerCase();
    if (p) acc[p] = (acc[p] || 0) + 1;
    return acc;
  }, {});

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-xl font-semibold text-white tracking-tight">Settings & Infrastructure</h1>
        <p className="text-sm text-slate-400 mt-0.5">
          Manage universal AI provider API keys, rotation pools, Supabase PostgreSQL, Crawl4AI, Discord webhooks, and team access.
        </p>
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-lg border ${
            banner.type === 'ok'
              ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-950/30 border-rose-500/30 text-rose-300'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Environment & Security Overview */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-3 text-xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldCheck className="w-4 h-4 text-blue-400" />
          <span>Server Runtime & Security Status</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          <div className="border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Universal AI Key Pool</div>
            <div className={`mt-1 font-medium ${data?.settings.geminiConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
              {data?.settings.geminiConfigured
                ? `${keys.filter((k) => k.is_enabled).length} workspace key(s)${
                    geminiKeysData?.envKeyConfigured ? ' + env fallback ready' : ' active'
                  }`
                : 'No enabled AI API key configured'}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Encrypted server-side with AES-256-GCM; never exposed to browser clients.
            </div>
          </div>
          <div className="border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Credential Encryption</div>
            <div className={`mt-1 font-medium ${data?.settings.encryptionConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
              {data?.settings.encryptionConfigured ? 'ENCRYPTION_KEY active (AES-256-GCM)' : 'Using local runtime key (set ENCRYPTION_KEY)'}
            </div>
          </div>
          <div className="border border-slate-800/70 rounded-lg p-3.5">
            <div className="text-slate-400">Active Persistence Driver</div>
            <div className="mt-1 font-mono text-slate-200">
              {data?.settings.database.driver === 'supabase' ? 'Supabase PostgreSQL + pgvector' : 'Local SQLite (Persistent)'}
            </div>
          </div>
        </div>
      </div>

      {/* Universal AI Provider & API Key Management */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-5 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <KeyRound className="w-4 h-4 text-blue-400" />
              <h2>Universal AI Provider & API Key Management</h2>
            </div>
            <p className="text-slate-400 mt-1 max-w-3xl leading-relaxed">
              Connect any API key across Google Gemini, OpenAI, Anthropic Claude, OpenRouter, Groq, DeepSeek, or custom OpenAI-compatible endpoints. Requests rotate across eligible keys and automatically enter scoped cooldown on HTTP 429 or 503 errors.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums text-[11px] text-slate-400">
            <div>{keys.filter((k) => k.is_enabled).length} enabled / {keys.length} stored</div>
            {geminiKeysData?.envKeyConfigured && (
              <div className="text-emerald-400 mt-0.5">Env GEMINI_API_KEY ({geminiKeysData.envKeyHint})</div>
            )}
          </div>
        </div>

        {/* Add Key Form */}
        <form onSubmit={handleAddGeminiKey} className="border border-slate-800/70 rounded-lg bg-[#060913] p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Provider</label>
              <select
                value={newKeyProvider}
                onChange={(e) => handleProviderChange(e.target.value as AIProvider)}
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
              >
                {AI_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Custom Key Name</label>
              <input
                required
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="e.g. OpenAI Primary or Groq Free"
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">API Key</label>
              <input
                type="password"
                required
                value={newKeySecret}
                onChange={(e) => setNewKeySecret(e.target.value)}
                placeholder={AI_PROVIDERS.find((p) => p.id === newKeyProvider)?.keyPlaceholder || 'API key...'}
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">
                API Base URL {newKeyProvider === 'custom' ? '(Required)' : '(Auto-filled / Editable)'}
              </label>
              <input
                required={newKeyProvider === 'custom'}
                value={newKeyBaseUrl}
                onChange={(e) => setNewKeyBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Default Model (Optional)</label>
              <input
                value={newKeyDefaultModel}
                onChange={(e) => setNewKeyDefaultModel(e.target.value)}
                placeholder={AI_PROVIDERS.find((p) => p.id === newKeyProvider)?.modelPlaceholder || 'model-id'}
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Project / Account Label (Optional)</label>
              <input
                value={newKeyProject}
                onChange={(e) => setNewKeyProject(e.target.value)}
                placeholder="e.g. gcp-prod-1 or team-account"
                className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoTestKey}
                onChange={(e) => setAutoTestKey(e.target.checked)}
              />
              <span>Verify connection and discover supported models immediately on save</span>
            </label>
            <button
              type="submit"
              disabled={addingKey}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{addingKey ? 'Encrypting & Testing...' : 'Add API Key'}</span>
            </button>
          </div>
        </form>

        {/* Transparency notice about Project/Account Labels */}
        <p className="text-[11px] text-slate-400 leading-relaxed">
          {geminiKeysData?.projectMetadataNote}
        </p>

        {/* Keys Table */}
        <div className="overflow-x-auto border border-slate-800/70 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800/80 text-slate-400 bg-[#060913]/70">
                <th className="py-2.5 px-3 font-medium">Name & Provider</th>
                <th className="py-2.5 px-3 font-medium">Project / Scope</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium">Supported Models</th>
                <th className="py-2.5 px-3 font-medium text-right">Usage / 429s</th>
                <th className="py-2.5 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {keys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                    No workspace AI API keys added yet.
                    {geminiKeysData?.envKeyConfigured
                      ? ` Requests currently fall back to server environment GEMINI_API_KEY (${geminiKeysData.envKeyHint}).`
                      : ' Add at least one key above to enable AI Research, Copywriting, and Reply Classification.'}
                  </td>
                </tr>
              ) : (
                keys.map((k) => {
                  const projNorm = k.google_cloud_project.trim().toLowerCase();
                  const sharedCount = projNorm ? projectCounts[projNorm] || 0 : 0;
                  const statusColor =
                    k.status === 'active'
                      ? 'text-emerald-400'
                      : k.status === 'rate_limited'
                      ? 'text-amber-400'
                      : k.status === 'error'
                      ? 'text-rose-400'
                      : 'text-slate-400';

                  return (
                    <tr key={k.id} className="align-top">
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white">{k.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 text-[10px] font-mono uppercase text-blue-300">
                            {k.provider || 'gemini'}
                          </span>
                        </div>
                        <div className="font-mono text-slate-400 mt-0.5">{k.key_hint}</div>
                        {k.base_url && (
                          <div className="font-mono text-[10px] text-slate-500 mt-0.5 truncate max-w-[230px]">
                            {k.base_url}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        {editingProjectKeyId === k.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              value={editingProjectValue}
                              onChange={(e) => setEditingProjectValue(e.target.value)}
                              placeholder="gcp-project-id"
                              className="w-36 bg-[#060913] border border-slate-700 rounded px-2 py-1 text-white font-mono text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveProjectLabel(k.id)}
                              className="text-emerald-400 hover:text-emerald-300 font-medium"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingProjectKeyId(null)}
                              className="text-slate-500 hover:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-slate-200">
                                {k.google_cloud_project || 'Unassigned'}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProjectKeyId(k.id);
                                  setEditingProjectValue(k.google_cloud_project);
                                }}
                                className="text-[11px] text-blue-400 hover:text-blue-300"
                              >
                                Edit
                              </button>
                            </div>
                            {sharedCount > 1 ? (
                              <div className="text-[11px] text-amber-400/90 mt-0.5">
                                Shared cooldown pool ({sharedCount} keys)
                              </div>
                            ) : !k.google_cloud_project ? (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Isolated until Project ID set
                              </div>
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className={`font-medium capitalize ${statusColor}`}>
                          {k.status.replace('_', ' ')}
                        </div>
                        {k.active_cooldowns.length > 0 && (
                          <div className="text-[11px] text-amber-300 mt-0.5 font-mono">
                            Cooldown: {k.active_cooldowns.map((c) => `${c.model} until ${new Date(c.cooldown_until).toLocaleTimeString()}`).join(', ')}
                          </div>
                        )}
                        {k.last_error && (
                          <div className="text-[11px] text-rose-400 mt-0.5 max-w-[220px] break-words">
                            {k.last_error}
                          </div>
                        )}
                        {k.last_tested_at && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Tested {new Date(k.last_tested_at).toLocaleString()}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        {k.supported_models.length === 0 ? (
                          <span className="text-slate-500">Not tested yet</span>
                        ) : (
                          <div>
                            <div className="font-mono text-slate-300">
                              {k.supported_models.length} model(s)
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedModelsKeyId(expandedModelsKeyId === k.id ? null : k.id)
                              }
                              className="text-[11px] text-blue-400 hover:text-blue-300 mt-0.5"
                            >
                              {expandedModelsKeyId === k.id ? 'Hide list' : 'View models'}
                            </button>
                            {expandedModelsKeyId === k.id && (
                              <div className="mt-1.5 max-h-28 overflow-y-auto font-mono text-[10px] text-slate-400 bg-[#060913] border border-slate-800 rounded p-2 space-y-0.5">
                                {k.supported_models.map((m) => (
                                  <div key={m}>{m}</div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <div className="text-slate-200">{k.request_count} req</div>
                        <div className="text-[11px] text-slate-500">
                          {k.success_count} ok · <span className={k.rate_limit_count > 0 ? 'text-amber-400' : ''}>{k.rate_limit_count} 429</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="inline-flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleTestGeminiKey(k.id)}
                            disabled={testingKeyId === k.id}
                            className="text-blue-400 hover:text-blue-300 disabled:opacity-50 inline-flex items-center gap-1"
                          >
                            <RefreshCw className={`w-3 h-3 ${testingKeyId === k.id ? 'animate-spin' : ''}`} />
                            <span>{testingKeyId === k.id ? 'Testing' : 'Test'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleGeminiKey(k)}
                            className={k.is_enabled ? 'text-emerald-400 hover:text-emerald-300' : 'text-slate-500 hover:text-slate-300'}
                          >
                            {k.is_enabled ? 'Enabled' : 'Disabled'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteGeminiKey(k)}
                            aria-label={`Remove ${k.name}`}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
              {geminiKeysData?.envKeyConfigured && (
                <tr className="bg-[#060913]/40">
                  <td className="py-3 px-3">
                    <div className="font-medium text-slate-200">Server Environment Key</div>
                    <div className="font-mono text-slate-400 mt-0.5">
                      GEMINI_API_KEY ({geminiKeysData.envKeyHint})
                    </div>
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-400">env-default</td>
                  <td className="py-3 px-3 text-emerald-400 font-medium">Managed Secret</td>
                  <td className="py-3 px-3 text-slate-400">Automatic pool fallback</td>
                  <td className="py-3 px-3 text-right text-slate-500">Tracked in Analytics</td>
                  <td className="py-3 px-3 text-right text-slate-500">Env Secret</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Supabase Configuration */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">Supabase PostgreSQL & pgvector</h2>
          </div>
          <button
            onClick={handleLoadSchema}
            className="text-blue-400 hover:text-blue-300 font-medium"
          >
            {showSchema ? 'Hide supabase/schema.sql' : 'View / Copy supabase/schema.sql'}
          </button>
        </div>

        <p className="text-slate-400 leading-relaxed">{data?.settings.database.message}</p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Supabase Project URL</label>
            <input
              value={supabaseUrl}
              onChange={(e) => setSupabaseUrl(e.target.value)}
              placeholder="https://your-project.supabase.co"
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Supabase Secret Key {data?.settings.database.supabaseConfigured ? '(Configured — enter to replace)' : ''}
            </label>
            <input
              type="password"
              value={supabaseSecret}
              onChange={(e) => setSupabaseSecret(e.target.value)}
              placeholder="sb_secret_..."
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            onClick={handleVerifySupabase}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white font-medium rounded-lg inline-flex items-center gap-2"
          >
            <Play className="w-3.5 h-3.5 text-emerald-400" />
            <span>Save & Verify Supabase Connection</span>
          </button>
        </div>

        {showSchema && schemaSql && (
          <div className="border border-slate-800 rounded-lg bg-[#060913] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Paste this into Supabase Dashboard → SQL Editor → Run</span>
              <button
                onClick={handleCopySql}
                className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-white rounded inline-flex items-center gap-1.5"
              >
                {copiedSql ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedSql ? 'Copied' : 'Copy SQL'}</span>
              </button>
            </div>
            <pre className="max-h-64 overflow-y-auto text-[11px] font-mono text-slate-300 leading-relaxed">
              {schemaSql}
            </pre>
          </div>
        )}
      </div>

      {/* Crawl4AI, Discord & Sending Defaults */}
      <form onSubmit={handleSaveGeneral} className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Webhook className="w-4 h-4 text-blue-400" />
          <span>Integrations & Sending Defaults</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <label className="block text-slate-400">
              Crawl4AI Private API Endpoint {data?.settings.crawl4aiConfigured ? '(Configured)' : '(Not Configured)'}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={crawl4aiBaseUrl}
                onChange={(e) => setCrawl4aiBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:11235"
                className="flex-1 bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
              <button
                type="button"
                onClick={handleTestCrawl4AI}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg whitespace-nowrap"
              >
                Test Crawl4AI
              </button>
            </div>
            <div>
              <label className="block text-slate-500 mb-1">
                Crawl4AI API Token {data?.settings.crawl4aiTokenConfigured ? '(Configured)' : '(Optional)'}
              </label>
              <input
                type="password"
                value={crawl4aiApiToken}
                onChange={(e) => setCrawl4aiApiToken(e.target.value)}
                placeholder={data?.settings.crawl4aiTokenConfigured ? '•••••••• (saved encrypted)' : 'CRAWL4AI_API_TOKEN'}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">
              Discord Webhook URL {data?.settings.discordConfigured ? '(Configured)' : '(Not Configured)'}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={discordWebhook}
                onChange={(e) => setDiscordWebhook(e.target.value)}
                placeholder={
                  data?.settings.discordConfigured
                    ? '•••••••• (saved encrypted)'
                    : 'https://discord.com/api/webhooks/...'
                }
                className="flex-1 bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
              <button
                type="button"
                onClick={handleTestDiscord}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg whitespace-nowrap"
              >
                Test Discord
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800/70">
          <div>
            <label className="block text-slate-400 mb-1">Default Timezone</label>
            <select
              value={defaultTz}
              onChange={(e) => setDefaultTz(e.target.value)}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
            >
              <option value="America/New_York">America/New_York</option>
              <option value="America/Chicago">America/Chicago</option>
              <option value="America/Denver">America/Denver</option>
              <option value="America/Los_Angeles">America/Los_Angeles</option>
              <option value="Europe/London">Europe/London</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Default Daily Limit</label>
            <input
              type="number"
              value={defaultLimit}
              onChange={(e) => setDefaultLimit(Number(e.target.value))}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Window Start</label>
            <input
              type="time"
              value={winStart}
              onChange={(e) => setWinStart(e.target.value)}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Window End</label>
            <input
              type="time"
              value={winEnd}
              onChange={(e) => setWinEnd(e.target.value)}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!loaded}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-2"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Settings</span>
          </button>
        </div>
      </form>

      {/* Autonomous Lead Research & Groq Rate Limit Controls */}
      <form
        onSubmit={handleSaveResearchSettings}
        className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Cpu className="w-4 h-4 text-blue-400" />
              <h2>Autonomous Lead Research &amp; Groq Rate Limit Controls</h2>
            </div>
            <p className="text-slate-400 mt-1 max-w-3xl leading-relaxed">
              Tune background worker concurrency, Crawl4AI prompt context sizing, request pacing, and Groq TPM/OTPM ceilings to prevent HTTP 413 Request Too Large and token-per-minute bursts without editing code.
            </p>
          </div>
          <label className="inline-flex items-center gap-2.5 bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={researchAutoBackfill}
              onChange={(e) => setResearchAutoBackfill(e.target.checked)}
              className="rounded border-slate-700 bg-[#0B101E] text-blue-600"
            />
            <span className="text-slate-200 font-medium">Automatic Backfill for Unresearched Leads</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-2 border-t border-slate-800/70">
          <div>
            <label className="block text-slate-400 mb-1">Research Depth Mode</label>
            <select
              value={researchDepth}
              onChange={(e) => setResearchDepth(e.target.value as ResearchDepth)}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
            >
              <option value="fast">Fast Discovery (2 pages · Quick Extraction)</option>
              <option value="standard">Standard 2-Stage (4 pages · Balanced Default)</option>
              <option value="deep">Deep Intelligence (6 pages · Full Contradiction Audit)</option>
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              Controls multi-page crawl depth, chunk extraction passes, and speed vs. evidence depth.
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Worker Concurrency (1–10)</label>
            <input
              type="number"
              min={1}
              max={10}
              value={researchConcurrency}
              onChange={(e) => setResearchConcurrency(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Recommended: 1 for single-key free Groq; 4–8 when pooling multiple rotated keys.
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Max Completion Tokens (250–4096)</label>
            <input
              type="number"
              min={250}
              max={4096}
              step={50}
              value={researchMaxCompletionTokens}
              onChange={(e) =>
                setResearchMaxCompletionTokens(Math.max(250, Math.min(4096, Number(e.target.value) || 800)))
              }
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Caps generated research JSON length to protect Output Tokens Per Minute (OTPM, default 800).
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Input Context Token Budget (800–12000)</label>
            <input
              type="number"
              min={800}
              max={12000}
              step={100}
              value={researchInputTokenBudget}
              onChange={(e) =>
                setResearchInputTokenBudget(Math.max(800, Math.min(12000, Number(e.target.value) || 2800)))
              }
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Sanitized Crawl4AI markdown is trimmed or chunked to this token ceiling before calling Groq (default 2800).
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Request Pacing Delay (ms)</label>
            <input
              type="number"
              min={0}
              max={30000}
              step={250}
              value={researchRequestDelayMs}
              onChange={(e) =>
                setResearchRequestDelayMs(Math.max(0, Math.min(30000, Number(e.target.value) || 0)))
              }
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Minimum spacing between consecutive research calls (default 4000 ms).
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Rolling 60s TPM Budget</label>
            <input
              type="number"
              min={1000}
              max={200000}
              step={500}
              value={researchTpmLimit}
              onChange={(e) =>
                setResearchTpmLimit(Math.max(1000, Math.min(200000, Number(e.target.value) || 8000)))
              }
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Total estimated tokens per minute tracked per organization before pacing waits (default 8000).
            </p>
          </div>

          <div>
            <label className="block text-slate-400 mb-1">Rolling 60s OTPM Budget</label>
            <input
              type="number"
              min={500}
              max={100000}
              step={250}
              value={researchOtpmLimit}
              onChange={(e) =>
                setResearchOtpmLimit(Math.max(500, Math.min(100000, Number(e.target.value) || 2000)))
              }
              className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Output tokens per minute budget tracked alongside retry-after &amp; header cooldowns (default 2000).
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <div className="text-[11px] text-slate-500">
            Worker status:{' '}
            <span className={data?.settings.research_worker_paused ? 'text-amber-400 font-medium' : 'text-emerald-400 font-medium'}>
              {data?.settings.research_worker_paused ? 'Paused' : 'Autonomous Active'}
            </span>
          </div>
          <button
            type="submit"
            disabled={!loaded || savingResearchSettings}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-2"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingResearchSettings ? 'Saving...' : 'Save Research Settings'}</span>
          </button>
        </div>
      </form>

      {/* Team Collaboration */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <UserPlus className="w-4 h-4 text-blue-400" />
          <span>Team Collaboration</span>
        </div>

        <form onSubmit={handleAddTeamUser} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
          <input
            required
            value={teamName}
            onChange={(e) => setTeamName(e.target.value)}
            placeholder="Full Name"
            className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
          <input
            type="email"
            required
            value={teamEmail}
            onChange={(e) => setTeamEmail(e.target.value)}
            placeholder="teammate@glidemedia.co"
            className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
          <input
            type="password"
            required
            minLength={8}
            value={teamPass}
            onChange={(e) => setTeamPass(e.target.value)}
            placeholder="Password (min 8)"
            className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
          <select
            value={teamRole}
            onChange={(e) => setTeamRole(e.target.value as 'member' | 'admin')}
            className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
          <button type="submit" className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white font-medium rounded-lg">
            Add User
          </button>
        </form>

        <div className="divide-y divide-slate-800/60">
          {data?.teamUsers.map((u) => (
            <div key={u.id} className="py-2.5 flex items-center justify-between">
              <div>
                <span className="text-white font-medium">{u.full_name}</span>
                <span className="text-slate-500 mx-2" aria-hidden="true">·</span>
                <span className="text-slate-400 font-mono">{u.email}</span>
              </div>
              <span className="capitalize text-slate-400">{u.role}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
