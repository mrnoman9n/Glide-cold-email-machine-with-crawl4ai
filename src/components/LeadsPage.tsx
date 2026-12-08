import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowUpCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Send,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { RealtimeEvent } from '../lib/ws.ts';
import type {
  Campaign,
  Lead,
  LeadDetailResponse,
  PaginatedLeadsResponse,
  ResearchDashboardStats,
} from '../types.ts';
import { ResearchDashboardPanel } from './ResearchDashboardPanel.tsx';

interface LeadsPageProps {
  lastEvent: RealtimeEvent | null;
}

type LeadDrawerTab = 'overview' | 'research' | 'generated' | 'sent' | 'activity' | 'replies';

const TIMEZONE_OPTIONS = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
];

const OUTREACH_STATUS_OPTIONS: Array<{ value: Lead['outreach_status']; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'queued', label: 'Queued' },
  { value: 'in_sequence', label: 'In Sequence' },
  { value: 'interested', label: 'Interested' },
  { value: 'replied', label: 'Replied' },
  { value: 'completed', label: 'Completed' },
  { value: 'suppressed', label: 'Suppressed' },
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
  tagsText: '',
};

export function LeadsPage({ lastEvent }: LeadsPageProps) {
  // Server-paginated table state with stale-while-revalidate caching
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [totalPages, setTotalPages] = useState(1);
  const [counts, setCounts] = useState({
    all: 0,
    researched: 0,
    pending_research: 0,
    processing: 0,
    failed: 0,
    interested: 0,
  });
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);

  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Filters & sorting
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [tagFilter, setTagFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<string>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  // Persistent multi-page selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectingAllMatching, setSelectingAllMatching] = useState(false);
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);

  // Bulk Action Toolbar states
  const [assignCampaignId, setAssignCampaignId] = useState('');
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkStatusValue, setBulkStatusValue] = useState<Lead['outreach_status']>('queued');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [pendingSingleDeleteId, setPendingSingleDeleteId] = useState<string | null>(null);

  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [researchStats, setResearchStats] = useState<ResearchDashboardStats | null>(null);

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

  const fetchSeqRef = useRef(0);
  const silentRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounce search input without resetting current table
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadCampaigns = useCallback(async () => {
    try {
      const cRes = await apiFetch<{ campaigns: Campaign[] }>('/api/campaigns');
      setCampaigns(cRes.campaigns);
      if (cRes.campaigns.length > 0 && !assignCampaignId) {
        setAssignCampaignId(cRes.campaigns[0].id);
      }
    } catch {
      // Non-fatal
    }
  }, [assignCampaignId]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  const loadLeads = useCallback(
    async (silent = false) => {
      const seq = ++fetchSeqRef.current;
      if (!silent) {
        setIsRefreshing(true);
      }
      try {
        const qs = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          statusFilter,
          sortBy,
          sortDir,
        });
        if (debouncedSearch) qs.set('search', debouncedSearch);
        if (tagFilter) qs.set('tag', tagFilter);

        const res = await apiFetch<PaginatedLeadsResponse>(`/api/leads?${qs.toString()}`);
        if (seq !== fetchSeqRef.current) return;

        setLeads(res.leads);
        setTotal(res.total);
        setTotalPages(res.totalPages);
        if (res.page !== page && res.page <= res.totalPages) {
          setPage(res.page);
        }
        setCounts(res.counts);
        setAvailableTags(res.availableTags || []);
        setHasLoadedOnce(true);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load leads.' });
        setHasLoadedOnce(true);
      } finally {
        if (seq === fetchSeqRef.current) {
          setIsRefreshing(false);
        }
      }
    },
    [page, pageSize, debouncedSearch, statusFilter, tagFilter, sortBy, sortDir]
  );

  useEffect(() => {
    loadLeads(hasLoadedOnce);
  }, [loadLeads]);

  const scheduleSilentRefresh = useCallback(() => {
    if (silentRefetchTimerRef.current) clearTimeout(silentRefetchTimerRef.current);
    silentRefetchTimerRef.current = setTimeout(() => {
      loadLeads(true);
    }, 450);
  }, [loadLeads]);

  useEffect(() => {
    return () => {
      if (silentRefetchTimerRef.current) clearTimeout(silentRefetchTimerRef.current);
    };
  }, []);

  const loadLeadDetail = useCallback(async (leadId: string, silent = false) => {
    if (!silent) setLoadingDetail(true);
    try {
      const detail = await apiFetch<LeadDetailResponse>(`/api/leads/${leadId}/detail`);
      setLeadDetail(detail);
      setActiveLead(detail.lead);
    } catch {
      if (!silent) setLeadDetail(null);
    } finally {
      if (!silent) setLoadingDetail(false);
    }
  }, []);

  // Fine-grained real-time WS handling: NEVER unmount or reset table!
  useEffect(() => {
    if (!lastEvent) return;
    const evt = lastEvent.event;
    const payload = lastEvent.payload as Record<string, unknown> | null;

    if (evt === 'research:stats_updated' && payload) {
      setResearchStats(payload as unknown as ResearchDashboardStats);
      return;
    }

    if (evt === 'research:job_updated' && payload) {
      const jobLeadId = String(payload.lead_id || '');
      const jobStatus = String(payload.status || '');
      if (jobLeadId) {
        setLeads((prev) =>
          prev.map((l) => {
            if (l.id !== jobLeadId) return l;
            const nextResearchStatus =
              jobStatus === 'completed'
                ? 'completed'
                : jobStatus === 'processing'
                ? 'researching'
                : jobStatus === 'failed'
                ? 'failed'
                : l.research_status;
            return {
              ...l,
              research_status: nextResearchStatus,
              research_job_status: jobStatus as Lead['research_job_status'],
              ...(typeof payload.stage === 'string' ? { research_stage: payload.stage } : {}),
              ...(typeof payload.progress_pct === 'number' ? { research_progress_pct: payload.progress_pct } : {}),
              ...(typeof payload.attempts === 'number' ? { research_attempts: payload.attempts } : {}),
              ...(typeof payload.provider_attempted === 'string'
                ? { research_provider_attempted: payload.provider_attempted }
                : {}),
              ...(typeof payload.model_attempted === 'string'
                ? { research_model_attempted: payload.model_attempted }
                : {}),
              research_last_attempt_at: new Date().toISOString(),
              research_error:
                typeof payload.last_error === 'string'
                  ? payload.last_error
                  : jobStatus === 'completed'
                  ? ''
                  : l.research_error,
            };
          })
        );
      }
      if (jobStatus === 'completed' || jobStatus === 'failed') {
        scheduleSilentRefresh();
      }
      return;
    }

    if (evt === 'lead:researched' && payload) {
      const lid = String(payload.leadId || '');
      if (lid) {
        setLeads((prev) =>
          prev.map((l) =>
            l.id === lid ? { ...l, research_status: 'completed', research_job_status: 'completed', research_error: '' } : l
          )
        );
        if (activeLead?.id === lid) {
          loadLeadDetail(lid, true);
        }
      }
      scheduleSilentRefresh();
      return;
    }

    if (evt === 'lead:updated' && payload) {
      const lid = String(payload.leadId || payload.id || '');
      if (lid) {
        setLeads((prev) =>
          prev.map((l) =>
            l.id === lid
              ? {
                  ...l,
                  ...(typeof payload.research_status === 'string'
                    ? { research_status: payload.research_status as Lead['research_status'] }
                    : {}),
                  ...(typeof payload.outreach_status === 'string'
                    ? { outreach_status: payload.outreach_status as Lead['outreach_status'] }
                    : {}),
                  ...(typeof payload.research_error === 'string' ? { research_error: payload.research_error } : {}),
                }
              : l
          )
        );
        if (activeLead?.id === lid) {
          loadLeadDetail(lid, true);
        }
      }
      return;
    }

    if (
      evt === 'lead:created' ||
      evt === 'lead:deleted' ||
      evt === 'leads:imported' ||
      evt === 'leads:bulk_updated'
    ) {
      scheduleSilentRefresh();
    }
  }, [lastEvent, activeLead?.id, loadLeadDetail, scheduleSilentRefresh]);

  const openLeadDrawer = async (lead: Lead, initialTab: LeadDrawerTab = 'overview') => {
    setActiveLead(lead);
    setDrawerTab(initialTab);
    await loadLeadDetail(lead.id);
  };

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
      tagsText: (lead.tags || []).join(', '),
    });
    setShowAddModal(true);
  };

  const handleSaveLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    const parsedTags = form.tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const payload = {
      first_name: form.first_name,
      last_name: form.last_name,
      email: form.email,
      company_name: form.company_name,
      website: form.website,
      industry: form.industry,
      location: form.location,
      country: form.country,
      timezone: form.timezone,
      phone: form.phone,
      custom_notes: form.custom_notes,
      tags: parsedTags,
    };

    try {
      if (editingLead) {
        await apiFetch(`/api/leads/${editingLead.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setBanner({ type: 'ok', text: `Updated ${form.email}.` });
      } else {
        await apiFetch('/api/leads', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setBanner({
          type: 'ok',
          text: form.website
            ? `Added ${form.email} and queued automatic background website research.`
            : `Added ${form.email}.`,
        });
      }
      setShowAddModal(false);
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Save failed.' });
    } finally {
      setSaving(false);
    }
  };

  const confirmDeleteSingleLead = async (id: string) => {
    try {
      await apiFetch(`/api/leads/${id}`, { method: 'DELETE' });
      setLeads((prev) => prev.filter((l) => l.id !== id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (activeLead?.id === id) {
        setActiveLead(null);
        setLeadDetail(null);
      }
      setPendingSingleDeleteId(null);
      await loadLeads(true);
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
            tags: get('tags', 'tag', 'segment'),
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
      const res = await apiFetch<{
        createdCount: number;
        duplicateCount: number;
        invalidCount: number;
        researchQueuedCount?: number;
      }>('/api/leads/import', {
        method: 'POST',
        body: JSON.stringify({ rows: csvRows, campaignId: csvCampaignId || undefined }),
      });
      setShowCsvModal(false);
      setCsvRows([]);
      setBanner({
        type: 'ok',
        text: `Imported ${res.createdCount} leads (${res.duplicateCount} duplicates skipped). ${res.researchQueuedCount ?? 0} queued for background research.`,
      });
      setPage(1);
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'CSV import failed.' });
    } finally {
      setImporting(false);
    }
  };

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allCurrentPageSelected = leads.length > 0 && leads.every((l) => selectedIds.has(l.id));

  const toggleCurrentPageSelection = () => {
    setAllMatchingSelected(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allCurrentPageSelected) {
        for (const l of leads) next.delete(l.id);
      } else {
        for (const l of leads) next.add(l.id);
      }
      return next;
    });
  };

  const toggleSingleLeadSelection = (id: string) => {
    setAllMatchingSelected(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAllMatching = async () => {
    setSelectingAllMatching(true);
    try {
      const qs = new URLSearchParams({ statusFilter });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (tagFilter) qs.set('tag', tagFilter);
      const res = await apiFetch<{ ids: string[]; total: number }>(`/api/leads/ids?${qs.toString()}`);
      setSelectedIds(new Set(res.ids));
      setAllMatchingSelected(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to select matching leads.' });
    } finally {
      setSelectingAllMatching(false);
    }
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
  };

  const handleAssignToCampaign = async () => {
    if (!assignCampaignId || selectedArray.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ added: number }>(`/api/campaigns/${assignCampaignId}/leads`, {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedArray }),
      });
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s) into campaign.`,
      });
      clearSelection();
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Campaign assignment failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkPrioritizeResearch = async () => {
    if (selectedArray.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ prioritized: number; enqueued: number }>('/api/leads/bulk-priority', {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedArray, priority: 100 }),
      });
      setBanner({
        type: 'ok',
        text: `Prioritized ${res.enqueued + res.prioritized} lead(s) in the background research queue.`,
      });
      clearSelection();
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Prioritization failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkTag = async () => {
    if (!bulkTagInput.trim() || selectedArray.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ updated: number; tag: string }>('/api/leads/bulk-tag', {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedArray, tag: bulkTagInput.trim() }),
      });
      setBanner({ type: 'ok', text: `Applied tag "${res.tag}" to ${res.updated} lead(s).` });
      setBulkTagInput('');
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk tagging failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkStatus = async () => {
    if (selectedArray.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ updated: number }>('/api/leads/bulk-status', {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedArray, outreach_status: bulkStatusValue }),
      });
      setBanner({ type: 'ok', text: `Updated outreach status on ${res.updated} lead(s).` });
      clearSelection();
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk status update failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportCsv = async () => {
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ filename: string; csv: string; count: number }>('/api/leads/export', {
        method: 'POST',
        body: JSON.stringify({
          leadIds: selectedArray.length > 0 ? selectedArray : undefined,
          search: debouncedSearch,
          statusFilter,
          tag: tagFilter,
        }),
      });
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBanner({ type: 'ok', text: `Exported ${res.count} lead(s) to CSV.` });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDeleteConfirmed = async () => {
    if (selectedArray.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ deleted: number }>('/api/leads/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ leadIds: selectedArray }),
      });
      setConfirmDeleteOpen(false);
      clearSelection();
      setBanner({ type: 'ok', text: `Deleted ${res.deleted} selected lead(s).` });
      await loadLeads(true);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk delete failed.' });
    } finally {
      setBulkBusy(false);
    }
  };

  const runResearchNow = async (leadId: string) => {
    setRunningResearchId(leadId);
    setBanner(null);
    try {
      await apiFetch(`/api/leads/${leadId}/research`, {
        method: 'POST',
      });
      setBanner({ type: 'ok', text: 'Lead queued at top priority for background research.' });
      await loadLeads(true);
      if (activeLead?.id === leadId) {
        await loadLeadDetail(leadId, true);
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

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
    setPage(1);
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

  const startIndex = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIndex = Math.min(total, page * pageSize);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Leads & Prospect Intelligence</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            New and imported leads with websites are queued and researched autonomously in the background.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleExportCsv}
            disabled={bulkBusy || total === 0}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F1629] hover:bg-slate-800 border border-slate-700/80 text-slate-200 rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-slate-300" />
            <span>Export CSV</span>
          </button>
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

      {/* Live Autonomous Research Processing Dashboard */}
      <ResearchDashboardPanel externalStats={researchStats} onActionComplete={() => loadLeads(true)} />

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

      {/* Search, Segmented Status Filters, Tag Filter & Page Size */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-72">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, company, email, tag..."
              className="w-full bg-[#0B101E] border border-slate-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg">
            {[
              { id: 'all', label: 'All', count: counts.all },
              { id: 'researched', label: 'Researched', count: counts.researched },
              { id: 'pending_research', label: 'Pending', count: counts.pending_research },
              { id: 'processing', label: 'Processing', count: counts.processing },
              { id: 'failed', label: 'Failed', count: counts.failed },
              { id: 'interested', label: 'Interested', count: counts.interested },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  setStatusFilter(tab.id);
                  setPage(1);
                }}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                  statusFilter === tab.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono tabular-nums text-[10px] text-slate-500">{tab.count}</span>
              </button>
            ))}
          </div>

          {availableTags.length > 0 && (
            <select
              value={tagFilter}
              onChange={(e) => {
                setTagFilter(e.target.value);
                setPage(1);
              }}
              className="bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200"
            >
              <option value="">All Tags</option>
              {availableTags.map((t) => (
                <option key={t} value={t}>
                  Tag: {t}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          {isRefreshing && (
            <span className="inline-flex items-center gap-1 text-blue-400">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Syncing</span>
            </span>
          )}
          <span className="font-mono tabular-nums">
            {total === 0 ? '0 leads' : `${startIndex}–${endIndex} of ${total}`}
          </span>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="bg-[#0B101E] border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200"
          >
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>
        </div>
      </div>

      {/* Persistent Bulk Action Toolbar */}
      {selectedIds.size > 0 && (
        <div className="bg-[#0F1629] border border-blue-500/40 rounded-lg p-3 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono tabular-nums font-semibold text-blue-300">
                {selectedIds.size} selected
              </span>
              {allCurrentPageSelected && total > leads.length && !allMatchingSelected && (
                <button
                  onClick={handleSelectAllMatching}
                  disabled={selectingAllMatching}
                  className="text-blue-400 hover:text-blue-300 underline"
                >
                  {selectingAllMatching ? 'Selecting all...' : `Select all ${total} matching leads across all pages`}
                </button>
              )}
              {allMatchingSelected && (
                <span className="text-emerald-400 font-medium">All {selectedIds.size} matching leads selected</span>
              )}
              <button onClick={clearSelection} className="text-slate-400 hover:text-white underline">
                Clear
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleBulkPrioritizeResearch}
                disabled={bulkBusy}
                className="px-3 py-1.5 font-medium bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/40 text-emerald-200 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                <ArrowUpCircle className="w-3.5 h-3.5 text-emerald-300" />
                <span>Prioritize Research</span>
              </button>

              <div className="flex items-center gap-1">
                <select
                  value={assignCampaignId}
                  onChange={(e) => setAssignCampaignId(e.target.value)}
                  className="bg-[#060913] border border-slate-700 rounded-md px-2.5 py-1.5 text-white max-w-[160px]"
                >
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleAssignToCampaign}
                  disabled={!assignCampaignId || bulkBusy}
                  className="px-2.5 py-1.5 font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Send className="w-3 h-3" />
                  <span>Add to Campaign</span>
                </button>
              </div>

              <div className="flex items-center gap-1">
                <input
                  value={bulkTagInput}
                  onChange={(e) => setBulkTagInput(e.target.value)}
                  placeholder="Tag..."
                  className="w-24 bg-[#060913] border border-slate-700 rounded-md px-2 py-1.5 text-white"
                />
                <button
                  onClick={handleBulkTag}
                  disabled={!bulkTagInput.trim() || bulkBusy}
                  className="px-2.5 py-1.5 font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-md inline-flex items-center gap-1"
                >
                  <Tag className="w-3 h-3" />
                  <span>Tag</span>
                </button>
              </div>

              <div className="flex items-center gap-1">
                <select
                  value={bulkStatusValue}
                  onChange={(e) => setBulkStatusValue(e.target.value as Lead['outreach_status'])}
                  className="bg-[#060913] border border-slate-700 rounded-md px-2 py-1.5 text-white"
                >
                  {OUTREACH_STATUS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button
                  onClick={handleBulkStatus}
                  disabled={bulkBusy}
                  className="px-2.5 py-1.5 font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 rounded-md"
                >
                  Set Status
                </button>
              </div>

              <button
                onClick={handleExportCsv}
                disabled={bulkBusy}
                className="px-2.5 py-1.5 font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md inline-flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                <span>CSV</span>
              </button>

              <button
                onClick={() => setConfirmDeleteOpen(true)}
                disabled={bulkBusy}
                className="px-2.5 py-1.5 font-medium bg-rose-950/80 hover:bg-rose-900 border border-rose-500/40 text-rose-200 rounded-md inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3 text-rose-300" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Leads Table — Never unmounted during background updates */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {!hasLoadedOnce ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : leads.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <p className="text-sm text-slate-300 font-medium">No leads match your current filter</p>
            <p className="text-xs text-slate-500 mt-1">
              Add a lead manually, import a CSV spreadsheet, or adjust your search/filter above.
            </p>
            <button
              onClick={openAddModal}
              className="mt-4 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
            >
              Add Lead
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
                      checked={allCurrentPageSelected}
                      onChange={toggleCurrentPageSelection}
                      className="rounded border-slate-700 bg-slate-900"
                      aria-label="Select all leads on current page"
                    />
                  </th>
                  <th className="py-3 px-3 font-medium">Prospect</th>
                  <th className="py-3 px-3 font-medium">
                    <button
                      onClick={() => toggleSort('company_name')}
                      className="inline-flex items-center gap-1 hover:text-white"
                    >
                      <span>Company & Trade</span>
                      <ArrowDownUp className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-3 font-medium">Location & TZ</th>
                  <th className="py-3 px-3 font-medium">
                    <button
                      onClick={() => toggleSort('research_status')}
                      className="inline-flex items-center gap-1 hover:text-white"
                    >
                      <span>Research</span>
                      <ArrowDownUp className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-3 font-medium">
                    <button
                      onClick={() => toggleSort('outreach_status')}
                      className="inline-flex items-center gap-1 hover:text-white"
                    >
                      <span>Outreach</span>
                      <ArrowDownUp className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {leads.map((l) => {
                  const isChecked = selectedIds.has(l.id);
                  return (
                    <tr
                      key={l.id}
                      onClick={() => openLeadDrawer(l, 'overview')}
                      className={`hover:bg-slate-900/40 cursor-pointer transition-colors ${
                        isChecked ? 'bg-blue-950/15' : ''
                      }`}
                    >
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSingleLeadSelection(l.id)}
                          className="rounded border-slate-700 bg-slate-900"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-100 font-medium">
                          {`${l.first_name} ${l.last_name}`.trim() || l.email}
                        </div>
                        <div className="text-slate-400 font-mono text-[11px]">{l.email}</div>
                        {(l.tags || []).length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {(l.tags || []).slice(0, 3).map((t) => (
                              <span
                                key={t}
                                className="px-1.5 py-0.5 bg-slate-800/80 text-slate-300 rounded text-[10px]"
                              >
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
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
                            title={l.research_error || undefined}
                            className={`text-xs font-medium hover:underline whitespace-nowrap ${
                              l.research_status === 'completed'
                                ? 'text-emerald-400'
                                : l.research_status === 'failed'
                                ? 'text-rose-400'
                                : l.research_status === 'researching'
                                ? 'text-blue-400'
                                : l.research_job_status === 'retrying'
                                ? 'text-amber-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {l.research_status === 'completed'
                              ? l.research_stage === 'completed_partial'
                                ? 'Partial Report'
                                : 'View Report'
                              : l.research_status === 'researching'
                              ? `${
                                  l.research_stage
                                    ? `${l.research_stage.charAt(0).toUpperCase()}${l.research_stage.slice(1).replace(/_/g, ' ')}...`
                                    : 'Crawling...'
                                }${typeof l.research_progress_pct === 'number' && l.research_progress_pct > 0 ? ` ${l.research_progress_pct}%` : ''}`
                              : l.research_status === 'failed'
                              ? `Failed${l.research_attempts ? ` (${l.research_attempts}/${l.research_max_attempts || 7})` : ''}`
                              : l.research_job_status === 'retrying'
                              ? `Retrying (${l.research_attempts || 0}/${l.research_max_attempts || 7})`
                              : l.research_job_status === 'paused'
                              ? 'Paused'
                              : l.website
                              ? 'Queued'
                              : 'No Website'}
                          </button>
                          {l.website && (l.research_status === 'pending' || l.research_status === 'failed') && (
                            <button
                              onClick={() => runResearchNow(l.id)}
                              disabled={runningResearchId === l.id}
                              className="text-xs font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50 whitespace-nowrap"
                            >
                              {runningResearchId === l.id ? 'Queueing...' : 'Run'}
                            </button>
                          )}
                        </div>
                        {(l.research_provider_attempted || l.last_researched_at || l.research_last_attempt_at) && (
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate max-w-[190px]">
                            {l.research_provider_attempted
                              ? `${l.research_provider_attempted}${l.research_model_attempted ? `/${l.research_model_attempted}` : ''}`
                              : ''}
                            {l.research_provider_attempted && (l.last_researched_at || l.research_last_attempt_at) ? ' · ' : ''}
                            {l.last_researched_at
                              ? new Date(l.last_researched_at).toLocaleTimeString()
                              : l.research_last_attempt_at
                              ? new Date(l.research_last_attempt_at).toLocaleTimeString()
                              : ''}
                          </div>
                        )}
                        {l.research_error && (l.research_status === 'failed' || l.research_job_status === 'retrying') && (
                          <div
                            title={l.research_error}
                            className={`text-[10px] mt-0.5 truncate max-w-[200px] ${
                              l.research_status === 'failed' ? 'text-rose-400/90' : 'text-amber-400/90'
                            }`}
                          >
                            {l.research_error}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 capitalize text-slate-300">{l.outreach_status.replace(/_/g, ' ')}</td>
                      <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        {pendingSingleDeleteId === l.id ? (
                          <div className="inline-flex items-center gap-2">
                            <button
                              onClick={() => confirmDeleteSingleLead(l.id)}
                              className="text-rose-400 hover:text-rose-300 font-medium"
                            >
                              Confirm
                            </button>
                            <button
                              onClick={() => setPendingSingleDeleteId(null)}
                              className="text-slate-400 hover:text-white"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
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
                              onClick={() => setPendingSingleDeleteId(l.id)}
                              className="text-slate-500 hover:text-rose-400"
                              aria-label="Delete lead"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {total > 0 && (
          <div className="px-4 py-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
            <span className="font-mono tabular-nums">
              Showing {startIndex}–{endIndex} of {total} leads (Page {page} of {totalPages})
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="px-2.5 py-1.5 bg-[#060913] border border-slate-800 rounded-md hover:border-slate-700 disabled:opacity-40 inline-flex items-center gap-1 text-slate-200"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="px-2.5 py-1.5 bg-[#060913] border border-slate-800 rounded-md hover:border-slate-700 disabled:opacity-40 inline-flex items-center gap-1 text-slate-200"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* In-UI Bulk Delete Confirmation Modal */}
      {confirmDeleteOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4 text-xs">
            <h2 className="text-base font-semibold text-white">Delete {selectedIds.size} Selected Lead(s)?</h2>
            <p className="text-slate-400 leading-relaxed">
              This will permanently remove the selected lead records, their research reports, and any pending queued research jobs.
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => setConfirmDeleteOpen(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                onClick={handleBulkDeleteConfirmed}
                disabled={bulkBusy}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-medium rounded-lg"
              >
                {bulkBusy ? 'Deleting...' : `Delete ${selectedIds.size} Lead(s)`}
              </button>
            </div>
          </div>
        </div>
      )}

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
                <label className="block text-slate-400 mb-1">Tags (comma-separated)</label>
                <input
                  value={form.tagsText}
                  onChange={(e) => setForm({ ...form, tagsText: e.target.value })}
                  placeholder="priority, texas-hvac, q4-batch"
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
              <code className="text-slate-200">tags</code>. Duplicates are skipped and websites enter the persistent research queue automatically.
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
                    <span>{runningResearchId === activeLead.id ? 'Crawling...' : 'Re-Research Site'}</span>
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

                    {leadDetail.lead.research_error && (
                      <div className="border border-amber-500/30 bg-amber-950/20 rounded-lg p-3.5 text-amber-300 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-medium">Last Research Note / Error</div>
                          <div className="text-[11px] text-amber-200/80 mt-0.5">{leadDetail.lead.research_error}</div>
                        </div>
                      </div>
                    )}

                    {(leadDetail.lead.tags || []).length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-slate-400">Tags:</span>
                        {(leadDetail.lead.tags || []).map((t) => (
                          <span key={t} className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}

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

                {drawerTab === 'research' &&
                  (!leadDetail.research ? (
                    <div className="py-12 text-center space-y-3 border border-slate-800/70 rounded-lg">
                      <p className="text-sm text-slate-300">No Crawl4AI research report generated yet.</p>
                      <p className="text-slate-500">
                        {activeLead.website
                          ? 'This lead is queued for autonomous background research, or click "Re-Research Site" above.'
                          : 'Add a website URL to enable automated prospect research.'}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400 pb-3 border-b border-slate-800/60">
                        <div className="flex items-center gap-2">
                          <span>Research Confidence Score</span>
                          {leadDetail.research.research_depth && (
                            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] uppercase">
                              {leadDetail.research.research_depth}
                            </span>
                          )}
                          {leadDetail.research.is_partial && (
                            <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-500/30 text-amber-300 text-[10px]">
                              Partial
                            </span>
                          )}
                        </div>
                        <span
                          className={`font-mono text-sm font-semibold tabular-nums ${
                            leadDetail.research.confidence_score >= 70
                              ? 'text-emerald-400'
                              : leadDetail.research.confidence_score >= 45
                              ? 'text-amber-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {leadDetail.research.confidence_score} / 100
                        </span>
                      </div>

                      {leadDetail.research.confidence_breakdown && (
                        <div className="bg-[#060913] border border-slate-800/80 rounded-lg p-3.5 space-y-2.5">
                          <h3 className="font-semibold text-slate-200">Evidence-Based Confidence Breakdown</h3>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {(
                              [
                                ['business_identity', 'Business Identity'],
                                ['website_verification', 'Website Verification'],
                                ['contact_information', 'Contact Information'],
                                ['decision_maker_identification', 'Decision-Maker'],
                                ['business_services', 'Services & Focus'],
                                ['overall', 'Overall Score'],
                              ] as const
                            ).map(([key, label]) => {
                              const dim = leadDetail.research?.confidence_breakdown?.[key];
                              if (!dim) return null;
                              const barColor =
                                dim.score >= 70
                                  ? 'bg-emerald-500'
                                  : dim.score >= 45
                                  ? 'bg-amber-500'
                                  : 'bg-rose-500';
                              return (
                                <div key={key} className="space-y-1">
                                  <div className="flex items-center justify-between text-[11px]">
                                    <span className="text-slate-300 font-medium">{label}</span>
                                    <span className="font-mono text-slate-200 tabular-nums">{dim.score}%</span>
                                  </div>
                                  <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                                    <div className={`h-full ${barColor}`} style={{ width: `${Math.min(100, Math.max(0, dim.score))}%` }} />
                                  </div>
                                  {dim.explanation && (
                                    <div className="text-[10px] text-slate-400 leading-snug">{dim.explanation}</div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {leadDetail.research.business_profile && (
                        <div className="bg-[#060913] border border-slate-800/80 rounded-lg p-3.5 space-y-3">
                          <h3 className="font-semibold text-slate-200">Verified Business Intelligence Profile</h3>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
                            <div>
                              <div className="text-slate-500">Verified Business Name</div>
                              <div className="text-slate-200 mt-0.5">
                                {leadDetail.research.business_profile.verified_business_name || 'Unverified'}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Official Website</div>
                              <div className="text-blue-400 font-mono mt-0.5 truncate">
                                {leadDetail.research.business_profile.official_website || 'Unverified'}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Location &amp; Service Areas</div>
                              <div className="text-slate-200 mt-0.5">
                                {leadDetail.research.business_profile.location || 'Unknown'}
                                {leadDetail.research.business_profile.service_areas?.length > 0 &&
                                  ` · Areas: ${leadDetail.research.business_profile.service_areas.join(', ')}`}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Customer Focus</div>
                              <div className="text-slate-200 capitalize mt-0.5">
                                {leadDetail.research.business_profile.customer_focus || 'unknown'}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Decision-Maker</div>
                              <div className="text-slate-200 mt-0.5">
                                {leadDetail.research.business_profile.decision_maker?.name
                                  ? `${leadDetail.research.business_profile.decision_maker.name}${
                                      leadDetail.research.business_profile.decision_maker.role
                                        ? ` (${leadDetail.research.business_profile.decision_maker.role})`
                                        : ''
                                    }`
                                  : 'Not publicly listed'}
                                {leadDetail.research.business_profile.decision_maker?.email && (
                                  <span className="block font-mono text-slate-400">
                                    {leadDetail.research.business_profile.decision_maker.email}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Direct Phone &amp; Public Email</div>
                              <div className="text-slate-200 font-mono mt-0.5">
                                {leadDetail.research.business_profile.direct_phone || 'No phone listed'}
                                {leadDetail.research.business_profile.public_email &&
                                  ` · ${leadDetail.research.business_profile.public_email}`}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">Contact Forms &amp; Booking/Chat Tools</div>
                              <div className="text-slate-300 mt-0.5">
                                {[
                                  ...(leadDetail.research.business_profile.website_contact_forms || []),
                                  ...(leadDetail.research.business_profile.booking_or_chat_tools || []),
                                ].join(', ') || 'None detected'}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500">GBP, Reviews &amp; Coverage</div>
                              <div className="text-slate-300 mt-0.5">
                                {leadDetail.research.business_profile.gbp_presence || 'GBP unverified'}
                                {leadDetail.research.business_profile.review_signals?.length > 0 &&
                                  ` · ${leadDetail.research.business_profile.review_signals.join('; ')}`}
                                {leadDetail.research.business_profile.hours_or_emergency_coverage &&
                                  ` · ${leadDetail.research.business_profile.hours_or_emergency_coverage}`}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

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

                      {(leadDetail.research.supporting_evidence?.length || 0) > 0 && (
                        <div className="pt-2 border-t border-slate-800/60">
                          <h3 className="font-semibold text-emerald-300 mb-1.5">Supporting Evidence</h3>
                          <ul className="space-y-1 text-slate-300 list-disc list-inside">
                            {leadDetail.research.supporting_evidence!.map((ev, i) => (
                              <li key={i}>{ev}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {(leadDetail.research.contradictions?.length || 0) > 0 && (
                        <div className="pt-2 border-t border-slate-800/60">
                          <h3 className="font-semibold text-rose-400 mb-1.5">Contradictions &amp; Verification Warnings</h3>
                          <ul className="space-y-1 text-rose-200/90 list-disc list-inside">
                            {leadDetail.research.contradictions!.map((c, i) => (
                              <li key={i}>{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}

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
                  ))}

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
