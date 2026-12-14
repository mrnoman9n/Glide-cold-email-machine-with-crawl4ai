import React, { useEffect, useState } from 'react';
import { Rocket, Settings2, X, Zap } from 'lucide-react';
import type { CampaignOfferStrategy, LeadListWithStats, SafeMailbox } from '../../types.ts';
import { TimePicker12h } from '../TimePicker12h.tsx';
import { DEFAULT_CAMPAIGN_OFFER_STRATEGY, OfferStrategyFields } from './OfferStrategyFields.tsx';

export const GLIDE_SERVICES = [
  'Estimate Appointment Generation (3–5 Estimates, $0 Upfront)',
  'Website Design & Improvement',
  'Online Presence & Local Credibility',
  'Social Media Presence & Management',
  'AI-Powered Receptionist',
  '24/7 Incoming Call Handling',
  'Missed-Call Recovery',
  'Lead Capture & Follow-Up Automation',
];

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Berlin',
  'Australia/Sydney',
  'UTC',
];

export interface CreateCampaignSubmitPayload {
  name: string;
  campaign_mode: 'standard' | 'fast';
  status: 'draft' | 'active';
  target_audience: string;
  selected_services: string[];
  offer_strategy: CampaignOfferStrategy;
  daily_limit: number;
  timezone: string;
  start_time: string;
  end_time: string;
  sending_days: string[];
  mailbox_ids: string[];
  track_opens: boolean;
  ab_testing_mode: 'auto_ai_decide' | 'ab_split_rotate';
  autonomous_approval: boolean;
  auto_send: boolean;
  min_quality_score: number;
  max_regeneration_attempts: number;
  variation_count: 2 | 3;
  priority: number;
  ab_testing_guidelines: string;
  leadListId?: string;
}

