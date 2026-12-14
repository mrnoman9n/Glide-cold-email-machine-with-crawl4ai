import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  Archive,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  ListChecks,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime12h, formatSendingWindow12h, normalizeTime24h } from '../lib/datetime.ts';
import type {
  Campaign,
  CampaignDetailedAnalytics,
  CampaignLeadDetail,
  CampaignMetrics,
  CampaignOfferStrategy,
  EmailSequenceStep,
  EmailVariation,
  Lead,
  LeadListCampaignEnrollResult,
  LeadListWithStats,
  PaginatedCampaignLeadsResponse,
  PaginatedCampaignQueueResponse,
  PaginatedCampaignsResponse,
  PaginatedLeadsResponse,
  SafeMailbox,
} from '../types.ts';
import { AnalyticsDateFilter, buildAnalyticsQueryString, type AnalyticsDateFilterValue } from './AnalyticsDateFilter.tsx';
import { TimePicker12h } from './TimePicker12h.tsx';
import { CampaignInspectorDrawer } from './campaigns/CampaignInspectorDrawer.tsx';
import {
  COMMON_TIMEZONES,
  CreateCampaignModal,
  type CreateCampaignSubmitPayload,
  GLIDE_SERVICES,
  WEEKDAYS,
} from './campaigns/CreateCampaignModal.tsx';
import { DeleteCampaignModal } from './campaigns/DeleteCampaignModal.tsx';
import { DEFAULT_CAMPAIGN_OFFER_STRATEGY, OfferStrategyFields } from './campaigns/OfferStrategyFields.tsx';

interface CampaignsPageProps {
  refreshSignal: number;
}

interface CampaignSummaryPayload {
  campaign: Campaign;
  sequences: EmailSequenceStep[];
  metrics: CampaignMetrics;
  activityLogs: Array<{
    id: string;
    entity_type: string;
    action: string;
    summary: string;
    level: 'info' | 'warning' | 'error';
    created_at: string;
  }>;
  hasSentEmails: boolean;
}

type CampaignListTab = 'all' | 'active' | 'paused' | 'draft' | 'completed' | 'stopped' | 'archived';

function statusBadgeStyle(status: Campaign['status'], archivedAt?: string | null): string {
  if (archivedAt) {
    return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
  switch (status) {
    case 'active':
      return 'bg-emerald-950/60 text-emerald-300 border-emerald-500/40';
    case 'paused':
      return 'bg-amber-950/60 text-amber-300 border-amber-500/40';
    case 'stopped':
      return 'bg-rose-950/60 text-rose-300 border-rose-500/40';
    case 'completed':
      return 'bg-blue-950/60 text-blue-300 border-blue-500/40';
    default:
      return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
}

function stageLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'waiting_eligibility':
      return 'Waiting Research';
    case 'copy_generating':
      return 'Generating Copy';
    case 'scheduled':
      return 'Scheduled';
    case 'in_sequence':
      return 'In Sequence';
    case 'paused':
      return 'Paused';
    case 'needs_attention':
      return 'Needs Attention';
    case 'replied':
      return 'Replied';
    case 'bounced':
      return 'Bounced';
    case 'unsubscribed':
      return 'Unsubscribed';
    case 'suppressed':
      return 'Suppressed';
    case 'completed':
      return 'Completed';
    default:
      return status;
  }
}

