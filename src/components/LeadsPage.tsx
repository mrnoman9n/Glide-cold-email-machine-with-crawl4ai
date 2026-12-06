import React, { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  Globe,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { Campaign, Lead, LeadDetailResponse } from '../types.ts';

interface LeadsPageProps {
  refreshSignal: number;
}

type LeadDrawerTab = 'overview' | 'research' | 'generated' | 'sent' | 'activity' | 'replies';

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

  // 6-Tab Lead Detail Drawer
  const [activeLead, setActiveLead] = useState<Lead | null>(null);
  const [leadDetail, setLeadDetail] = useState<LeadDetailResponse | null>(null);
  const [drawerTab, setDrawerTab] = useState<LeadDrawerTab>('overview');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [runningResearchId, setRunningResearchId] = useState<string | null>(null);
  const [actingEmailId, setActingEmailId] = useState<string | null>(null);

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
    if (activeLead) {
      loadLeadDetail(activeLead.id);
    }
  }, [refreshSignal]);

  const loadLeadDetail = async (leadId: string) => {
    setLoadingDetail(true);
    try {
      const detail = await apiFetch<LeadDetailResponse>(`/api/leads/${leadId}/detail`);
      setLeadDetail(detail);
      setActiveLead(detail.lead);
    } catch {
      setLeadDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  };

  const openLeadDrawer = async (lead: Lead, initialTab: LeadDrawerTab = 'overview') => {
    setActiveLead(lead);
    setDrawerTab(initialTab);
    await loadLeadDetail(lead.id);
  };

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
            ? `Added ${form.email} and started automatic Crawl4AI prospect research.`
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
      if (activeLead?.id === id) {
        setActiveLead(null);
        setLeadDetail(null);
      }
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
        text: `Imported ${res.createdCount} leads (${res.duplicateCount} duplicates skipped). Autonomous research & outreach queued.`,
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
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s) into campaign. Autonomous research & outreach pipeline triggered.`,
      });
      setSelectedIds([]);
      await loadData();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Campaign assignment failed.' });
    }
  };

  const runResearchNow = async (leadId: string) => {
    setRunningResearchId(leadId);
    setBanner(null);
    try {
      await apiFetch(`/api/leads/${leadId}/research`, {
        method: 'POST',
      });
      setBanner({ type: 'ok', text: 'Crawl4AI website research completed.' });
      await loadData();
      if (activeLead?.id === leadId) {
        await loadLeadDetail(leadId);
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Research failed.' });
    } finally {
      setRunningResearchId(null);
    }
  };

  const handleApproveEmail = async (emailId: string, action: 'approve' | 'reject') => {
    if (!activeLead) return;
    setActingEmailId(emailId);
    try {
      await apiFetch(`/api/emails/${emailId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadLeadDetail(activeLead.id);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setActingEmailId(null);
    }
  };

  const toggleAll = () => {
    if (selectedIds.length === filteredLeads.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredLeads.map((l) => l.id));
    }
  };

  const groupedVariations = useMemo(() => {
    if (!leadDetail?.variations.length) return [];
    const byStep = new Map<number, typeof leadDetail.variations>();
    for (const v of leadDetail.variations) {
      const arr = byStep.get(v.step_number) || [];
      arr.push(v);
      byStep.set(v.step_number, arr);
    }
    return Array.from(byStep.entries()).sort((a, b) => a[0] - b[0]);
  }, [leadDetail?.variations]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Leads & Prospect Intelligence</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Leads with websites are researched automatically via Crawl4AI & Gemini and reused across campaigns.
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
            <button
              onClick={async () => {
                setBanner({ type: 'ok', text: `Triggering Crawl4AI research for ${selectedIds.length} selected lead(s)...` });
                try {
                  let successCount = 0;
                  for (const id of selectedIds) {
                    const l = leads.find((item) => item.id === id);
                    if (l && l.website) {
                      await apiFetch(`/api/leads/${id}/research`, { method: 'POST' });
                      successCount++;
                    }
                  }
                  setBanner({ type: 'ok', text: `Successfully completed research for ${successCount} lead(s).` });
                  await loadData();
                } catch (err) {
                  setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk research failed.' });
                }
              }}
              className="px-3 py-1.5 text-xs font-medium bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/40 text-emerald-200 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <Globe className="w-3 h-3 text-emerald-300" />
              <span>Research Selected</span>
            </button>
            <button
              onClick={async () => {
                if (!window.confirm(`Are you sure you want to delete ${selectedIds.length} selected lead(s)?`)) return;
                try {
                  for (const id of selectedIds) {
                    await apiFetch(`/api/leads/${id}`, { method: 'DELETE' });
                  }
                  setLeads((prev) => prev.filter((l) => !selectedIds.includes(l.id)));
                  setSelectedIds([]);
                  setBanner({ type: 'ok', text: `Successfully deleted selected leads.` });
                } catch (err) {
                  setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk delete failed.' });
                }
              }}
              className="px-3 py-1.5 text-xs font-medium bg-rose-950/80 hover:bg-rose-900 border border-rose-500/40 text-rose-200 rounded-lg flex items-center gap-1.5 whitespace-nowrap"
            >
              <Trash2 className="w-3 h-3 text-rose-300" />
              <span>Delete Selected</span>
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
                  <tr
                    key={l.id}
                    onClick={() => openLeadDrawer(l, 'overview')}
                    className="hover:bg-slate-900/40 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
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
                            <span className="truncate max-w-[160px] text-blue-400">
                              {l.website.replace(/^https?:\/\//, '')}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-400">
                      <div>{[l.location, l.country].filter(Boolean).join(', ') || l.country}</div>
                      <div className="text-[11px] font-mono text-slate-500">{l.timezone}</div>
                    </td>
                    <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-2.5">
                        <button
                          onClick={() => openLeadDrawer(l, 'research')}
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
                    <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-3">
                        <button
                          onClick={() => openLeadDrawer(l, 'overview')}
                          className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect</span>
                        </button>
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

      {/* 6-Tab Slide-Over Lead Detail Drawer */}
      {activeLead && (
        <div className="fixed inset-0 z-50 bg-black/65 flex justify-end">
          <div className="bg-[#0B101E] border-l border-slate-800 w-full max-w-3xl h-full overflow-y-auto p-6 space-y-5 text-xs">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div>
                <h2 className="text-base font-semibold text-white">
                  {activeLead.company_name || `${activeLead.first_name} ${activeLead.last_name}`.trim() || activeLead.email}
                </h2>
                <div className="text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-slate-300">{activeLead.email}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeLead.industry || 'Home Services'}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{activeLead.timezone}</span>
                  {activeLead.website && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-blue-400">{activeLead.website}</span>
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeLead.website && (
                  <button
                    onClick={() => runResearchNow(activeLead.id)}
                    disabled={runningResearchId === activeLead.id}
                    className="px-3 py-1.5 font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>
                      {runningResearchId === activeLead.id ? 'Crawling...' : 'Re-Research Site'}
                    </span>
                  </button>
                )}
                <button
                  onClick={() => {
                    setActiveLead(null);
                    setLeadDetail(null);
                  }}
                  className="p-1.5 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 6-Tab Navigation */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#060913] border border-slate-800 rounded-lg">
              {(
                [
                  { id: 'overview', label: 'Overview' },
                  { id: 'research', label: 'Research' },
                  { id: 'generated', label: `Generated Emails (${leadDetail?.variations.length ?? 0})` },
                  { id: 'sent', label: `Sent History (${leadDetail?.scheduledEmails.length ?? 0})` },
                  { id: 'activity', label: `Timeline (${leadDetail?.activityLogs.length ?? 0})` },
                  { id: 'replies', label: `Replies (${leadDetail?.conversations.length ?? 0})` },
                ] as Array<{ id: LeadDrawerTab; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setDrawerTab(tab.id)}
                  className={`px-3 py-1.5 font-medium rounded-md transition-colors whitespace-nowrap ${
                    drawerTab === tab.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {loadingDetail && !leadDetail ? (
              <div className="py-12 text-center text-slate-400">Loading prospect dossier...</div>
            ) : !leadDetail ? (
              <div className="py-12 text-center text-slate-400">Unable to load prospect details.</div>
            ) : (
              <>
                {drawerTab === 'overview' && (
                  <div className="space-y-5">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border border-slate-800/80 bg-[#060913] rounded-lg p-4">
                      <div>
                        <div className="text-slate-500">Contact</div>
                        <div className="text-white font-medium mt-0.5">
                          {`${leadDetail.lead.first_name} ${leadDetail.lead.last_name}`.trim() || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Research Status</div>
                        <div className="capitalize text-slate-200 mt-0.5">
                          {leadDetail.lead.research_status.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Outreach Status</div>
                        <div className="capitalize text-slate-200 mt-0.5">
                          {leadDetail.lead.outreach_status.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Location</div>
                        <div className="text-slate-200 mt-0.5">
                          {[leadDetail.lead.location, leadDetail.lead.country].filter(Boolean).join(', ') || '—'}
                        </div>
                      </div>
                    </div>

                    {leadDetail.lead.custom_notes && (
                      <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-4">
                        <div className="text-slate-400 font-medium mb-1">Custom Notes</div>
                        <p className="text-slate-300 leading-relaxed">{leadDetail.lead.custom_notes}</p>
                      </div>
                    )}

                    <div className="space-y-2.5">
                      <h3 className="font-semibold text-white">Campaign Enrollments</h3>
                      {leadDetail.campaignLeads.length === 0 ? (
                        <div className="border border-slate-800/70 rounded-lg p-6 text-center text-slate-400">
                          Not enrolled in any campaign yet.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-lg bg-[#060913]">
                          {leadDetail.campaignLeads.map((cl) => (
                            <div key={cl.id} className="p-3.5 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium text-white">{cl.campaign_name}</span>
                                <span className="font-mono text-slate-300">
                                  Step {cl.current_step}/4 · <span className="capitalize">{cl.status.replace(/_/g, ' ')}</span>
                                </span>
                              </div>
                              <div className="text-slate-500 flex flex-wrap items-center gap-3">
                                <span>Campaign: {cl.campaign_status}</span>
                                {cl.next_send_at && (
                                  <span className="font-mono">
                                    Next Send: {new Date(cl.next_send_at).toLocaleString()}
                                  </span>
                                )}
                                {cl.regeneration_count > 0 && (
                                  <span className="font-mono">QC Retries: {cl.regeneration_count}</span>
                                )}
                              </div>
                              {cl.attention_reason && (
                                <div className="text-amber-300 flex items-start gap-1.5 pt-1">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{cl.attention_reason}</span>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {drawerTab === 'research' && (
                  !leadDetail.research ? (
                    <div className="py-12 text-center space-y-3 border border-slate-800/70 rounded-lg">
                      <p className="text-sm text-slate-300">No Crawl4AI research report generated yet.</p>
                      <p className="text-slate-500">
                        {activeLead.website
                          ? 'Research runs automatically on enrollment, or click "Re-Research Site" above.'
                          : 'Add a website URL to enable automated prospect research.'}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="flex items-center justify-between text-slate-400 pb-3 border-b border-slate-800/60">
                        <span>Research Confidence Score</span>
                        <span className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                          {leadDetail.research.confidence_score} / 100
                        </span>
                      </div>

                      <div>
                        <h3 className="font-semibold text-slate-200 mb-1.5">Company Overview</h3>
                        <p className="text-slate-300 leading-relaxed">{leadDetail.research.company_overview}</p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-800/60">
                        <div>
                          <h3 className="font-semibold text-slate-200 mb-1.5">Main Services</h3>
                          <ul className="space-y-1 text-slate-300 list-disc list-inside">
                            {leadDetail.research.main_services.map((s, i) => (
                              <li key={i}>{s}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <h3 className="font-semibold text-slate-200 mb-1.5">Target Audience & Positioning</h3>
                          <p className="text-slate-300 leading-relaxed">{leadDetail.research.target_audience}</p>
                          <p className="text-slate-400 mt-1 leading-relaxed">{leadDetail.research.business_positioning}</p>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-800/60">
                        <div className="flex items-center justify-between mb-1.5">
                          <h3 className="font-semibold text-white">AI Recommended Copy Framework</h3>
                          <span className="font-mono font-semibold text-blue-400">
                            Variant {leadDetail.research.recommended_framework || 'A'}
                          </span>
                        </div>
                        <p className="text-slate-300 leading-relaxed">
                          {leadDetail.research.recommended_reason ||
                            'Matched to the strongest verified bottleneck and operational trigger on their website.'}
                        </p>
                      </div>

                      {leadDetail.research.bottleneck_hypotheses?.length > 0 && (
                        <div className="pt-2 border-t border-slate-800/60">
                          <h3 className="font-semibold text-amber-400 mb-1.5">Diagnosed Bottlenecks & Lead-Leak Risks</h3>
                          <ul className="space-y-1 text-slate-300 list-disc list-inside">
                            {leadDetail.research.bottleneck_hypotheses.map((b, i) => (
                              <li key={i}>{b}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-800/60">
                        <h3 className="font-semibold text-emerald-400 mb-1.5">Verified Facts (Observed Directly)</h3>
                        <ul className="space-y-1 text-slate-300 list-disc list-inside">
                          {leadDetail.research.verified_facts.map((f, i) => (
                            <li key={i}>{f}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="pt-2 border-t border-slate-800/60">
                        <h3 className="font-semibold text-blue-400 mb-1.5">Personalization Angles & Opportunities</h3>
                        <ul className="space-y-1.5 text-slate-300 list-disc list-inside">
                          {leadDetail.research.personalization_angles.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                          {leadDetail.research.opportunities.map((o, i) => (
                            <li key={`opp-${i}`} className="text-slate-400">
                              {o}
                            </li>
                          ))}
                        </ul>
                      </div>

                      {leadDetail.research.unknown_fields.length > 0 && (
                        <div className="pt-2 border-t border-slate-800/60">
                          <h3 className="font-semibold text-amber-400 mb-1.5">Unverified / Unknown Details</h3>
                          <ul className="space-y-1 text-slate-400 list-disc list-inside">
                            {leadDetail.research.unknown_fields.map((u, i) => (
                              <li key={i}>{u}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="pt-2 border-t border-slate-800/60">
                        <h3 className="font-semibold text-slate-200 mb-1.5">Crawled Source URLs</h3>
                        <div className="space-y-1">
                          {leadDetail.research.source_urls.map((u, i) => (
                            <div key={i} className="flex items-center gap-1.5 text-blue-400 font-mono text-[11px] truncate">
                              <ExternalLink className="w-3 h-3 shrink-0" />
                              <span className="truncate">{u}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )
                )}

                {drawerTab === 'generated' && (
                  <div className="space-y-5">
                    {groupedVariations.length === 0 ? (
                      <div className="py-12 text-center border border-slate-800/70 rounded-lg text-slate-400">
                        No AI copy variations generated for this lead yet.
                      </div>
                    ) : (
                      groupedVariations.map(([stepNumber, vars]) => (
                        <div key={stepNumber} className="space-y-3">
                          <h3 className="font-semibold text-white">Step {stepNumber} Variations</h3>
                          {vars.map((v) => (
                            <div
                              key={v.id}
                              className={`border rounded-lg p-4 space-y-2.5 ${
                                v.is_selected ? 'border-blue-500/60 bg-blue-950/15' : 'border-slate-800/80 bg-[#060913]'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-blue-400 font-semibold">Variant {v.variant_code}</span>
                                  <span className="text-slate-600" aria-hidden="true">·</span>
                                  <span className="text-white font-medium">{v.angle_name}</span>
                                  {v.is_selected && (
                                    <span className="text-emerald-400 font-medium inline-flex items-center gap-1">
                                      <Check className="w-3.5 h-3.5" />
                                      AI Selected
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono tabular-nums text-blue-400 font-semibold">
                                  QC {v.score}/100
                                </span>
                              </div>
                              <div className="text-slate-100 font-medium">Subject: {v.subject}</div>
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
                                  </div>
                                  {v.evaluation_breakdown.issues?.length > 0 && (
                                    <div className="text-amber-300">
                                      Issues: {v.evaluation_breakdown.issues.join(' · ')}
                                    </div>
                                  )}
                                </div>
                              )}
                              {v.selection_reason && (
                                <div className="text-slate-400 pt-1">Selection Rationale: {v.selection_reason}</div>
                              )}
                              {v.evaluation_notes && (
                                <div className="text-slate-500">QC Notes: {v.evaluation_notes}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {drawerTab === 'sent' && (
                  <div className="space-y-3">
                    {leadDetail.scheduledEmails.length === 0 ? (
                      <div className="py-12 text-center border border-slate-800/70 rounded-lg text-slate-400">
                        No scheduled or sent emails recorded for this lead yet.
                      </div>
                    ) : (
                      leadDetail.scheduledEmails.map((se) => {
                        const subj = se.sent_snapshot?.subject || se.subject;
                        const body = se.sent_snapshot?.body || se.body;
                        const mbEmail = se.sent_snapshot?.mailbox_email || se.mailbox_email;
                        const when = se.sent_snapshot?.sent_at || se.sent_at || se.scheduled_for_utc;
                        return (
                          <div key={se.id} className="border border-slate-800/80 bg-[#060913] rounded-lg p-4 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
                              <div className="font-mono text-slate-200">
                                Step {se.step_number} · Var {se.sent_snapshot?.variant_code || se.variant_code} ·{' '}
                                <span className="text-slate-400">{se.campaign_name}</span>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="font-mono tabular-nums text-blue-400">QC {se.quality_score ?? 0}/100</span>
                                <span
                                  className={`capitalize font-medium ${
                                    se.status === 'sent'
                                      ? 'text-emerald-400'
                                      : se.status === 'failed'
                                      ? 'text-rose-400'
                                      : 'text-blue-400'
                                  }`}
                                >
                                  {se.status}
                                </span>
                              </div>
                            </div>
                            <div className="text-slate-400 flex flex-wrap items-center gap-3 text-[11px] font-mono">
                              <span>{se.sent_snapshot ? 'Sent' : 'Scheduled'}: {new Date(when).toLocaleString()}</span>
                              <span>Mailbox: {mbEmail || 'Auto'}</span>
                              <span>
                                Approval:{' '}
                                {se.approval_status === 'pending_review'
                                  ? 'Pending Review'
                                  : se.approved_by === 'manual'
                                  ? 'Manual'
                                  : 'AI Autonomous'}
                              </span>
                            </div>
                            <div className="text-white font-medium">{subj}</div>
                            <div className="text-slate-300 whitespace-pre-wrap leading-relaxed">{body}</div>
                            {se.selection_reason && (
                              <div className="text-slate-400 pt-2 border-t border-slate-800/50">
                                AI Selection: {se.selection_reason}
                              </div>
                            )}
                            {se.status === 'pending' && se.approval_status === 'pending_review' && (
                              <div className="flex justify-end gap-2 pt-2">
                                <button
                                  disabled={actingEmailId === se.id}
                                  onClick={() => handleApproveEmail(se.id, 'reject')}
                                  className="px-3 py-1.5 bg-rose-600/20 text-rose-300 rounded font-medium"
                                >
                                  Reject
                                </button>
                                <button
                                  disabled={actingEmailId === se.id}
                                  onClick={() => handleApproveEmail(se.id, 'approve')}
                                  className="px-3 py-1.5 bg-emerald-600 text-white rounded font-medium"
                                >
                                  Approve & Send
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {drawerTab === 'activity' && (
                  <div className="border border-slate-800/80 bg-[#060913] rounded-lg divide-y divide-slate-800/60">
                    {leadDetail.activityLogs.length === 0 ? (
                      <div className="py-10 text-center text-slate-400">No activity recorded for this lead yet.</div>
                    ) : (
                      leadDetail.activityLogs.map((act) => (
                        <div key={act.id} className="p-3.5 flex items-start justify-between gap-4">
                          <div>
                            <div
                              className={
                                act.level === 'error'
                                  ? 'text-rose-400'
                                  : act.level === 'warning'
                                  ? 'text-amber-300'
                                  : 'text-slate-200'
                              }
                            >
                              {act.summary}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 capitalize">
                              {act.action.replace(/_/g, ' ')}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500 whitespace-nowrap">
                            {new Date(act.created_at).toLocaleString()}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {drawerTab === 'replies' && (
                  <div className="space-y-4">
                    {leadDetail.conversations.length === 0 ? (
                      <div className="py-12 text-center border border-slate-800/70 rounded-lg text-slate-400">
                        No inbound replies or email threads recorded yet.
                      </div>
                    ) : (
                      leadDetail.conversations.map((conv) => (
                        <div key={conv.id} className="border border-slate-800/80 bg-[#060913] rounded-lg p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/70">
                            <div>
                              <div className="text-white font-medium">{conv.subject}</div>
                              <div className="text-slate-400 text-[11px]">{conv.classification_reason}</div>
                            </div>
                            <span className="font-mono text-blue-400 font-medium">{conv.classification}</span>
                          </div>
                          <div className="space-y-2.5">
                            {conv.messages.map((m) => (
                              <div
                                key={m.id}
                                className={`p-3 rounded-lg border ${
                                  m.direction === 'inbound'
                                    ? 'border-emerald-500/30 bg-emerald-950/15'
                                    : 'border-slate-800 bg-[#0B101E]'
                                }`}
                              >
                                <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                                  <span>
                                    {m.direction === 'inbound' ? `From ${m.from_email}` : `Sent via ${m.from_email}`}
                                  </span>
                                  <span className="font-mono">{new Date(m.received_at).toLocaleString()}</span>
                                </div>
                                <div className="text-slate-200 whitespace-pre-wrap leading-relaxed">{m.body_text}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

