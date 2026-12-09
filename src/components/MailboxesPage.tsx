import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, Plus, RefreshCw, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { SafeMailbox } from '../types.ts';

interface MailboxesPageProps {
  refreshSignal: number;
}

type ProviderPreset = 'gmail' | 'spacemail' | 'custom';

const EMPTY_MB = {
  email: '',
  display_name: 'GLIDE Media',
  smtp_host: 'smtp.gmail.com',
  smtp_port: 465,
  smtp_user: '',
  smtp_pass: '',
  imap_host: 'imap.gmail.com',
  imap_port: 993,
  imap_user: '',
  imap_pass: '',
  daily_limit: 25,
  is_enabled: true,
};

function detectProvider(smtpHost: string): ProviderPreset {
  const h = (smtpHost || '').toLowerCase();
  if (h.includes('gmail.com') || h.includes('googlemail.com')) return 'gmail';
  if (h.includes('spacemail.com')) return 'spacemail';
  return 'custom';
}

export function MailboxesPage({ refreshSignal }: MailboxesPageProps) {
  const [mailboxes, setMailboxes] = useState<SafeMailbox[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<SafeMailbox | null>(null);
  const [provider, setProvider] = useState<ProviderPreset>('gmail');
  const [form, setForm] = useState(EMPTY_MB);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [sendTestTarget, setSendTestTarget] = useState<SafeMailbox | null>(null);
  const [testToEmail, setTestToEmail] = useState('');
  const [testSubject, setTestSubject] = useState('');
  const [testBody, setTestBody] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ mailboxes: SafeMailbox[] }>('/api/mailboxes');
      setMailboxes(res.mailboxes);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load mailboxes.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [refreshSignal]);

  const applyPreset = (preset: ProviderPreset) => {
    setProvider(preset);
    if (preset === 'gmail') {
      setForm((prev) => ({
        ...prev,
        smtp_host: 'smtp.gmail.com',
        smtp_port: 465,
        imap_host: 'imap.gmail.com',
        imap_port: 993,
        daily_limit: editing ? prev.daily_limit : 25,
      }));
    } else if (preset === 'spacemail') {
      setForm((prev) => ({
        ...prev,
        smtp_host: 'mail.spacemail.com',
        smtp_port: 465,
        imap_host: 'mail.spacemail.com',
        imap_port: 993,
        daily_limit: editing ? prev.daily_limit : 30,
      }));
    }
  };

  const openAdd = (initialPreset: ProviderPreset = 'gmail') => {
    setEditing(null);
    setProvider(initialPreset);
    setForm(
      initialPreset === 'spacemail'
        ? {
            ...EMPTY_MB,
            smtp_host: 'mail.spacemail.com',
            imap_host: 'mail.spacemail.com',
            daily_limit: 30,
          }
        : EMPTY_MB
    );
    setShowModal(true);
  };

  const openEdit = (mb: SafeMailbox) => {
    setEditing(mb);
    setProvider(detectProvider(mb.smtp_host));
    setForm({
      email: mb.email,
      display_name: mb.display_name,
      smtp_host: mb.smtp_host,
      smtp_port: mb.smtp_port,
      smtp_user: mb.smtp_user,
      smtp_pass: '',
      imap_host: mb.imap_host,
      imap_port: mb.imap_port,
      imap_user: mb.imap_user,
      imap_pass: '',
      daily_limit: mb.daily_limit,
      is_enabled: mb.is_enabled,
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    try {
      if (editing) {
        await apiFetch(`/api/mailboxes/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(form),
        });
        setBanner({ type: 'ok', text: `Updated mailbox ${form.email}.` });
      } else {
        await apiFetch('/api/mailboxes', {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            smtp_user: form.smtp_user || form.email,
            imap_user: form.imap_user || form.email,
            imap_pass: form.imap_pass || form.smtp_pass,
          }),
        });
        const label =
          provider === 'gmail' ? 'Personal Gmail' : provider === 'spacemail' ? 'SpaceMail' : 'SMTP/IMAP';
        setBanner({ type: 'ok', text: `Connected ${label} account ${form.email} with encrypted credentials.` });
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save mailbox.' });
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setBanner(null);
    try {
      const res = await apiFetch<{
        healthy: boolean;
        smtp: { ok: boolean; message: string };
        imap: { ok: boolean; message: string };
      }>(`/api/mailboxes/${id}/test`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'both' }),
      });
      setBanner({
        type: res.healthy ? 'ok' : 'err',
        text: `SMTP: ${res.smtp.message} · IMAP: ${res.imap.message}`,
      });
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Test failed.' });
    } finally {
      setTestingId(null);
    }
  };

  const openSendTestModal = (mb: SafeMailbox) => {
    setSendTestTarget(mb);
    setTestToEmail('');
    setTestSubject(`Quick check from ${mb.display_name || mb.email}`);
    setTestBody(
      `Hi,\n\nThis is a live outreach delivery test from ${mb.email} via GLIDE AI.\n\nIf it landed in Primary Inbox, your sender configuration is ready.`
    );
  };

  const handleSendTestEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sendTestTarget || !testToEmail.trim()) return;
    setSendingTest(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        `/api/mailboxes/${sendTestTarget.id}/send-test`,
        {
          method: 'POST',
          body: JSON.stringify({
            toEmail: testToEmail.trim(),
            subject: testSubject.trim(),
            bodyText: testBody.trim(),
          }),
        }
      );
      setBanner({ type: 'ok', text: res.message });
      setSendTestTarget(null);
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to send test email.' });
    } finally {
      setSendingTest(false);
    }
  };

  const handleToggleEnabled = async (mb: SafeMailbox) => {
    setBanner(null);
    try {
      await apiFetch(`/api/mailboxes/${mb.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_enabled: !mb.is_enabled }),
      });
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update mailbox status.' });
    }
  };

  const handleDelete = async (id: string) => {
    setBanner(null);
    try {
      await apiFetch(`/api/mailboxes/${id}`, { method: 'DELETE' });
      setBanner({ type: 'ok', text: 'Mailbox removed and detached from campaigns.' });
      await load();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to delete mailbox.' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">
            Sending Mailboxes (Personal Gmail, SpaceMail & SMTP)
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Connect personal Gmail accounts (via 16-char Google App Password), SpaceMail, or custom SMTP/IMAP mailboxes for autonomous outreach and reply detection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={() => openAdd('gmail')}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg flex items-center gap-2 whitespace-nowrap"
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Connect Personal Gmail</span>
          </button>
          <button
            onClick={() => openAdd('spacemail')}
            className="px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg flex items-center gap-2 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Connect SpaceMail / SMTP</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-lg border flex items-center justify-between gap-4 ${
            banner.type === 'ok'
              ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-950/30 border-rose-500/30 text-rose-300'
          }`}
        >
          <span>{banner.text}</span>
          <button onClick={() => setBanner(null)} className="text-slate-400 hover:text-white shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : mailboxes.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <p className="text-sm text-slate-300 font-medium">No sending mailboxes connected yet</p>
            <p className="text-xs text-slate-500 mt-1 max-w-lg mx-auto">
              Connect your personal Gmail account with an App Password or add a SpaceMail / custom SMTP mailbox to send campaigns, schedule follow-ups, and detect replies.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                onClick={() => openAdd('gmail')}
                className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
              >
                Connect Personal Gmail
              </button>
              <button
                onClick={() => openAdd('spacemail')}
                className="px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
              >
                Connect SpaceMail Account
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 font-medium">Mailbox</th>
                  <th className="py-3 px-3 font-medium">Provider</th>
                  <th className="py-3 px-3 font-medium">SMTP / IMAP Hosts</th>
                  <th className="py-3 px-3 font-medium">Daily Usage</th>
                  <th className="py-3 px-3 font-medium text-right">Total Sent</th>
                  <th className="py-3 px-3 font-medium">Health</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {mailboxes.map((mb) => {
                  const prov = detectProvider(mb.smtp_host);
                  return (
                    <tr key={mb.id} className="hover:bg-slate-900/40">
                      <td className="py-3 px-4">
                        <div className="text-white font-mono">{mb.email}</div>
                        <div className="text-slate-500">{mb.display_name || 'Sender'}</div>
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-block text-[11px] font-medium px-2 py-0.5 rounded border ${
                            prov === 'gmail'
                              ? 'bg-blue-950/50 border-blue-500/30 text-blue-300'
                              : prov === 'spacemail'
                              ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                              : 'bg-slate-900 border-slate-700 text-slate-300'
                          }`}
                        >
                          {prov === 'gmail' ? 'Personal Gmail' : prov === 'spacemail' ? 'SpaceMail' : 'Custom SMTP'}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-400">
                        <div>SMTP {mb.smtp_host}:{mb.smtp_port}</div>
                        <div>IMAP {mb.imap_host}:{mb.imap_port}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-mono tabular-nums text-slate-200">
                          {mb.sent_today} / {mb.daily_limit}
                        </div>
                        <div className="w-24 h-1.5 bg-slate-800 rounded mt-1 overflow-hidden">
                          <div
                            className="h-full bg-blue-500"
                            style={{ width: `${Math.min(100, (mb.sent_today / Math.max(1, mb.daily_limit)) * 100)}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">{mb.total_sent}</td>
                      <td className="py-3 px-3">
                        <span
                          className={`capitalize font-medium ${
                            mb.health_status === 'healthy'
                              ? 'text-emerald-400'
                              : mb.health_status === 'error'
                              ? 'text-rose-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {mb.health_status}
                        </span>
                        {mb.last_error && (
                          <div className="text-[11px] text-rose-400/80 max-w-[200px] truncate" title={mb.last_error}>
                            {mb.last_error}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <button
                          onClick={() => handleToggleEnabled(mb)}
                          className={`text-xs font-medium ${mb.is_enabled ? 'text-emerald-400' : 'text-slate-500'}`}
                        >
                          {mb.is_enabled ? 'Enabled' : 'Disabled'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3">
                          <button
                            onClick={() => handleTest(mb.id)}
                            disabled={testingId === mb.id}
                            className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                            title="Verify SMTP & IMAP authentication"
                          >
                            {testingId === mb.id ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            <span>Test</span>
                          </button>
                          <button
                            onClick={() => openSendTestModal(mb)}
                            className="text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1"
                            title="Send a real test email from this mailbox"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>Send Test</span>
                          </button>
                          <button onClick={() => openEdit(mb)} className="text-slate-300 hover:text-white">
                            Edit
                          </button>
                          <button onClick={() => handleDelete(mb.id)} className="text-slate-500 hover:text-rose-400">
                            <Trash2 className="w-3.5 h-3.5" />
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

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                {editing ? 'Edit Sending Mailbox' : 'Connect Sending Mailbox'}
              </h2>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs">
              <button
                type="button"
                onClick={() => applyPreset('gmail')}
                className={`py-2 px-3 rounded-lg border font-medium transition ${
                  provider === 'gmail'
                    ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                    : 'bg-[#060913] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Personal Gmail
              </button>
              <button
                type="button"
                onClick={() => applyPreset('spacemail')}
                className={`py-2 px-3 rounded-lg border font-medium transition ${
                  provider === 'spacemail'
                    ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                    : 'bg-[#060913] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                SpaceMail
              </button>
              <button
                type="button"
                onClick={() => applyPreset('custom')}
                className={`py-2 px-3 rounded-lg border font-medium transition ${
                  provider === 'custom'
                    ? 'bg-slate-700/40 border-slate-500 text-white'
                    : 'bg-[#060913] border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Custom SMTP/IMAP
              </button>
            </div>

            {provider === 'gmail' && (
              <div className="bg-blue-950/25 border border-blue-500/30 rounded-lg p-3.5 text-xs space-y-1.5 text-slate-300">
                <div className="flex items-center gap-2 font-semibold text-blue-300">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Personal Gmail Setup (Works 24/7 with Campaigns, Follow-ups & Reply Monitoring)</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-slate-300/90 leading-relaxed">
                  <li>
                    Enable <strong className="text-white">2-Step Verification</strong> in your Google Account Security settings.
                  </li>
                  <li>
                    Generate a 16-character <strong className="text-white">Google App Password</strong> at{' '}
                    <span className="font-mono text-blue-300">myaccount.google.com/apppasswords</span> (do not use your regular Gmail password).
                  </li>
                  <li>
                    Keep daily limit around <strong className="text-white">15–30 emails/day</strong> initially (Google caps personal <span className="font-mono">@gmail.com</span> at ~500/day and flags sudden cold-email spikes).
                  </li>
                </ol>
              </div>
            )}

            <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Email Address *</label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder={provider === 'gmail' ? 'yourname@gmail.com' : 'outreach@glidemedia.co'}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Sender Display Name</label>
                <input
                  value={form.display_name}
                  onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                  placeholder="Nouman · GLIDE Media"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">SMTP Host</label>
                <input
                  required
                  value={form.smtp_host}
                  onChange={(e) => {
                    const nextHost = e.target.value;
                    setForm({ ...form, smtp_host: nextHost });
                    setProvider(detectProvider(nextHost));
                  }}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">SMTP Port (465 SSL / 587 STARTTLS)</label>
                <input
                  type="number"
                  required
                  value={form.smtp_port}
                  onChange={(e) => setForm({ ...form, smtp_port: Number(e.target.value) })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">SMTP Username</label>
                <input
                  value={form.smtp_user}
                  onChange={(e) => setForm({ ...form, smtp_user: e.target.value })}
                  placeholder="Defaults to email address"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  {editing
                    ? provider === 'gmail'
                      ? 'New Google App Password (leave blank to keep)'
                      : 'New SMTP Password (leave blank to keep)'
                    : provider === 'gmail'
                    ? 'Google 16-Char App Password *'
                    : 'SMTP Password *'}
                </label>
                <input
                  type="password"
                  required={!editing}
                  value={form.smtp_pass}
                  onChange={(e) => setForm({ ...form, smtp_pass: e.target.value })}
                  placeholder={editing ? '••••••••' : provider === 'gmail' ? 'abcd efgh ijkl mnop' : 'Mailbox password'}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">IMAP Host</label>
                <input
                  required
                  value={form.imap_host}
                  onChange={(e) => setForm({ ...form, imap_host: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">IMAP Port (993 SSL)</label>
                <input
                  type="number"
                  required
                  value={form.imap_port}
                  onChange={(e) => setForm({ ...form, imap_port: Number(e.target.value) })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">IMAP Username</label>
                <input
                  value={form.imap_user}
                  onChange={(e) => setForm({ ...form, imap_user: e.target.value })}
                  placeholder="Defaults to email address"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  {editing ? 'New IMAP Password (optional)' : 'IMAP Password (defaults to SMTP / App password)'}
                </label>
                <input
                  type="password"
                  value={form.imap_pass}
                  onChange={(e) => setForm({ ...form, imap_pass: e.target.value })}
                  placeholder={editing ? '••••••••' : 'Same as App/SMTP password if blank'}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Daily Sending Limit (Warm-Up Safe Cap)</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={form.daily_limit}
                  onChange={(e) => setForm({ ...form, daily_limit: Number(e.target.value) })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.is_enabled}
                    onChange={(e) => setForm({ ...form, is_enabled: e.target.checked })}
                  />
                  <span>Enable for campaign sending & IMAP polling</span>
                </label>
              </div>
              <div className="sm:col-span-2 flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg">
                  {editing ? 'Save Mailbox' : 'Encrypt & Connect'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {sendTestTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Send Test Email from {sendTestTarget.email}
              </h2>
              <button onClick={() => setSendTestTarget(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendTestEmail} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Recipient Email *</label>
                <input
                  type="email"
                  required
                  value={testToEmail}
                  onChange={(e) => setTestToEmail(e.target.value)}
                  placeholder="your-other-inbox@gmail.com"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Subject</label>
                <input
                  required
                  value={testSubject}
                  onChange={(e) => setTestSubject(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Plain-Text Body</label>
                <textarea
                  rows={4}
                  required
                  value={testBody}
                  onChange={(e) => setTestBody(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSendTestTarget(null)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingTest}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  {sendingTest ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{sendingTest ? 'Sending...' : 'Send Test Email'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