export function CampaignsPage({ refreshSignal }: CampaignsPageProps) {
  // ===== Campaign List State (Server-side Paginated) =====
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [listPage, setListPage] = useState(1);
  const [listTotalPages, setListTotalPages] = useState(1);
  const [statusCounts, setStatusCounts] = useState<PaginatedCampaignsResponse['statusCounts']>({
    all: 0,
    active: 0,
    paused: 0,
    draft: 0,
    completed: 0,
    stopped: 0,
    archived: 0,
  });
  const [listTab, setListTab] = useState<CampaignListTab>('all');
  const [listSearchInput, setListSearchInput] = useState('');
  const [listSearchDebounced, setListSearchDebounced] = useState('');
  const [listSort, setListSort] = useState<'created_at:desc' | 'updated_at:desc' | 'priority:desc' | 'name:asc'>('created_at:desc');
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // ===== Reference Data (Mailboxes + Lead Lists) =====
  const [mailboxes, setMailboxes] = useState<SafeMailbox[]>([]);
  const [leadLists, setLeadLists] = useState<LeadListWithStats[]>([]);

  // ===== Detail View State =====
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [detailSummary, setDetailSummary] = useState<CampaignSummaryPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'leads' | 'queue' | 'analytics' | 'sequence' | 'activity'>('leads');
  const [campaignAnalytics, setCampaignAnalytics] = useState<CampaignDetailedAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [analyticsDateFilter, setAnalyticsDateFilter] = useState<AnalyticsDateFilterValue>({
    range: 'all',
    startDate: '',
    endDate: '',
  });

  // Detail — Paginated Enrolled Leads
  const [leadsPageData, setLeadsPageData] = useState<PaginatedCampaignLeadsResponse>({
    campaignLeads: [],
    total: 0,
    page: 1,
    pageSize: 25,
    totalPages: 1,
  });
  const [leadsLoading, setLeadsLoading] = useState(false);
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [leadsPage, setLeadsPage] = useState(1);
  const [leadsSearchInput, setLeadsSearchInput] = useState('');
  const [leadsSearchDebounced, setLeadsSearchDebounced] = useState('');
  const [stageFilter, setStageFilter] = useState('all');
  const [researchFilter, setResearchFilter] = useState('all');
  const [replyFilter, setReplyFilter] = useState('all');
  const [selectedClIds, setSelectedClIds] = useState<Set<string>>(new Set());

  // Detail — Paginated Queue
  const [queueData, setQueueData] = useState<PaginatedCampaignQueueResponse>({
    scheduledEmails: [],
    total: 0,
    page: 1,
    pageSize: 25,
    totalPages: 1,
    statusCounts: { all: 0, pending: 0, pending_review: 0, sent: 0, failed: 0, cancelled: 0 },
  });
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queuePage, setQueuePage] = useState(1);
  const [queueStatusFilter, setQueueStatusFilter] = useState('all');
  const [queueSearchInput, setQueueSearchInput] = useState('');
  const [queueSearchDebounced, setQueueSearchDebounced] = useState('');
  const [previewQueueEmail, setPreviewQueueEmail] = useState<PaginatedCampaignQueueResponse['scheduledEmails'][number] | null>(null);
  const [editingQueueEmail, setEditingQueueEmail] = useState(false);
  const [editQueueSubject, setEditQueueSubject] = useState('');
  const [editQueueBody, setEditQueueBody] = useState('');

  // ===== Modals & Drawers =====
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createInitialMode, setCreateInitialMode] = useState<'fast' | 'standard'>('fast');

  const [editTarget, setEditTarget] = useState<Campaign | null>(null);
  const [editName, setEditName] = useState('');
  const [editAudience, setEditAudience] = useState('');
  const [editServices, setEditServices] = useState<string[]>([]);
  const [editOfferStrategy, setEditOfferStrategy] = useState<CampaignOfferStrategy>({
    ...DEFAULT_CAMPAIGN_OFFER_STRATEGY,
    services_to_emphasize: [],
    services_to_avoid: [],
  });
  const [editDailyLimit, setEditDailyLimit] = useState(50);
  const [editTimezone, setEditTimezone] = useState('America/New_York');
  const [editStartTime, setEditStartTime] = useState('08:30');
  const [editEndTime, setEditEndTime] = useState('17:00');
  const [editSendingDays, setEditSendingDays] = useState<string[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [editMailboxIds, setEditMailboxIds] = useState<string[]>([]);
  const [editTrackOpens, setEditTrackOpens] = useState(false);
  const [editAbMode, setEditAbMode] = useState<'auto_ai_decide' | 'ab_split_rotate'>('auto_ai_decide');
  const [editAutonomousApproval, setEditAutonomousApproval] = useState(true);
  const [editAutoSend, setEditAutoSend] = useState(true);
  const [editMinQc, setEditMinQc] = useState(75);
  const [editMaxRegen, setEditMaxRegen] = useState(2);
  const [editVariationCount, setEditVariationCount] = useState<2 | 3>(3);
  const [editPriority, setEditPriority] = useState(5);
  const [editGuidelines, setEditGuidelines] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<Campaign | null>(null);
  const [stopConfirmTarget, setStopConfirmTarget] = useState<Campaign | null>(null);
  const [bulkRemoveConfirmOpen, setBulkRemoveConfirmOpen] = useState(false);

  // Sequences editing
  const [editableSteps, setEditableSteps] = useState<EmailSequenceStep[]>([]);
  const [savingSeq, setSavingSeq] = useState(false);

  // Enroll Leads Modal (Paginated Individual Picker + Lead Lists)
  const [showEnrollModal, setShowEnrollModal] = useState(false);
  const [enrollTab, setEnrollTab] = useState<'lists' | 'individual'>('lists');
  const [enrollSelectedListId, setEnrollSelectedListId] = useState('');
  const [enrollSearchInput, setEnrollSearchInput] = useState('');
  const [enrollSearchDebounced, setEnrollSearchDebounced] = useState('');
  const [enrollPage, setEnrollPage] = useState(1);
  const [enrollLeadsData, setEnrollLeadsData] = useState<{ leads: Lead[]; total: number; totalPages: number }>({
    leads: [],
    total: 0,
    totalPages: 1,
  });
  const [enrollLeadsLoading, setEnrollLeadsLoading] = useState(false);
  const [enrollSelectedIds, setEnrollSelectedIds] = useState<Set<string>>(new Set());

  // AI Copy Inspector Drawer
  const [inspectLead, setInspectLead] = useState<CampaignLeadDetail | null>(null);
  const inspectLeadRef = useRef<CampaignLeadDetail | null>(null);
  inspectLeadRef.current = inspectLead;
  const [inspectStep, setInspectStep] = useState(1);
  const [generatingCopy, setGeneratingCopy] = useState(false);

  // Debounce search inputs
  useEffect(() => {
    const t = window.setTimeout(() => {
      setListSearchDebounced(listSearchInput.trim());
      setListPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [listSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setLeadsSearchDebounced(leadsSearchInput.trim());
      setLeadsPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [leadsSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQueueSearchDebounced(queueSearchInput.trim());
      setQueuePage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [queueSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setEnrollSearchDebounced(enrollSearchInput.trim());
      setEnrollPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [enrollSearchInput]);

  // Load reference data on mount / explicit open (never on high-frequency worker refresh ticks)
  const loadReferenceData = useCallback(async () => {
    try {
      const [mbRes, listRes] = await Promise.all([
        apiFetch<{ mailboxes: SafeMailbox[] }>('/api/mailboxes'),
        apiFetch<{ lists: LeadListWithStats[] }>('/api/lead-lists'),
      ]);
      setMailboxes(mbRes.mailboxes || []);
      setLeadLists(listRes.lists || []);
      if (listRes.lists?.length > 0) {
        setEnrollSelectedListId((prev) => prev || listRes.lists[0].id);
      }
    } catch {
      // Non-fatal background reference fetch; explicit errors handled on main lists
    }
  }, []);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData]);

  // Load paginated campaign list
  const loadCampaignList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const [sortBy, sortDir] = listSort.split(':') as [string, 'asc' | 'desc'];
      const params = new URLSearchParams({
        page: String(listPage),
        pageSize: '20',
        sortBy,
        sortDir,
      });
      if (listTab === 'archived') {
        params.set('archived', 'only');
      } else {
        params.set('archived', 'exclude');
        if (listTab !== 'all') {
          params.set('status', listTab);
        }
      }
      if (listSearchDebounced) {
        params.set('search', listSearchDebounced);
      }

      const res = await apiFetch<PaginatedCampaignsResponse>(`/api/campaigns?${params.toString()}`);
      setCampaigns(res.campaigns || []);
      setListTotal(res.total ?? 0);
      setListTotalPages(res.totalPages ?? 1);
      if (res.statusCounts) {
        setStatusCounts(res.statusCounts);
      }
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Failed to load campaigns.');
    } finally {
      setListLoading(false);
    }
  }, [listPage, listSort, listTab, listSearchDebounced]);

  useEffect(() => {
    if (!selectedCampaignId) {
      loadCampaignList();
    }
  }, [selectedCampaignId, loadCampaignList, refreshSignal]);

  // Load campaign detail summary (?summary=1)
  const loadCampaignSummary = useCallback(async (id: string) => {
    setDetailLoading((prev) => (detailSummary?.campaign.id === id ? prev : true));
    setDetailError(null);
    try {
      const res = await apiFetch<CampaignSummaryPayload>(`/api/campaigns/${id}?summary=1`);
      setDetailSummary(res);
      setEditableSteps(res.sequences || []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load campaign details.';
      setDetailError(msg);
      setBanner({ type: 'err', text: msg });
    } finally {
      setDetailLoading(false);
    }
  }, [detailSummary?.campaign.id]);

  // Load paginated leads tab
  const loadCampaignLeads = useCallback(async (id: string) => {
    setLeadsLoading(true);
    setLeadsError(null);
    try {
      const params = new URLSearchParams({
        page: String(leadsPage),
        pageSize: '25',
        stageFilter,
        researchFilter,
        replyFilter,
      });
      if (leadsSearchDebounced) params.set('search', leadsSearchDebounced);
      const res = await apiFetch<PaginatedCampaignLeadsResponse>(`/api/campaigns/${id}/leads?${params.toString()}`);
      setLeadsPageData(res);
      const currentInspect = inspectLeadRef.current;
      if (currentInspect) {
        const refreshedInspect = res.campaignLeads.find((cl) => cl.id === currentInspect.id);
        if (refreshedInspect) setInspectLead(refreshedInspect);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load enrolled leads.';
      setLeadsError(msg);
      setBanner({ type: 'err', text: msg });
    } finally {
      setLeadsLoading(false);
    }
  }, [leadsPage, stageFilter, researchFilter, replyFilter, leadsSearchDebounced]);

  // Load paginated queue tab
  const loadCampaignQueue = useCallback(async (id: string) => {
    setQueueLoading(true);
    setQueueError(null);
    try {
      const params = new URLSearchParams({
        page: String(queuePage),
        pageSize: '25',
        statusFilter: queueStatusFilter,
      });
      if (queueSearchDebounced) params.set('search', queueSearchDebounced);
      const res = await apiFetch<PaginatedCampaignQueueResponse>(`/api/campaigns/${id}/queue?${params.toString()}`);
      setQueueData(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load sending queue.';
      setQueueError(msg);
      setBanner({ type: 'err', text: msg });
    } finally {
      setQueueLoading(false);
    }
  }, [queuePage, queueStatusFilter, queueSearchDebounced]);

  const loadCampaignAnalytics = useCallback(
    async (id: string) => {
      setAnalyticsLoading(true);
      setAnalyticsError(null);
      try {
        const qs = buildAnalyticsQueryString(analyticsDateFilter);
        const res = await apiFetch<CampaignDetailedAnalytics>(`/api/campaigns/${id}/analytics${qs}`);
        setCampaignAnalytics(res);
      } catch (err) {
        setAnalyticsError(err instanceof Error ? err.message : 'Failed to load campaign analytics.');
      } finally {
        setAnalyticsLoading(false);
      }
    },
    [analyticsDateFilter]
  );

  useEffect(() => {
    if (!selectedCampaignId) return;
    loadCampaignSummary(selectedCampaignId);
  }, [selectedCampaignId, refreshSignal]);

  useEffect(() => {
    if (!selectedCampaignId) return;
    if (detailTab === 'leads') {
      loadCampaignLeads(selectedCampaignId);
    } else if (detailTab === 'queue') {
      loadCampaignQueue(selectedCampaignId);
    } else if (detailTab === 'analytics') {
      loadCampaignAnalytics(selectedCampaignId);
    }
  }, [selectedCampaignId, detailTab, loadCampaignLeads, loadCampaignQueue, loadCampaignAnalytics, refreshSignal]);

  // Load paginated leads in Enroll modal when open
  const loadEnrollPickerLeads = useCallback(async () => {
    if (!showEnrollModal || enrollTab !== 'individual') return;
    setEnrollLeadsLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(enrollPage),
        pageSize: '20',
      });
      if (enrollSearchDebounced) params.set('search', enrollSearchDebounced);
      const res = await apiFetch<PaginatedLeadsResponse>(`/api/leads?${params.toString()}`);
      setEnrollLeadsData({
        leads: res.leads || [],
        total: res.total ?? 0,
        totalPages: res.totalPages ?? 1,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to search leads.' });
    } finally {
      setEnrollLeadsLoading(false);
    }
  }, [showEnrollModal, enrollTab, enrollPage, enrollSearchDebounced]);

  useEffect(() => {
    loadEnrollPickerLeads();
  }, [loadEnrollPickerLeads]);

  const openCampaignDetail = (id: string) => {
    setSelectedCampaignId(id);
    setDetailTab('leads');
    setDetailError(null);
    setLeadsError(null);
    setQueueError(null);
    setPreviewQueueEmail(null);
    setLeadsPage(1);
    setQueuePage(1);
    setSelectedClIds(new Set());
    setBanner(null);
  };

  const refreshActiveView = async (campaignId?: string) => {
    const id = campaignId || selectedCampaignId;
    if (id) {
      await Promise.all([
        loadCampaignSummary(id),
        detailTab === 'leads' ? loadCampaignLeads(id) : Promise.resolve(),
        detailTab === 'queue' ? loadCampaignQueue(id) : Promise.resolve(),
      ]);
    } else {
      await loadCampaignList();
    }
  };

  // ===== Actions =====
  const handleCreateCampaign = async (payload: CreateCampaignSubmitPayload) => {
    setBusyAction('create');
    setBanner(null);
    try {
      const res = await apiFetch<{
        campaign: Campaign;
        enrollmentResult?: LeadListCampaignEnrollResult | null;
      }>('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setShowCreate(false);
      openCampaignDetail(res.campaign.id);
      const addedTxt = res.enrollmentResult
        ? ` · ${res.enrollmentResult.added} lead(s) enrolled`
        : '';
      setBanner({
        type: 'ok',
        text: `${res.campaign.campaign_mode === 'fast' ? 'Fast Campaign' : 'Campaign'} "${res.campaign.name}" created${addedTxt}.`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create campaign.' });
    } finally {
      setBusyAction(null);
    }
  };

  const openEditModal = (c: Campaign) => {
    setEditTarget(c);
    setEditName(c.name);
    setEditAudience(c.target_audience || '');
    setEditServices(c.selected_services || []);
    setEditOfferStrategy({
      offer_angle: c.offer_strategy?.offer_angle || 'auto',
      primary_offer: c.offer_strategy?.primary_offer || '',
      secondary_offer: c.offer_strategy?.secondary_offer || '',
      services_to_emphasize: c.offer_strategy?.services_to_emphasize || [],
      services_to_avoid: c.offer_strategy?.services_to_avoid || [],
      value_proposition: c.offer_strategy?.value_proposition || '',
      cta_style: c.offer_strategy?.cta_style || '',
      offer_messaging: c.offer_strategy?.offer_messaging || '',
    });
    setEditDailyLimit(c.daily_limit || 50);
    setEditTimezone(c.timezone || 'America/New_York');
    setEditStartTime(normalizeTime24h(c.start_time, '08:30'));
    setEditEndTime(normalizeTime24h(c.end_time, '17:00'));
    setEditSendingDays(c.sending_days?.length ? c.sending_days : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    setEditMailboxIds(c.mailbox_ids || []);
    setEditTrackOpens(Boolean(c.track_opens));
    setEditAbMode(c.ab_testing_mode || 'auto_ai_decide');
    setEditAutonomousApproval(c.autonomous_approval !== false);
    setEditAutoSend(c.auto_send !== false);
    setEditMinQc(c.min_quality_score ?? 75);
    setEditMaxRegen(c.max_regeneration_attempts ?? 2);
    setEditVariationCount(c.variation_count === 2 ? 2 : 3);
    setEditPriority(c.priority ?? 5);
    setEditGuidelines(c.ab_testing_guidelines || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setBusyAction(`edit:${editTarget.id}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          target_audience: editAudience,
          selected_services: editServices,
          offer_strategy: editOfferStrategy,
          daily_limit: editDailyLimit,
          timezone: editTimezone,
          start_time: editStartTime,
          end_time: editEndTime,
          sending_days: editSendingDays,
          mailbox_ids: editMailboxIds,
          track_opens: editTrackOpens,
          ab_testing_mode: editAbMode,
          autonomous_approval: editAutonomousApproval,
          auto_send: editAutoSend,
          min_quality_score: editMinQc,
          max_regeneration_attempts: editMaxRegen,
          variation_count: editVariationCount,
          priority: editPriority,
          ab_testing_guidelines: editGuidelines,
        }),
      });
      setEditTarget(null);
      setBanner({ type: 'ok', text: `Saved settings for "${editName.trim()}".` });
      await refreshActiveView(editTarget.id);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update campaign.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStatusChange = async (campaign: Campaign, nextStatus: 'active' | 'paused' | 'stopped') => {
    setBusyAction(`status:${campaign.id}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setStopConfirmTarget(null);
      setBanner({
        type: 'ok',
        text:
          nextStatus === 'active'
            ? campaign.status === 'paused'
              ? `Campaign "${campaign.name}" resumed cleanly.`
              : `Campaign "${campaign.name}" launched and scheduled.`
            : nextStatus === 'paused'
            ? `Campaign "${campaign.name}" paused.`
            : `Campaign "${campaign.name}" stopped cleanly.`,
      });
      await refreshActiveView(selectedCampaignId ? campaign.id : undefined);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDuplicate = async (campaign: Campaign) => {
    setBusyAction(`dup:${campaign.id}`);
    setBanner(null);
    try {
      const res = await apiFetch<{ campaign: Campaign }>(`/api/campaigns/${campaign.id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setBanner({ type: 'ok', text: `Duplicated into draft "${res.campaign.name}".` });
      if (selectedCampaignId) {
        openCampaignDetail(res.campaign.id);
      } else {
        await loadCampaignList();
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to duplicate campaign.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmArchive = async (campaign: Campaign) => {
    setBusyAction(`delete:${campaign.id}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setBanner({
        type: 'ok',
        text: `Archived "${campaign.name}". Campaign history, email records, and original leads remain intact.`,
      });
      if (selectedCampaignId === campaign.id) {
        setSelectedCampaignId(null);
        setDetailSummary(null);
      }
      await loadCampaignList();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Archive failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmPermanentDelete = async (campaign: Campaign) => {
    setBusyAction(`delete:${campaign.id}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}?permanent=true`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmPermanent: true }),
      });
      setDeleteTarget(null);
      setBanner({
        type: 'ok',
        text: `Permanently deleted "${campaign.name}". Original leads, mailboxes, and inbox conversations were preserved.`,
      });
      if (selectedCampaignId === campaign.id) {
        setSelectedCampaignId(null);
        setDetailSummary(null);
      }
      await loadCampaignList();
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Permanent deletion failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreCampaign = async (campaign: Campaign) => {
    setBusyAction(`restore:${campaign.id}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${campaign.id}/restore`, { method: 'POST' });
      setBanner({
        type: 'ok',
        text: `Restored "${campaign.name}" as paused. Review settings or click Resume when ready.`,
      });
      if (selectedCampaignId === campaign.id) {
        await refreshActiveView(campaign.id);
      } else {
        await loadCampaignList();
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to restore campaign.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryAllFailed = async () => {
    if (!selectedCampaignId) return;
    setBusyAction('retry-all');
    setBanner(null);
    try {
      const res = await apiFetch<{ retriedEmails: number; retriedLeads: number; errors: string[] }>(
        `/api/campaigns/${selectedCampaignId}/retry-failed`,
        { method: 'POST' }
      );
      setBanner({
        type: res.errors.length > 0 && res.retriedEmails === 0 && res.retriedLeads === 0 ? 'err' : 'ok',
        text: `Retried ${res.retriedEmails} failed email(s) and ${res.retriedLeads} lead(s)${
          res.errors.length ? ` (${res.errors.length} note(s): ${res.errors[0]})` : '.'
        }`,
      });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Retry all failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetrySingleLead = async (campaignLeadId: string) => {
    if (!selectedCampaignId) return;
    setBusyAction(`retry-cl:${campaignLeadId}`);
    setBanner(null);
    try {
      const res = await apiFetch<{ stepNumber: number }>(
        `/api/campaigns/${selectedCampaignId}/leads/${campaignLeadId}/retry`,
        { method: 'POST' }
      );
      setBanner({ type: 'ok', text: `Re-queued Step ${res.stepNumber} for this lead.` });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Retry lead failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveSingleLead = async (campaignLeadId: string) => {
    if (!selectedCampaignId) return;
    setBusyAction(`rm-cl:${campaignLeadId}`);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${selectedCampaignId}/leads/${campaignLeadId}`, { method: 'DELETE' });
      setSelectedClIds((prev) => {
        const next = new Set(prev);
        next.delete(campaignLeadId);
        return next;
      });
      setBanner({ type: 'ok', text: 'Lead removed from campaign (original lead record preserved).' });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to remove lead.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmBulkRemove = async () => {
    if (!selectedCampaignId || selectedClIds.size === 0) return;
    setBusyAction('bulk-rm');
    setBanner(null);
    try {
      const res = await apiFetch<{ removed: number }>(`/api/campaigns/${selectedCampaignId}/leads/bulk-remove`, {
        method: 'POST',
        body: JSON.stringify({ campaignLeadIds: Array.from(selectedClIds) }),
      });
      setSelectedClIds(new Set());
      setBulkRemoveConfirmOpen(false);
      setBanner({
        type: 'ok',
        text: `Removed ${res.removed} enrollment(s) from campaign (original lead records preserved).`,
      });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Bulk removal failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetrySingleEmail = async (emailId: string) => {
    if (!selectedCampaignId) return;
    setBusyAction(`retry-email:${emailId}`);
    setBanner(null);
    try {
      await apiFetch(`/api/emails/${emailId}/retry`, { method: 'POST' });
      setBanner({ type: 'ok', text: 'Failed email re-queued for next available mailbox window.' });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to retry email.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveEmail = async (emailId: string, action: 'approve' | 'reject') => {
    if (!selectedCampaignId) return;
    setBusyAction(`approve:${emailId}`);
    setBanner(null);
    try {
      await apiFetch(`/api/emails/${emailId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setBanner({
        type: 'ok',
        text: action === 'approve' ? 'Email approved and queued for sending.' : 'Email rejected.',
      });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Approval update failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveQueueEmailEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!previewQueueEmail || !selectedCampaignId) return;
    setBusyAction(`edit-email:${previewQueueEmail.id}`);
    setBanner(null);
    try {
      const res = await apiFetch<{ email: PaginatedCampaignQueueResponse['scheduledEmails'][number] }>(
        `/api/scheduled-emails/${previewQueueEmail.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            subject: editQueueSubject,
            body: editQueueBody,
          }),
        }
      );
      setPreviewQueueEmail((prev) =>
        prev ? { ...prev, subject: res.email.subject, body: res.email.body } : null
      );
      setEditingQueueEmail(false);
      setBanner({ type: 'ok', text: 'Pre-send email subject and body saved.' });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update scheduled email.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSequences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCampaignId) return;
    setSavingSeq(true);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${selectedCampaignId}/sequences`, {
        method: 'PUT',
        body: JSON.stringify({ sequences: editableSteps }),
      });
      setBanner({ type: 'ok', text: '4-step outreach sequence guidelines saved.' });
      await loadCampaignSummary(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save sequence.' });
    } finally {
      setSavingSeq(false);
    }
  };

  const handleEnrollFromList = async () => {
    if (!selectedCampaignId || !enrollSelectedListId) return;
    setBusyAction('enroll-list');
    setBanner(null);
    try {
      const res = await apiFetch<LeadListCampaignEnrollResult>(`/api/campaigns/${selectedCampaignId}/leads`, {
        method: 'POST',
        body: JSON.stringify({ leadListId: enrollSelectedListId }),
      });
      setShowEnrollModal(false);
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s) (${res.alreadyEnrolled} already enrolled, ${res.duplicateProspects} duplicate prospects, ${res.suppressed} suppressed).`,
      });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Lead list enrollment failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnrollIndividual = async (allMatching = false) => {
    if (!selectedCampaignId) return;
    if (!allMatching && enrollSelectedIds.size === 0) return;
    setBusyAction('enroll-ind');
    setBanner(null);
    try {
      const res = await apiFetch<LeadListCampaignEnrollResult>(`/api/campaigns/${selectedCampaignId}/leads`, {
        method: 'POST',
        body: JSON.stringify(
          allMatching
            ? { selectAllMatching: true, search: enrollSearchDebounced }
            : { leadIds: Array.from(enrollSelectedIds) }
        ),
      });
      setShowEnrollModal(false);
      setEnrollSelectedIds(new Set());
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s) (${res.alreadyEnrolled} already enrolled, ${res.suppressed} suppressed).`,
      });
      await refreshActiveView(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Lead enrollment failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRegenerateVariation = async (campaignLeadId: string, stepNumber: number) => {
    if (!selectedCampaignId) return;
    setGeneratingCopy(true);
    setBanner(null);
    try {
      const res = await apiFetch<{ variations: EmailVariation[] }>(
        `/api/campaigns/${selectedCampaignId}/leads/${campaignLeadId}/generate`,
        {
          method: 'POST',
          body: JSON.stringify({ stepNumber }),
        }
      );
      setInspectLead((prev) => (prev && prev.id === campaignLeadId ? { ...prev, variations: res.variations } : prev));
      setBanner({ type: 'ok', text: `Generated & evaluated copy variations for Step ${stepNumber}.` });
      await loadCampaignLeads(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Copy generation failed.' });
    } finally {
      setGeneratingCopy(false);
    }
  };

  const handleSelectVariation = async (variationId: string, customSubject?: string, customBody?: string) => {
    if (!selectedCampaignId) return;
    try {
      await apiFetch(`/api/variations/${variationId}/select`, {
        method: 'POST',
        body: JSON.stringify(customSubject !== undefined ? { subject: customSubject, body: customBody } : {}),
      });
      setBanner({ type: 'ok', text: 'Email variation updated and queued copy synced.' });
      await loadCampaignLeads(selectedCampaignId);
      await loadCampaignSummary(selectedCampaignId);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update variation.' });
    }
  };

  // ===== Detail View =====
  if (selectedCampaignId) {
    const camp = detailSummary?.campaign;
    const metrics = detailSummary?.metrics;
    const isArchived = Boolean(camp?.archived_at);
    const allVisibleSelected =
      leadsPageData.campaignLeads.length > 0 &&
      leadsPageData.campaignLeads.every((cl) => selectedClIds.has(cl.id));

    return (
      <div className="space-y-5">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => {
                setSelectedCampaignId(null);
                setDetailSummary(null);
              }}
              className="px-3 py-1.5 bg-[#0B101E] hover:bg-slate-800 border border-slate-800 text-slate-300 rounded-lg text-xs inline-flex items-center gap-1.5 shrink-0"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>All Campaigns</span>
            </button>

            {camp ? (
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg font-semibold text-white truncate">{camp.name}</h1>
                  {camp.campaign_mode === 'fast' && (
                    <span className="px-2 py-0.5 text-[11px] font-medium rounded border border-amber-500/40 bg-amber-950/50 text-amber-300 inline-flex items-center gap-1">
                      <Zap className="w-3 h-3" />
                      Fast
                    </span>
                  )}
                  <span className={`px-2 py-0.5 text-[11px] font-medium rounded border capitalize ${statusBadgeStyle(camp.status, camp.archived_at)}`}>
                    {isArchived ? 'Archived' : camp.status}
                  </span>
                </div>
                <p className="text-xs text-slate-400 truncate mt-0.5">
                  {camp.target_audience || 'General Outreach'} · {formatSendingWindow12h(camp.start_time, camp.end_time)} ({camp.timezone}) · {camp.daily_limit}/day
                </p>
              </div>
            ) : detailError ? (
              <div className="text-xs text-rose-300">Unable to load campaign header</div>
            ) : (
              <div className="h-6 w-48 bg-slate-800/80 rounded animate-pulse" />
            )}
          </div>

          {camp && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {isArchived ? (
                <>
                  <button
                    disabled={busyAction !== null}
                    onClick={() => handleRestoreCampaign(camp)}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-medium inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore Campaign</span>
                  </button>
                  <button
                    disabled={busyAction !== null}
                    onClick={() => setDeleteTarget(camp)}
                    className="px-3 py-1.5 bg-rose-950/60 hover:bg-rose-900/60 border border-rose-500/40 text-rose-300 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Permanently</span>
                  </button>
                </>
              ) : (
                <>
                  {(camp.status === 'draft' || camp.status === 'paused' || camp.status === 'completed') && (
                    <button
                      disabled={busyAction !== null}
                      onClick={() => handleStatusChange(camp, 'active')}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{camp.status === 'paused' ? 'Resume' : 'Launch'}</span>
                    </button>
                  )}
                  {camp.status === 'active' && (
                    <button
                      disabled={busyAction !== null}
                      onClick={() => handleStatusChange(camp, 'paused')}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </button>
                  )}
                  {camp.status !== 'stopped' && (
                    <button
                      disabled={busyAction !== null}
                      onClick={() => setStopConfirmTarget(camp)}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-rose-300 rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>Stop</span>
                    </button>
                  )}
                  <button
                    disabled={busyAction !== null}
                    onClick={() => openEditModal(camp)}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                  <button
                    disabled={busyAction !== null}
                    onClick={() => handleDuplicate(camp)}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Duplicate</span>
                  </button>
                  {camp.status !== 'stopped' && (
                    <button
                      disabled={busyAction !== null}
                      onClick={() => setShowEnrollModal(true)}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Enroll Leads</span>
                    </button>
                  )}
                  <button
                    disabled={busyAction !== null}
                    onClick={() => setDeleteTarget(camp)}
                    className="px-3 py-1.5 bg-slate-900 hover:bg-rose-950/60 border border-slate-800 hover:border-rose-500/40 text-slate-300 hover:text-rose-300 rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </>
              )}
              <button
                onClick={() => refreshActiveView(camp.id)}
                className="p-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 rounded-lg"
                title="Refresh campaign view"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${detailLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          )}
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

        {/* Retry All Failed Alert Banner */}
        {camp && !isArchived && camp.status !== 'stopped' && metrics && (metrics.failed_emails > 0 || metrics.needs_attention > 0) && (
          <div className="bg-rose-950/25 border border-rose-500/35 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-rose-200">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>
                {metrics.failed_emails > 0 && <strong>{metrics.failed_emails} failed send(s)</strong>}
                {metrics.failed_emails > 0 && metrics.needs_attention > 0 && ' and '}
                {metrics.needs_attention > 0 && <strong>{metrics.needs_attention} lead(s) needing attention</strong>}
                {' '}require recovery.
              </span>
            </div>
            <button
              disabled={busyAction !== null}
              onClick={handleRetryAllFailed}
              className="px-3.5 py-1.5 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{busyAction === 'retry-all' ? 'Retrying...' : 'Retry All Failed'}</span>
            </button>
          </div>
        )}

        {/* Stats Strip */}
        {detailLoading && !metrics ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-16 bg-[#0B101E] border border-slate-800/80 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : detailError && !metrics ? (
          <div className="text-xs px-4 py-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200 flex items-center justify-between gap-3">
            <span>Failed to load campaign metrics: {detailError}</span>
            <button
              onClick={() => selectedCampaignId && loadCampaignSummary(selectedCampaignId)}
              className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
            >
              Retry
            </button>
          </div>
        ) : metrics ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Enrolled Leads</div>
              <div className="text-lg font-semibold text-white font-mono tabular-nums mt-0.5">{metrics.total_leads}</div>
              <div className="text-[11px] text-slate-500">{metrics.research_completed} researched</div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Completion</div>
              <div className="text-lg font-semibold text-blue-400 font-mono tabular-nums mt-0.5">{metrics.completion_pct ?? 0}%</div>
              <div className="text-[11px] text-slate-500">{metrics.completed_leads ?? 0} finished</div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">SMTP Accepted</div>
              <div className="text-lg font-semibold text-emerald-400 font-mono tabular-nums mt-0.5">
                {metrics.emails_accepted ?? metrics.emails_sent ?? 0}
              </div>
              <div className="text-[11px] text-slate-500">
                {metrics.emails_delivered_confirmed ?? 0} confirmed · {metrics.sent_today} today
              </div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Scheduled Queue</div>
              <div className="text-lg font-semibold text-slate-200 font-mono tabular-nums mt-0.5">{metrics.scheduled_for_sending}</div>
              <div className="text-[11px] text-slate-500">{metrics.remaining_daily_capacity} left today</div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Engagement / Replies</div>
              <div className="text-lg font-semibold text-emerald-300 font-mono tabular-nums mt-0.5">
                {metrics.human_replies ?? metrics.replies}
              </div>
              <div className="text-[11px] text-slate-500">
                {metrics.open_rate_estimated ?? 0}% est. open · {metrics.click_rate ?? 0}% click · {metrics.auto_replies_ooo ?? 0} OOO
              </div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Needs Attention</div>
              <div className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${metrics.needs_attention > 0 ? 'text-amber-400' : 'text-slate-300'}`}>
                {metrics.needs_attention}
              </div>
              <div className="text-[11px] text-slate-500">{metrics.pending_manual_review} manual review</div>
            </div>
            <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
              <div className="text-slate-400">Failures / Bounces</div>
              <div className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${metrics.failed_emails > 0 ? 'text-rose-400' : 'text-slate-300'}`}>
                {metrics.failed_emails}
              </div>
              <div className="text-[11px] text-slate-500">
                {metrics.hard_bounces ?? metrics.bounced_emails ?? 0} hard · {metrics.soft_bounces ?? 0} soft
              </div>
            </div>
          </div>
        ) : null}

        {/* Detail Sub-tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg w-fit text-xs">
          <button
            onClick={() => setDetailTab('leads')}
            className={`px-3.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 ${
              detailTab === 'leads' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Enrolled Leads ({metrics?.total_leads ?? leadsPageData.total})</span>
          </button>
          <button
            onClick={() => setDetailTab('queue')}
            className={`px-3.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 ${
              detailTab === 'queue' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Sending Queue & Errors</span>
          </button>
          <button
            onClick={() => setDetailTab('analytics')}
            className={`px-3.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 ${
              detailTab === 'analytics' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Analytics</span>
          </button>
          <button
            onClick={() => setDetailTab('sequence')}
            className={`px-3.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 ${
              detailTab === 'sequence' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>4-Step Sequence</span>
          </button>
          <button
            onClick={() => setDetailTab('activity')}
            className={`px-3.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 ${
              detailTab === 'activity' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Activity Log ({detailSummary?.activityLogs?.length ?? 0})</span>
          </button>
        </div>

        {/* TAB: ENROLLED LEADS */}
        {detailTab === 'leads' && (
          <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden space-y-0">
            <div className="p-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2" />
                  <input
                    value={leadsSearchInput}
                    onChange={(e) => setLeadsSearchInput(e.target.value)}
                    placeholder="Search enrolled leads..."
                    className="bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-white w-56"
                  />
                </div>
                <select
                  value={stageFilter}
                  onChange={(e) => {
                    setStageFilter(e.target.value);
                    setLeadsPage(1);
                  }}
                  className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="all">All Stages</option>
                  <option value="queued">Queued</option>
                  <option value="waiting_eligibility">Waiting Research</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="in_sequence">In Sequence</option>
                  <option value="paused">Paused</option>
                  <option value="needs_attention">Needs Attention</option>
                  <option value="replied">Replied</option>
                  <option value="completed">Completed</option>
                </select>
                <select
                  value={researchFilter}
                  onChange={(e) => {
                    setResearchFilter(e.target.value);
                    setLeadsPage(1);
                  }}
                  className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="all">All Research</option>
                  <option value="completed">Research Complete</option>
                  <option value="pending">Pending / Running</option>
                  <option value="failed">Research Failed</option>
                </select>
                <select
                  value={replyFilter}
                  onChange={(e) => {
                    setReplyFilter(e.target.value);
                    setLeadsPage(1);
                  }}
                  className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="all">All Replies</option>
                  <option value="replied">Replied</option>
                  <option value="not_replied">No Reply Yet</option>
                </select>
              </div>

              {selectedClIds.size > 0 && (
                <button
                  onClick={() => setBulkRemoveConfirmOpen(true)}
                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Bulk Remove ({selectedClIds.size})</span>
                </button>
              )}
            </div>

            {leadsError ? (
              <div className="m-4 text-xs px-4 py-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200 flex items-center justify-between gap-3">
                <span>Failed to load enrolled leads: {leadsError}</span>
                <button
                  onClick={() => selectedCampaignId && loadCampaignLeads(selectedCampaignId)}
                  className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
                >
                  Retry
                </button>
              </div>
            ) : leadsLoading ? (
              <div className="p-5 space-y-2.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
                ))}
              </div>
            ) : leadsPageData.campaignLeads.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs space-y-2">
                <p className="text-sm text-slate-300 font-medium">No enrolled leads match this filter</p>
                <p className="text-slate-500">
                  Click "Enroll Leads" above to add leads individually or from a Lead List.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-slate-400">
                      <th className="py-3 px-4 w-8">
                        <input
                          type="checkbox"
                          checked={allVisibleSelected}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedClIds(new Set(leadsPageData.campaignLeads.map((cl) => cl.id)));
                            } else {
                              setSelectedClIds(new Set());
                            }
                          }}
                        />
                      </th>
                      <th className="py-3 px-3 font-medium">Prospect</th>
                      <th className="py-3 px-3 font-medium">Research</th>
                      <th className="py-3 px-3 font-medium">Stage & Step</th>
                      <th className="py-3 px-3 font-medium">Next Send</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {leadsPageData.campaignLeads.map((cl) => {
                      const lead = cl.lead;
                      return (
                        <tr key={cl.id} className="hover:bg-slate-900/40">
                          <td className="py-3 px-4">
                            <input
                              type="checkbox"
                              checked={selectedClIds.has(cl.id)}
                              onChange={() => {
                                setSelectedClIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(cl.id)) next.delete(cl.id);
                                  else next.add(cl.id);
                                  return next;
                                });
                              }}
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-white font-medium">
                              {lead?.company_name || `${lead?.first_name || ''} ${lead?.last_name || ''}`.trim() || lead?.email || 'Unknown Lead'}
                            </div>
                            <div className="text-slate-400 font-mono text-[11px]">{lead?.email}</div>
                            {cl.attention_reason && (
                              <div className="text-amber-300 text-[11px] mt-0.5 max-w-md">{cl.attention_reason}</div>
                            )}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap capitalize">
                            <span
                              className={
                                lead?.research_status === 'completed'
                                  ? 'text-emerald-400'
                                  : lead?.research_status === 'failed'
                                  ? 'text-rose-400'
                                  : 'text-slate-400'
                              }
                            >
                              {lead?.research_status || 'unknown'}
                            </span>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="text-slate-200">{stageLabel(cl.status)}</div>
                            <div className="text-slate-500 font-mono text-[11px]">Step {cl.current_step} / 4</div>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap">
                            {cl.next_send_at ? formatDateTime12h(cl.next_send_at) : '—'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                onClick={() => {
                                  setInspectLead(cl);
                                  setInspectStep(Math.max(1, Math.min(4, cl.current_step || 1)));
                                }}
                                className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded inline-flex items-center gap-1"
                              >
                                <Sparkles className="w-3 h-3 text-blue-400" />
                                <span>Inspect Copy</span>
                              </button>
                              {['needs_attention', 'waiting_eligibility', 'paused', 'queued'].includes(cl.status) &&
                                !isArchived &&
                                camp?.status !== 'stopped' && (
                                  <button
                                    disabled={busyAction !== null}
                                    onClick={() => handleRetrySingleLead(cl.id)}
                                    className="px-2 py-1 bg-amber-600/20 hover:bg-amber-600/35 text-amber-300 rounded inline-flex items-center gap-1"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Retry</span>
                                  </button>
                                )}
                              <button
                                disabled={busyAction !== null}
                                onClick={() => handleRemoveSingleLead(cl.id)}
                                className="p-1 text-slate-400 hover:text-rose-400"
                                title="Remove from campaign (lead record stays in Leads)"
                              >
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

            {/* Pagination Footer */}
            {leadsPageData.totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
                <span>
                  Page {leadsPageData.page} of {leadsPageData.totalPages} ({leadsPageData.total} enrolled)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={leadsPage <= 1}
                    onClick={() => setLeadsPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>
                  <button
                    disabled={leadsPage >= leadsPageData.totalPages}
                    onClick={() => setLeadsPage((p) => Math.min(leadsPageData.totalPages, p + 1))}
                    className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: SENDING QUEUE & ERRORS */}
        {detailTab === 'queue' && (
          <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
            <div className="p-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-1">
                {(['all', 'pending', 'pending_review', 'sent', 'failed', 'cancelled'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => {
                      setQueueStatusFilter(st);
                      setQueuePage(1);
                    }}
                    className={`px-2.5 py-1 rounded-md capitalize ${
                      queueStatusFilter === st ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {st === 'pending_review' ? 'Pending Review' : st} ({queueData.statusCounts[st] ?? 0})
                  </button>
                ))}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2" />
                <input
                  value={queueSearchInput}
                  onChange={(e) => setQueueSearchInput(e.target.value)}
                  placeholder="Search subject, recipient, error..."
                  className="bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-white w-60"
                />
              </div>
            </div>

            {queueError ? (
              <div className="m-4 text-xs px-4 py-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200 flex items-center justify-between gap-3">
                <span>Failed to load sending queue: {queueError}</span>
                <button
                  onClick={() => selectedCampaignId && loadCampaignQueue(selectedCampaignId)}
                  className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
                >
                  Retry
                </button>
              </div>
            ) : queueLoading ? (
              <div className="p-5 space-y-2.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
                ))}
              </div>
            ) : queueData.scheduledEmails.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-400">
                No scheduled or sent emails match this filter yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-slate-400">
                      <th className="py-3 px-4 font-medium">Scheduled / Sent</th>
                      <th className="py-3 px-3 font-medium">Prospect</th>
                      <th className="py-3 px-3 font-medium">Subject & Step</th>
                      <th className="py-3 px-3 font-medium">Status & Error</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {queueData.scheduledEmails.map((em) => (
                      <tr
                        key={em.id}
                        onClick={() => {
                          setPreviewQueueEmail(em);
                          setEditingQueueEmail(false);
                          setEditQueueSubject(em.subject);
                          setEditQueueBody(em.body);
                        }}
                        className="hover:bg-slate-900/40 cursor-pointer"
                      >
                        <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-slate-300 whitespace-nowrap">
                          <div>{formatDateTime12h(em.sent_at || em.scheduled_for_utc)}</div>
                          <div className="text-slate-500">{em.mailbox_email || 'Auto-assigned'}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-white font-medium">{em.company_name || em.lead_name || em.lead_email}</div>
                          <div className="text-slate-400 font-mono text-[11px]">{em.lead_email}</div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-200 max-w-xs truncate">{em.subject}</div>
                          <div className="text-slate-500 font-mono text-[11px]">
                            Step {em.step_number} · Var {em.variant_code} · QC {em.quality_score ?? 0}/100
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div
                            className={`capitalize font-medium ${
                              em.status === 'sent'
                                ? 'text-emerald-400'
                                : em.status === 'failed'
                                ? 'text-rose-400'
                                : em.status === 'cancelled'
                                ? 'text-slate-500'
                                : 'text-blue-400'
                            }`}
                          >
                            {em.approval_status === 'pending_review' && em.status === 'pending'
                              ? 'Pending Manual Review'
                              : em.status}
                          </div>
                          {em.last_error && (
                            <div className="text-rose-300 text-[11px] mt-0.5 max-w-sm break-words">{em.last_error}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewQueueEmail(em);
                                setEditingQueueEmail(false);
                                setEditQueueSubject(em.subject);
                                setEditQueueBody(em.body);
                              }}
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded inline-flex items-center gap-1"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{em.status !== 'sent' && em.status !== 'processing' ? 'Preview / Edit' : 'Preview'}</span>
                            </button>
                            {em.status === 'pending' && em.approval_status === 'pending_review' && (
                              <>
                                <button
                                  disabled={busyAction !== null}
                                  onClick={() => handleApproveEmail(em.id, 'approve')}
                                  className="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 rounded"
                                >
                                  Approve
                                </button>
                                <button
                                  disabled={busyAction !== null}
                                  onClick={() => handleApproveEmail(em.id, 'reject')}
                                  className="px-2 py-1 bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 rounded"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                            {em.status === 'failed' && !isArchived && camp?.status !== 'stopped' && (
                              <button
                                disabled={busyAction !== null}
                                onClick={() => handleRetrySingleEmail(em.id)}
                                className="px-2.5 py-1 bg-rose-600/25 hover:bg-rose-600/40 text-rose-200 rounded inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Retry Send</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {queueData.totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
                <span>
                  Page {queueData.page} of {queueData.totalPages} ({queueData.total} records)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    disabled={queuePage <= 1}
                    onClick={() => setQueuePage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>
                  <button
                    disabled={queuePage >= queueData.totalPages}
                    onClick={() => setQueuePage((p) => Math.min(queueData.totalPages, p + 1))}
                    className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: CAMPAIGN ANALYTICS */}
        {detailTab === 'analytics' && (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <AnalyticsDateFilter value={analyticsDateFilter} onChange={setAnalyticsDateFilter} compact />
              {campaignAnalytics?.dateRange && (
                <span className="text-[11px] text-slate-400 font-mono">
                  Window: {campaignAnalytics.dateRange.label}
                </span>
              )}
            </div>
            {analyticsError ? (
              <div className="px-4 py-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200 flex items-center justify-between">
                <span>{analyticsError}</span>
                <button
                  onClick={() => selectedCampaignId && loadCampaignAnalytics(selectedCampaignId)}
                  className="px-3 py-1 bg-rose-600 text-white rounded font-medium"
                >
                  Retry
                </button>
              </div>
            ) : analyticsLoading && !campaignAnalytics ? (
              <div className="h-40 bg-[#0B101E] border border-slate-800/80 rounded-lg animate-pulse" />
            ) : campaignAnalytics ? (
              <>
                <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-4 py-2.5 text-slate-400">
                  {campaignAnalytics.disclaimer}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Recipients</div>
                    <div className="text-lg font-mono font-semibold text-white mt-0.5">
                      {campaignAnalytics.totals.totalRecipients ?? 0}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {campaignAnalytics.totals.pending ?? 0} pending · {campaignAnalytics.totals.failed} failed
                    </div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">SMTP Accepted</div>
                    <div className="text-lg font-mono font-semibold text-white mt-0.5">
                      {campaignAnalytics.totals.accepted}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {campaignAnalytics.totals.eligibleDeliveredRecipients ?? 0} eligible recip.
                    </div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Confirmed Delivered</div>
                    <div className="text-lg font-mono font-semibold text-emerald-400 mt-0.5">
                      {campaignAnalytics.totals.confirmedDelivered} ({campaignAnalytics.totals.deliveryRate ?? 0}%)
                    </div>
                    <div className="text-[11px] text-slate-500">Webhook / DSN only</div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Opens (Est.)</div>
                    <div className="text-lg font-mono font-semibold text-slate-200 mt-0.5">
                      {campaignAnalytics.totals.uniqueOpensEstimated} ({campaignAnalytics.totals.openRateEstimated}%)
                    </div>
                    <div className="text-[11px] text-slate-500">{campaignAnalytics.totals.totalOpens} total</div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Unique Clicks</div>
                    <div className="text-lg font-mono font-semibold text-amber-300 mt-0.5">
                      {campaignAnalytics.totals.uniqueClicks} ({campaignAnalytics.totals.clickRate}%)
                    </div>
                    <div className="text-[11px] text-slate-500">{campaignAnalytics.totals.totalClicks} total</div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Human Replies</div>
                    <div className="text-lg font-mono font-semibold text-blue-400 mt-0.5">
                      {campaignAnalytics.totals.humanReplies} ({campaignAnalytics.totals.replyRate}%)
                    </div>
                    <div className="text-[11px] text-slate-500">{campaignAnalytics.totals.autoRepliesOoo} OOO excl.</div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Pos / Neg Replies</div>
                    <div className="text-lg font-mono font-semibold text-emerald-400 mt-0.5">
                      {campaignAnalytics.totals.positiveReplies}{' '}
                      <span className="text-xs text-rose-400">/ {campaignAnalytics.totals.negativeReplies ?? 0}</span>
                    </div>
                    <div className="text-[11px] text-slate-500">{campaignAnalytics.totals.positiveReplyRate ?? 0}% pos</div>
                  </div>
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-3">
                    <div className="text-slate-400">Meetings & Bounces</div>
                    <div className="text-lg font-mono font-semibold text-cyan-300 mt-0.5">
                      {campaignAnalytics.totals.meetingsBooked ?? 0} ({campaignAnalytics.totals.meetingBookingRate ?? 0}%)
                    </div>
                    <div className="text-[11px] text-rose-400">
                      {campaignAnalytics.totals.hardBounces} hard ({campaignAnalytics.totals.bounceRate ?? 0}%) ·{' '}
                      {campaignAnalytics.totals.softBounces} soft
                    </div>
                  </div>
                </div>

                {campaignAnalytics.formulaDefinitions && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                    {Object.entries(campaignAnalytics.formulaDefinitions).map(([name, formula]) => (
                      <div key={name} className="bg-[#0B101E] border border-slate-800/80 rounded-lg px-3 py-2">
                        <span className="text-slate-200 font-medium capitalize">{name.replace(/([A-Z])/g, ' $1')}: </span>
                        <span className="text-slate-400">{formula}</span>
                      </div>
                    ))}
                  </div>
                )}

                {campaignAnalytics.dailyChart && campaignAnalytics.dailyChart.length > 0 && (
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-4 space-y-3">
                    <h3 className="text-sm font-semibold text-white">Daily Campaign Trend</h3>
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={campaignAnalytics.dailyChart}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.1)" vertical={false} />
                          <XAxis dataKey="date" stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} />
                          <YAxis stroke="#64748b" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: '#0F1629',
                              borderColor: 'rgba(148,163,184,0.2)',
                              borderRadius: '8px',
                              fontSize: '12px',
                            }}
                          />
                          <Area type="monotone" dataKey="sent" name="Sent" stroke="#3B82F6" fill="#3B82F6" fillOpacity={0.18} />
                          <Area type="monotone" dataKey="delivered" name="Delivered" stroke="#10B981" fill="#10B981" fillOpacity={0.12} />
                          <Area type="monotone" dataKey="replies" name="Replies" stroke="#F59E0B" fill="none" strokeWidth={2} />
                          <Area type="monotone" dataKey="meetingsBooked" name="Meetings Booked" stroke="#06B6D4" fill="none" strokeWidth={2} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {/* Per-Step Funnel */}
                <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-white">Per-Step Sequence Funnel</h3>
                  {campaignAnalytics.byStep.length === 0 ? (
                    <div className="text-slate-500 py-4 text-center">No sequence engagement events recorded yet.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-400">
                            <th className="py-2 font-medium">Step</th>
                            <th className="py-2 font-medium text-right">Accepted</th>
                            <th className="py-2 font-medium text-right">Confirmed</th>
                            <th className="py-2 font-medium text-right">Opens (Est.)</th>
                            <th className="py-2 font-medium text-right">Clicks</th>
                            <th className="py-2 font-medium text-right">Human Replies</th>
                            <th className="py-2 font-medium text-right">OOO</th>
                            <th className="py-2 font-medium text-right">Hard / Soft Bounces</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 font-mono">
                          {campaignAnalytics.byStep.map((st) => (
                            <tr key={st.step_number}>
                              <td className="py-2 text-white">Step {st.step_number}</td>
                              <td className="py-2 text-right text-slate-300">{st.accepted}</td>
                              <td className="py-2 text-right text-emerald-400">{st.confirmedDelivered}</td>
                              <td className="py-2 text-right text-slate-300">
                                {st.uniqueOpensEstimated} ({st.totalOpens})
                              </td>
                              <td className="py-2 text-right text-amber-300">
                                {st.uniqueClicks} ({st.totalClicks})
                              </td>
                              <td className="py-2 text-right text-blue-400">{st.humanReplies}</td>
                              <td className="py-2 text-right text-slate-400">{st.autoRepliesOoo}</td>
                              <td className="py-2 text-right text-rose-400">
                                {st.hardBounces} / {st.softBounces}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Top Clicked Links */}
                {campaignAnalytics.topLinks.length > 0 && (
                  <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-4 space-y-2.5">
                    <h3 className="text-sm font-semibold text-white">Top Clicked Links</h3>
                    <div className="divide-y divide-slate-800/60">
                      {campaignAnalytics.topLinks.map((lnk) => (
                        <div key={lnk.destination_url} className="py-2 flex items-center justify-between gap-4">
                          <span className="font-mono text-blue-400 truncate">{lnk.destination_url}</span>
                          <span className="font-mono text-slate-300 shrink-0">
                            {lnk.unique_clicks} unique · {lnk.total_clicks} total
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Per-Email Delivery & Engagement Ledger */}
                <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-white">Per-Email Delivery & Engagement</h3>
                  {campaignAnalytics.byEmail.length === 0 ? (
                    <div className="text-slate-500 py-4 text-center">No scheduled or sent emails yet.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-400">
                            <th className="py-2 font-medium">Prospect</th>
                            <th className="py-2 font-medium">Step / Strategy</th>
                            <th className="py-2 font-medium">Delivery State</th>
                            <th className="py-2 font-medium text-right">Opens</th>
                            <th className="py-2 font-medium text-right">Clicks</th>
                            <th className="py-2 font-medium text-right">Reply</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {campaignAnalytics.byEmail.slice(0, 50).map((em) => (
                            <tr key={em.scheduled_email_id}>
                              <td className="py-2 pr-3">
                                <div className="text-white font-medium">{em.company_name || em.lead_name}</div>
                                <div className="text-[11px] font-mono text-slate-400">{em.lead_email}</div>
                              </td>
                              <td className="py-2 pr-3">
                                <div className="text-slate-200 truncate max-w-xs">{em.subject}</div>
                                <div className="text-[11px] font-mono text-slate-400">
                                  Step {em.step_number} · Var {em.variant_code}
                                  {em.chosen_strategy ? ` · ${em.chosen_strategy}` : ''}
                                </div>
                              </td>
                              <td className="py-2 pr-3 font-mono text-[11px] capitalize">
                                <span
                                  className={
                                    em.delivery_state === 'confirmed_delivered'
                                      ? 'text-emerald-400'
                                      : em.delivery_state === 'accepted'
                                      ? 'text-blue-400'
                                      : em.delivery_state === 'hard_bounced' || em.delivery_state === 'failed' || em.delivery_state === 'complained'
                                      ? 'text-rose-400'
                                      : em.delivery_state === 'soft_bounced'
                                      ? 'text-amber-400'
                                      : 'text-slate-400'
                                  }
                                >
                                  {em.delivery_state.replace(/_/g, ' ')}
                                </span>
                              </td>
                              <td className="py-2 text-right font-mono text-slate-300">{em.opens_total}</td>
                              <td className="py-2 text-right font-mono text-amber-300">{em.clicks_total}</td>
                              <td className="py-2 text-right font-mono text-[11px]">
                                {em.human_replied ? (
                                  <span className="text-emerald-400">Human</span>
                                ) : em.auto_replied_ooo ? (
                                  <span className="text-amber-400">OOO</span>
                                ) : (
                                  <span className="text-slate-500">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* TAB: 4-STEP SEQUENCE EDITOR */}
        {detailTab === 'sequence' && (
          <form onSubmit={handleSaveSequences} className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-white">4-Step Autonomous Outreach Sequence</h3>
                <p className="text-slate-400 mt-0.5">
                  Configure delay intervals, subject guidance, and personalization instructions per step.
                </p>
              </div>
              <button
                type="submit"
                disabled={savingSeq || isArchived}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg"
              >
                {savingSeq ? 'Saving...' : 'Save Sequence'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {editableSteps.map((step, idx) => (
                <div key={step.id || step.step_number} className="bg-[#060913] border border-slate-800 rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">Step {step.step_number}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-slate-400">Delay (days):</span>
                      <input
                        type="number"
                        min={step.step_number === 1 ? 0 : 0}
                        max={90}
                        disabled={step.step_number === 1}
                        value={step.step_number === 1 ? 0 : step.delay_days}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setEditableSteps((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, delay_days: val } : s))
                          );
                        }}
                        className="w-16 bg-[#0B101E] border border-slate-800 rounded px-2 py-1 text-white font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Subject Guidance</label>
                    <input
                      value={step.subject_guidance}
                      onChange={(e) =>
                        setEditableSteps((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, subject_guidance: e.target.value } : s))
                        )
                      }
                      className="w-full bg-[#0B101E] border border-slate-800 rounded px-3 py-1.5 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Angle & Copy Guidance</label>
                    <textarea
                      rows={3}
                      value={step.angle_guidance}
                      onChange={(e) =>
                        setEditableSteps((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, angle_guidance: e.target.value } : s))
                        )
                      }
                      className="w-full bg-[#0B101E] border border-slate-800 rounded px-3 py-1.5 text-white"
                    />
                  </div>
                </div>
              ))}
            </div>
          </form>
        )}

        {/* TAB: ACTIVITY LOG */}
        {detailTab === 'activity' && (
          <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg divide-y divide-slate-800/60 text-xs">
            {(detailSummary?.activityLogs || []).length === 0 ? (
              <div className="py-12 px-6 text-center text-slate-400">No campaign activity recorded yet.</div>
            ) : (
              detailSummary!.activityLogs.map((log) => (
                <div key={log.id} className="px-4 py-3 flex items-start justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono text-[11px] uppercase ${
                          log.level === 'error'
                            ? 'text-rose-400'
                            : log.level === 'warning'
                            ? 'text-amber-400'
                            : 'text-blue-400'
                        }`}
                      >
                        {log.action}
                      </span>
                    </div>
                    <p className="text-slate-200">{log.summary}</p>
                  </div>
                  <span className="text-slate-500 font-mono text-[11px] whitespace-nowrap">
                    {formatDateTime12h(log.created_at)}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {/* Modals & Drawers in Detail View */}
        {showEnrollModal && camp && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 space-y-4 text-xs max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">Enroll Leads into "{camp.name}"</h3>
                <button onClick={() => setShowEnrollModal(false)} className="text-slate-400 hover:text-white">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 p-1 bg-[#060913] border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setEnrollTab('lists')}
                  className={`py-2 rounded-md font-medium ${
                    enrollTab === 'lists' ? 'bg-slate-800 text-white' : 'text-slate-400'
                  }`}
                >
                  From Lead List
                </button>
                <button
                  type="button"
                  onClick={() => setEnrollTab('individual')}
                  className={`py-2 rounded-md font-medium ${
                    enrollTab === 'individual' ? 'bg-slate-800 text-white' : 'text-slate-400'
                  }`}
                >
                  Search & Pick Individual Leads
                </button>
              </div>

              {enrollTab === 'lists' ? (
                <div className="space-y-4">
                  {leadLists.length === 0 ? (
                    <p className="text-slate-400 py-4 text-center">
                      No Lead Lists created yet. Use "Search & Pick Individual Leads" or create lists on the Leads page.
                    </p>
                  ) : (
                    <>
                      <select
                        value={enrollSelectedListId}
                        onChange={(e) => setEnrollSelectedListId(e.target.value)}
                        className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                      >
                        {leadLists.map((ll) => (
                          <option key={ll.id} value={ll.id}>
                            {ll.name} ({ll.total_leads.toLocaleString()} leads · {ll.researched_leads} researched)
                          </option>
                        ))}
                      </select>
                      <div className="flex justify-end gap-2">
                        <button
                          onClick={() => setShowEnrollModal(false)}
                          className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg"
                        >
                          Cancel
                        </button>
                        <button
                          disabled={busyAction !== null || !enrollSelectedListId}
                          onClick={handleEnrollFromList}
                          className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg"
                        >
                          {busyAction === 'enroll-list' ? 'Enrolling...' : 'Enroll Lead List'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="flex-1 min-h-0 flex flex-col space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2" />
                      <input
                        value={enrollSearchInput}
                        onChange={(e) => setEnrollSearchInput(e.target.value)}
                        placeholder="Search leads by name, email, company..."
                        className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-white"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null || enrollLeadsData.total === 0}
                      onClick={() => handleEnrollIndividual(true)}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg whitespace-nowrap"
                    >
                      Enroll All {enrollLeadsData.total.toLocaleString()} Filtered
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/60 max-h-72">
                    {enrollLeadsLoading ? (
                      <div className="p-4 space-y-2">
                        {Array.from({ length: 4 }).map((_, i) => (
                          <div key={i} className="h-8 bg-slate-900/70 rounded animate-pulse" />
                        ))}
                      </div>
                    ) : enrollLeadsData.leads.length === 0 ? (
                      <div className="p-6 text-center text-slate-400">No leads match your search.</div>
                    ) : (
                      enrollLeadsData.leads.map((l) => (
                        <label key={l.id} className="flex items-center gap-3 px-3 py-2 hover:bg-slate-900/40 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={enrollSelectedIds.has(l.id)}
                            onChange={() => {
                              setEnrollSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(l.id)) next.delete(l.id);
                                else next.add(l.id);
                                return next;
                              });
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-white font-medium truncate">
                              {l.company_name || `${l.first_name} ${l.last_name}`.trim() || l.email}
                            </div>
                            <div className="text-slate-400 font-mono text-[11px] truncate">{l.email}</div>
                          </div>
                          <span className="text-[11px] text-slate-500 capitalize">{l.research_status}</span>
                        </label>
                      ))
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-2 text-slate-400">
                      <button
                        type="button"
                        disabled={enrollPage <= 1}
                        onClick={() => setEnrollPage((p) => Math.max(1, p - 1))}
                        className="px-2 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <span>
                        Page {enrollPage} / {enrollLeadsData.totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={enrollPage >= enrollLeadsData.totalPages}
                        onClick={() => setEnrollPage((p) => Math.min(enrollLeadsData.totalPages, p + 1))}
                        className="px-2 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowEnrollModal(false)}
                        className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null || enrollSelectedIds.size === 0}
                        onClick={() => handleEnrollIndividual(false)}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-medium rounded-lg"
                      >
                        {busyAction === 'enroll-ind'
                          ? 'Enrolling...'
                          : `Enroll Selected (${enrollSelectedIds.size})`}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {bulkRemoveConfirmOpen && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4 text-xs">
              <h3 className="text-sm font-semibold text-white">Remove {selectedClIds.size} Selected Lead(s)?</h3>
              <p className="text-slate-400 leading-relaxed">
                This un-enrolls the selected prospects from this campaign and cancels their pending scheduled emails. Their original lead records in Leads remain untouched.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setBulkRemoveConfirmOpen(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  disabled={busyAction !== null}
                  onClick={handleConfirmBulkRemove}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-medium rounded-lg"
                >
                  {busyAction === 'bulk-rm' ? 'Removing...' : 'Remove Selected'}
                </button>
              </div>
            </div>
          </div>
        )}

        {inspectLead && (
          <CampaignInspectorDrawer
            inspectLead={inspectLead}
            inspectStep={inspectStep}
            generatingCopy={generatingCopy}
            onStepChange={setInspectStep}
            onClose={() => setInspectLead(null)}
            onRegenerate={handleRegenerateVariation}
            onSelectVariation={handleSelectVariation}
          />
        )}

        {previewQueueEmail && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-800/80">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    {previewQueueEmail.sent_snapshot ? 'Sent Email Snapshot (Immutable)' : 'Scheduled Email Preview & Pre-Send Editor'}
                  </h3>
                  <p className="text-slate-400 mt-0.5">
                    {previewQueueEmail.company_name || previewQueueEmail.lead_name || previewQueueEmail.lead_email} · Step{' '}
                    {previewQueueEmail.step_number} · Variant {previewQueueEmail.sent_snapshot?.variant_code || previewQueueEmail.variant_code}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {previewQueueEmail.status !== 'sent' && previewQueueEmail.status !== 'processing' && !editingQueueEmail && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditQueueSubject(previewQueueEmail.subject);
                        setEditQueueBody(previewQueueEmail.body);
                        setEditingQueueEmail(true);
                      }}
                      className="px-2.5 py-1 bg-blue-600/20 hover:bg-blue-600/35 border border-blue-500/40 text-blue-300 rounded inline-flex items-center gap-1"
                    >
                      <Edit3 className="w-3 h-3" />
                      <span>Edit Subject & Body</span>
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setPreviewQueueEmail(null);
                      setEditingQueueEmail(false);
                    }}
                    className="text-slate-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-[#060913] border border-slate-800 rounded-lg p-3">
                <div>
                  <div className="text-slate-500">Time</div>
                  <div className="font-mono text-slate-200 mt-0.5">
                    {formatDateTime12h(previewQueueEmail.sent_snapshot?.sent_at || previewQueueEmail.sent_at || previewQueueEmail.scheduled_for_utc)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Mailbox</div>
                  <div className="font-mono text-slate-200 mt-0.5 truncate">
                    {previewQueueEmail.sent_snapshot?.mailbox_email || previewQueueEmail.mailbox_email || 'Auto-assigned'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">QC & Status</div>
                  <div className="font-mono text-slate-200 mt-0.5 capitalize">
                    {previewQueueEmail.quality_score ?? 0}/100 · {previewQueueEmail.status}
                  </div>
                </div>
              </div>

              {editingQueueEmail && previewQueueEmail.status !== 'sent' && previewQueueEmail.status !== 'processing' ? (
                <form onSubmit={handleSaveQueueEmailEdit} className="space-y-3 bg-[#060913] border border-blue-500/40 rounded-lg p-4">
                  <div>
                    <label className="block text-slate-400 mb-1">Subject</label>
                    <input
                      required
                      value={editQueueSubject}
                      onChange={(e) => setEditQueueSubject(e.target.value)}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Email Body</label>
                    <textarea
                      required
                      rows={9}
                      value={editQueueBody}
                      onChange={(e) => setEditQueueBody(e.target.value)}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white leading-relaxed"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingQueueEmail(false)}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busyAction === `edit-email:${previewQueueEmail.id}`}
                      className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-medium rounded-lg"
                    >
                      {busyAction === `edit-email:${previewQueueEmail.id}` ? 'Saving...' : 'Save Pre-Send Copy'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-2 bg-[#060913] border border-slate-800 rounded-lg p-4">
                  <div className="text-white font-medium">
                    Subject: {previewQueueEmail.sent_snapshot?.subject || previewQueueEmail.subject}
                  </div>
                  <div className="text-slate-300 whitespace-pre-wrap leading-relaxed">
                    {previewQueueEmail.sent_snapshot?.body || previewQueueEmail.body}
                  </div>
                </div>
              )}

              {previewQueueEmail.selection_reason && (
                <div className="text-slate-400 bg-[#060913] border border-slate-800 rounded-lg p-3">
                  Selection Rationale: {previewQueueEmail.selection_reason}
                </div>
              )}
              {previewQueueEmail.last_error && (
                <div className="text-rose-300 bg-rose-950/20 border border-rose-500/30 rounded-lg p-3">
                  Last Error: {previewQueueEmail.last_error}
                </div>
              )}
            </div>
          </div>
        )}

        {editTarget && renderEditModal()}
        {deleteTarget && (
          <DeleteCampaignModal
            campaign={deleteTarget}
            busy={busyAction === `delete:${deleteTarget.id}`}
            onClose={() => setDeleteTarget(null)}
            onConfirmArchive={handleConfirmArchive}
            onConfirmPermanent={handleConfirmPermanentDelete}
          />
        )}
        {stopConfirmTarget && renderStopConfirmModal()}
      </div>
    );
  }

  function renderStopConfirmModal() {
    if (!stopConfirmTarget) return null;
    return (
      <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
        <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4 text-xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-white">Stop "{stopConfirmTarget.name}"?</h3>
              <p className="text-slate-400 mt-1 leading-relaxed">
                Stopping permanently halts all future sends in this campaign. Stopped campaigns cannot be resumed later (use Pause if you plan to resume).
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setStopConfirmTarget(null)}
              className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg"
            >
              Cancel
            </button>
            <button
              disabled={busyAction !== null}
              onClick={() => handleStatusChange(stopConfirmTarget, 'stopped')}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-medium rounded-lg"
            >
              Stop Campaign
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderEditModal() {
    if (!editTarget) return null;
    return (
      <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
        <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto text-xs">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-white">Edit Campaign Settings</h2>
            <button onClick={() => setEditTarget(null)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Campaign Name *</label>
                <input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Target Audience</label>
                <input
                  value={editAudience}
                  onChange={(e) => setEditAudience(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-400 mb-1.5">Available GLIDE Services</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {GLIDE_SERVICES.map((svc) => (
                  <label key={svc} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editServices.includes(svc)}
                      onChange={() =>
                        setEditServices((prev) =>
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
              value={editOfferStrategy}
              onChange={setEditOfferStrategy}
              serviceOptions={GLIDE_SERVICES}
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Daily Limit</label>
                <input
                  type="number"
                  min={1}
                  max={5000}
                  value={editDailyLimit}
                  onChange={(e) => setEditDailyLimit(Number(e.target.value))}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Start (Local AM/PM)</label>
                <TimePicker12h
                  ariaLabel="Campaign start time"
                  value={editStartTime}
                  onChange={setEditStartTime}
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">End (Local AM/PM)</label>
                <TimePicker12h
                  ariaLabel="Campaign end time"
                  value={editEndTime}
                  onChange={setEditEndTime}
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Default Timezone</label>
                <select
                  value={editTimezone}
                  onChange={(e) => setEditTimezone(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2 py-2 text-white"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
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
                      setEditSendingDays((prev) =>
                        prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
                      )
                    }
                    className={`px-3 py-1.5 rounded-md border ${
                      editSendingDays.includes(day)
                        ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                        : 'bg-[#060913] border-slate-800 text-slate-400'
                    }`}
                  >
                    {day}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">Variations</label>
                <select
                  disabled={detailSummary?.hasSentEmails && detailSummary?.campaign.id === editTarget.id}
                  value={editVariationCount}
                  onChange={(e) => setEditVariationCount(Number(e.target.value) === 2 ? 2 : 3)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono disabled:opacity-50"
                >
                  <option value={3}>3 (A/B/C)</option>
                  <option value={2}>2 (A/B)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Min QC Score</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={editMinQc}
                  onChange={(e) => setEditMinQc(Number(e.target.value))}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Max Retries</label>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={editMaxRegen}
                  onChange={(e) => setEditMaxRegen(Number(e.target.value))}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Priority</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={editPriority}
                  onChange={(e) => setEditPriority(Number(e.target.value))}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editAutonomousApproval}
                  onChange={(e) => setEditAutonomousApproval(e.target.checked)}
                />
                <span>Autonomous AI Approval</span>
              </label>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editAutoSend}
                  onChange={(e) => setEditAutoSend(e.target.checked)}
                />
                <span>Automatic Delivery Engine</span>
              </label>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editTrackOpens}
                  onChange={(e) => setEditTrackOpens(e.target.checked)}
                />
                <span>Track Opens</span>
              </label>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">A/B Testing Strategy</label>
              <select
                value={editAbMode}
                onChange={(e) => setEditAbMode(e.target.value as 'auto_ai_decide' | 'ab_split_rotate')}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              >
                <option value="auto_ai_decide">AI Auto-Decide per Prospect</option>
                <option value="ab_split_rotate">Even A/B Split Rotation</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">AI Guidelines</label>
              <textarea
                rows={2}
                value={editGuidelines}
                onChange={(e) => setEditGuidelines(e.target.value)}
                className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1.5">Assigned Mailboxes ({editMailboxIds.length})</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-28 overflow-y-auto bg-[#060913] border border-slate-800 rounded-lg p-2.5">
                {mailboxes.map((mb) => (
                  <label key={mb.id} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editMailboxIds.includes(mb.id)}
                      onChange={() =>
                        setEditMailboxIds((prev) =>
                          prev.includes(mb.id) ? prev.filter((x) => x !== mb.id) : [...prev, mb.id]
                        )
                      }
                    />
                    <span className="font-mono truncate">{mb.email}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="px-4 py-2 bg-slate-800 text-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction !== null}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg"
              >
                {busyAction?.startsWith('edit:') ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ===== Main Campaigns List View =====
  const listTabs: Array<{ id: CampaignListTab; label: string; count: number }> = [
    { id: 'all', label: 'All Campaigns', count: statusCounts.all },
    { id: 'active', label: 'Active', count: statusCounts.active },
    { id: 'paused', label: 'Paused', count: statusCounts.paused },
    { id: 'draft', label: 'Drafts', count: statusCounts.draft },
    { id: 'completed', label: 'Completed', count: statusCounts.completed },
    { id: 'stopped', label: 'Stopped', count: statusCounts.stopped },
    { id: 'archived', label: 'Archived', count: statusCounts.archived },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Outreach Campaigns</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Fast 1-click campaigns and autonomous multi-step cold email sequences with server-side pagination and safe archiving.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => loadCampaignList()}
            className="px-3 py-2 text-xs font-medium bg-[#0B101E] hover:bg-slate-800 border border-slate-800 text-slate-200 rounded-lg inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            onClick={() => {
              setCreateInitialMode('fast');
              setShowCreate(true);
            }}
            className="px-3.5 py-2 text-xs font-medium bg-amber-600 hover:bg-amber-500 text-white rounded-lg inline-flex items-center gap-1.5"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Fast Campaign</span>
          </button>
          <button
            onClick={() => {
              setCreateInitialMode('standard');
              setShowCreate(true);
            }}
            className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg inline-flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Campaign</span>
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

      {listError && (
        <div className="text-xs px-4 py-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-rose-200 flex items-center justify-between gap-3">
          <span>Failed to load campaigns: {listError}</span>
          <button
            onClick={() => loadCampaignList()}
            className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded font-medium"
          >
            Retry
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg text-xs">
          {listTabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setListTab(t.id);
                setListPage(1);
              }}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors whitespace-nowrap ${
                listTab === t.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label} ({t.count})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={listSearchInput}
              onChange={(e) => setListSearchInput(e.target.value)}
              placeholder="Search campaigns..."
              className="bg-[#0B101E] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-white w-56"
            />
          </div>
          <select
            value={listSort}
            onChange={(e) => {
              setListSort(e.target.value as typeof listSort);
              setListPage(1);
            }}
            className="bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
          >
            <option value="created_at:desc">Newest First</option>
            <option value="updated_at:desc">Recently Updated</option>
            <option value="priority:desc">Highest Priority</option>
            <option value="name:asc">Name (A–Z)</option>
          </select>
        </div>
      </div>

      {/* Campaigns Table */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {listLoading ? (
          <div className="p-5 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-12 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : campaigns.length === 0 ? (
          <div className="py-14 px-6 text-center space-y-3">
            <p className="text-sm font-medium text-slate-200">
              {listTab === 'archived'
                ? 'No archived campaigns'
                : listSearchDebounced || listTab !== 'all'
                ? 'No campaigns match the current filter'
                : 'No campaigns yet'}
            </p>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              {listTab === 'archived'
                ? 'Archived campaigns appear here so you can restore them or review historical metrics anytime.'
                : 'Use Fast Campaign to launch in one click with a Lead List, or New Campaign for custom sequence & quality controls.'}
            </p>
            {listTab === 'all' && !listSearchDebounced && (
              <div className="pt-1 flex justify-center gap-2 text-xs">
                <button
                  onClick={() => {
                    setCreateInitialMode('fast');
                    setShowCreate(true);
                  }}
                  className="px-3.5 py-2 bg-amber-600 hover:bg-amber-500 text-white font-medium rounded-lg inline-flex items-center gap-1.5"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Create Fast Campaign</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 font-medium">Campaign</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-3 font-medium text-right">Leads</th>
                  <th className="py-3 px-3 font-medium text-right">Sent</th>
                  <th className="py-3 px-3 font-medium text-right">Pending</th>
                  <th className="py-3 px-3 font-medium text-right">Failed</th>
                  <th className="py-3 px-3 font-medium text-right">Replies</th>
                  <th className="py-3 px-3 font-medium">Window & Priority</th>
                  <th className="py-3 px-4 font-medium text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {campaigns.map((c) => {
                  const isArchived = Boolean(c.archived_at);
                  const failTotal = (c.failed_count ?? 0) + (c.needs_attention_count ?? 0);
                  return (
                    <tr
                      key={c.id}
                      onClick={() => openCampaignDetail(c.id)}
                      className="hover:bg-slate-900/45 cursor-pointer transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="text-white font-medium">{c.name}</span>
                          {c.campaign_mode === 'fast' && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-amber-500/40 bg-amber-950/50 text-amber-300 inline-flex items-center gap-1">
                              <Zap className="w-2.5 h-2.5" />
                              Fast
                            </span>
                          )}
                          {isArchived && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded border border-slate-700 bg-slate-800 text-slate-300 inline-flex items-center gap-1">
                              <Archive className="w-2.5 h-2.5" />
                              Archived
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate max-w-xs mt-0.5">
                          {c.target_audience || 'General Outreach'}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className={`px-2 py-0.5 text-[11px] font-medium rounded border capitalize ${statusBadgeStyle(c.status, c.archived_at)}`}>
                          {isArchived ? 'Archived' : c.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-200">{c.leads_count ?? 0}</td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-400">{c.sent_count ?? 0}</td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-blue-400">{c.pending_count ?? 0}</td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums">
                        <span className={failTotal > 0 ? 'text-rose-400 font-semibold' : 'text-slate-500'}>
                          {failTotal}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-emerald-300">{c.replies_count ?? 0}</td>
                      <td className="py-3.5 px-3 whitespace-nowrap text-[11px] text-slate-400 font-mono">
                        <div>{formatSendingWindow12h(c.start_time, c.end_time)}</div>
                        <div className="text-slate-500">P{c.priority} · {c.daily_limit}/d</div>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => openCampaignDetail(c.id)}
                            className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-slate-800"
                            title="Open Campaign Details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {isArchived ? (
                            <button
                              disabled={busyAction !== null}
                              onClick={() => handleRestoreCampaign(c)}
                              className="px-2 py-1 bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 rounded text-[11px] inline-flex items-center gap-1"
                              title="Restore Campaign"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Restore</span>
                            </button>
                          ) : (
                            <>
                              {(c.status === 'draft' || c.status === 'paused' || c.status === 'completed') && (
                                <button
                                  disabled={busyAction !== null}
                                  onClick={() => handleStatusChange(c, 'active')}
                                  className="p-1.5 text-emerald-400 hover:text-emerald-300 rounded hover:bg-slate-800"
                                  title={c.status === 'paused' ? 'Resume Campaign' : 'Launch Campaign'}
                                >
                                  <Play className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {c.status === 'active' && (
                                <button
                                  disabled={busyAction !== null}
                                  onClick={() => handleStatusChange(c, 'paused')}
                                  className="p-1.5 text-amber-400 hover:text-amber-300 rounded hover:bg-slate-800"
                                  title="Pause Campaign"
                                >
                                  <Pause className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {c.status !== 'stopped' && (
                                <button
                                  disabled={busyAction !== null}
                                  onClick={() => setStopConfirmTarget(c)}
                                  className="p-1.5 text-slate-400 hover:text-rose-400 rounded hover:bg-slate-800"
                                  title="Stop Campaign"
                                >
                                  <Square className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                disabled={busyAction !== null}
                                onClick={() => openEditModal(c)}
                                className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-slate-800"
                                title="Edit Campaign"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                disabled={busyAction !== null}
                                onClick={() => handleDuplicate(c)}
                                className="p-1.5 text-slate-400 hover:text-white rounded hover:bg-slate-800"
                                title="Duplicate Campaign"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}

                          <button
                            disabled={busyAction !== null}
                            onClick={() => setDeleteTarget(c)}
                            className="p-1.5 text-slate-400 hover:text-rose-400 rounded hover:bg-slate-800"
                            title={isArchived ? 'Delete Permanently' : 'Archive or Delete Campaign'}
                          >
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

        {/* List Pagination Footer */}
        {listTotalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
            <span>
              Showing page {listPage} of {listTotalPages} ({listTotal} total campaigns)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                disabled={listPage <= 1}
                onClick={() => setListPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                disabled={listPage >= listTotalPages}
                onClick={() => setListPage((p) => Math.min(listTotalPages, p + 1))}
                className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded disabled:opacity-40 text-slate-200 inline-flex items-center gap-1"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Create Campaign Modal */}
      {showCreate && (
        <CreateCampaignModal
          initialMode={createInitialMode}
          mailboxes={mailboxes}
          leadLists={leadLists}
          busy={busyAction === 'create'}
          onClose={() => setShowCreate(false)}
          onSubmit={handleCreateCampaign}
        />
      )}

      {/* Edit Modal */}
      {editTarget && renderEditModal()}

      {/* Delete / Archive Modal */}
      {deleteTarget && (
        <DeleteCampaignModal
          campaign={deleteTarget}
          busy={busyAction === `delete:${deleteTarget.id}`}
          onClose={() => setDeleteTarget(null)}
          onConfirmArchive={handleConfirmArchive}
          onConfirmPermanent={handleConfirmPermanentDelete}
        />
      )}

      {/* Stop Confirmation Modal */}
      {stopConfirmTarget && renderStopConfirmModal()}
    </div>
  );
}
