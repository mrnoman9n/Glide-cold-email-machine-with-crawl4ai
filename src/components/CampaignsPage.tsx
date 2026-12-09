import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart2,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  Folder,
  Lock,
  Mail,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type {
  Campaign,
  CampaignLeadDetail,
  CampaignMetrics,
  EmailSequenceStep,
  EmailVariation,
  Lead,
  LeadListCampaignEnrollResult,
  LeadListWithStats,
  PaginatedLeadsResponse,
  SafeMailbox,
  ScheduledEmail,
} from '../types.ts';

interface CampaignsPageProps {
  refreshSignal: number;
}

const GLIDE_SERVICES = [
  'AI Receptionist',
  '24/7 AI Call Handling',
  'Website Chat Assistants',
  'Automated Appointment Booking',
  'Business Workflow Automation',
  'Lead Follow-up Automation',
];

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Berlin',
  'Australia/Sydney',
  'UTC',
];

interface ActivityLogRow {
  id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  summary: string;
  level: 'info' | 'warning' | 'error';
  created_at: string;
}

interface CampaignDetailPayload {
  campaign: Campaign;
  sequences: EmailSequenceStep[];
  campaignLeads: CampaignLeadDetail[];
  scheduledEmails: ScheduledEmail[];
  metrics?: CampaignMetrics;
  activityLogs?: ActivityLogRow[];
  hasSentEmails?: boolean;
}

type ConfirmAction =
  | { type: 'delete_campaign'; campaign: Campaign }
  | { type: 'stop_campaign'; campaign: Campaign }
  | { type: 'remove_leads'; campaignId: string; campaignName: string; campaignLeadIds: string[]; summary: string }
  | null;

const PAGE_SIZE = 25;

