import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Archive, Bell, CalendarCheck2, Check, MailOpen, RefreshCw, Search, Send } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime12h } from '../lib/datetime.ts';
import type { Conversation, Lead, LeadResearch, Message } from '../types.ts';

interface InboxPageProps {
  refreshSignal: number;
}

const FILTER_TABS = [
  'All',
  'Interested',
  'Meeting request',
  'Positive',
  'Question',
  'Objection',
  'Archived',
];

export function InboxPage({ refreshSignal }: InboxPageProps) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thread, setThread] = useState<{
    conversation: Conversation;
    messages: Message[];
    lead: Lead | null;
    research: LeadResearch | null;
  } | null>(null);
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testingDiscord, setTestingDiscord] = useState(false);
  const [meetingNotesInput, setMeetingNotesInput] = useState('');
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [savingClassification, setSavingClassification] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const loadConversations = async () => {
    try {
      const res = await apiFetch<{ conversations: Conversation[] }>('/api/inbox/conversations');
      setConversations(res.conversations);
      if (!selectedId && res.conversations.length > 0) {
        setSelectedId(res.conversations[0].id);
      }
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to load inbox conversations.');
    }
  };

  const loadThread = async (id: string, autoMarkRead = false) => {
    try {
      const res = await apiFetch<{
        conversation: Conversation;
        messages: Message[];
        lead: Lead | null;
        research: LeadResearch | null;
      }>(`/api/inbox/conversations/${id}`);
      if (autoMarkRead && !res.conversation.is_read) {
        await apiFetch(`/api/inbox/conversations/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ is_read: true }),
        });
        res.conversation.is_read = true;
        setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, is_read: true } : c)));
      }
      setThread(res);
      setMeetingNotesInput(res.conversation.meeting_notes || '');
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to load thread.');
    }
  };

  useEffect(() => {
    loadConversations();
  }, [refreshSignal]);

  useEffect(() => {
    if (selectedId) {
      loadThread(selectedId, true);
    }
  }, [selectedId]);

  useEffect(() => {
    if (selectedId && refreshSignal > 0) {
      loadThread(selectedId, false);
    }
  }, [refreshSignal]);

  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === 'Archived') {
        if (!c.is_archived) return false;
      } else {
        if (c.is_archived) return false;
        if (filter !== 'All' && c.classification !== filter) return false;
      }
      if (!q) return true;
      return [c.prospect_name, c.prospect_email, c.subject, c.classification]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [conversations, filter, deferredSearch]);

  const handleSyncImap = async () => {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ ok: boolean; ingested: number; errors: string[] }>('/api/inbox/sync', {
        method: 'POST',
      });
      setBanner(
        res.errors.length > 0
          ? `Sync finished with errors: ${res.errors.join('; ')}`
          : `IMAP synced. ${res.ingested} new message(s) ingested.`
      );
      await loadConversations();
      if (selectedId) await loadThread(selectedId);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'IMAP sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleTestDiscord = async () => {
    setTestingDiscord(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ sent: boolean; error?: string }>('/api/settings/test-discord', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setBanner(
        res.sent
          ? 'Test notification delivered to your Discord webhook channel.'
          : `Discord alert skipped: ${res.error || 'Add your Discord Webhook URL in Settings first.'}`
      );
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Discord test failed.');
    } finally {
      setTestingDiscord(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim()) return;
    setSending(true);
    setBanner(null);
    try {
      await apiFetch(`/api/inbox/conversations/${selectedId}/reply`, {
        method: 'POST',
        body: JSON.stringify({ bodyText: replyText }),
      });
      setReplyText('');
      await loadThread(selectedId);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to send reply.');
    } finally {
      setSending(false);
    }
  };

  const toggleRead = async (conv: Conversation) => {
    setBanner(null);
    const nextRead = !conv.is_read;
    try {
      await apiFetch(`/api/inbox/conversations/${conv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_read: nextRead }),
      });
      setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, is_read: nextRead } : c)));
      setThread((prev) =>
        prev && prev.conversation.id === conv.id
          ? { ...prev, conversation: { ...prev.conversation, is_read: nextRead } }
          : prev
      );
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to update read status.');
    }
  };

  const toggleArchive = async (conv: Conversation) => {
    setBanner(null);
    const nextArchived = !conv.is_archived;
    try {
      await apiFetch(`/api/inbox/conversations/${conv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_archived: nextArchived }),
      });
      setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, is_archived: nextArchived } : c)));
      setThread((prev) => {
        if (!prev || prev.conversation.id !== conv.id) return prev;
        if ((nextArchived && filter !== 'Archived') || (!nextArchived && filter === 'Archived')) {
          return null;
        }
        return { ...prev, conversation: { ...prev.conversation, is_archived: nextArchived } };
      });
      if ((nextArchived && filter !== 'Archived') || (!nextArchived && filter === 'Archived')) {
        setSelectedId(null);
      }
      await loadConversations();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to archive conversation.');
    }
  };

  const handleToggleMeetingBooked = async (conv: Conversation, booked: boolean) => {
    setSavingMeeting(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ conversation: Conversation }>(`/api/inbox/conversations/${conv.id}/meeting`, {
        method: 'POST',
        body: JSON.stringify({ booked, notes: meetingNotesInput }),
      });
      setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...res.conversation } : c)));
      setThread((prev) =>
        prev && prev.conversation.id === conv.id
          ? { ...prev, conversation: { ...prev.conversation, ...res.conversation } }
          : prev
      );
      setBanner(
        booked
          ? `Confirmed meeting booked with ${conv.prospect_name || conv.prospect_email}. Analytics updated.`
          : `Removed meeting booked confirmation for ${conv.prospect_name || conv.prospect_email}.`
      );
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to update meeting status.');
    } finally {
      setSavingMeeting(false);
    }
  };

  const handleClassificationOverride = async (conv: Conversation, classification: string) => {
    setSavingClassification(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ conversation: Conversation }>(`/api/inbox/conversations/${conv.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          classification,
          classification_reason: `Manual classification override (${classification})`,
        }),
      });
      setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, ...res.conversation } : c)));
      setThread((prev) =>
        prev && prev.conversation.id === conv.id
          ? { ...prev, conversation: { ...prev.conversation, ...res.conversation } }
          : prev
      );
      setBanner(`Classification updated to "${classification}".`);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Failed to update classification.');
    } finally {
      setSavingClassification(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Unified Inbox</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            All SpaceMail IMAP replies, AI intent classifications, and instant Discord reply alerts.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            onClick={handleTestDiscord}
            disabled={testingDiscord}
            className="px-3.5 py-2 text-xs font-medium bg-[#0B101E] hover:bg-slate-800 border border-slate-700/80 disabled:opacity-50 text-slate-200 rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Bell className="w-3.5 h-3.5 text-slate-300" />
            <span>{testingDiscord ? 'Sending Alert...' : 'Test Discord Alert'}</span>
          </button>
          <button
            onClick={handleSyncImap}
            disabled={syncing}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Polling SpaceMail IMAP...' : 'Sync Inbox Now'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div className="text-xs px-4 py-2.5 rounded-lg border border-slate-700 bg-[#0B101E] text-slate-200">
          {banner}
        </div>
      )}

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg">
          {FILTER_TABS.map((t) => (
            <button
              key={t}
              onClick={() => setFilter(t)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filter === t ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="relative w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search conversations..."
            className="w-full bg-[#0B101E] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-white"
          />
        </div>
      </div>

      {/* 3-Pane Inbox Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 border border-slate-800/80 bg-[#0B101E] rounded-lg overflow-hidden min-h-[580px]">
        {/* Left List */}
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-800/80 divide-y divide-slate-800/60 max-h-[640px] overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No conversations in this view. Outbound emails and SpaceMail IMAP replies appear here automatically.
            </div>
          ) : (
            filtered.map((c) => (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className={`w-full text-left p-4 transition-colors ${
                  selectedId === c.id ? 'bg-blue-950/25' : 'hover:bg-slate-900/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className={`font-medium truncate ${c.is_read ? 'text-slate-200' : 'text-white'}`}>
                    {c.prospect_name || c.prospect_email}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {new Date(c.last_message_at).toLocaleDateString()}
                  </span>
                </div>
                <div className="text-xs text-slate-400 truncate mt-1">{c.subject}</div>
                <div className="mt-1.5 text-[11px] flex items-center gap-2">
                  <span
                    className={
                      ['Interested', 'Positive', 'Meeting request'].includes(c.classification)
                        ? 'text-emerald-400 font-medium'
                        : ['Bounce', 'Unsubscribe', 'Not interested'].includes(c.classification)
                        ? 'text-rose-400'
                        : 'text-blue-400'
                    }
                  >
                    {c.classification}
                  </span>
                  {c.meeting_booked && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-medium">
                      Booked
                    </span>
                  )}
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="text-slate-500 truncate">{c.campaign_name || 'Outreach'}</span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Center Thread */}
        <div className="lg:col-span-5 border-b lg:border-b-0 lg:border-r border-slate-800/80 flex flex-col max-h-[640px]">
          {!thread ? (
            <div className="flex-1 flex items-center justify-center p-8 text-xs text-slate-500">
              Select a conversation to view full thread and reply.
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-slate-800/80 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">{thread.conversation.subject}</div>
                  <div className="text-xs text-slate-400 font-mono truncate">{thread.conversation.prospect_email}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => toggleRead(thread.conversation)}
                    className="p-1.5 text-slate-400 hover:text-white"
                    title={thread.conversation.is_read ? 'Mark as Unread' : 'Mark as Read'}
                  >
                    <MailOpen className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => toggleArchive(thread.conversation)}
                    className="p-1.5 text-slate-400 hover:text-white"
                    title="Archive"
                  >
                    <Archive className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {thread.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                      m.direction === 'outbound'
                        ? 'bg-[#060913] border-slate-800/80 ml-4'
                        : 'bg-slate-900/70 border-slate-700/80 mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-mono">
                        {m.direction === 'outbound' ? `Sent from ${m.from_email}` : `From ${m.from_email}`}
                      </span>
                      <span className="font-mono">{formatDateTime12h(m.received_at)}</span>
                    </div>
                    <div className="text-slate-200 whitespace-pre-wrap leading-relaxed">{m.body_text}</div>
                  </div>
                ))}
              </div>

              <form onSubmit={handleSendReply} className="p-4 border-t border-slate-800/80 space-y-2.5">
                <textarea
                  rows={3}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Write a manual reply via connected SpaceMail SMTP..."
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-500">
                    Auto-reply disabled by policy · Manual approval required
                  </span>
                  <button
                    type="submit"
                    disabled={sending || !replyText.trim()}
                    className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{sending ? 'Sending...' : 'Send Reply'}</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </div>

        {/* Right Prospect Intelligence */}
        <div className="lg:col-span-3 p-4 space-y-4 text-xs overflow-y-auto max-h-[640px]">
          {!thread ? (
            <div className="text-slate-500">Prospect details and AI classification appear here.</div>
          ) : (
            <>
              <div className="space-y-2.5">
                <h3 className="font-semibold text-white">AI Reply Classification</h3>
                <div className="text-blue-400 font-medium">
                  {thread.conversation.classification} ({thread.conversation.classification_confidence}%)
                </div>
                <select
                  disabled={savingClassification}
                  value={thread.conversation.classification}
                  onChange={(e) => handleClassificationOverride(thread.conversation, e.target.value)}
                  aria-label="Override reply classification"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                >
                  {[
                    'Interested',
                    'Positive',
                    'Meeting request',
                    'Question',
                    'Objection',
                    'Not interested',
                    'Out of office',
                    'Unsubscribe',
                    'Bounce',
                    'Other',
                  ].map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
                {thread.conversation.classification_reason && (
                  <p className="text-slate-400 leading-relaxed">
                    {thread.conversation.classification_reason}
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-slate-800/70 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-white flex items-center gap-1.5">
                    <CalendarCheck2 className="w-3.5 h-3.5 text-cyan-400" />
                    <span>Confirmed Meeting</span>
                  </h3>
                  {thread.conversation.meeting_booked && (
                    <span className="text-[11px] font-medium text-emerald-400 inline-flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      Booked
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Meetings Booked only counts explicitly confirmed bookings (never auto-counted from "Meeting request" replies).
                </p>
                <input
                  value={meetingNotesInput}
                  onChange={(e) => setMeetingNotesInput(e.target.value)}
                  placeholder="Optional time/date or estimate notes..."
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white"
                />
                {thread.conversation.meeting_booked ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={savingMeeting}
                      onClick={() => handleToggleMeetingBooked(thread.conversation, true)}
                      className="flex-1 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg font-medium"
                    >
                      Save Notes
                    </button>
                    <button
                      type="button"
                      disabled={savingMeeting}
                      onClick={() => handleToggleMeetingBooked(thread.conversation, false)}
                      className="px-2.5 py-1.5 bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 rounded-lg font-medium"
                    >
                      Unmark
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={savingMeeting}
                    onClick={() => handleToggleMeetingBooked(thread.conversation, true)}
                    className="w-full px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg font-medium inline-flex items-center justify-center gap-1.5"
                  >
                    <CalendarCheck2 className="w-3.5 h-3.5" />
                    <span>{savingMeeting ? 'Saving...' : 'Mark Meeting Booked'}</span>
                  </button>
                )}
              </div>

              {thread.lead && (
                <div className="pt-3 border-t border-slate-800/70 space-y-1.5">
                  <h3 className="font-semibold text-white">Prospect Info</h3>
                  <div className="text-slate-300">{thread.lead.company_name || 'Unknown Company'}</div>
                  <div className="text-slate-400">{thread.lead.industry} · {thread.lead.location || thread.lead.country}</div>
                  {thread.lead.phone && <div className="text-slate-400 font-mono">{thread.lead.phone}</div>}
                  {thread.lead.website && <div className="text-blue-400 truncate">{thread.lead.website}</div>}
                </div>
              )}

              {thread.research && (
                <div className="pt-3 border-t border-slate-800/70 space-y-2">
                  <h3 className="font-semibold text-white">Research Summary</h3>
                  <p className="text-slate-400 leading-relaxed">{thread.research.company_overview}</p>
                  {thread.research.main_services.length > 0 && (
                    <div className="text-slate-300">
                      Services: {thread.research.main_services.slice(0, 4).join(', ')}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
