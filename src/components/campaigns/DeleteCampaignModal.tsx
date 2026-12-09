import React, { useState } from 'react';
import { AlertTriangle, Archive, ShieldAlert, Trash2, X } from 'lucide-react';
import type { Campaign } from '../../types.ts';

interface DeleteCampaignModalProps {
  campaign: Campaign;
  busy: boolean;
  onClose: () => void;
  onConfirmArchive: (campaign: Campaign) => Promise<void>;
  onConfirmPermanent: (campaign: Campaign) => Promise<void>;
}

export function DeleteCampaignModal({
  campaign,
  busy,
  onClose,
  onConfirmArchive,
  onConfirmPermanent,
}: DeleteCampaignModalProps) {
  const alreadyArchived = Boolean(campaign.archived_at);
  const [mode, setMode] = useState<'archive' | 'permanent'>(alreadyArchived ? 'permanent' : 'archive');
  const [ackChecked, setAckChecked] = useState(false);
  const [typedConfirm, setTypedConfirm] = useState('');

  const expectedPhrase = campaign.name.trim() || 'DELETE';
  const permanentReady =
    ackChecked && typedConfirm.trim().toLowerCase() === expectedPhrase.toLowerCase();

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-lg p-6 space-y-4 text-xs">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            {mode === 'archive' ? (
              <Archive className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            )}
            <div>
              <h3 className="text-sm font-semibold text-white">
                {mode === 'archive' ? `Archive "${campaign.name}"?` : `Permanently Delete "${campaign.name}"?`}
              </h3>
              <p className="text-slate-400 mt-1 leading-relaxed">
                {mode === 'archive'
                  ? 'Archiving moves this campaign out of your active list while preserving campaign history and sent email records.'
                  : 'Permanent deletion removes this campaign configuration, its sequence steps, enrollments, and queued drafts forever.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!alreadyArchived && (
          <div className="grid grid-cols-2 gap-2 p-1 bg-[#060913] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setMode('archive')}
              className={`px-3 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-1.5 ${
                mode === 'archive' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Archive className="w-3.5 h-3.5 text-amber-400" />
              <span>Archive (Recommended)</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('permanent')}
              className={`px-3 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-1.5 ${
                mode === 'permanent' ? 'bg-rose-950/60 text-rose-300 border border-rose-500/30' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5 text-rose-400" />
              <span>Delete Permanently</span>
            </button>
          </div>
        )}

        {mode === 'archive' ? (
          <div className="bg-[#060913] border border-slate-800/80 rounded-lg p-3.5 space-y-2 text-slate-300">
            <div className="font-medium text-emerald-300">Safe Archive Guarantees:</div>
            <ul className="space-y-1 text-slate-400 list-disc pl-4">
              <li>Pending background jobs stop immediately; active sending pauses cleanly.</li>
              <li>All sent email history, analytics, and replies stay intact and searchable.</li>
              <li>Original Leads, Mailboxes, User accounts, and Inbox threads remain untouched.</li>
              <li>You can restore this campaign anytime from the Archived tab.</li>
            </ul>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="bg-rose-950/20 border border-rose-500/30 rounded-lg p-3.5 space-y-1.5 text-rose-200">
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Irreversible Permanent Removal</span>
              </div>
              <p className="text-rose-200/80 leading-relaxed">
                This permanently deletes this campaign record, its 4-step sequences, enrollments, AI variations, and queued/sent rows inside this campaign.
              </p>
              <p className="text-emerald-300/90 text-[11px]">
                Protected: Original Leads, Mailboxes, User Accounts, Inbox conversations, and Email Events remain safe and are NOT deleted.
              </p>
            </div>

            <label className="flex items-start gap-2.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={ackChecked}
                onChange={(e) => setAckChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I understand this campaign cannot be recovered after permanent deletion.
              </span>
            </label>

            <div>
              <label className="block text-slate-400 mb-1">
                Type <span className="font-mono text-white">{expectedPhrase}</span> to confirm:
              </label>
              <input
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                placeholder={expectedPhrase}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
              />
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
          >
            Cancel
          </button>
          {mode === 'archive' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onConfirmArchive(campaign)}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>{busy ? 'Archiving...' : 'Archive Campaign'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !permanentReady}
              onClick={() => onConfirmPermanent(campaign)}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{busy ? 'Deleting...' : 'Permanently Delete'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