export function CampaignsPage({ refreshSignal }: CampaignsPageProps) {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [mailboxes, setMailboxes] = useState<SafeMailbox[]>([]);
  const [allLeads, setAllLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Campaign list filters
  const [campaignSearch, setCampaignSearch] = useState('');
  const [campaignStatusFilter, setCampaignStatusFilter] = useState<'all' | Campaign['status']>('all');

  // Selected campaign detail state
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'leads' | 'sequence' | 'queue' | 'activity'>('leads');
  const [detailData, setDetailData] = useState<CampaignDetailPayload | null>(null);
  const [savingSequences, setSavingSequences] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  // Confirmation modal
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Create modal
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newAudience, setNewAudience] = useState('Local HVAC & Plumbing owners in US/UK');
  const [newServices, setNewServices] = useState<string[]>([
    'AI Receptionist',
    '24/7 AI Call Handling',
    'Automated Appointment Booking',
  ]);
  const [newDailyLimit, setNewDailyLimit] = useState(40);
  const [newTimezone, setNewTimezone] = useState('America/New_York');
  const [newStartTime, setNewStartTime] = useState('08:30');
  const [newEndTime, setNewEndTime] = useState('17:00');
  const [newSendingDays, setNewSendingDays] = useState<string[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [newMailboxIds, setNewMailboxIds] = useState<string[]>([]);
  const [newTrackOpens, setNewTrackOpens] = useState(false);
  const [newAbMode, setNewAbMode] = useState<'auto_ai_decide' | 'ab_split_rotate'>('auto_ai_decide');
  const [newAutonomousApproval, setNewAutonomousApproval] = useState(true);
  const [newAutoSend, setNewAutoSend] = useState(true);
  const [newMinQualityScore, setNewMinQualityScore] = useState(75);
  const [newMaxRegen, setNewMaxRegen] = useState(2);
  const [newVariationCount, setNewVariationCount] = useState<2 | 3>(3);
  const [newPriority, setNewPriority] = useState(5);
  const [newAbGuidelines, setNewAbGuidelines] = useState('');

  // Full Campaign Edit modal
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editSettings, setEditSettings] = useState({
    name: '',
    target_audience: '',
    selected_services: [] as string[],
    mailbox_ids: [] as string[],
    timezone: 'America/New_York',
    track_opens: false,
    auto_reply_policy: 'manual_approval' as 'manual_approval' | 'notify_only',
    ab_testing_mode: 'auto_ai_decide' as 'auto_ai_decide' | 'ab_split_rotate',
    autonomous_approval: true,
    auto_send: true,
    min_quality_score: 75,
    max_regeneration_attempts: 2,
    variation_count: 3 as 2 | 3,
    daily_limit: 40,
    priority: 5,
    start_time: '08:30',
    end_time: '17:00',
    sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    ab_testing_guidelines: '',
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Enroll leads modal (paginated server-side for 50k+ lead support + Lead List enrollment)
  const [showEnrollModal, setShowEnrollModal] = useState(false);
  const [enrollMode, setEnrollMode] = useState<'leads' | 'list'>('leads');
  const [enrollLeadIds, setEnrollLeadIds] = useState<string[]>([]);
  const [enrollSearch, setEnrollSearch] = useState('');
  const [enrollPage, setEnrollPage] = useState(1);
  const [enrollTotal, setEnrollTotal] = useState(0);
  const [enrollTotalPages, setEnrollTotalPages] = useState(1);
  const [enrollLoading, setEnrollLoading] = useState(false);
  const [leadLists, setLeadLists] = useState<LeadListWithStats[]>([]);
  const [selectedEnrollListId, setSelectedEnrollListId] = useState('');
  const [enrollingListBusy, setEnrollingListBusy] = useState(false);

  // Enrolled Leads filters, selection & pagination
  const [clSearch, setClSearch] = useState('');
  const [clResearchFilter, setClResearchFilter] = useState<'all' | 'completed' | 'researching' | 'pending' | 'failed'>('all');
  const [clStatusFilter, setClStatusFilter] = useState<string>('all');
  const [clReplyFilter, setClReplyFilter] = useState<'all' | 'replied' | 'interested' | 'no_reply'>('all');
  const [clPage, setClPage] = useState(1);
  const [selectedClIds, setSelectedClIds] = useState<string[]>([]);

  // Send Queue filters & pagination
  const [queueSearch, setQueueSearch] = useState('');
  const [queueStatusFilter, setQueueStatusFilter] = useState<'all' | 'pending' | 'pending_review' | 'sent' | 'failed' | 'cancelled'>('all');
  const [queuePage, setQueuePage] = useState(1);
  const [queueActionId, setQueueActionId] = useState<string | null>(null);

  // AI Copywriter & QC Inspector drawer
  const [inspectLead, setInspectLead] = useState<CampaignLeadDetail | null>(null);
  const inspectLeadRef = useRef<CampaignLeadDetail | null>(null);
  useEffect(() => {
    inspectLeadRef.current = inspectLead;
  }, [inspectLead]);
  const [inspectStep, setInspectStep] = useState(1);
  const [generatingCopy, setGeneratingCopy] = useState(false);
  const [retryingLeadId, setRetryingLeadId] = useState<string | null>(null);
  const [editingVar, setEditingVar] = useState<EmailVariation | null>(null);
  const [editSubj, setEditSubj] = useState('');
  const [editBody, setEditBody] = useState('');
  const [copiedVarId, setCopiedVarId] = useState<string | null>(null);

  const loadEnrollLeads = async (targetPage: number, searchTerm: string) => {
    setEnrollLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(targetPage),
        pageSize: '50',
        search: searchTerm.trim(),
        sortBy: 'created_at',
        sortDir: 'desc',
      });
      const lRes = await apiFetch<PaginatedLeadsResponse>(`/api/leads?${qs.toString()}`);
      setAllLeads(lRes.leads);
      setEnrollPage(lRes.page);
      setEnrollTotal(lRes.total);
      setEnrollTotalPages(lRes.totalPages);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load leads.' });
    } finally {
      setEnrollLoading(false);
    }
  };

  const loadList = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [cRes, mRes, llRes] = await Promise.all([
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
        apiFetch<{ mailboxes: SafeMailbox[] }>('/api/mailboxes'),
        apiFetch<{ lists: LeadListWithStats[] }>('/api/lead-lists').catch(() => ({ lists: [] as LeadListWithStats[] })),
      ]);
      setCampaigns(cRes.campaigns);
      setMailboxes(mRes.mailboxes);
      setLeadLists(llRes.lists || []);
      if (llRes.lists?.length && !selectedEnrollListId) {
        setSelectedEnrollListId(llRes.lists[0].id);
      }
      if (cRes.campaigns.length > 0 && !selectedCampaignId) {
        setSelectedCampaignId(cRes.campaigns[0].id);
      }
      if (mRes.mailboxes.length > 0 && newMailboxIds.length === 0) {
        setNewMailboxIds(mRes.mailboxes.filter((m) => m.is_enabled).map((m) => m.id));
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load campaigns.' });
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const loadDetail = async (id: string, showSpinner = false) => {
    if (showSpinner) setDetailLoading(true);
    try {
      const res = await apiFetch<CampaignDetailPayload>(`/api/campaigns/${id}`);
      setDetailData(res);
      const curInspect = inspectLeadRef.current;
      if (curInspect) {
        const refreshed = res.campaignLeads.find((cl) => cl.id === curInspect.id);
        if (refreshed) setInspectLead(refreshed);
      }
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load campaign details.' });
    } finally {
      if (showSpinner) setDetailLoading(false);
    }
  };

  useEffect(() => {
    loadList(refreshSignal > 0);
    if (selectedCampaignId) loadDetail(selectedCampaignId);
  }, [refreshSignal]);

  useEffect(() => {
    setSelectedClIds([]);
    setClPage(1);
    setQueuePage(1);
    if (selectedCampaignId) {
      loadDetail(selectedCampaignId, true);
    } else {
      setDetailData(null);
    }
  }, [selectedCampaignId]);

  // Background polling while active campaign details are open so WS misses still stay live
  useEffect(() => {
    if (!selectedCampaignId || detailData?.campaign.status !== 'active') return;
    const handle = setInterval(() => {
      loadDetail(selectedCampaignId, false);
      loadList(true);
    }, 8000);
    return () => clearInterval(handle);
  }, [selectedCampaignId, detailData?.campaign.status]);

  useEffect(() => {
    if (!showEnrollModal) return;
    const handle = setTimeout(() => {
      loadEnrollLeads(1, enrollSearch);
    }, 200);
    return () => clearTimeout(handle);
  }, [showEnrollModal, enrollSearch]);

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ campaign: Campaign }>('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          target_audience: newAudience,
          selected_services: newServices,
          daily_limit: newDailyLimit,
          timezone: newTimezone,
          start_time: newStartTime,
          end_time: newEndTime,
          sending_days: newSendingDays,
          mailbox_ids: newMailboxIds,
          track_opens: newTrackOpens,
          ab_testing_mode: newAbMode,
          autonomous_approval: newAutonomousApproval,
          auto_send: newAutoSend,
          min_quality_score: newMinQualityScore,
          max_regeneration_attempts: newMaxRegen,
          variation_count: newVariationCount,
          priority: newPriority,
          ab_testing_guidelines: newAbGuidelines,
        }),
      });
      setShowCreate(false);
      setNewName('');
      await loadList();
      setSelectedCampaignId(res.campaign.id);
      setBanner({ type: 'ok', text: `Campaign "${res.campaign.name}" created with autonomous outreach settings.` });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to create campaign.' });
    }
  };

  const openCampaignEditor = () => {
    if (!detailData) return;
    const c = detailData.campaign;
    setEditSettings({
      name: c.name,
      target_audience: c.target_audience || '',
      selected_services: c.selected_services || [],
      mailbox_ids: c.mailbox_ids || [],
      timezone: c.timezone || 'America/New_York',
      track_opens: Boolean(c.track_opens),
      auto_reply_policy: c.auto_reply_policy || 'manual_approval',
      ab_testing_mode: c.ab_testing_mode || 'auto_ai_decide',
      autonomous_approval: c.autonomous_approval ?? true,
      auto_send: c.auto_send ?? true,
      min_quality_score: c.min_quality_score ?? 75,
      max_regeneration_attempts: c.max_regeneration_attempts ?? 2,
      variation_count: (c.variation_count === 2 ? 2 : 3) as 2 | 3,
      daily_limit: c.daily_limit ?? 40,
      priority: c.priority ?? 5,
      start_time: c.start_time || '08:30',
      end_time: c.end_time || '17:00',
      sending_days: c.sending_days || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      ab_testing_guidelines: c.ab_testing_guidelines || '',
    });
    setShowSettingsModal(true);
  };

  const handleSaveCampaignEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailData) return;
    setSavingSettings(true);
    try {
      const payload: Record<string, unknown> = { ...editSettings };
      if (detailData.hasSentEmails) {
        delete payload.variation_count;
      }
      await apiFetch(`/api/campaigns/${detailData.campaign.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setShowSettingsModal(false);
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      setBanner({ type: 'ok', text: 'Campaign configuration saved.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save campaign settings.' });
    } finally {
      setSavingSettings(false);
    }
  };

  const setCampaignStatus = async (id: string, status: Campaign['status']) => {
    try {
      await apiFetch(`/api/campaigns/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadList(true);
      if (selectedCampaignId === id) await loadDetail(id);
      setBanner({
        type: 'ok',
        text:
          status === 'active'
            ? 'Campaign active. Autonomous research, copywriting, QC scoring, and sending pipeline running.'
            : status === 'paused'
            ? 'Campaign paused. Pending sends and future copy generation are safely held.'
            : status === 'stopped'
            ? 'Campaign stopped. Pending queue cancelled cleanly.'
            : `Campaign status updated to ${status}.`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Status update failed.' });
    }
  };

  const handleDuplicateCampaign = async (id: string, overrides?: Record<string, unknown>) => {
    setDuplicatingId(id);
    try {
      const res = await apiFetch<{ campaign: Campaign }>(`/api/campaigns/${id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify(overrides || {}),
      });
      setShowSettingsModal(false);
      await loadList(true);
      setSelectedCampaignId(res.campaign.id);
      setBanner({
        type: 'ok',
        text: `Duplicated campaign into "${res.campaign.name}" (draft). Review settings or click Launch when ready.`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to duplicate campaign.' });
    } finally {
      setDuplicatingId(null);
    }
  };

  const executeConfirmAction = async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.type === 'delete_campaign') {
        await apiFetch(`/api/campaigns/${confirmAction.campaign.id}`, { method: 'DELETE' });
        if (selectedCampaignId === confirmAction.campaign.id) {
          setSelectedCampaignId(null);
          setDetailData(null);
        }
        await loadList(true);
        setBanner({ type: 'ok', text: `Deleted campaign "${confirmAction.campaign.name}". Lead records remain in Leads DB.` });
      } else if (confirmAction.type === 'stop_campaign') {
        await setCampaignStatus(confirmAction.campaign.id, 'stopped');
      } else if (confirmAction.type === 'remove_leads') {
        const res = await apiFetch<{ ok: boolean; removed: number }>(
          `/api/campaigns/${confirmAction.campaignId}/leads/bulk-remove`,
          {
            method: 'POST',
            body: JSON.stringify({ campaignLeadIds: confirmAction.campaignLeadIds }),
          }
        );
        setSelectedClIds([]);
        await Promise.all([loadDetail(confirmAction.campaignId), loadList(true)]);
        setBanner({
          type: 'ok',
          text: `Removed ${res.removed} lead(s) from "${confirmAction.campaignName}". Original lead records are preserved.`,
        });
      }
      setConfirmAction(null);
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleSaveSequences = async () => {
    if (!detailData) return;
    setSavingSequences(true);
    try {
      const res = await apiFetch<{ sequences: EmailSequenceStep[] }>(
        `/api/campaigns/${detailData.campaign.id}/sequences`,
        {
          method: 'PUT',
          body: JSON.stringify({ sequences: detailData.sequences }),
        }
      );
      setDetailData({ ...detailData, sequences: res.sequences });
      setBanner({
        type: 'ok',
        text: '4-step sequence saved. Future ungenerated steps will use the updated schedule delays and copy guidance.',
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to save sequence.' });
    } finally {
      setSavingSequences(false);
    }
  };

  const handleEnrollLeads = async () => {
    if (!detailData || enrollLeadIds.length === 0) return;
    try {
      const res = await apiFetch<LeadListCampaignEnrollResult>(`/api/campaigns/${detailData.campaign.id}/leads`, {
        method: 'POST',
        body: JSON.stringify({ leadIds: enrollLeadIds }),
      });
      setShowEnrollModal(false);
      setEnrollLeadIds([]);
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      const notes = [
        res.duplicateProspects > 0 ? `${res.duplicateProspects} duplicate prospect(s) excluded` : '',
        res.alreadyEnrolled > 0 ? `${res.alreadyEnrolled} already enrolled` : '',
        res.suppressed > 0 ? `${res.suppressed} suppressed` : '',
      ]
        .filter(Boolean)
        .join(', ');
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s)${notes ? ` (${notes})` : ''}.`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to enroll leads.' });
    }
  };

  const handleEnrollFromList = async () => {
    if (!detailData || !selectedEnrollListId) return;
    setEnrollingListBusy(true);
    try {
      const res = await apiFetch<LeadListCampaignEnrollResult>(`/api/lead-lists/${selectedEnrollListId}/enroll-campaign`, {
        method: 'POST',
        body: JSON.stringify({ campaignId: detailData.campaign.id }),
      });
      setShowEnrollModal(false);
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      const listName = leadLists.find((l) => l.id === selectedEnrollListId)?.name || 'selected list';
      const excludedParts = [
        res.duplicateProspects > 0 ? `${res.duplicateProspects} duplicate prospect(s) excluded` : '',
        res.alreadyEnrolled > 0 ? `${res.alreadyEnrolled} already enrolled` : '',
        res.suppressed > 0 ? `${res.suppressed} suppressed` : '',
        res.ineligible > 0 ? `${res.ineligible} ineligible` : '',
      ]
        .filter(Boolean)
        .join(', ');
      setBanner({
        type: 'ok',
        text: `Enrolled ${res.added} lead(s) from list "${listName}"${excludedParts ? ` (${excludedParts})` : ''}.`,
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to enroll lead list.' });
    } finally {
      setEnrollingListBusy(false);
    }
  };

  const handleRetryLead = async (campLeadId: string) => {
    if (!detailData) return;
    setRetryingLeadId(campLeadId);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${detailData.campaign.id}/leads/${campLeadId}/retry`, {
        method: 'POST',
      });
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      setBanner({ type: 'ok', text: 'Re-queued prospect into autonomous research & copywriting pipeline.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Retry failed.' });
    } finally {
      setRetryingLeadId(null);
    }
  };

  const handleQueueApproveReject = async (emailId: string, action: 'approve' | 'reject') => {
    if (!detailData) return;
    setQueueActionId(emailId);
    try {
      await apiFetch(`/api/emails/${emailId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      setBanner({
        type: 'ok',
        text: action === 'approve' ? 'Email approved for scheduled delivery.' : 'Email draft rejected and held for review.',
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Approval update failed.' });
    } finally {
      setQueueActionId(null);
    }
  };

  const handleQueueRetrySend = async (emailId: string) => {
    if (!detailData) return;
    setQueueActionId(emailId);
    try {
      await apiFetch(`/api/emails/${emailId}/retry`, { method: 'POST' });
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      setBanner({ type: 'ok', text: 'Failed email re-queued into next eligible capacity slot.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Retry send failed.' });
    } finally {
      setQueueActionId(null);
    }
  };

  const handleGenerateVariations = async (campLeadId: string, step: number) => {
    if (!detailData) return;
    setGeneratingCopy(true);
    setBanner(null);
    try {
      await apiFetch(`/api/campaigns/${detailData.campaign.id}/leads/${campLeadId}/generate`, {
        method: 'POST',
        body: JSON.stringify({ stepNumber: step }),
      });
      await loadDetail(detailData.campaign.id);
      setBanner({ type: 'ok', text: `Generated & QC-scored variations for Step ${step}.` });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Copy generation failed.' });
    } finally {
      setGeneratingCopy(false);
    }
  };

  const handleSelectVariation = async (variationId: string, customSubject?: string, customBody?: string) => {
    if (!detailData) return;
    try {
      await apiFetch(`/api/variations/${variationId}/select`, {
        method: 'POST',
        body: JSON.stringify({ subject: customSubject, body: customBody }),
      });
      setEditingVar(null);
      await loadDetail(detailData.campaign.id);
      setBanner({ type: 'ok', text: 'Variation selection saved and synced to pending send queue.' });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to select variation.' });
    }
  };

  const handleToggleAbMode = async (mode: 'auto_ai_decide' | 'ab_split_rotate') => {
    if (!detailData) return;
    try {
      await apiFetch(`/api/campaigns/${detailData.campaign.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ab_testing_mode: mode }),
      });
      await Promise.all([loadDetail(detailData.campaign.id), loadList(true)]);
      setBanner({
        type: 'ok',
        text:
          mode === 'auto_ai_decide'
            ? 'A/B Engine set to AI Auto-Decide per Prospect Research.'
            : 'A/B Engine set to Even Split Rotation.',
      });
    } catch (err) {
      setBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update A/B testing mode.' });
    }
  };

  const filteredCampaigns = useMemo(() => {
    const q = campaignSearch.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (campaignStatusFilter !== 'all' && c.status !== campaignStatusFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.target_audience || '').toLowerCase().includes(q) ||
        c.selected_services.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [campaigns, campaignSearch, campaignStatusFilter]);

  // Map lead info for Queue rows
  const clById = useMemo(() => {
    const map = new Map<string, CampaignLeadDetail>();
    for (const cl of detailData?.campaignLeads || []) {
      map.set(cl.id, cl);
    }
    return map;
  }, [detailData?.campaignLeads]);

  const filteredCampaignLeads = useMemo(() => {
    const list = detailData?.campaignLeads || [];
    const q = clSearch.trim().toLowerCase();
    return list.filter((cl) => {
      const rStatus = cl.lead?.research_status || 'pending';
      if (clResearchFilter !== 'all') {
        if (clResearchFilter === 'pending') {
          if (!['pending', 'waiting', 'retrying'].includes(rStatus)) return false;
        } else if (rStatus !== clResearchFilter) {
          return false;
        }
      }
      if (clStatusFilter !== 'all') {
        if (clStatusFilter === 'waiting_research') {
          if (!(cl.lead?.website && ['pending', 'researching', 'waiting', 'retrying'].includes(rStatus))) return false;
        } else if (clStatusFilter === 'waiting_email_gen') {
          if (!['queued', 'copy_generating'].includes(cl.status)) return false;
        } else if (cl.status !== clStatusFilter) {
          return false;
        }
      }
      if (clReplyFilter !== 'all') {
        const out = cl.lead?.outreach_status || 'new';
        if (clReplyFilter === 'replied' && cl.status !== 'replied' && out !== 'replied' && out !== 'interested') return false;
        if (clReplyFilter === 'interested' && out !== 'interested') return false;
        if (clReplyFilter === 'no_reply' && (cl.status === 'replied' || out === 'replied' || out === 'interested')) return false;
      }
      if (q) {
        const hay = [
          cl.lead?.company_name || '',
          cl.lead?.email || '',
          cl.lead?.first_name || '',
          cl.lead?.last_name || '',
          cl.lead?.website || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [detailData?.campaignLeads, clSearch, clResearchFilter, clStatusFilter, clReplyFilter]);

  const clTotalPages = Math.max(1, Math.ceil(filteredCampaignLeads.length / PAGE_SIZE));
  const safeClPage = Math.min(clPage, clTotalPages);
  const pagedCampaignLeads = filteredCampaignLeads.slice((safeClPage - 1) * PAGE_SIZE, safeClPage * PAGE_SIZE);

  const filteredQueueEmails = useMemo(() => {
    const list = detailData?.scheduledEmails || [];
    const q = queueSearch.trim().toLowerCase();
    return list.filter((se) => {
      if (queueStatusFilter === 'pending_review') {
        if (!(se.status === 'pending' && se.approval_status === 'pending_review')) return false;
      } else if (queueStatusFilter !== 'all' && se.status !== queueStatusFilter) {
        return false;
      }
      if (q) {
        const cl = se.campaign_lead_id ? clById.get(se.campaign_lead_id) : undefined;
        const hay = [
          se.subject,
          se.sent_snapshot?.subject || '',
          cl?.lead?.email || '',
          cl?.lead?.company_name || '',
          se.last_error || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [detailData?.scheduledEmails, queueSearch, queueStatusFilter, clById]);

  const queueTotalPages = Math.max(1, Math.ceil(filteredQueueEmails.length / PAGE_SIZE));
  const safeQueuePage = Math.min(queuePage, queueTotalPages);
  const pagedQueueEmails = filteredQueueEmails.slice((safeQueuePage - 1) * PAGE_SIZE, safeQueuePage * PAGE_SIZE);

  const assignedMailboxes = useMemo(() => {
    if (!detailData) return [];
    const ids = detailData.campaign.mailbox_ids || [];
    if (ids.length === 0) return mailboxes.filter((m) => m.is_enabled);
    return mailboxes.filter((m) => ids.includes(m.id));
  }, [detailData, mailboxes]);

  const m = detailData?.metrics;
  const c = detailData?.campaign;

  const statusBadgeClass = (status: string) => {
    if (status === 'active') return 'text-emerald-400 bg-emerald-950/40 border-emerald-500/30';
    if (status === 'paused') return 'text-amber-300 bg-amber-950/40 border-amber-500/30';
    if (status === 'stopped') return 'text-rose-400 bg-rose-950/40 border-rose-500/30';
    if (status === 'completed') return 'text-blue-400 bg-blue-950/40 border-blue-500/30';
    return 'text-slate-300 bg-slate-900 border-slate-700';
  };

  const renderLeadPipelineBadge = (cl: CampaignLeadDetail) => {
    const rStatus = cl.lead?.research_status || 'pending';
    const hasWebsite = Boolean(cl.lead?.website?.trim());
    let stageLabel = cl.status.replace(/_/g, ' ');
    let cls = 'text-slate-300';

    if (cl.status === 'queued' && hasWebsite && ['pending', 'waiting', 'retrying', 'researching'].includes(rStatus)) {
      stageLabel = rStatus === 'researching' ? 'Researching Website' : 'Waiting for Research';
      cls = 'text-sky-300';
    } else if (cl.status === 'queued' || cl.status === 'copy_generating') {
      stageLabel = cl.status === 'copy_generating' ? 'Generating AI Copy' : 'Waiting Email Gen';
      cls = 'text-blue-300';
    } else if (cl.status === 'waiting_eligibility') {
      stageLabel = 'Pending Review / Window';
      cls = 'text-amber-300';
    } else if (cl.status === 'needs_attention') {
      cls = 'text-amber-400';
    } else if (cl.status === 'suppressed' || cl.status === 'bounced' || cl.status === 'unsubscribed') {
      cls = 'text-rose-400';
    } else if (cl.status === 'replied' || cl.status === 'completed') {
      cls = 'text-emerald-400';
    } else if (cl.status === 'scheduled' || cl.status === 'in_sequence') {
      cls = 'text-blue-400';
    } else if (cl.status === 'paused') {
      cls = 'text-amber-300';
    }

    return <span className={`capitalize font-medium ${cls}`}>{stageLabel}</span>;
  };

  const renderResearchBadge = (cl: CampaignLeadDetail) => {
    const rs = cl.lead?.research_status || 'pending';
    if (rs === 'completed') return <span className="text-[11px] font-mono text-emerald-400">Researched</span>;
    if (rs === 'researching') return <span className="text-[11px] font-mono text-sky-400">Researching</span>;
    if (rs === 'failed') return <span className="text-[11px] font-mono text-rose-400">Research Failed</span>;
    if (!cl.lead?.website?.trim()) return <span className="text-[11px] font-mono text-slate-500">No Website</span>;
    return <span className="text-[11px] font-mono text-slate-400 capitalize">{rs}</span>;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">Autonomous Outreach Campaigns</h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Self-researched, QC-gated AI sequences with capacity-aware multi-day scheduling, pause/resume recovery, and timezone enforcement.
          </p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Campaign</span>
        </button>
      </div>

      {banner && (
        <div
          className={`text-xs px-4 py-2.5 rounded-lg border flex items-center justify-between gap-3 ${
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

      {/* Campaign Filter & Search Bar */}
      {campaigns.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0B101E] border border-slate-800/80 rounded-lg text-xs">
            {(['all', 'active', 'paused', 'draft', 'completed', 'stopped'] as const).map((st) => (
              <button
                key={st}
                onClick={() => setCampaignStatusFilter(st)}
                className={`px-2.5 py-1 rounded-md capitalize font-medium transition-colors ${
                  campaignStatusFilter === st ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={campaignSearch}
              onChange={(e) => setCampaignSearch(e.target.value)}
              placeholder="Filter campaigns..."
              className="w-full bg-[#0B101E] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white"
            />
          </div>
        </div>
      )}

      {/* Campaign Selector Table */}
      <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        ) : campaigns.length === 0 ? (
          <div className="py-14 text-center">
            <p className="text-sm text-slate-300 font-medium">No campaigns yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Create your first autonomous outreach campaign and enroll leads to launch end-to-end automation.
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="mt-4 px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
            >
              Create First Campaign
            </button>
          </div>
        ) : filteredCampaigns.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            No campaigns match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400">
                  <th className="py-3 px-4 font-medium">Campaign</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 px-3 font-medium">Autonomy</th>
                  <th className="py-3 px-3 font-medium text-right">Leads</th>
                  <th className="py-3 px-3 font-medium text-right">Sent</th>
                  <th className="py-3 px-3 font-medium text-right">Pending</th>
                  <th className="py-3 px-3 font-medium text-right">Replies</th>
                  <th className="py-3 px-3 font-medium">Window & Priority</th>
                  <th className="py-3 px-4 font-medium text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredCampaigns.map((camp) => (
                  <tr
                    key={camp.id}
                    onClick={() => setSelectedCampaignId(camp.id)}
                    className={`cursor-pointer transition-colors ${
                      selectedCampaignId === camp.id ? 'bg-blue-950/25' : 'hover:bg-slate-900/40'
                    }`}
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-white flex items-center gap-1.5">
                        <span>{camp.name}</span>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      </div>
                      <div className="text-slate-500 mt-0.5 truncate max-w-xs">
                        {camp.selected_services.join(' · ')}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-block px-2 py-0.5 rounded border text-[11px] capitalize font-medium ${statusBadgeClass(
                          camp.status
                        )}`}
                      >
                        {camp.status}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-slate-300 font-mono text-[11px] whitespace-nowrap">
                      {camp.autonomous_approval ? `Auto (QC >= ${camp.min_quality_score})` : 'Manual Review'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">{camp.leads_count ?? 0}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">{camp.sent_count ?? 0}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-blue-300">{camp.pending_count ?? 0}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-400">{camp.replies_count ?? 0}</td>
                    <td className="py-3 px-3 text-slate-400 font-mono text-[11px] whitespace-nowrap">
                      {camp.start_time}–{camp.end_time} · {camp.daily_limit}/d · P{camp.priority ?? 5}
                    </td>
                    <td
                      className="py-3 px-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        {(camp.status === 'draft' || camp.status === 'paused') && (
                          <button
                            onClick={() => setCampaignStatus(camp.id, 'active')}
                            className="px-2.5 py-1 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 rounded text-[11px] font-medium inline-flex items-center gap-1"
                          >
                            <Play className="w-3 h-3" />
                            <span>{camp.status === 'paused' ? 'Resume' : 'Launch'}</span>
                          </button>
                        )}
                        {camp.status === 'active' && (
                          <button
                            onClick={() => setCampaignStatus(camp.id, 'paused')}
                            className="px-2.5 py-1 bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 rounded text-[11px] font-medium inline-flex items-center gap-1"
                          >
                            <Pause className="w-3 h-3" />
                            <span>Pause</span>
                          </button>
                        )}
                        {camp.status !== 'stopped' && camp.status !== 'completed' && (
                          <button
                            onClick={() => setConfirmAction({ type: 'stop_campaign', campaign: camp })}
                            className="p-1.5 text-slate-400 hover:text-rose-400"
                            title="Stop Campaign"
                          >
                            <Square className="w-3 h-3" />
                          </button>
                        )}
                        <button
                          onClick={() => handleDuplicateCampaign(camp.id)}
                          disabled={duplicatingId === camp.id}
                          className="p-1.5 text-slate-400 hover:text-blue-400 disabled:opacity-50"
                          title="Duplicate Campaign"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setConfirmAction({ type: 'delete_campaign', campaign: camp })}
                          className="p-1.5 text-slate-500 hover:text-rose-400"
                          title="Delete Campaign"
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

      {/* Selected Campaign Details Workspace */}
      {detailLoading && !detailData ? (
        <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-6 space-y-4">
          <div className="h-8 w-64 bg-slate-900 rounded animate-pulse" />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-16 bg-slate-900/70 rounded animate-pulse" />
            ))}
          </div>
        </div>
      ) : (
        detailData &&
        c && (
          <div className="bg-[#0B101E] border border-slate-800/80 rounded-lg p-5 space-y-5">
            {/* Details Header */}
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-base font-semibold text-white">{c.name}</h2>
                  <span
                    className={`px-2 py-0.5 rounded border text-[11px] capitalize font-medium ${statusBadgeClass(
                      c.status
                    )}`}
                  >
                    {c.status}
                  </span>
                  {detailLoading && (
                    <span className="text-[11px] font-mono text-slate-400">Refreshing...</span>
                  )}
                  <span className="font-mono text-[11px] text-slate-400">
                    {c.autonomous_approval ? 'Autonomous' : 'Manual Review'} · {c.variation_count ?? 3} Variations · Min QC {c.min_quality_score ?? 75} · P{c.priority ?? 5}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  Target: <span className="text-slate-300">{c.target_audience || 'General Outreach'}</span> · Window{' '}
                  <span className="font-mono text-slate-300">
                    {c.sending_days.join(', ')} ({c.start_time}–{c.end_time} {c.timezone})
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500 font-mono">
                  <span>Created {new Date(c.created_at).toLocaleDateString()}</span>
                  {m?.last_activity_at && <span>Last Activity {new Date(m.last_activity_at).toLocaleString()}</span>}
                </div>
                <div className="pt-1 flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-400">A/B Decision Engine:</span>
                  <button
                    onClick={() => handleToggleAbMode('auto_ai_decide')}
                    className={`font-medium whitespace-nowrap ${
                      c.ab_testing_mode === 'auto_ai_decide'
                        ? 'text-blue-400 underline'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    AI Auto-Decide per Prospect
                  </button>
                  <span className="text-slate-700" aria-hidden="true">·</span>
                  <button
                    onClick={() => handleToggleAbMode('ab_split_rotate')}
                    className={`font-medium whitespace-nowrap ${
                      c.ab_testing_mode === 'ab_split_rotate'
                        ? 'text-blue-400 underline'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    Even Split Rotation
                  </button>
                </div>
              </div>

              {/* Action Controls */}
              <div className="flex flex-wrap items-center gap-2">
                {(c.status === 'draft' || c.status === 'paused') && (
                  <button
                    onClick={() => setCampaignStatus(c.id, 'active')}
                    className="px-3 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{c.status === 'paused' ? 'Resume Campaign' : 'Launch Campaign'}</span>
                  </button>
                )}
                {c.status === 'active' && (
                  <button
                    onClick={() => setCampaignStatus(c.id, 'paused')}
                    className="px-3 py-2 text-xs font-medium bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause</span>
                  </button>
                )}
                {c.status !== 'stopped' && c.status !== 'completed' && (
                  <button
                    onClick={() => setConfirmAction({ type: 'stop_campaign', campaign: c })}
                    className="px-3 py-2 text-xs font-medium bg-rose-950/30 hover:bg-rose-950/60 border border-rose-500/30 text-rose-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Square className="w-3 h-3" />
                    <span>Stop</span>
                  </button>
                )}
                <button
                  onClick={() => handleDuplicateCampaign(c.id)}
                  disabled={duplicatingId === c.id}
                  className="px-3 py-2 text-xs font-medium bg-[#060913] hover:bg-slate-900 border border-slate-700/80 text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5 text-slate-400" />
                  <span>{duplicatingId === c.id ? 'Cloning...' : 'Duplicate'}</span>
                </button>
                <button
                  onClick={openCampaignEditor}
                  className="px-3 py-2 text-xs font-medium bg-[#060913] hover:bg-slate-900 border border-slate-700/80 text-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Edit3 className="w-3.5 h-3.5 text-blue-400" />
                  <span>Edit Campaign</span>
                </button>
                {c.status !== 'stopped' && (
                  <button
                    onClick={() => {
                      setEnrollMode('leads');
                      setEnrollSearch('');
                      setEnrollPage(1);
                      apiFetch<{ lists: LeadListWithStats[] }>('/api/lead-lists')
                        .then((r) => {
                          setLeadLists(r.lists || []);
                          if (r.lists?.length && !selectedEnrollListId) {
                            setSelectedEnrollListId(r.lists[0].id);
                          }
                        })
                        .catch(() => {});
                      setShowEnrollModal(true);
                    }}
                    className="px-3 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg whitespace-nowrap"
                  >
                    + Enroll Leads
                  </button>
                )}
              </div>
            </div>

            {c.status === 'stopped' && (
              <div className="text-xs px-3.5 py-2.5 rounded-lg bg-rose-950/20 border border-rose-500/30 text-rose-300 flex flex-wrap items-center justify-between gap-2">
                <span>
                  This campaign was permanently stopped and all pending emails were cancelled. Historical analytics remain preserved.
                </span>
                <button
                  onClick={() => handleDuplicateCampaign(c.id)}
                  className="px-2.5 py-1 bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 rounded font-medium"
                >
                  Clone Campaign to Restart
                </button>
              </div>
            )}

            {/* Campaign Progress & Real Metrics */}
            {m && (
              <div className="space-y-4">
                <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-200">Campaign Completion Progress</span>
                    <span className="font-mono text-slate-300">
                      {m.completion_pct ?? 0}% ({(m.completed_leads ?? 0) + m.replies + (m.bounced_emails ?? 0) + (m.unsubscribed_emails ?? 0)} / {m.total_leads} finished or exited · {m.emails_sent ?? 0} sent · {m.emails_pending ?? 0} pending)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-500 transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, m.completion_pct ?? 0))}%` }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 text-xs">
                  {[
                    { label: 'Total Leads', val: m.total_leads, cls: 'text-white' },
                    { label: 'Completed', val: m.completed_leads ?? 0, cls: 'text-emerald-400' },
                    { label: 'Emails Sent', val: m.emails_sent ?? 0, cls: 'text-emerald-400' },
                    { label: 'Emails Pending', val: m.emails_pending ?? 0, cls: 'text-blue-400' },
                    { label: 'Replies', val: m.replies, cls: 'text-blue-400' },
                    { label: 'Interested', val: m.interested_prospects, cls: 'text-emerald-400' },
                    { label: 'Failed Emails', val: m.failed_emails, cls: m.failed_emails > 0 ? 'text-rose-400' : 'text-slate-400' },
                    { label: 'Needs Attention', val: m.needs_attention, cls: m.needs_attention > 0 ? 'text-amber-400' : 'text-slate-400' },
                    { label: 'Researched', val: m.research_completed, cls: 'text-emerald-400' },
                    { label: 'Research Pending', val: m.research_pending, cls: 'text-sky-300' },
                    { label: 'Wait Email Gen', val: m.waiting_email_generation ?? 0, cls: 'text-slate-300' },
                    { label: 'Manual Review', val: m.pending_manual_review, cls: m.pending_manual_review > 0 ? 'text-amber-300' : 'text-slate-400' },
                    { label: 'Sent Today', val: m.sent_today, cls: 'text-emerald-400' },
                    { label: 'Capacity Left', val: m.remaining_daily_capacity, cls: 'text-slate-200' },
                    { label: 'Queued Future', val: m.queued_for_tomorrow, cls: 'text-amber-300' },
                    { label: 'Bounce / Unsub', val: `${m.bounced_emails ?? 0} / ${m.unsubscribed_emails ?? 0}`, cls: 'text-rose-300' },
                  ].map((stat) => (
                    <div key={stat.label} className="bg-[#060913] border border-slate-800/70 rounded-lg px-3 py-2.5">
                      <div className="text-[11px] text-slate-500 truncate">{stat.label}</div>
                      <div className={`mt-1 text-base font-semibold font-mono tabular-nums ${stat.cls}`}>{stat.val}</div>
                    </div>
                  ))}
                </div>

                {/* Configuration & Mailboxes Summary Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-slate-300 font-medium">
                      <Mail className="w-3.5 h-3.5 text-blue-400" />
                      <span>Assigned Mailboxes ({assignedMailboxes.length})</span>
                    </div>
                    {assignedMailboxes.length === 0 ? (
                      <div className="text-amber-400 text-[11px]">No enabled mailboxes connected. Sending paused until a mailbox is assigned.</div>
                    ) : (
                      <div className="space-y-1 max-h-24 overflow-y-auto">
                        {assignedMailboxes.map((mb) => (
                          <div key={mb.id} className="flex items-center justify-between gap-2 text-[11px] font-mono">
                            <span className="text-slate-300 truncate">{mb.email}</span>
                            <span className={mb.health_status === 'error' ? 'text-rose-400' : 'text-slate-400'}>
                              {mb.sent_today}/{mb.daily_limit}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-slate-300 font-medium">
                      <Clock className="w-3.5 h-3.5 text-blue-400" />
                      <span>Sending Schedule & Controls</span>
                    </div>
                    <div className="text-[11px] text-slate-400 space-y-1">
                      <div>Days: <span className="text-slate-200 font-mono">{c.sending_days.join(', ')}</span></div>
                      <div>Window: <span className="text-slate-200 font-mono">{c.start_time}–{c.end_time} ({c.timezone})</span></div>
                      <div>Daily Cap: <span className="text-slate-200 font-mono">{c.daily_limit}/day</span> · Open Tracking: <span className="text-slate-200 font-mono">{c.track_opens ? 'ON' : 'OFF'}</span></div>
                    </div>
                  </div>

                  <div className="bg-[#060913] border border-slate-800/70 rounded-lg p-3.5 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-slate-300 font-medium">
                      <BarChart2 className="w-3.5 h-3.5 text-blue-400" />
                      <span>Daily Sending Activity</span>
                    </div>
                    {!m.daily_stats || m.daily_stats.length === 0 ? (
                      <div className="text-[11px] text-slate-500">Daily sending counts will populate once deliveries occur.</div>
                    ) : (
                      <div className="space-y-1 max-h-24 overflow-y-auto">
                        {m.daily_stats.slice(0, 5).map((ds) => (
                          <div key={ds.date} className="flex items-center justify-between text-[11px] font-mono">
                            <span className="text-slate-400">{ds.date}</span>
                            <span className="text-slate-200">
                              <span className="text-emerald-400">{ds.sent} sent</span>
                              {ds.failed > 0 ? <span className="text-rose-400"> · {ds.failed} fail</span> : ''}
                              {ds.replies > 0 ? <span className="text-blue-400"> · {ds.replies} reply</span> : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Workspace Sub-tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#060913] border border-slate-800 rounded-lg w-fit">
              {[
                { id: 'leads', label: `Enrolled Leads (${detailData.campaignLeads.length})` },
                { id: 'sequence', label: '4-Step Sequence' },
                { id: 'queue', label: `Send Queue (${detailData.scheduledEmails.length})` },
                { id: 'activity', label: `Live Timeline (${detailData.activityLogs?.length ?? 0})` },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setDetailTab(t.id as typeof detailTab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    detailTab === t.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Enrolled Leads Tab */}
            {detailTab === 'leads' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                    <div className="relative flex-1 min-w-[180px] max-w-xs">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        value={clSearch}
                        onChange={(e) => {
                          setClSearch(e.target.value);
                          setClPage(1);
                        }}
                        placeholder="Search enrolled leads..."
                        className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white"
                      />
                    </div>
                    <select
                      value={clResearchFilter}
                      onChange={(e) => {
                        setClResearchFilter(e.target.value as typeof clResearchFilter);
                        setClPage(1);
                      }}
                      className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="all">Research: All</option>
                      <option value="completed">Researched</option>
                      <option value="researching">Researching</option>
                      <option value="pending">Pending Research</option>
                      <option value="failed">Research Failed</option>
                    </select>
                    <select
                      value={clStatusFilter}
                      onChange={(e) => {
                        setClStatusFilter(e.target.value);
                        setClPage(1);
                      }}
                      className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="all">Stage: All</option>
                      <option value="waiting_research">Waiting Research</option>
                      <option value="waiting_email_gen">Waiting Email Gen</option>
                      <option value="waiting_eligibility">Pending Review / Window</option>
                      <option value="scheduled">Scheduled</option>
                      <option value="in_sequence">In Sequence</option>
                      <option value="completed">Completed</option>
                      <option value="needs_attention">Needs Attention</option>
                      <option value="replied">Replied</option>
                      <option value="paused">Paused</option>
                      <option value="bounced">Bounced</option>
                      <option value="unsubscribed">Unsubscribed</option>
                      <option value="suppressed">Suppressed</option>
                    </select>
                    <select
                      value={clReplyFilter}
                      onChange={(e) => {
                        setClReplyFilter(e.target.value as typeof clReplyFilter);
                        setClPage(1);
                      }}
                      className="bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <option value="all">Replies: All</option>
                      <option value="replied">Replied</option>
                      <option value="interested">Interested</option>
                      <option value="no_reply">No Reply Yet</option>
                    </select>
                  </div>

                  {selectedClIds.length > 0 && (
                    <button
                      onClick={() =>
                        setConfirmAction({
                          type: 'remove_leads',
                          campaignId: c.id,
                          campaignName: c.name,
                          campaignLeadIds: selectedClIds,
                          summary: `Remove ${selectedClIds.length} selected lead(s) from "${c.name}"? Their original records in the Leads database will NOT be deleted.`,
                        })
                      }
                      className="px-3 py-1.5 text-xs font-medium bg-rose-950/40 hover:bg-rose-950/70 border border-rose-500/40 text-rose-300 rounded-lg inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove {selectedClIds.length} from Campaign</span>
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto">
                  {detailData.campaignLeads.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No leads enrolled in this campaign yet. Click "+ Enroll Leads" to add prospects.
                    </div>
                  ) : filteredCampaignLeads.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No enrolled leads match the selected filters.
                    </div>
                  ) : (
                    <>
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-800/80 text-slate-400">
                            <th className="py-2.5 px-2 w-8">
                              <input
                                type="checkbox"
                                checked={
                                  pagedCampaignLeads.length > 0 &&
                                  pagedCampaignLeads.every((cl) => selectedClIds.includes(cl.id))
                                }
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedClIds(
                                      Array.from(new Set([...selectedClIds, ...pagedCampaignLeads.map((x) => x.id)]))
                                    );
                                  } else {
                                    const pageSet = new Set(pagedCampaignLeads.map((x) => x.id));
                                    setSelectedClIds(selectedClIds.filter((id) => !pageSet.has(id)));
                                  }
                                }}
                              />
                            </th>
                            <th className="py-2.5 px-3 font-medium">Prospect</th>
                            <th className="py-2.5 px-3 font-medium">Research</th>
                            <th className="py-2.5 px-3 font-medium">Step</th>
                            <th className="py-2.5 px-3 font-medium">Pipeline Stage & Attention</th>
                            <th className="py-2.5 px-3 font-medium">AI Copy</th>
                            <th className="py-2.5 px-3 font-medium">Next Send</th>
                            <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {pagedCampaignLeads.map((cl) => {
                            const hasFailedEmail = detailData.scheduledEmails.some(
                              (se) => se.campaign_lead_id === cl.id && se.status === 'failed'
                            );
                            const canRetry =
                              c.status !== 'stopped' &&
                              !['replied', 'bounced', 'unsubscribed', 'suppressed', 'completed'].includes(cl.status) &&
                              (cl.status === 'needs_attention' ||
                                cl.lead?.research_status === 'failed' ||
                                hasFailedEmail);

                            return (
                              <tr key={cl.id} className="hover:bg-slate-900/40">
                                <td className="py-2.5 px-2">
                                  <input
                                    type="checkbox"
                                    checked={selectedClIds.includes(cl.id)}
                                    onChange={() =>
                                      setSelectedClIds((prev) =>
                                        prev.includes(cl.id) ? prev.filter((x) => x !== cl.id) : [...prev, cl.id]
                                      )
                                    }
                                  />
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="text-slate-200 font-medium">
                                    {cl.lead?.company_name || cl.lead?.email || 'Unknown'}
                                  </div>
                                  <div className="text-slate-500 font-mono text-[11px]">{cl.lead?.email}</div>
                                </td>
                                <td className="py-2.5 px-3">{renderResearchBadge(cl)}</td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                                  Step {cl.current_step} / 4
                                </td>
                                <td className="py-2.5 px-3">
                                  <div>{renderLeadPipelineBadge(cl)}</div>
                                  {cl.attention_reason && (
                                    <div className="text-[11px] text-amber-300/90 mt-0.5 flex items-start gap-1 max-w-xs">
                                      <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                      <span>{cl.attention_reason}</span>
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400">
                                  {cl.variations.length} variations
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400 text-[11px]">
                                  {cl.next_send_at ? new Date(cl.next_send_at).toLocaleString() : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-3">
                                    {canRetry && (
                                      <button
                                        onClick={() => handleRetryLead(cl.id)}
                                        disabled={retryingLeadId === cl.id}
                                        className="text-amber-400 hover:text-amber-300 font-medium inline-flex items-center gap-1"
                                      >
                                        <RotateCw className="w-3 h-3" />
                                        <span>{retryingLeadId === cl.id ? 'Retrying...' : 'Retry'}</span>
                                      </button>
                                    )}
                                    <button
                                      onClick={() => {
                                        setInspectLead(cl);
                                        setInspectStep(cl.current_step || 1);
                                      }}
                                      className="text-blue-400 hover:text-blue-300 font-medium inline-flex items-center gap-1"
                                    >
                                      <Sparkles className="w-3.5 h-3.5" />
                                      <span>Inspect Copy</span>
                                    </button>
                                    <button
                                      onClick={() =>
                                        setConfirmAction({
                                          type: 'remove_leads',
                                          campaignId: c.id,
                                          campaignName: c.name,
                                          campaignLeadIds: [cl.id],
                                          summary: `Remove "${cl.lead?.company_name || cl.lead?.email || 'this lead'}" from "${c.name}"? The lead record will remain intact in your Leads database.`,
                                        })
                                      }
                                      className="text-slate-500 hover:text-rose-400"
                                      title="Remove from Campaign"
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

                      {clTotalPages > 1 && (
                        <div className="flex items-center justify-between pt-3 border-t border-slate-800/70 text-xs text-slate-400">
                          <span>
                            Showing {(safeClPage - 1) * PAGE_SIZE + 1}–
                            {Math.min(safeClPage * PAGE_SIZE, filteredCampaignLeads.length)} of {filteredCampaignLeads.length}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              disabled={safeClPage <= 1}
                              onClick={() => setClPage(safeClPage - 1)}
                              className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="font-mono">Page {safeClPage} / {clTotalPages}</span>
                            <button
                              disabled={safeClPage >= clTotalPages}
                              onClick={() => setClPage(safeClPage + 1)}
                              className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* 4-Step Sequence Tab */}
            {detailTab === 'sequence' && (
              <div className="space-y-4">
                {detailData.hasSentEmails && (
                  <div className="text-xs px-3.5 py-2.5 rounded-lg bg-amber-950/20 border border-amber-500/30 text-amber-200 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      Sending has already started in this campaign. Updating sequence delays or copy guidance will apply strictly to future ungenerated steps and will never alter already-sent emails.
                    </span>
                  </div>
                )}
                {detailData.sequences.map((step, idx) => (
                  <div key={step.step_number} className="border border-slate-800/80 bg-[#060913] rounded-lg p-4 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        Email {step.step_number}{' '}
                        {step.step_number === 1
                          ? '(Initial Personalized Outreach)'
                          : `(Follow-up #${step.step_number - 1})`}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-slate-400">Delay after previous step (days):</span>
                        <input
                          type="number"
                          min={0}
                          max={90}
                          disabled={step.step_number === 1}
                          value={step.delay_days}
                          onChange={(e) => {
                            const next = [...detailData.sequences];
                            next[idx] = { ...step, delay_days: Number(e.target.value) };
                            setDetailData({ ...detailData, sequences: next });
                          }}
                          className="w-16 bg-[#0B101E] border border-slate-800 rounded px-2 py-1 text-white font-mono tabular-nums disabled:opacity-50"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-slate-400 mb-1">Subject Guidance</label>
                        <input
                          value={step.subject_guidance}
                          onChange={(e) => {
                            const next = [...detailData.sequences];
                            next[idx] = { ...step, subject_guidance: e.target.value };
                            setDetailData({ ...detailData, sequences: next });
                          }}
                          className="w-full bg-[#0B101E] border border-slate-800 rounded px-3 py-2 text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-400 mb-1">AI Messaging Angle Guidance</label>
                        <input
                          value={step.angle_guidance}
                          onChange={(e) => {
                            const next = [...detailData.sequences];
                            next[idx] = { ...step, angle_guidance: e.target.value };
                            setDetailData({ ...detailData, sequences: next });
                          }}
                          className="w-full bg-[#0B101E] border border-slate-800 rounded px-3 py-2 text-white"
                        />
                      </div>
                    </div>
                  </div>
                ))}
                <div className="flex justify-end">
                  <button
                    onClick={handleSaveSequences}
                    disabled={savingSequences}
                    className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg"
                  >
                    {savingSequences ? 'Saving Sequence...' : 'Save 4-Step Sequence'}
                  </button>
                </div>
              </div>
            )}

            {/* Send Queue Tab */}
            {detailTab === 'queue' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-[#060913] border border-slate-800 rounded-lg text-xs">
                    {(['all', 'pending', 'pending_review', 'sent', 'failed', 'cancelled'] as const).map((st) => (
                      <button
                        key={st}
                        onClick={() => {
                          setQueueStatusFilter(st);
                          setQueuePage(1);
                        }}
                        className={`px-2.5 py-1 rounded capitalize font-medium ${
                          queueStatusFilter === st ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {st === 'pending_review' ? 'Pending Review' : st}
                      </button>
                    ))}
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={queueSearch}
                      onChange={(e) => {
                        setQueueSearch(e.target.value);
                        setQueuePage(1);
                      }}
                      placeholder="Search recipient, subject, error..."
                      className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  {detailData.scheduledEmails.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No scheduled emails queued yet. Launch the campaign to activate autonomous generation & delivery.
                    </div>
                  ) : filteredQueueEmails.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-400">
                      No queue items match this filter.
                    </div>
                  ) : (
                    <>
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-800/80 text-slate-400">
                            <th className="py-2.5 px-3 font-medium">Recipient</th>
                            <th className="py-2.5 px-3 font-medium">Step & Var</th>
                            <th className="py-2.5 px-3 font-medium">Subject</th>
                            <th className="py-2.5 px-3 font-medium text-right">QC</th>
                            <th className="py-2.5 px-3 font-medium">Approval</th>
                            <th className="py-2.5 px-3 font-medium">Scheduled (UTC)</th>
                            <th className="py-2.5 px-3 font-medium">Status</th>
                            <th className="py-2.5 px-3 font-medium">Error / Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {pagedQueueEmails.map((se) => {
                            const cl = se.campaign_lead_id ? clById.get(se.campaign_lead_id) : undefined;
                            return (
                              <tr key={se.id}>
                                <td className="py-2.5 px-3">
                                  <div className="text-slate-200 truncate max-w-[160px]">
                                    {cl?.lead?.company_name || cl?.lead?.email || 'Prospect'}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 truncate max-w-[160px]">
                                    {cl?.lead?.email || ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                                  Step {se.step_number} · Var {se.variant_code || 'A'}
                                </td>
                                <td className="py-2.5 px-3 text-slate-200 max-w-xs truncate">
                                  {se.sent_snapshot?.subject || se.subject}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-blue-400">
                                  {se.quality_score ?? 0}/100
                                </td>
                                <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                                  {se.approval_status === 'pending_review'
                                    ? 'Pending Review'
                                    : se.approval_status === 'rejected'
                                    ? 'Rejected'
                                    : se.approved_by === 'manual'
                                    ? 'Manual'
                                    : 'AI Autonomous'}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-400 text-[11px] whitespace-nowrap">
                                  {new Date(se.sent_at || se.scheduled_for_utc).toLocaleString()}
                                </td>
                                <td className="py-2.5 px-3 capitalize">
                                  <span
                                    className={
                                      se.status === 'sent'
                                        ? 'text-emerald-400'
                                        : se.status === 'failed'
                                        ? 'text-rose-400'
                                        : se.status === 'cancelled'
                                        ? 'text-slate-500'
                                        : 'text-blue-400'
                                    }
                                  >
                                    {se.status}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-slate-400 max-w-xs">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {se.status === 'pending' && se.approval_status === 'pending_review' && (
                                      <>
                                        <button
                                          disabled={queueActionId === se.id}
                                          onClick={() => handleQueueApproveReject(se.id, 'approve')}
                                          className="px-2 py-0.5 rounded bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-[11px] font-medium"
                                        >
                                          Approve
                                        </button>
                                        <button
                                          disabled={queueActionId === se.id}
                                          onClick={() => handleQueueApproveReject(se.id, 'reject')}
                                          className="px-2 py-0.5 rounded bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 text-[11px] font-medium"
                                        >
                                          Reject
                                        </button>
                                      </>
                                    )}
                                    {se.status === 'failed' && c.status !== 'stopped' && (
                                      <button
                                        disabled={queueActionId === se.id}
                                        onClick={() => handleQueueRetrySend(se.id)}
                                        className="px-2 py-0.5 rounded bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 text-[11px] font-medium inline-flex items-center gap-1"
                                      >
                                        <RotateCw className="w-3 h-3" />
                                        <span>Retry Send</span>
                                      </button>
                                    )}
                                    <span className="truncate">
                                      {se.last_error || (se.retry_count > 0 ? `${se.retry_count} retries` : '—')}
                                    </span>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>

                      {queueTotalPages > 1 && (
                        <div className="flex items-center justify-between pt-3 border-t border-slate-800/70 text-xs text-slate-400">
                          <span>
                            Showing {(safeQueuePage - 1) * PAGE_SIZE + 1}–
                            {Math.min(safeQueuePage * PAGE_SIZE, filteredQueueEmails.length)} of {filteredQueueEmails.length}
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              disabled={safeQueuePage <= 1}
                              onClick={() => setQueuePage(safeQueuePage - 1)}
                              className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="font-mono">Page {safeQueuePage} / {queueTotalPages}</span>
                            <button
                              disabled={safeQueuePage >= queueTotalPages}
                              onClick={() => setQueuePage(safeQueuePage + 1)}
                              className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Live Timeline Tab */}
            {detailTab === 'activity' && (
              <div className="border border-slate-800/70 bg-[#060913] rounded-lg divide-y divide-slate-800/60 max-h-96 overflow-y-auto text-xs">
                {!detailData.activityLogs?.length ? (
                  <div className="py-10 text-center text-slate-400">
                    Autonomous decisions, QC evaluations, and scheduled sends for this campaign will stream here.
                  </div>
                ) : (
                  detailData.activityLogs.map((act) => (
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
                          {act.entity_type} · {act.action.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                        {new Date(act.created_at).toLocaleString()}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )
      )}

      {/* Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-md p-6 space-y-4 text-xs">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {confirmAction.type === 'delete_campaign'
                    ? `Delete "${confirmAction.campaign.name}"?`
                    : confirmAction.type === 'stop_campaign'
                    ? `Stop "${confirmAction.campaign.name}"?`
                    : 'Remove Leads from Campaign'}
                </h3>
                <p className="text-slate-400 mt-1.5 leading-relaxed">
                  {confirmAction.type === 'delete_campaign'
                    ? 'This permanently removes this campaign and its queued drafts/schedules. Your original leads and research reports remain untouched.'
                    : confirmAction.type === 'stop_campaign'
                    ? 'Stopping immediately cancels all pending unsent emails in this campaign and halts further sequence steps. Stopped campaigns cannot be resumed, though you can duplicate the campaign anytime.'
                    : confirmAction.summary}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={executeConfirmAction}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-medium rounded-lg"
              >
                {confirmBusy
                  ? 'Working...'
                  : confirmAction.type === 'delete_campaign'
                  ? 'Delete Campaign'
                  : confirmAction.type === 'stop_campaign'
                  ? 'Stop Campaign'
                  : 'Remove from Campaign'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Campaign Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-base font-semibold text-white">Create Autonomous Outreach Campaign</h2>
              <button onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCampaign} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Campaign Name *</label>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="US HVAC After-Hours AI Receptionist Q4"
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">Target Audience</label>
                <input
                  value={newAudience}
                  onChange={(e) => setNewAudience(e.target.value)}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1.5">GLIDE Media Services to Pitch</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {GLIDE_SERVICES.map((svc) => (
                    <label key={svc} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newServices.includes(svc)}
                        onChange={() =>
                          setNewServices((prev) =>
                            prev.includes(svc) ? prev.filter((x) => x !== svc) : [...prev, svc]
                          )
                        }
                      />
                      <span>{svc}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Daily Limit</label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    value={newDailyLimit}
                    onChange={(e) => setNewDailyLimit(Number(e.target.value))}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Start (Local)</label>
                  <input
                    type="time"
                    value={newStartTime}
                    onChange={(e) => setNewStartTime(e.target.value)}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">End (Local)</label>
                  <input
                    type="time"
                    value={newEndTime}
                    onChange={(e) => setNewEndTime(e.target.value)}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Default Timezone</label>
                  <select
                    value={newTimezone}
                    onChange={(e) => setNewTimezone(e.target.value)}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2 py-2 text-white"
                  >
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="border border-slate-800/80 bg-[#060913] rounded-lg p-3.5 space-y-3">
                <div className="font-medium text-slate-200">Autonomous AI & Quality Gates</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-slate-400 mb-1">Variations (2 or 3)</label>
                    <select
                      value={newVariationCount}
                      onChange={(e) => setNewVariationCount(Number(e.target.value) === 2 ? 2 : 3)}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    >
                      <option value={3}>3 (A / B / C)</option>
                      <option value={2}>2 (A / B)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Min QC Score</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={newMinQualityScore}
                      onChange={(e) => setNewMinQualityScore(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Max QC Retries</label>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={newMaxRegen}
                      onChange={(e) => setNewMaxRegen(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Priority (1-10)</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={newPriority}
                      onChange={(e) => setNewPriority(Number(e.target.value))}
                      className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-5 pt-1">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAutonomousApproval}
                      onChange={(e) => setNewAutonomousApproval(e.target.checked)}
                    />
                    <span>Autonomous AI Approval (no human draft review)</span>
                  </label>
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newAutoSend}
                      onChange={(e) => setNewAutoSend(e.target.checked)}
                    />
                    <span>Automatic Delivery Engine</span>
                  </label>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Campaign Instructions / A/B Testing Guidelines</label>
                  <textarea
                    rows={2}
                    value={newAbGuidelines}
                    onChange={(e) => setNewAbGuidelines(e.target.value)}
                    placeholder="Optional campaign-specific guidelines for copywriters & QC evaluator..."
                    className="w-full bg-[#0B101E] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  />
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
                        setNewSendingDays((prev) =>
                          prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
                        )
                      }
                      className={`px-3 py-1.5 rounded-md border text-xs ${
                        newSendingDays.includes(day)
                          ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                          : 'bg-[#060913] border-slate-800 text-slate-400'
                      }`}
                    >
                      {day}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-slate-400 mb-1.5">Assign SpaceMail Mailboxes</label>
                {mailboxes.length === 0 ? (
                  <p className="text-amber-400">No mailboxes connected yet. You can connect mailboxes in the Mailboxes tab.</p>
                ) : (
                  <div className="space-y-1.5">
                    {mailboxes.map((mb) => (
                      <label key={mb.id} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newMailboxIds.includes(mb.id)}
                          onChange={() =>
                            setNewMailboxIds((prev) =>
                              prev.includes(mb.id) ? prev.filter((x) => x !== mb.id) : [...prev, mb.id]
                            )
                          }
                        />
                        <span className="font-mono">{mb.email}</span>
                        <span className="text-slate-500">({mb.daily_limit}/day)</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-slate-400 mb-1">A/B Testing Strategy</label>
                <select
                  value={newAbMode}
                  onChange={(e) => setNewAbMode(e.target.value as 'auto_ai_decide' | 'ab_split_rotate')}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                >
                  <option value="auto_ai_decide">
                    AI Auto-Decide per Prospect (Matches Variant A/B/C to Prospect Research + QC Score)
                  </option>
                  <option value="ab_split_rotate">
                    Even A/B Split Test (Rotates compliant variants across leads)
                  </option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={newTrackOpens}
                  onChange={(e) => setNewTrackOpens(e.target.checked)}
                />
                <span>Enable open tracking pixel (off by default for maximum deliverability)</span>
              </label>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg">
                  Create Campaign
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Campaign Configuration Editor Modal */}
      {showSettingsModal && detailData && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold text-white">
                Edit Campaign Configuration · {detailData.campaign.name}
              </h2>
              <button onClick={() => setShowSettingsModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            {detailData.hasSentEmails && (
              <div className="mb-4 text-xs px-3.5 py-2.5 rounded-lg bg-amber-950/20 border border-amber-500/30 text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <Lock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Emails have already been sent. Variation count is locked to keep historical A/B results accurate, and schedule edits will automatically reschedule future pending sends.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleDuplicateCampaign(detailData.campaign.id, {
                      name: `${editSettings.name || detailData.campaign.name} (v2)`,
                    })
                  }
                  className="px-2.5 py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 rounded font-medium"
                >
                  Duplicate Campaign Instead
                </button>
              </div>
            )}

            <form onSubmit={handleSaveCampaignEditor} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Campaign Name *</label>
                  <input
                    required
                    value={editSettings.name}
                    onChange={(e) => setEditSettings({ ...editSettings, name: e.target.value })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Default Timezone</label>
                  <select
                    value={editSettings.timezone}
                    onChange={(e) => setEditSettings({ ...editSettings, timezone: e.target.value })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                  >
                    {!COMMON_TIMEZONES.includes(editSettings.timezone) && (
                      <option value={editSettings.timezone}>{editSettings.timezone}</option>
                    )}
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Target Audience</label>
                <input
                  value={editSettings.target_audience}
                  onChange={(e) => setEditSettings({ ...editSettings, target_audience: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div>
                <label className="block text-slate-400 mb-1.5">Services to Pitch</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {GLIDE_SERVICES.map((svc) => (
                    <label key={svc} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editSettings.selected_services.includes(svc)}
                        onChange={() =>
                          setEditSettings((prev) => ({
                            ...prev,
                            selected_services: prev.selected_services.includes(svc)
                              ? prev.selected_services.filter((x) => x !== svc)
                              : [...prev.selected_services, svc],
                          }))
                        }
                      />
                      <span>{svc}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1.5">Assigned Mailboxes</label>
                {mailboxes.length === 0 ? (
                  <p className="text-amber-400">No mailboxes connected.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 border border-slate-800/80 bg-[#060913] rounded-lg p-3 max-h-32 overflow-y-auto">
                    {mailboxes.map((mb) => (
                      <label key={mb.id} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editSettings.mailbox_ids.includes(mb.id)}
                          onChange={() =>
                            setEditSettings((prev) => ({
                              ...prev,
                              mailbox_ids: prev.mailbox_ids.includes(mb.id)
                                ? prev.mailbox_ids.filter((x) => x !== mb.id)
                                : [...prev.mailbox_ids, mb.id],
                            }))
                          }
                        />
                        <span className="font-mono truncate">{mb.email}</span>
                        <span className="text-slate-500 text-[11px]">({mb.daily_limit}/d)</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2 border border-slate-800/80 bg-[#060913] rounded-lg p-3.5">
                <label className="flex items-center gap-2.5 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editSettings.autonomous_approval}
                    onChange={(e) => setEditSettings({ ...editSettings, autonomous_approval: e.target.checked })}
                  />
                  <span>Autonomous AI Approval (automatically approves emails passing QC threshold & compliance)</span>
                </label>
                <label className="flex items-center gap-2.5 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editSettings.auto_send}
                    onChange={(e) => setEditSettings({ ...editSettings, auto_send: e.target.checked })}
                  />
                  <span>Automatic Sending Engine (dispatches scheduled emails in eligible windows)</span>
                </label>
                <label className="flex items-center gap-2.5 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editSettings.track_opens}
                    onChange={(e) => setEditSettings({ ...editSettings, track_opens: e.target.checked })}
                  />
                  <span>Enable open tracking pixel</span>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Min QC Score</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={editSettings.min_quality_score}
                    onChange={(e) => setEditSettings({ ...editSettings, min_quality_score: Number(e.target.value) })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Max QC Retries</label>
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={editSettings.max_regeneration_attempts}
                    onChange={(e) =>
                      setEditSettings({ ...editSettings, max_regeneration_attempts: Number(e.target.value) })
                    }
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1 flex items-center gap-1">
                    <span>Variations</span>
                    {detailData.hasSentEmails && <Lock className="w-3 h-3 text-amber-400" />}
                  </label>
                  <select
                    disabled={Boolean(detailData.hasSentEmails)}
                    value={editSettings.variation_count}
                    onChange={(e) =>
                      setEditSettings({ ...editSettings, variation_count: Number(e.target.value) === 2 ? 2 : 3 })
                    }
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2.5 py-2 text-white font-mono disabled:opacity-50"
                  >
                    <option value={3}>3 (A/B/C)</option>
                    <option value={2}>2 (A/B)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Priority (1-10)</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={editSettings.priority}
                    onChange={(e) => setEditSettings({ ...editSettings, priority: Number(e.target.value) })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">Daily Limit</label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    value={editSettings.daily_limit}
                    onChange={(e) => setEditSettings({ ...editSettings, daily_limit: Number(e.target.value) })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Window Start</label>
                  <input
                    type="time"
                    value={editSettings.start_time}
                    onChange={(e) => setEditSettings({ ...editSettings, start_time: e.target.value })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">Window End</label>
                  <input
                    type="time"
                    value={editSettings.end_time}
                    onChange={(e) => setEditSettings({ ...editSettings, end_time: e.target.value })}
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">A/B Mode</label>
                  <select
                    value={editSettings.ab_testing_mode}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        ab_testing_mode: e.target.value as 'auto_ai_decide' | 'ab_split_rotate',
                      })
                    }
                    className="w-full bg-[#060913] border border-slate-800 rounded-lg px-2 py-2 text-white"
                  >
                    <option value="auto_ai_decide">AI Auto-Decide</option>
                    <option value="ab_split_rotate">Even Split</option>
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
                        setEditSettings((prev) => ({
                          ...prev,
                          sending_days: prev.sending_days.includes(day)
                            ? prev.sending_days.filter((d) => d !== day)
                            : [...prev.sending_days, day],
                        }))
                      }
                      className={`px-3 py-1.5 rounded-md border text-xs ${
                        editSettings.sending_days.includes(day)
                          ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                          : 'bg-[#060913] border-slate-800 text-slate-400'
                      }`}
                    >
                      {day}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">Campaign Instructions / A/B Testing Guidelines</label>
                <textarea
                  rows={3}
                  value={editSettings.ab_testing_guidelines}
                  onChange={(e) => setEditSettings({ ...editSettings, ab_testing_guidelines: e.target.value })}
                  className="w-full bg-[#060913] border border-slate-800 rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSettingsModal(false)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white font-medium rounded-lg"
                >
                  {savingSettings ? 'Saving...' : 'Save Campaign Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Enroll Leads Modal */}
      {showEnrollModal && detailData && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-[#0B101E] border border-slate-800 rounded-xl w-full max-w-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Enroll Leads into {detailData.campaign.name}</h2>
              <button onClick={() => setShowEnrollModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#060913] border border-slate-800 rounded-lg w-fit text-xs">
              <button
                type="button"
                onClick={() => setEnrollMode('leads')}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                  enrollMode === 'leads' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Individual Leads
              </button>
              <button
                type="button"
                onClick={() => setEnrollMode('list')}
                className={`px-3 py-1.5 rounded-md font-medium transition-colors inline-flex items-center gap-1.5 ${
                  enrollMode === 'list' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Folder className="w-3.5 h-3.5 text-blue-400" />
                <span>From Lead List ({leadLists.length})</span>
              </button>
            </div>

            {enrollMode === 'list' ? (
              <div className="space-y-4 text-xs">
                {leadLists.length === 0 ? (
                  <div className="py-10 text-center border border-slate-800 rounded-lg text-slate-400">
                    No lead lists created yet. Create a list on the Leads page to enroll folders of prospects cleanly.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {leadLists.map((list) => (
                      <label
                        key={list.id}
                        className={`block border rounded-lg p-3 cursor-pointer transition-colors ${
                          selectedEnrollListId === list.id
                            ? 'border-blue-500/70 bg-blue-950/15'
                            : 'border-slate-800 bg-[#060913] hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <input
                              type="radio"
                              name="enrollLeadList"
                              checked={selectedEnrollListId === list.id}
                              onChange={() => setSelectedEnrollListId(list.id)}
                            />
                            <div>
                              <div className="text-slate-100 font-medium">{list.name}</div>
                              {list.description && <div className="text-slate-500 text-[11px]">{list.description}</div>}
                            </div>
                          </div>
                          <span className="font-mono text-slate-300 whitespace-nowrap">
                            {list.total_leads.toLocaleString()} leads
                          </span>
                        </div>
                        <div className="pl-6 mt-2 flex flex-wrap gap-3 text-[11px] font-mono text-slate-400">
                          <span className="text-emerald-400">Researched: {list.researched_leads}</span>
                          <span>Pending: {list.pending_research_leads}</span>
                          <span className={list.failed_leads > 0 ? 'text-rose-400' : ''}>Failed: {list.failed_leads}</span>
                          <span>In Campaigns: {list.campaign_enrolled_count}</span>
                        </div>
                      </label>
                    ))}
                  </div>
                )}

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Campaign duplicate protection automatically excludes duplicate prospect emails, suppressed contacts, and leads already enrolled in this campaign while preserving all original lead records.
                </p>

                <div className="flex justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowEnrollModal(false)}
                    className="px-4 py-2 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!selectedEnrollListId || enrollingListBusy}
                    onClick={handleEnrollFromList}
                    className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg"
                  >
                    {enrollingListBusy ? 'Enrolling List...' : 'Add List to Campaign'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={enrollSearch}
                      onChange={(e) => setEnrollSearch(e.target.value)}
                      placeholder="Search leads by name, email, company, website..."
                      className="w-full bg-[#060913] border border-slate-800 rounded-lg pl-8 pr-3 py-2 text-xs text-white"
                    />
                  </div>
                  <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap">
                    {enrollTotal.toLocaleString()} total
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/60 border border-slate-800 rounded-lg">
                  {enrollLoading ? (
                    <div className="py-10 text-center text-xs text-slate-400">Loading leads...</div>
                  ) : allLeads.length === 0 ? (
                    <div className="py-10 text-center text-xs text-slate-500">No leads match this search.</div>
                  ) : (
                    allLeads.map((l) => {
                      const already = detailData.campaignLeads.some((cl) => cl.lead_id === l.id);
                      return (
                        <label
                          key={l.id}
                          className={`flex items-center justify-between px-3 py-2.5 text-xs ${
                            already ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer hover:bg-slate-900/50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              disabled={already}
                              checked={already || enrollLeadIds.includes(l.id)}
                              onChange={() =>
                                setEnrollLeadIds((prev) =>
                                  prev.includes(l.id) ? prev.filter((x) => x !== l.id) : [...prev, l.id]
                                )
                              }
                            />
                            <div>
                              <div className="text-slate-200">{l.company_name || l.email}</div>
                              <div className="text-slate-500 font-mono text-[11px]">{l.email}</div>
                            </div>
                          </div>
                          <span className="text-slate-400 capitalize">{already ? 'Enrolled' : l.research_status}</span>
                        </label>
                      );
                    })
                  )}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <button
                      type="button"
                      disabled={enrollLoading || enrollPage <= 1}
                      onClick={() => loadEnrollLeads(enrollPage - 1, enrollSearch)}
                      className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40 text-slate-300"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-mono text-[11px]">
                      Page {enrollPage} / {enrollTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={enrollLoading || enrollPage >= enrollTotalPages}
                      onClick={() => loadEnrollLeads(enrollPage + 1, enrollSearch)}
                      className="p-1.5 rounded bg-slate-900 border border-slate-800 disabled:opacity-40 text-slate-300"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex justify-end gap-3">
                    <button
                      onClick={() => setShowEnrollModal(false)}
                      className="px-4 py-2 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg"
                    >
                      Cancel
                    </button>
                    <button
                      disabled={enrollLeadIds.length === 0}
                      onClick={handleEnrollLeads}
                      className="px-4 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg"
                    >
                      Enroll {enrollLeadIds.length} Lead(s)
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* AI Inspection Drawer (Variations A/B/C & 10-Criteria QC Breakdown) */}
      {inspectLead && (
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
              <button onClick={() => setInspectLead(null)} className="text-slate-400 hover:text-white">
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
                    onClick={() => setInspectStep(st)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                      inspectStep === st ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Step {st}
                  </button>
                ))}
              </div>
              <button
                onClick={() => handleGenerateVariations(inspectLead.id, inspectStep)}
                disabled={generatingCopy}
                className="px-3.5 py-2 text-xs font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg flex items-center gap-2"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{generatingCopy ? 'Generating & Scoring...' : `Regenerate Step ${inspectStep}`}</span>
              </button>
            </div>

            {(() => {
              const stepVars = inspectLead.variations.filter((v) => v.step_number === inspectStep);
              if (stepVars.length === 0) {
                return (
                  <div className="py-12 text-center border border-slate-800/70 rounded-lg">
                    <p className="text-xs text-slate-400">
                      No variations generated for Step {inspectStep} yet. They will be created automatically when this lead reaches Step {inspectStep}, or click "Regenerate Step {inspectStep}".
                    </p>
                  </div>
                );
              }
              return (
                <div className="space-y-4">
                  {stepVars.map((v) => (
                    <div
                      key={v.id}
                      className={`border rounded-lg p-4 space-y-3 text-xs ${
                        v.is_selected
                          ? 'border-blue-500/70 bg-blue-950/15'
                          : 'border-slate-800/80 bg-[#060913]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/60">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-blue-400 font-semibold">
                            Variant {v.variant_code || (v.variation_index === 2 ? 'B' : v.variation_index === 3 ? 'C' : 'A')}
                          </span>
                          <span className="text-slate-600" aria-hidden="true">·</span>
                          <span className="font-semibold text-white">{v.angle_name}</span>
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
                              onClick={() => handleSelectVariation(v.id)}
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
                              onClick={() => handleSelectVariation(v.id, editSubj, editBody)}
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
                          <div className="text-slate-500 pt-1">
                            QC Evaluation: {v.evaluation_notes}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
