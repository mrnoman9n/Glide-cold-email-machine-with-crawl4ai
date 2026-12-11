import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Check, Eye, Filter, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime12h } from '../lib/datetime.ts';
import type { Campaign, EmailHistoryItem } from '../types.ts';

interface EmailHistoryPageProps {
  refreshSignal: number;
}

export function EmailHistoryPage({ refreshSignal }: EmailHistoryPageProps) {
  const [emails, setEmails] = useState<EmailHistoryItem[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [campaignId, setCampaignId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [approvalFilter, setApprovalFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<EmailHistoryItem | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadHistory = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (campaignId) params.set('campaignId', campaignId);
      if (statusFilter) params.set('status', statusFilter);
      if (approvalFilter) params.set('approvalStatus', approvalFilter);

      const [histRes, campRes] = await Promise.all([
        apiFetch<{ emails: EmailHistoryItem[] }>(`/api/emails/history${params.toString() ? `?${params.toString()}` : ''}`),
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns?archived=all&pageSize=200'),
      ]);
      setEmails(histRes.emails);
      setCampaigns(campRes.campaigns);
      if (selected) {
        const refreshed = histRes.emails.find((e) => e.id === selected.id) || null;
        setSelected(refreshed);
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load email history.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, [refreshSignal, campaignId, statusFilter, approvalFilter]);

  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return emails;
    return emails.filter((e) =>
      [e.lead_name, e.lead_email, e.company_name, e.campaign_name, e.subject, e.sent_snapshot?.subject || '']
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [emails, deferredSearch]);

  const counts = useMemo(() => {
    const sent = emails.filter((e) => e.status === 'sent').length;
    const pending = emails.filter((e) => e.status === 'pending' && e.approval_status === 'approved').length;
    const pendingReview = emails.filter((e) => e.status === 'pending' && e.approval_status === 'pending_review').length;
    const failed = emails.filter((e) => e.status === 'failed').length;
    return { sent, pending, pendingReview, failed };
  }, [emails]);

  const handleApproval = async (emailId: string, action: 'approve' | 'reject') => {
    setActingId(emailId);
    setBanner(null);
    try {
      await apiFetch(`/api/emails/${emailId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setBanner({
        type: 'ok',
        text: action === 'approve' ? 'Email approved and queued for sending.' : 'Email rejected and marked for attention.',
      });
      await loadHistory();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Email History & Autonomous Audit</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Cross-campaign delivery ledger with immutable sent snapshots, QC scores, and AI selection rationale.
          </p>
        </div>
        <button
          onClick={loadHistory}
          className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg inline-flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Ledger</span>
        </button>
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-lg border flex items-center justify-between ${
            banner.type === 'ok'
              ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-950/30 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button onClick={() => setBanner(null)} className="text-slate-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Summary Metrics */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-3.5">
          <div className="text-xs text-slate-400">Sent (Immutable Snapshots)</div>
          <div className="mt-1.5 text-2xl font-semibold text-emerald-400 font-mono tabular-nums">{counts.sent}</div>
        </div>
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-3.5">
          <div className="text-xs text-slate-400">Scheduled Autonomous Sends</div>
          <div className="mt-1.5 text-2xl font-semibold text-blue-400 font-mono tabular-nums">{counts.pending}</div>
        </div>
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-3.5">
          <div className="text-xs text-slate-400">Optional Manual Review</div>
          <div className="mt-1.5 text-2xl font-semibold text-amber-400 font-mono tabular-nums">{counts.pendingReview}</div>
        </div>
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-3.5">
          <div className="text-xs text-slate-400">Delivery Failures</div>
          <div className="mt-1.5 text-2xl font-semibold text-rose-400 font-mono tabular-nums">{counts.failed}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3.5 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1.5 text-slate-400">
          <Filter className="w-3.5 h-3.5" />
          <span>Filters:</span>
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search prospect, company, subject..."
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-1.5 text-white w-60 focus:outline-none focus:border-blue-500"
        />
        <select
          value={campaignId}
          onChange={(e) => setCampaignId(e.target.value)}
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-1.5 text-white"
        >
          <option value="">All Campaigns</option>
          {campaigns.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-1.5 text-white"
        >
          <option value="">All Delivery Statuses</option>
          <option value="sent">Sent</option>
          <option value="pending">Scheduled / Pending</option>
          <option value="processing">Processing</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <select
          value={approvalFilter}
          onChange={(e) => setApprovalFilter(e.target.value)}
          className="bg-[#060913] border border-slate-800 rounded-lg px-3 py-1.5 text-white"
        >
          <option value="">All Approval States</option>
          <option value="approved">Approved</option>
          <option value="pending_review">Pending Manual Review</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      {/* Ledger Table */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <p className="text-sm text-slate-300 font-medium">No emails recorded for this filter</p>
            <p className="text-xs text-slate-500 mt-1">
              Once active campaigns generate variations and pass autonomous QC evaluation, every scheduled and sent email appears here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 font-medium">Scheduled / Sent</th>
                  <th className="py-3 px-3 font-medium">Prospect</th>
                  <th className="py-3 px-3 font-medium">Campaign</th>
                  <th className="py-3 px-3 font-medium">Step & Variant</th>
                  <th className="py-3 px-3 font-medium text-right">QC</th>
                  <th className="py-3 px-3 font-medium">Approval</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filtered.map((item) => {
                  const displaySubject = item.sent_snapshot?.subject || item.subject;
                  const displayMailbox = item.sent_snapshot?.mailbox_email || item.mailbox_email;
                  const timestamp = item.sent_snapshot?.sent_at || item.sent_at || item.scheduled_for_utc;
                  return (
                    <tr
                      key={item.id}
                      onClick={() => setSelected(item)}
                      className="hover:bg-slate-900/40 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-300 whitespace-nowrap">
                        <div>{formatDateTime12h(timestamp)}</div>
                        <div className="text-slate-500">{displayMailbox || 'Auto-assigned'}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-100 font-medium">{item.company_name || item.lead_name || item.lead_email}</div>
                        <div className="text-slate-400 font-mono text-[11px]">{item.lead_email}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-200 max-w-[200px] truncate">{item.campaign_name}</div>
                        <div className="text-slate-500 max-w-[240px] truncate">{displaySubject}</div>
                      </td>
                      <td className="py-3 px-3 font-mono text-slate-300 whitespace-nowrap">
                        Step {item.step_number} · Var {item.sent_snapshot?.variant_code || item.variant_code}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-blue-400">
                        {item.quality_score ?? 0}/100
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {item.approval_status === 'pending_review' ? (
                          <span className="text-amber-400 font-medium">Pending Review</span>
                        ) : item.approval_status === 'rejected' ? (
                          <span className="text-rose-400 font-medium">Rejected</span>
                        ) : (
                          <span className="text-emerald-400">
                            {item.approved_by === 'manual' ? 'Manual Approved' : 'AI Autonomous'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 capitalize whitespace-nowrap">
                        <span
                          className={
                            item.status === 'sent'
                              ? 'text-emerald-400 font-medium'
                              : item.status === 'failed'
                              ? 'text-rose-400 font-medium'
                              : item.status === 'cancelled'
                              ? 'text-slate-500'
                              : 'text-blue-400'
                          }
                        >
                          {item.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-2.5">
                          {item.status === 'pending' && item.approval_status === 'pending_review' && (
                            <button
                              disabled={actingId === item.id}
                              onClick={() => handleApproval(item.id, 'approve')}
                              className="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 rounded text-[11px] font-medium inline-flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" />
                              <span>Approve</span>
                            </button>
                          )}
                          <button
                            onClick={() => setSelected(item)}
                            className="text-slate-300 hover:text-white inline-flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>View</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Inspection Slide-over Drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 bg-black/65 flex justify-end">
          <div className="bg-[#0B101E] border-l border-slate-800 w-full max-w-2xl h-full overflow-y-auto p-6 space-y-5 text-xs">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div>
                <h2 className="text-base font-semibold text-white">
                  {selected.sent_snapshot ? 'Immutable Sent Email Record' : 'Scheduled Email Record'}
                </h2>
                <p className="text-slate-400 mt-0.5">
                  {selected.company_name || selected.lead_name} ({selected.lead_email}) · {selected.campaign_name}
                </p>
              </div>
              <button onClick={() => setSelected(null)} className="p-1 text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 border border-slate-800/80 bg-[#060913] rounded-lg p-3.5">
              <div>
                <div className="text-slate-500">Step & Variant</div>
                <div className="font-mono text-white mt-0.5">
                  Step {selected.step_number} · Var {selected.sent_snapshot?.variant_code || selected.variant_code}
                </div>
              </div>
              <div>
                <div className="text-slate-500">QC Quality Score</div>
                <div className="font-mono tabular-nums text-blue-400 mt-0.5">{selected.quality_score ?? 0} / 100</div>
              </div>
              <div>
                <div className="text-slate-500">Approval Path</div>
                <div className="text-slate-200 mt-0.5">
                  {selected.approval_status === 'pending_review'
                    ? 'Pending Manual Review'
                    : selected.approval_status === 'rejected'
                    ? 'Rejected'
                    : selected.approved_by === 'manual'
                    ? 'Manual Approval'
                    : 'AI Autonomous'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Mailbox Used</div>
                <div className="font-mono text-slate-200 mt-0.5 truncate">
                  {selected.sent_snapshot?.mailbox_email || selected.mailbox_email || 'Pending assignment'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">{selected.sent_snapshot ? 'Sent At' : 'Scheduled'}</div>
                <div className="font-mono tabular-nums text-slate-200 mt-0.5">
                  {formatDateTime12h(selected.sent_snapshot?.sent_at || selected.scheduled_for_utc)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Delivery Status</div>
                <div className="capitalize font-medium text-slate-200 mt-0.5">{selected.status}</div>
              </div>
            </div>

            {selected.selection_reason && (
              <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-3.5 space-y-1">
                <div className="flex items-center gap-1.5 text-slate-200 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5 text-blue-400" />
                  <span>AI Evaluation & Selection Rationale</span>
                </div>
                <p className="text-slate-300 leading-relaxed">{selected.selection_reason}</p>
              </div>
            )}

            {selected.last_error && (
              <div className="border border-rose-500/30 bg-rose-950/20 rounded-lg p-3 text-rose-300">
                Last Error: {selected.last_error}
              </div>
            )}

            <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between text-slate-400 pb-2 border-b border-slate-800/70">
                <span>{selected.sent_snapshot ? 'Exact Sent Copy (Immutable Snapshot)' : 'Queued Copy'}</span>
                {selected.sent_snapshot?.message_id && (
                  <span className="font-mono text-[11px] text-slate-500 truncate max-w-[260px]">
                    {selected.sent_snapshot.message_id}
                  </span>
                )}
              </div>
              <div className="text-sm font-medium text-white">
                {selected.sent_snapshot?.subject || selected.subject}
              </div>
              <div className="text-slate-300 whitespace-pre-wrap leading-relaxed">
                {selected.sent_snapshot?.body || selected.body}
              </div>
            </div>

            {selected.status === 'pending' && selected.approval_status === 'pending_review' && (
              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-800/80">
                <button
                  disabled={actingId === selected.id}
                  onClick={() => handleApproval(selected.id, 'reject')}
                  className="px-4 py-2 bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 rounded-lg font-medium"
                >
                  Reject & Hold
                </button>
                <button
                  disabled={actingId === selected.id}
                  onClick={() => handleApproval(selected.id, 'approve')}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-medium"
                >
                  Approve & Send
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
