import React from 'react';
import type { CampaignOfferStrategy, OfferAngleType } from '../../types.ts';

export const OFFER_ANGLE_OPTIONS: Array<{ value: OfferAngleType; label: string }> = [
  { value: 'auto', label: 'Auto-Match per Prospect Research (Recommended)' },
  { value: 'estimate_appointments', label: 'Angle A: More Estimate Appointments (3–5 Estimates, $0 Upfront)' },
  { value: 'online_presence', label: 'Angle B: Online Presence & Social Credibility' },
  { value: 'missed_call_recovery', label: 'Angle C: Missed-Call Recovery & AI Receptionist' },
  { value: 'website_improvement', label: 'Angle D: Website Improvement & Estimate UX' },
  { value: 'combined_growth', label: 'Angle E: Combined Business Growth (Selective)' },
];

export const DEFAULT_CAMPAIGN_OFFER_STRATEGY: CampaignOfferStrategy = {
  offer_angle: 'auto',
  primary_offer:
    "I'd love to help you get 3–5 additional estimate appointments over the next couple of days, with absolutely nothing upfront. Would you be open to exploring that?",
  secondary_offer: 'Improve online presence or website conversion where verified research shows a real gap',
  services_to_emphasize: [],
  services_to_avoid: [],
  value_proposition:
    'We help HVAC businesses generate more estimate opportunities, strengthen their online presence, and capture incoming leads without forcing unnecessary services.',
  cta_style: 'Low-pressure open question (no calendar link push)',
  offer_messaging: '',
};

interface OfferStrategyFieldsProps {
  value: CampaignOfferStrategy;
  onChange: (next: CampaignOfferStrategy) => void;
  serviceOptions: string[];
}

export function OfferStrategyFields({ value, onChange, serviceOptions }: OfferStrategyFieldsProps) {
  const toggleService = (field: 'services_to_emphasize' | 'services_to_avoid', svc: string) => {
    const current = value[field] || [];
    const exists = current.includes(svc);
    const updatedList = exists ? current.filter((x) => x !== svc) : [...current, svc];
    onChange({
      ...value,
      [field]: updatedList,
      // Ensure a service isn't simultaneously in emphasize and avoid
      ...(field === 'services_to_avoid' && !exists
        ? { services_to_emphasize: (value.services_to_emphasize || []).filter((x) => x !== svc) }
        : {}),
      ...(field === 'services_to_emphasize' && !exists
        ? { services_to_avoid: (value.services_to_avoid || []).filter((x) => x !== svc) }
        : {}),
    });
  };

  return (
    <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-3.5 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-slate-200">Configurable Offer Strategy &amp; Angle Experimentation</span>
        <span className="text-[11px] text-slate-400">Tested offer — never framed as a guarantee</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-slate-400 mb-1">Offer Angle Mode</label>
          <select
            value={value.offer_angle}
            onChange={(e) => onChange({ ...value, offer_angle: e.target.value as OfferAngleType })}
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white"
          >
            {OFFER_ANGLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-slate-400 mb-1">CTA Style</label>
          <input
            value={value.cta_style}
            onChange={(e) => onChange({ ...value, cta_style: e.target.value })}
            placeholder="e.g., Low-pressure open question"
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-slate-400 mb-1">Primary Offer</label>
          <input
            value={value.primary_offer}
            onChange={(e) => onChange({ ...value, primary_offer: e.target.value })}
            placeholder="e.g., 3–5 additional estimate appointments, $0 upfront"
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Secondary Offer (Optional)</label>
          <input
            value={value.secondary_offer}
            onChange={(e) => onChange({ ...value, secondary_offer: e.target.value })}
            placeholder="e.g., Website UX or social presence cleanup"
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-slate-400 mb-1.5">Services to Emphasize</label>
          <div className="space-y-1 max-h-32 overflow-y-auto bg-[#0B101E] border border-slate-800 rounded-lg p-2">
            {serviceOptions.map((svc) => (
              <label key={`emp-${svc}`} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={(value.services_to_emphasize || []).includes(svc)}
                  onChange={() => toggleService('services_to_emphasize', svc)}
                />
                <span className="truncate">{svc}</span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <label className="block text-slate-400 mb-1.5">Services to Avoid (Strictly Excluded)</label>
          <div className="space-y-1 max-h-32 overflow-y-auto bg-[#0B101E] border border-slate-800 rounded-lg p-2">
            {serviceOptions.map((svc) => (
              <label key={`avoid-${svc}`} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={(value.services_to_avoid || []).includes(svc)}
                  onChange={() => toggleService('services_to_avoid', svc)}
                />
                <span className="truncate">{svc}</span>
              </label>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-slate-400 mb-1">Main Value Proposition</label>
          <textarea
            rows={2}
            value={value.value_proposition}
            onChange={(e) => onChange({ ...value, value_proposition: e.target.value })}
            placeholder="Core growth value proposition for this test..."
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">Offer-Specific Messaging &amp; Angle Notes</label>
          <textarea
            rows={2}
            value={value.offer_messaging}
            onChange={(e) => onChange({ ...value, offer_messaging: e.target.value })}
            placeholder="Specific positioning notes or wording preferences to test..."
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          />
        </div>
      </div>
    </div>
  );
}