interface CreateCampaignModalProps {
  initialMode?: 'standard' | 'fast';
  mailboxes: SafeMailbox[];
  leadLists: LeadListWithStats[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (payload: CreateCampaignSubmitPayload) => Promise<void>;
}

export function CreateCampaignModal({
  initialMode = 'fast',
  mailboxes,
  leadLists,
  busy,
  onClose,
  onSubmit,
}: CreateCampaignModalProps) {
  const [mode, setMode] = useState<'fast' | 'standard'>(initialMode);
  const [name, setName] = useState(initialMode === 'fast' ? `Fast Campaign ${new Date().toLocaleDateString()}` : '');
  const [audience, setAudience] = useState('Local HVAC & home-service business owners');
  const [services, setServices] = useState<string[]>([
    'Estimate Appointment Generation (3–5 Estimates, $0 Upfront)',
    'Website Design & Improvement',
    'Online Presence & Local Credibility',
    'Social Media Presence & Management',
    'Lead Capture & Follow-Up Automation',
  ]);
  const [offerStrategy, setOfferStrategy] = useState<CampaignOfferStrategy>(() => ({
    ...DEFAULT_CAMPAIGN_OFFER_STRATEGY,
    services_to_emphasize: [],
    services_to_avoid: [],
  }));
  const [dailyLimit, setDailyLimit] = useState(50);
  const [timezone, setTimezone] = useState('America/New_York');
  const [startTime, setStartTime] = useState('08:30');
  const [endTime, setEndTime] = useState('17:00');
  const [sendingDays, setSendingDays] = useState<string[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [mailboxIds, setMailboxIds] = useState<string[]>(() =>
    mailboxes.filter((m) => m.is_enabled && m.health_status !== 'error' && m.health_status !== 'disabled').map((m) => m.id)
  );
  const [trackOpens, setTrackOpens] = useState(false);
  const [abMode, setAbMode] = useState<'auto_ai_decide' | 'ab_split_rotate'>('auto_ai_decide');
  const [autonomousApproval, setAutonomousApproval] = useState(true);
  const [autoSend, setAutoSend] = useState(true);
  const [minQualityScore, setMinQualityScore] = useState(75);
  const [maxRegen, setMaxRegen] = useState(2);
  const [variationCount, setVariationCount] = useState<2 | 3>(3);
  const [priority, setPriority] = useState(initialMode === 'fast' ? 8 : 5);
  const [abGuidelines, setAbGuidelines] = useState('');
  const [leadListId, setLeadListId] = useState<string>(leadLists[0]?.id || '');
  const [launchNow, setLaunchNow] = useState<boolean>(initialMode === 'fast');

  useEffect(() => {
    if (mailboxIds.length === 0 && mailboxes.length > 0) {
      setMailboxIds(
        mailboxes
          .filter((m) => m.is_enabled && m.health_status !== 'error' && m.health_status !== 'disabled')
          .map((m) => m.id)
      );
    }
  }, [mailboxes]);

  const handleModeSwitch = (nextMode: 'fast' | 'standard') => {
    setMode(nextMode);
    if (nextMode === 'fast') {
      if (!name.trim()) {
        setName(`Fast Campaign ${new Date().toLocaleDateString()}`);
      }
      setLaunchNow(true);
      setPriority(8);
    } else {
      setLaunchNow(false);
      setPriority(5);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSubmit({
      name: name.trim(),
      campaign_mode: mode,
      status: launchNow ? 'active' : 'draft',
      target_audience: audience,
      selected_services: services,
      offer_strategy: offerStrategy,
      daily_limit: dailyLimit,
      timezone,
      start_time: startTime,
      end_time: endTime,
      sending_days: sendingDays,
      mailbox_ids: mailboxIds,
      track_opens: trackOpens,
      ab_testing_mode: abMode,
      autonomous_approval: autonomousApproval,
      auto_send: autoSend,
      min_quality_score: minQualityScore,
      max_regeneration_attempts: maxRegen,
      variation_count: variationCount,
      priority,
      ab_testing_guidelines: abGuidelines,
      leadListId: leadListId || undefined,
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            {mode === 'fast' ? (
              <Zap className="w-4 h-4 text-amber-400" />
            ) : (
              <Settings2 className="w-4 h-4 text-blue-400" />
            )}
            <h2 className="text-base font-semibold text-white">
              {mode === 'fast' ? 'Fast Campaign Quick Launch' : 'Create Autonomous Outreach Campaign'}
            </h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-2 p-1 bg-[#060913] border border-slate-800 rounded-lg mb-5 text-xs">
          <button
            type="button"
            onClick={() => handleModeSwitch('fast')}
            className={`px-3 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-1.5 ${
              mode === 'fast' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Fast Campaign (1-Click Launch)</span>
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('standard')}
            className={`px-3 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-1.5 ${
              mode === 'standard' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Standard Custom Setup</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Campaign Name *</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={mode === 'fast' ? 'Fast Campaign — Local HVAC' : 'US HVAC Estimate Growth & Online Presence'}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Target Audience</label>
              <input
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              />
            </div>
          </div>

          {leadLists.length > 0 && (
            <div>
              <label className="block text-slate-400 mb-1">Enroll Lead List Immediately (Optional)</label>
              <select
                value={leadListId}
                onChange={(e) => setLeadListId(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              >
                <option value="">No initial list (enroll leads after creation)</option>
                {leadLists.map((ll) => (
                  <option key={ll.id} value={ll.id}>
                    {ll.name} ({ll.total_leads.toLocaleString()} leads · {ll.researched_leads} researched)
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-slate-400 mb-1.5">Available GLIDE Services</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {GLIDE_SERVICES.map((svc) => (
                <label key={svc} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={services.includes(svc)}
                    onChange={() =>
                      setServices((prev) =>
                        prev.includes(svc) ? prev.filter((x) => x !== svc) : [...prev, svc]
                      )
                    }
                  />
                  <span>{svc}</span>
                </label>
              ))}
            </div>
          </div>

          <OfferStrategyFields
            value={offerStrategy}
            onChange={setOfferStrategy}
            serviceOptions={GLIDE_SERVICES}
          />

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Daily Limit</label>
              <input
                type="number"
                min={1}
                max={5000}
                value={dailyLimit}
                onChange={(e) => setDailyLimit(Number(e.target.value))}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Start (Local AM/PM)</label>
              <TimePicker12h
                ariaLabel="Campaign start time"
                value={startTime}
                onChange={setStartTime}
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">End (Local AM/PM)</label>
              <TimePicker12h
                ariaLabel="Campaign end time"
                value={endTime}
                onChange={setEndTime}
              />
            </div>
            <div>
              <label className="block text-slate-400 mb-1">Default Timezone</label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2 py-2 text-white"
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </div>
          </div>

          {mode === 'standard' && (
            <>
              <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-3.5 space-y-3">
                <div className="font-medium text-slate-200">Autonomous AI & Quality Gates</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Variations (2 or 3)</label>
                    <select
                      value={variationCount}
                      onChange={(e) => setVariationCount(Number(e.target.value) === 2 ? 2 : 3)}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    >
                      <option value={3}>3 (A / B / C)</option>
                      <option value={2}>2 (A / B)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Min QC Score</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={minQualityScore}
                      onChange={(e) => setMinQualityScore(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Max QC Retries</label>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={maxRegen}
                      onChange={(e) => setMaxRegen(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Priority (1-10)</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={priority}
                      onChange={(e) => setPriority(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-5 pt-1">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autonomousApproval}
                      onChange={(e) => setAutonomousApproval(e.target.checked)}
                    />
                    <span>Autonomous AI Approval (no human draft review)</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSend}
                      onChange={(e) => setAutoSend(e.target.checked)}
                    />
                    <span>Automatic Delivery Engine</span>
                  </label>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Campaign Instructions / A/B Testing Guidelines</label>
                  <textarea
                    rows={2}
                    value={abGuidelines}
                    onChange={(e) => setAbGuidelines(e.target.value)}
                    placeholder="Optional guidelines for copywriters & QC evaluator..."
                    className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1.5">Sending Days</label>
                <div className="flex flex-wrap gap-2">
                  {WEEKDAYS.map((day) => (
                    <button
                      type="button"
                      key={day}
                      onClick={() =>
                        setSendingDays((prev) =>
                          prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
                        )
                      }
                      className={`px-3 py-1.5 rounded-md border text-xs ${
                        sendingDays.includes(day)
                          ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                          : 'bg-[#060913] border-slate-800 text-slate-400'
                      }`}
                    >
                      {day}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">A/B Testing Strategy</label>
                <select
                  value={abMode}
                  onChange={(e) => setAbMode(e.target.value as 'auto_ai_decide' | 'ab_split_rotate')}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  <option value="auto_ai_decide">
                    AI Auto-Decide per Prospect (Matches Variant A/B/C to Prospect Research + QC Score)
                  </option>
                  <option value="ab_split_rotate">Even A/B Split Test (Rotates compliant variants across leads)</option>
                </select>
              </div>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={trackOpens}
                  onChange={(e) => setTrackOpens(e.target.checked)}
                />
                <span>Enable open tracking pixel</span>
              </label>
            </>
          )}

          <div>
            <label className="block text-slate-400 mb-1.5">
              Assign SpaceMail Mailboxes ({mailboxIds.length} selected)
            </label>
            {mailboxes.length === 0 ? (
              <p className="text-amber-400">No mailboxes connected yet. You can still save and connect mailboxes later.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-28 overflow-y-auto bg-[#060913] border border-slate-800 rounded-lg p-2.5">
                {mailboxes.map((mb) => (
                  <label key={mb.id} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mailboxIds.includes(mb.id)}
                      onChange={() =>
                        setMailboxIds((prev) =>
                          prev.includes(mb.id) ? prev.filter((x) => x !== mb.id) : [...prev, mb.id]
                        )
                      }
                    />
                    <span className="font-mono truncate">{mb.email}</span>
                    <span className="text-slate-500">({mb.daily_limit}/d)</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <label className="flex items-center gap-2 text-slate-200 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={launchNow}
              onChange={(e) => setLaunchNow(e.target.checked)}
            />
            <span>Activate & Launch campaign immediately after creation</span>
          </label>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Rocket className="w-3.5 h-3.5" />
              <span>
                {busy
                  ? 'Saving...'
                  : launchNow
                  ? mode === 'fast'
                    ? 'Launch Fast Campaign'
                    : 'Create & Launch Campaign'
                  : 'Create Campaign Draft'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
