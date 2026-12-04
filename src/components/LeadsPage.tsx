import React, { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import {
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { Campaign, Lead, LeadResearch } from '../types.ts';

interface LeadsPageProps {
  refreshSignal: number;
}

const TIMEZONE_OPTIONS = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
];

const EMPTY_LEAD = {
  first_name: '',
  last_name: '',
  email: '',
  company_name: '',
  website: '',
  industry: 'HVAC',
  location: '',
  country: 'US',
  timezone: 'America/New_York',
  phone: '',
  custom_notes: '',
};

export function LeadsPage({ refreshSignal }: LeadsPageProps) {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [assignCampaignId, setAssignCampaignId] = useState('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Add/Edit modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [form, setForm] = useState(EMPTY_LEAD);
  const [saving, setSaving] = useState(false);

  // CSV Import modal
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvRows, setCsvRows] = useState<Array<Record<string, string>>>([]);
  const [csvCampaignId, setCsvCampaignId] = useState('');
  const [importing, setImporting] = useState(false);

  // Research Drawer
  const [activeResearchLead, setActiveResearchLead] = useState<Lead | null>(null);
  const [researchReport, setResearchReport] = useState<LeadResearch | null>(null);
  const [loadingResearch, setLoadingResearch] = useState(false);
  const [runningResearchId, setRunningResearchId] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [lRes, cRes] = await Promise.all([
        apiFetch<{ leads: Lead[] }>('/api/leads'),
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
      ]);
      setLeads(lRes.leads);
      setCampaigns(cRes.campaigns);
      if (cRes.campaigns.length > 0 && !assignCampaignId) {
        setAssignCampaignId(cRes.campaigns[0].id);
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load leads.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [refreshSignal]);

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (statusFilter === 'researched' && l.research_status !== 'completed') return false;
      if (statusFilter === 'pending_research' && l.research_status !== 'pending') return false;
      if (statusFilter === 'interested' && !['interested', 'replied'].includes(l.outreach_status)) return false;
      if (!q) return true;
      return [l.first_name, l.last_name, l.email, l.company_name, l.industry, l.location, l.website]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [leads, search, statusFilter]);

  const openAddModal = () => {
    setEditingLead(null);
    setForm(EMPTY_LEAD);
    setShowAddModal(true);
  };

  const openEditModal = (lead: Lead) => {
    setEditingLead(lead);
    setForm({
      first_name: lead.first_name,
      last_name: lead.last_name,
      email: lead.email,
      company_name: lead.company_name,
      website: lead.website,
      industry: lead.industry,
      location: lead.location,
      country: lead.country,
      timezone: lead.timezone,
      phone: lead.phone,
      custom_notes: lead.custom_notes,
    });
    setShowAddModal(true);
  };

  const handleSaveLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      if (editingLead) {
        await apiFetch(`/api/leads/${editingLead.id}`, {
          method: 'PATCH',
          body: JSON.stringify(form),
        });
        setBanner({ type: 'ok', text: `Updated ${form.email}.` });
      } else {
        await apiFetch('/api/leads', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        setBanner({
          type: 'ok',
          text: form.website
            ? `Added ${form.email} and queued Crawl4AI prospect research.`
            : `Added ${form.email}.`,
        });
      }
      setShowAddModal(false);
      await loadData();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLead = async (id: string) => {
    try {
      await apiFetch(`/api/leads/${id}`, { method: 'DELETE' });
      setLeads((prev) => prev.filter((l) => l.id !== id));
      setSelectedIds((prev) => prev.filter((sid) => sid !== id));
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

  const handleCsvFile = (file: File) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (res) => {
        const normalized = res.data.map((r) => {
          const get = (...keys: string[]) => {
            for (const k of Object.keys(r)) {
              if (keys.includes(k.trim().toLowerCase())) return (r[k] || '').trim();
            }
            return '';
          };
          return {
            first_name: get('first_name', 'first name', 'firstname', 'first'),
            last_name: get('last_name', 'last name', 'lastname', 'last'),
            email: get('email', 'email address', 'e-mail', 'work email'),
            company_name: get('company_name', 'company name', 'company', 'business'),
            website: get('website', 'url', 'domain', 'site'),
            industry: get('industry', 'trade', 'niche', 'category'),
            location: get('location', 'city', 'state', 'area'),
            country: get('country') || 'US',
            timezone: get('timezone', 'tz') || 'America/New_York',
            phone: get('phone', 'telephone', 'mobile'),
            custom_notes: get('custom_notes', 'notes'),
          };
        });
        setCsvRows(normalized.filter((r) => r.email));
      },
    });
  };

  const handleImportCsv = async () => {
    setImporting(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ createdCount: number; duplicateCount: number; invalidCount: number }>(
        '/api/leads/import',
        {
          method: 'POST',
          body: JSON.stringify({ rows: csvRows, campaignId: csvCampaignId || undefined }),
        }
      );
      setShowCsvModal(false);
      setCsvRows([]);
      setBanner({
        type: 'ok',
        text: `Imported ${res.createdCount} leads (${res.duplicateCount} duplicates skipped). Research jobs queued.`,
      });
      await loadData();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'CSV import failed.' });
    } finally {
      setImporting(false);
    }
  };

  const handleAssignToCampaign = async () => {
    if (!assignCampaignId || selectedIds.length === 0) return;
    try {
      const res = await apiFetch<{ added: number }>(`/api/campaigns/${assignCampaignId}/leads`, {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedIds }),
      });
      setBanner({ type: 'ok', text: `Enrolled ${res.added} lead(s) into campaign.` });
      setSelectedIds([]);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Campaign assignment failed.' });
    }
  };

  const openResearchDrawer = async (lead: Lead) => {
    setActiveResearchLead(lead);
    setResearchReport(null);
    setLoadingResearch(true);
    try {
      const res = await apiFetch<{ lead: Lead; research: LeadResearch | null }>(`/api/leads/${lead.id}/research`);
      setResearchReport(res.research);
    } catch {
      setResearchReport(null);
    } finally {
      setLoadingResearch(false);
    }
  };

  const runResearchNow = async (leadId: string) => {
    setRunningResearchId(leadId);
    setBanner(null);
    try {
      const res = await apiFetch<{ research: LeadResearch }>(`/api/leads/${leadId}/research`, {
        method: 'POST',
      });
      setResearchReport(res.research);
      setBanner({ type: 'ok', text: 'Crawl4AI website research completed.' });
      await loadData();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Research failed.' });
    } finally {
      setRunningResearchId(null);
    }
  };

  const toggleAll = () => {
    if (selectedIds.length === filteredLeads.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredLeads.map((l) => l.id));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Leads & Prospect Intelligence</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Supply target home-service leads manually or via CSV. Crawl4AI and Gemini research each website automatically.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowCsvModal(true)}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-slate-300" />
            <span>Import CSV</span>
          </button>
          <button
            onClick={openAddModal}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Lead</span>
          </button>
        </div>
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

      {/* Search, Segmented Filter & Bulk Campaign Assign */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-72">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, company, email, city..."
              className="w-full bg-[#0B101E] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg">
            {[
              { id: 'all', label: 'All' },
              { id: 'researched', label: 'Researched' },
              { id: 'pending_research', label: 'Pending Research' },
              { id: 'interested', label: 'Replied / Interested' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  statusFilter === tab.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-300 font-mono tabular-nums">{selectedIds.length} selected</span>
            <select
              value={assignCampaignId}
              onChange={(e) => setAssignCampaignId(e.target.value)}
              className="bg-[#0B101E] border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              onClick={handleAssignToCampaign}
              disabled={!assignCampaignId}
              className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <Send className="w-3 h-3" />
              <span>Assign to Campaign</span>
            </button>
          </div>
        )}
      </div>

      {/* Leads Table */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : filteredLeads.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <p className="text-sm text-slate-300 font-medium">No leads match your view</p>
            <p className="text-xs text-slate-500 mt-1">
              Add a local home-service business manually or import a CSV spreadsheet to trigger automated Crawl4AI research.
            </p>
            <button
              onClick={openAddModal}
              className="mt-4 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
            >
              Add First Lead
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 w-10">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === filteredLeads.length && filteredLeads.length > 0}
                      onChange={toggleAll}
                      className="rounded border-slate-700 bg-slate-900"
                    />
                  </th>
                  <th className="py-3 px-3 font-medium">Prospect</th>
                  <th className="py-3 px-3 font-medium">Company & Trade</th>
                  <th className="py-3 px-3 font-medium">Location & TZ</th>
                  <th className="py-3 px-3 font-medium">Research</th>
                  <th className="py-3 px-3 font-medium">Outreach</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredLeads.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-900/40 transition-colors">
                    <td className="py-3 px-4">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(l.id)}
                        onChange={() =>
                          setSelectedIds((prev) =>
                            prev.includes(l.id) ? prev.filter((x) => x !== l.id) : [...prev, l.id]
                          )
                        }
                        className="rounded border-slate-700 bg-slate-900"
                      />
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-slate-100 font-medium">
                        {`${l.first_name} ${l.last_name}`.trim() || l.email}
                      </div>
                      <div className="text-slate-400 font-mono text-[11px]">{l.email}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-slate-200">{l.company_name || '—'}</div>
                      <div className="text-slate-500 flex items-center gap-1.5 mt-0.5">
                        <span>{l.industry || 'Home Services'}</span>
                        {l.website && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[160px] text-blue-400">{l.website.replace(/^https?:\/\//, '')}</span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-400">
                      <div>{[l.location, l.country].filter(Boolean).join(', ') || l.country}</div>
                      <div className="text-[11px] font-mono text-slate-500">{l.timezone}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2.5">
                        <button
                          onClick={() => openResearchDrawer(l)}
                          className={`text-xs font-medium hover:underline whitespace-nowrap ${
                            l.research_status === 'completed'
                              ? 'text-emerald-400'
                              : l.research_status === 'failed'
                              ? 'text-rose-400'
                              : l.research_status === 'researching'
                              ? 'text-blue-400'
                              : 'text-slate-400'
                          }`}
                        >
                          {l.research_status === 'completed'
                            ? 'View Report'
                            : l.research_status === 'researching'
                            ? 'Crawling...'
                            : l.research_status === 'failed'
                            ? 'Failed'
                            : l.website
                            ? 'Pending'
                            : 'No Website'}
                        </button>
                        {l.website && (l.research_status === 'pending' || l.research_status === 'failed') && (
                          <button
                            onClick={() => runResearchNow(l.id)}
                            disabled={runningResearchId === l.id}
                            className="text-xs font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50 whitespace-nowrap"
                          >
                            {runningResearchId === l.id ? 'Running...' : 'Run'}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 capitalize text-slate-300">{l.outreach_status.replace(/_/g, ' ')}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <button
                          onClick={() => openEditModal(l)}
                          className="text-slate-400 hover:text-white"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => handleDeleteLead(l.id)}
                          className="text-slate-500 hover:text-rose-400"
                          aria-label="Delete lead"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Lead Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-base font-semibold text-white">
                {editingLead ? 'Edit Lead Record' : 'Add Prospect Lead'}
              </h2>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveLead} className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">First Name</label>
                <input
                  value={form.first_name}
                  onChange={(e) => setForm({ ...form, first_name: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Last Name</label>
                <input
                  value={form.last_name}
                  onChange={(e) => setForm({ ...form, last_name: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Email *</label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  placeholder="owner@summithvac.com"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Company Name</label>
                <input
                  value={form.company_name}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  placeholder="Summit Heating & Cooling"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Website URL (triggers Crawl4AI)</label>
                <input
                  value={form.website}
                  onChange={(e) => setForm({ ...form, website: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  placeholder="https://summithvac.com"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Industry</label>
                <input
                  value={form.industry}
                  onChange={(e) => setForm({ ...form, industry: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  placeholder="HVAC / Plumbing / Roofing / Electrical"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Location (City/Region)</label>
                <input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  placeholder="Austin, TX"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Country</label>
                <select
                  value={form.country}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      country: e.target.value,
                      timezone: e.target.value === 'UK' ? 'Europe/London' : form.timezone,
                    })
                  }
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  <option value="US">United States (US)</option>
                  <option value="UK">United Kingdom (UK)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Recipient IANA Timezone</label>
                <select
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Phone</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-slate-400 mb-1">Custom Notes</label>
                <textarea
                  rows={2}
                  value={form.custom_notes}
                  onChange={(e) => setForm({ ...form, custom_notes: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="sm:col-span-2 flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg"
                >
                  {saving ? 'Saving...' : editingLead ? 'Save Changes' : 'Add Lead & Queue Research'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Bulk Import Leads (CSV)</h2>
              <button onClick={() => setShowCsvModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Upload a CSV containing columns such as <code className="text-slate-200">first_name</code>,{' '}
              <code className="text-slate-200">last_name</code>, <code className="text-slate-200">email</code>,{' '}
              <code className="text-slate-200">company_name</code>, <code className="text-slate-200">website</code>,{' '}
              <code className="text-slate-200">industry</code>, <code className="text-slate-200">location</code>,{' '}
              <code className="text-slate-200">country</code>, <code className="text-slate-200">timezone</code>.
              Duplicates are automatically skipped.
            </p>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => e.target.files?.[0] && handleCsvFile(e.target.files[0])}
              className="block w-full text-xs text-slate-300 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-slate-800 file:text-white hover:file:bg-slate-700"
            />
            {csvRows.length > 0 && (
              <div className="border border-slate-800 rounded-lg p-3 text-xs space-y-2">
                <div className="text-emerald-400 font-medium">
                  Parsed {csvRows.length} valid lead rows ready to import.
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Optionally Assign to Campaign</label>
                  <select
                    value={csvCampaignId}
                    onChange={(e) => setCsvCampaignId(e.target.value)}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="">Do not assign yet</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => setShowCsvModal(false)}
                className="px-4 py-2 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                disabled={csvRows.length === 0 || importing}
                onClick={handleImportCsv}
                className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg"
              >
                {importing ? 'Importing...' : `Import ${csvRows.length} Leads`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Research Intelligence Drawer */}
      {activeResearchLead && (
        <div className="fixed inset-0 z-50 bg-black/60 flex justify-end">
          <div className="bg-[#0B101E] border-l border-slate-800 w-full max-w-2xl h-full overflow-y-auto p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div>
                <h2 className="text-base font-semibold text-white">
                  {activeResearchLead.company_name || activeResearchLead.email}
                </h2>
                <div className="text-xs text-slate-400 mt-1 flex items-center gap-2">
                  <span>{activeResearchLead.industry || 'Home Services'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeResearchLead.location || activeResearchLead.country}</span>
                  {activeResearchLead.website && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-blue-400">{activeResearchLead.website}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {activeResearchLead.website && (
                  <button
                    onClick={() => runResearchNow(activeResearchLead.id)}
                    disabled={runningResearchId === activeResearchLead.id}
                    className="px-3 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>
                      {runningResearchId === activeResearchLead.id ? 'Crawling Website...' : 'Run Crawl4AI Research'}
                    </span>
                  </button>
                )}
                <button
                  onClick={() => setActiveResearchLead(null)}
                  className="p-1.5 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {loadingResearch ? (
              <div className="py-12 text-center text-xs text-slate-400">Loading research report...</div>
            ) : !researchReport ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-sm text-slate-300">No Crawl4AI research report generated yet.</p>
                <p className="text-xs text-slate-500">
                  {activeResearchLead.website
                    ? 'Click "Run Crawl4AI Research" to discover pages, extract business content, and generate verified personalization angles.'
                    : 'Add a website URL to this lead first to enable website research.'}
                </p>
              </div>
            ) : (
              <div className="space-y-5 text-xs">
                <div className="flex items-center justify-between text-slate-400 pb-3 border-b border-slate-800/60">
                  <span>Research Confidence Score</span>
                  <span className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                    {researchReport.confidence_score} / 100
                  </span>
                </div>

                <div>
                  <h3 className="font-semibold text-slate-200 mb-1.5">Company Overview</h3>
                  <p className="text-slate-300 leading-relaxed">{researchReport.company_overview}</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-800/60">
                  <div>
                    <h3 className="font-semibold text-slate-200 mb-1.5">Main Services</h3>
                    <ul className="space-y-1 text-slate-300 list-disc list-inside">
                      {researchReport.main_services.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-200 mb-1.5">Target Audience & Positioning</h3>
                    <p className="text-slate-300 leading-relaxed">{researchReport.target_audience}</p>
                    <p className="text-slate-400 mt-1 leading-relaxed">{researchReport.business_positioning}</p>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-800/60">
                  <div className="flex items-center justify-between mb-1.5">
                    <h3 className="font-semibold text-white">AI Recommended Copy Framework</h3>
                    <span className="font-mono text-xs font-semibold text-blue-400">
                      Variant {researchReport.recommended_framework || 'A'}
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">
                    {researchReport.recommended_reason ||
                      'Matched to the strongest verified bottleneck and operational trigger on their website.'}
                  </p>
                </div>

                {researchReport.bottleneck_hypotheses?.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/60">
                    <h3 className="font-semibold text-amber-400 mb-1.5">Diagnosed Bottlenecks & Lead-Leak Risks</h3>
                    <ul className="space-y-1 text-slate-300 list-disc list-inside">
                      {researchReport.bottleneck_hypotheses.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-800/60">
                  <h3 className="font-semibold text-emerald-400 mb-1.5">Verified Facts (Observed Directly)</h3>
                  <ul className="space-y-1 text-slate-300 list-disc list-inside">
                    {researchReport.verified_facts.map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                </div>

                <div className="pt-2 border-t border-slate-800/60">
                  <h3 className="font-semibold text-blue-400 mb-1.5">Personalization Angles & Opportunities</h3>
                  <ul className="space-y-1.5 text-slate-300 list-disc list-inside">
                    {researchReport.personalization_angles.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                    {researchReport.opportunities.map((o, i) => (
                      <li key={`opp-${i}`} className="text-slate-400">{o}</li>
                    ))}
                  </ul>
                </div>

                {researchReport.unknown_fields.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/60">
                    <h3 className="font-semibold text-amber-400 mb-1.5">Unverified / Unknown Details</h3>
                    <ul className="space-y-1 text-slate-400 list-disc list-inside">
                      {researchReport.unknown_fields.map((u, i) => (
                        <li key={i}>{u}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-800/60">
                  <h3 className="font-semibold text-slate-200 mb-1.5">Crawled Source URLs</h3>
                  <div className="space-y-1">
                    {researchReport.source_urls.map((u, i) => (
                      <div key={i} className="flex items-center gap-1.5 text-blue-400 font-mono text-[11px] truncate">
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        <span className="truncate">{u}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
