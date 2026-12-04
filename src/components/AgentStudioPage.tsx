import React, { useEffect, useState } from 'react';
import { CheckCircle2, History, Play, RotateCcw, Save, ShieldAlert } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { AgentWithConfig, SafeGeminiApiKey } from '../types.ts';

const GEMINI_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Fast Research & Copywriting)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite (Ultra-Low Latency)' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Complex Reasoning — Paid Tier)' },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Deep Reasoning — Paid Tier)' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (High-Capability — Paid Tier)' },
];

interface GeminiKeysResponse {
  keys: SafeGeminiApiKey[];
  envKeyConfigured: boolean;
  envKeyId: string;
  envKeyHint: string | null;
}

interface ModelVerifyResponse {
  ok: boolean;
  checkedWithKeyName: string;
  checkedAt: string;
  primary: {
    model: string;
    available: boolean;
    displayName?: string;
    inputTokenLimit?: number;
    outputTokenLimit?: number;
    error?: string;
  };
  fallback?: {
    model: string;
    available: boolean;
    displayName?: string;
    error?: string;
  };
  agents: AgentWithConfig[];
}

export function AgentStudioPage() {
  const [agents, setAgents] = useState<AgentWithConfig[]>([]);
  const [keysInfo, setKeysInfo] = useState<GeminiKeysResponse | null>(null);
  const [activeId, setActiveId] = useState<string>('');

  const [model, setModel] = useState('gemini-4-hydrogen');
  const [fallbackModel, setFallbackModel] = useState('gemini-3.1-flash-lite');
  const [keyPoolMode, setKeyPoolMode] = useState<'all_eligible' | 'specific_keys'>('all_eligible');
  const [assignedKeyIds, setAssignedKeyIds] = useState<string[]>([]);
  const [maxRetries, setMaxRetries] = useState(2);
  const [retryBackoffMs, setRetryBackoffMs] = useState(1200);

  const [instructions, setInstructions] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<'LOW' | 'MEDIUM' | 'HIGH'>('LOW');
  const [temperature, setTemperature] = useState(0.4);
  const [isEnabled, setIsEnabled] = useState(true);
  const [changeNote, setChangeNote] = useState('');

  const [verifyingModel, setVerifyingModel] = useState(false);
  const [verifyResult, setVerifyResult] = useState<ModelVerifyResponse | null>(null);

  const [testInput, setTestInput] = useState(
    'Prospect: Peak HVAC & Plumbing in Austin, TX. Offers 24/7 emergency AC repair via contact form only.'
  );
  const [testOutput, setTestOutput] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async (keepSelected?: string) => {
    const [res, kRes] = await Promise.all([
      apiFetch<{ agents: AgentWithConfig[] }>('/api/agents'),
      apiFetch<GeminiKeysResponse>('/api/gemini-keys'),
    ]);
    setAgents(res.agents);
    setKeysInfo(kRes);
    const chosen = res.agents.find((a) => a.id === (keepSelected || activeId)) || res.agents[0];
    if (chosen) {
      setActiveId(chosen.id);
      syncForm(chosen);
    }
  };

  const syncForm = (agent: AgentWithConfig) => {
    setModel(agent.config.model);
    setFallbackModel(agent.config.fallback_model || 'none');
    setKeyPoolMode(agent.config.key_pool_mode || 'all_eligible');
    setAssignedKeyIds(agent.config.assigned_key_ids || []);
    setMaxRetries(agent.config.max_retries ?? 2);
    setRetryBackoffMs(agent.config.retry_backoff_ms ?? 1200);
    setInstructions(agent.config.system_instructions);
    setThinkingLevel(agent.config.thinking_level || 'LOW');
    setTemperature(agent.config.temperature);
    setIsEnabled(agent.is_enabled);
    setChangeNote('');
    setTestOutput('');
    setVerifyResult(null);
  };

  useEffect(() => {
    load();
  }, []);

  const currentAgent = agents.find((a) => a.id === activeId);

  const handleSelectAgent = (a: AgentWithConfig) => {
    setActiveId(a.id);
    syncForm(a);
    setBanner(null);
  };

  const toggleAssignedKey = (keyId: string) => {
    setAssignedKeyIds((prev) =>
      prev.includes(keyId) ? prev.filter((id) => id !== keyId) : [...prev, keyId]
    );
  };

  const handleSave = async () => {
    if (!currentAgent) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ agents: AgentWithConfig[] }>(`/api/agents/${currentAgent.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          is_enabled: isEnabled,
          model,
          fallback_model: fallbackModel === 'none' ? '' : fallbackModel,
          key_pool_mode: keyPoolMode,
          assigned_key_ids: assignedKeyIds,
          max_retries: maxRetries,
          retry_backoff_ms: retryBackoffMs,
          system_instructions: instructions,
          temperature,
          thinking_level: thinkingLevel,
          change_note: changeNote || 'Updated model, key pool, or prompt instructions',
        }),
      });
      setAgents(res.agents);
      const updated = res.agents.find((a) => a.id === currentAgent.id);
      if (updated) syncForm(updated);
      setBanner({
        type: 'ok',
        text: `Saved ${currentAgent.name} (active v${updated?.config.active_version}, primary: ${model}).`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyModel = async () => {
    if (!currentAgent) return;
    setVerifyingModel(true);
    setVerifyResult(null);
    setBanner(null);
    try {
      const res = await apiFetch<ModelVerifyResponse>(`/api/agents/${currentAgent.id}/verify-model`, {
        method: 'POST',
        body: JSON.stringify({
          model,
          fallback_model: fallbackModel === 'none' ? '' : fallbackModel,
        }),
      });
      setVerifyResult(res);
      if (res.agents) {
        setAgents(res.agents);
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Model availability verification failed.' });
    } finally {
      setVerifyingModel(false);
    }
  };

  const handleTest = async () => {
    if (!currentAgent) return;
    setTesting(true);
    setTestOutput('');
    try {
      const res = await apiFetch<{ output: string }>(`/api/agents/${currentAgent.id}/test`, {
        method: 'POST',
        body: JSON.stringify({
          model,
          fallback_model: fallbackModel === 'none' ? '' : fallbackModel,
          key_pool_mode: keyPoolMode,
          assigned_key_ids: assignedKeyIds,
          max_retries: maxRetries,
          retry_backoff_ms: retryBackoffMs,
          system_instructions: instructions,
          thinking_level: thinkingLevel,
          testInput,
        }),
      });
      setTestOutput(res.output);
    } catch (err) {
      setTestOutput(`Error: ${err instanceof Error ? err.message : 'Test failed.'}`);
    } finally {
      setTesting(false);
    }
  };

  const restoreVersion = (v: AgentWithConfig['versions'][number]) => {
    setModel(v.model);
    setInstructions(v.system_instructions);
    setTemperature(v.temperature);
    setChangeNote(`Restored from v${v.version_number}`);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-white tracking-tight">AI Agent Studio</h1>
        <p className="text-sm text-slate-400 mt-0.5">
          Configure primary & fallback Gemini models, API key pools, retry budgets, and versioned prompts for all 5 autonomous agents.
        </p>
      </div>

      {/* Agent Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg">
        {agents.map((a) => (
          <button
            key={a.id}
            onClick={() => handleSelectAgent(a)}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeId === a.id ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {a.name}
          </button>
        ))}
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-lg border ${
            banner.type === 'ok'
              ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300'
              : 'border-rose-500/30 bg-rose-950/30 text-rose-300'
          }`}
        >
          {banner.text}
        </div>
      )}

      {currentAgent && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Prompt, Model & Retry Editor */}
          <div className="lg:col-span-2 bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/70">
              <div>
                <h2 className="text-sm font-semibold text-white">{currentAgent.name}</h2>
                <p className="text-slate-400 mt-0.5">{currentAgent.description}</p>
              </div>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={(e) => setIsEnabled(e.target.checked)}
                />
                <span>{isEnabled ? 'Enabled' : 'Disabled'}</span>
              </label>
            </div>

            {/* Preferred Model, Fallback Model, Thinking Level */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Preferred Gemini Model</label>
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  {GEMINI_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Fallback Model (On 429/503)</label>
                <select
                  value={fallbackModel}
                  onChange={(e) => setFallbackModel(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  <option value="none">None (Fail Fast)</option>
                  {GEMINI_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Reasoning Depth</label>
                <select
                  value={thinkingLevel}
                  onChange={(e) => setThinkingLevel(e.target.value as 'LOW' | 'MEDIUM' | 'HIGH')}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  <option value="LOW">LOW (Fast)</option>
                  <option value="MEDIUM">MEDIUM (Balanced)</option>
                  <option value="HIGH">HIGH (Deep Reasoning)</option>
                </select>
              </div>
            </div>

            {/* Retry Settings & API Key Pool Assignment */}
            <div className="border border-slate-800/70 rounded-lg bg-[#060913] p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">API Key Pool Policy</label>
                  <select
                    value={keyPoolMode}
                    onChange={(e) => setKeyPoolMode(e.target.value as 'all_eligible' | 'specific_keys')}
                    className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="all_eligible">All Eligible Keys (Auto-Rotate)</option>
                    <option value="specific_keys">Specific Assigned Keys Only</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Max Retries / Key Switches</label>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(Number(e.target.value))}
                    className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Base Retry Backoff (ms)</label>
                  <input
                    type="number"
                    min={250}
                    max={10000}
                    step={100}
                    value={retryBackoffMs}
                    onChange={(e) => setRetryBackoffMs(Number(e.target.value))}
                    className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono tabular-nums"
                  />
                </div>
              </div>

              {keyPoolMode === 'specific_keys' && (
                <div className="pt-2 border-t border-slate-800/70 space-y-2">
                  <div className="text-slate-400">Select API keys allowed for this agent:</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(keysInfo?.keys || []).map((k) => (
                      <label
                        key={k.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-slate-800 bg-[#0B101E] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={assignedKeyIds.includes(k.id)}
                            onChange={() => toggleAssignedKey(k.id)}
                          />
                          <span className="truncate text-slate-200">{k.name}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">{k.key_hint}</span>
                      </label>
                    ))}
                    {keysInfo?.envKeyConfigured && (
                      <label className="flex items-center justify-between gap-2 px-3 py-2 rounded border border-slate-800 bg-[#0B101E] cursor-pointer">
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={assignedKeyIds.includes(keysInfo.envKeyId)}
                            onChange={() => toggleAssignedKey(keysInfo.envKeyId)}
                          />
                          <span className="truncate text-slate-200">Server Env (GEMINI_API_KEY)</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">{keysInfo.envKeyHint}</span>
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* Live Model Availability Verification */}
              <div className="pt-2 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[11px] text-slate-400">
                  Last model check:{' '}
                  <span className="font-mono text-slate-200">
                    {currentAgent.config.last_model_check_status || 'unverified'}
                  </span>
                  {currentAgent.config.last_model_checked_at &&
                    ` · ${new Date(currentAgent.config.last_model_checked_at).toLocaleString()}`}
                </div>
                <button
                  type="button"
                  onClick={handleVerifyModel}
                  disabled={verifyingModel}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-lg inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{verifyingModel ? 'Checking Gemini API...' : 'Verify Model Availability'}</span>
                </button>
              </div>

              {verifyResult && (
                <div
                  className={`p-3 rounded border text-[11px] space-y-1 ${
                    verifyResult.ok
                      ? 'bg-emerald-950/20 border-emerald-500/30 text-emerald-200'
                      : 'bg-rose-950/20 border-rose-500/30 text-rose-200'
                  }`}
                >
                  <div className="font-medium flex items-center gap-1.5">
                    {verifyResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    <span>Verified via {verifyResult.checkedWithKeyName}</span>
                  </div>
                  <div className="font-mono">
                    Primary ({verifyResult.primary.model}):{' '}
                    {verifyResult.primary.available
                      ? `Available (${verifyResult.primary.displayName || 'OK'}, in: ${verifyResult.primary.inputTokenLimit ?? '—'}, out: ${verifyResult.primary.outputTokenLimit ?? '—'})`
                      : `Unavailable — ${verifyResult.primary.error}`}
                  </div>
                  {verifyResult.fallback && (
                    <div className="font-mono">
                      Fallback ({verifyResult.fallback.model}):{' '}
                      {verifyResult.fallback.available
                        ? `Available (${verifyResult.fallback.displayName || 'OK'})`
                        : `Unavailable — ${verifyResult.fallback.error}`}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-slate-400">System Instructions (Prompt)</label>
                <span className="font-mono text-[11px] text-slate-500">
                  Active v{currentAgent.config.active_version}
                </span>
              </div>
              <textarea
                rows={12}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3.5 py-3 text-slate-100 font-mono text-[12px] leading-relaxed focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <input
                value={changeNote}
                onChange={(e) => setChangeNote(e.target.value)}
                placeholder="Version change note (e.g. 'Assigned dedicated key pool')"
                className="flex-1 min-w-[200px] bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              />
              <button
                onClick={handleSave}
                disabled={saving}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
              </button>
            </div>
          </div>

          {/* Right Column: Live Test Sandbox + Version History */}
          <div className="space-y-6">
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-3 text-xs">
              <h3 className="text-sm font-semibold text-white">Live Prompt Sandbox</h3>
              <textarea
                rows={4}
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-slate-200"
                placeholder="Enter test prospect or email reply payload..."
              />
              <button
                onClick={handleTest}
                disabled={testing}
                className="w-full py-2 bg-slate-800 hover:bg-slate-700 text-white font-medium rounded-lg inline-flex items-center justify-center gap-2"
              >
                <Play className="w-3.5 h-3.5 text-blue-400" />
                <span>{testing ? 'Running Gemini...' : 'Run Test Prompt'}</span>
              </button>
              {testOutput && (
                <div className="bg-[#060913] border border-slate-800 rounded-lg p-3 max-h-60 overflow-y-auto text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {testOutput}
                </div>
              )}
            </div>

            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-slate-400" />
                <h3 className="text-sm font-semibold text-white">Prompt Version History</h3>
              </div>
              <div className="divide-y divide-slate-800/60 max-h-64 overflow-y-auto">
                {currentAgent.versions.map((v) => (
                  <div key={v.id} className="py-2.5 flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-slate-200">
                        v{v.version_number} · {v.model}
                      </div>
                      <div className="text-slate-400 mt-0.5">{v.change_note}</div>
                      <div className="text-[11px] text-slate-500">
                        {v.created_by} · {new Date(v.created_at).toLocaleDateString()}
                      </div>
                    </div>
                    <button
                      onClick={() => restoreVersion(v)}
                      className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Load</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
