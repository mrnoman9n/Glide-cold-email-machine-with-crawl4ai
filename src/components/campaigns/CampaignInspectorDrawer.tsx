import React, { useState } from 'react';
import { AlertTriangle, Check, Copy, Sparkles, X } from 'lucide-react';
import type { CampaignLeadDetail, EmailVariation } from '../../types.ts';

interface CampaignInspectorDrawerProps {
  inspectLead: CampaignLeadDetail;
  inspectStep: number;
  generatingCopy: boolean;
  onStepChange: (step: number) => void;
  onClose: () => void;
  onRegenerate: (campaignLeadId: string, stepNumber: number) => Promise<void>;
  onSelectVariation: (variationId: string, customSubject?: string, customBody?: string) => Promise<void>;
}

export function CampaignInspectorDrawer({
  inspectLead,
  inspectStep,
  generatingCopy,
  onStepChange,
  onClose,
  onRegenerate,
  onSelectVariation,
}: CampaignInspectorDrawerProps) {
  const [editingVar, setEditingVar] = useState<EmailVariation | null>(null);
  const [editSubj, setEditSubj] = useState('');
  const [editBody, setEditBody] = useState('');
  const [copiedVarId, setCopiedVarId] = useState<string | null>(null);

  const stepVars = inspectLead.variations.filter((v) => v.step_number === inspectStep);

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-end">
      <div className="bg-[#0B101E] border-l border-slate-800 w-full max-w-3xl h-full overflow-y-auto p-6 space-y-5">
        <div className="flex items-center justify-between pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-base font-semibold text-white">
              AI Inspection · {inspectLead.lead?.company_name || inspectLead.lead?.email}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Autonomous Copywriter & 10-criteria Quality Control evaluation backed by Knowledge Base rules.
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {inspectLead.attention_reason && (
          <div className="text-xs border border-amber-500/30 bg-amber-950/20 text-amber-300 rounded-lg p-3 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{inspectLead.attention_reason}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#060913] border border-slate-800 rounded-lg">
            {[1, 2, 3, 4].map((st) => (
              <button
                key={st}
                onClick={() => onStepChange(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                  inspectStep === st ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Step {st}
              </button>
            ))}
          </div>
          <button
            onClick={() => onRegenerate(inspectLead.id, inspectStep)}
            disabled={generatingCopy}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-2"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{generatingCopy ? 'Generating & Scoring...' : `Regenerate Step ${inspectStep}`}</span>
          </button>
        </div>

        {stepVars.length === 0 ? (
          <div className="py-12 text-center border border-slate-800/70 rounded-lg">
            <p className="text-xs text-slate-400">
              No variations generated for Step {inspectStep} yet. Click "Regenerate Step {inspectStep}" to generate now.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {stepVars.map((v) => (
              <div
                key={v.id}
                className={`border rounded-lg p-4 space-y-3 text-xs ${
                  v.is_selected ? 'border-blue-500/70 bg-blue-950/15' : 'border-slate-800/80 bg-[#060913]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-blue-400 font-semibold">
                      Variant {v.variant_code || (v.variation_index === 2 ? 'B' : v.variation_index === 3 ? 'C' : 'A')}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="font-semibold text-white">{v.angle_name}</span>
                    {(v.chosen_strategy || v.evaluation_breakdown?.chosen_strategy) && (
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
                        {v.chosen_strategy || v.evaluation_breakdown?.chosen_strategy}
                      </span>
                    )}
                    {v.is_selected && (
                      <span className="text-emerald-400 font-medium inline-flex items-center gap-1">
                        <Check className="w-3.5 h-3.5" />
                        Selected Winner
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-mono tabular-nums text-slate-400">
                      {v.body.trim() ? v.body.trim().split(/\s+/).length : 0}w
                    </span>
                    <span className="font-mono tabular-nums text-blue-400">QC: {v.score}/100</span>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(`Subject: ${v.subject}\n\n${v.body}`);
                        setCopiedVarId(v.id);
                        setTimeout(() => setCopiedVarId(null), 1800);
                      }}
                      className="text-slate-400 hover:text-white inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedVarId === v.id ? 'Copied' : 'Copy'}</span>
                    </button>
                    {!v.is_selected && (
                      <button
                        onClick={() => onSelectVariation(v.id)}
                        className="text-slate-300 hover:text-white underline whitespace-nowrap"
                      >
                        Override Selection
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setEditingVar(v);
                        setEditSubj(v.subject);
                        setEditBody(v.body);
                      }}
                      className="text-slate-400 hover:text-white whitespace-nowrap"
                    >
                      Edit Copy
                    </button>
                  </div>
                </div>

                {editingVar?.id === v.id ? (
                  <div className="space-y-2.5">
                    <input
                      value={editSubj}
                      onChange={(e) => setEditSubj(e.target.value)}
                      className="w-full bg-[#0B101E] border border-slate-700 rounded px-3 py-2 text-white"
                    />
                    <textarea
                      rows={6}
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                      className="w-full bg-[#0B101E] border border-slate-700 rounded px-3 py-2 text-white leading-relaxed"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        onClick={() => setEditingVar(null)}
                        className="px-3 py-1.5 bg-slate-800 text-slate-300 rounded"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={async () => {
                          await onSelectVariation(v.id, editSubj, editBody);
                          setEditingVar(null);
                        }}
                        className="px-3 py-1.5 bg-blue-600 text-white rounded font-medium"
                      >
                        Save Override
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="text-slate-200 font-medium">Subject: {v.subject}</div>
                    <div className="text-slate-300 whitespace-pre-wrap leading-relaxed">{v.body}</div>
                    {v.evaluation_breakdown && (
                      <div className="pt-2 border-t border-slate-800/50 space-y-1.5">
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums text-slate-400">
                          <span>Pers: {v.evaluation_breakdown.personalization}</span>
                          <span>Fact: {v.evaluation_breakdown.research_accuracy}</span>
                          <span>Rel: {v.evaluation_breakdown.relevance}</span>
                          <span>Nat: {v.evaluation_breakdown.natural_language}</span>
                          <span>Subj: {v.evaluation_breakdown.subject_quality}</span>
                          <span>Clarity: {v.evaluation_breakdown.clarity}</span>
                          <span>Value: {v.evaluation_breakdown.value_proposition}</span>
                          <span>CTA: {v.evaluation_breakdown.cta_quality}</span>
                          <span>SpamSafe: {v.evaluation_breakdown.spam_risk_safety}</span>
                          <span className={v.evaluation_breakdown.compliance_passed ? 'text-emerald-400' : 'text-rose-400'}>
                            Compliance: {v.evaluation_breakdown.compliance_passed ? 'PASS' : 'FAIL'}
                          </span>
                          {typeof v.evaluation_breakdown.evidence_accuracy === 'number' && (
                            <span>Evid: {v.evaluation_breakdown.evidence_accuracy}</span>
                          )}
                          {typeof v.evaluation_breakdown.opportunity_relevance === 'number' && (
                            <span>OppRel: {v.evaluation_breakdown.opportunity_relevance}</span>
                          )}
                          {typeof v.evaluation_breakdown.generic_risk_score === 'number' && (
                            <span className={v.evaluation_breakdown.generic_risk_score >= 50 ? 'text-amber-400' : ''}>
                              GenRisk: {v.evaluation_breakdown.generic_risk_score}
                            </span>
                          )}
                          {typeof v.evaluation_breakdown.repetition_risk_score === 'number' && (
                            <span className={v.evaluation_breakdown.repetition_risk_score >= 50 ? 'text-amber-400' : ''}>
                              RepRisk: {v.evaluation_breakdown.repetition_risk_score}
                            </span>
                          )}
                          {v.evaluation_breakdown.template_swap_detected && (
                            <span className="text-rose-400">TemplateSwap</span>
                          )}
                        </div>
                        {v.evaluation_breakdown.issues?.length > 0 && (
                          <div className="text-amber-300">
                            Issues: {v.evaluation_breakdown.issues.join(' · ')}
                          </div>
                        )}
                      </div>
                    )}
                    {v.selection_reason && (
                      <div className="text-slate-400">AI Selection Rationale: {v.selection_reason}</div>
                    )}
                    <div className="text-slate-500 pt-1">QC Evaluation: {v.evaluation_notes}</div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
