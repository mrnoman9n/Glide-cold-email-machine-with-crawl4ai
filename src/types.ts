export type PageKey =
  | 'overview'
  | 'leads'
  | 'campaigns'
  | 'history'
  | 'inbox'
  | 'mailboxes'
  | 'knowledge'
  | 'agents'
  | 'analytics'
  | 'suppression'
  | 'settings';

export interface SafeUser {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  role: 'owner' | 'admin' | 'member';
  organization_name: string;
  created_at: string;
}

export type ResearchJobStatus = 'waiting' | 'processing' | 'completed' | 'retrying' | 'failed' | 'paused';
export type ResearchDepth = 'fast' | 'standard' | 'deep';

export interface ConfidenceDimension {
  score: number;
  explanation: string;
}

export interface ConfidenceBreakdown {
  business_identity: ConfidenceDimension;
  website_verification: ConfidenceDimension;
  contact_information: ConfidenceDimension;
  decision_maker_identification: ConfidenceDimension;
  business_services: ConfidenceDimension;
  overall: ConfidenceDimension;
}

export interface ResearchBusinessProfile {
  verified_business_name: string;
  official_website: string;
  location: string;
  service_areas: string[];
  customer_focus: 'residential' | 'commercial' | 'both' | 'unknown';
  decision_maker: {
    name: string;
    role: string;
    email: string;
    source: string;
  };
  direct_phone: string;
  public_email: string;
  website_contact_forms: string[];
  booking_or_chat_tools: string[];
  gbp_presence: string;
  review_signals: string[];
  hours_or_emergency_coverage: string;
  social_links?: string[];
  online_presence_signals?: string[];
}

export interface BusinessIntelligenceProfile {
  business_model: string;
  primary_products_services: string[];
  target_customers: string;
  geographical_market: string;
  website_structure: string;
  customer_acquisition_methods: string[];
  sales_process: string;
  communication_channels: string[];
  booking_or_appointment_process: string;
  lead_capture_mechanisms: string[];
  customer_support_approach: string;
  operational_inefficiencies: string[];
  revenue_leakage_hypotheses: string[];
  competitive_positioning?: string;
  recent_developments_or_opportunities?: string[];
  social_media_presence?: string;
  website_optimization_signals?: string[];
}

export interface OpportunityDiscovery {
  business_goal: string;
  customer_drop_off_points: string[];
  faster_communication_value: string;
  top_opportunity: string;
  top_opportunity_evidence: string;
  secondary_opportunities: string[];
  why_relevant_now: string;
}

export interface ServiceMatchItem {
  service_name: string;
  relevance: 'high' | 'medium' | 'low' | 'none';
  evidence: string;
  rationale: string;
}

export interface ServiceFitSummary {
  is_good_fit: boolean;
  recommended_services: string[];
  poor_fit_reason: string;
}

export interface OutreachStrategyDecision {
  strategy_type: string;
  angle_summary: string;
  why_this_strategy: string;
  supporting_evidence: string[];
  avoid_assumptions: string[];
}

export interface ResearchSufficiency {
  status: 'sufficient' | 'insufficient' | 'failed' | 'unresearched';
  reasons: string[];
  can_personalize_safely: boolean;
  verified_fact_count?: number;
  crawled_page_count?: number;
}

export interface Lead {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  company_name: string;
  job_title?: string;
  website: string;
  industry: string;
  location: string;
  country: string;
  timezone: string;
  phone: string;
  custom_notes: string;
  tags?: string[];
  research_version?: number;
  research_error?: string;
  last_researched_at?: string | null;
  research_job_status?: ResearchJobStatus | null;
  research_priority?: number | null;
  research_stage?: string | null;
  research_progress_pct?: number | null;
  research_attempts?: number | null;
  research_max_attempts?: number | null;
  research_last_attempt_at?: string | null;
  research_provider_attempted?: string | null;
  research_model_attempted?: string | null;
  research_key_name?: string | null;
  research_crawl_endpoint?: string | null;
  research_crawl_status?: string | null;
  research_status: 'pending' | 'researching' | 'completed' | 'failed' | 'skipped';
  outreach_status: 'new' | 'queued' | 'in_sequence' | 'replied' | 'interested' | 'bounced' | 'unsubscribed' | 'suppressed' | 'completed';
  created_at: string;
  updated_at: string;
}

export interface PaginatedLeadsResponse {
  leads: Lead[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts: {
    all: number;
    new: number;
    queued: number;
    researching: number;
    researched: number;
    pending_research: number;
    processing: number;
    failed: number;
    draft_generated: number;
    approved: number;
    sent: number;
    interested: number;
  };
  availableTags: string[];
}

export interface LeadList {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface LeadListWithStats extends LeadList {
  total_leads: number;
  researched_leads: number;
  pending_research_leads: number;
  failed_leads: number;
  campaign_enrolled_count: number;
}

export interface LeadListCampaignEnrollResult {
  added: number;
  alreadyEnrolled: number;
  duplicateProspects: number;
  suppressed: number;
  ineligible: number;
  researchQueued: number;
  totalTargeted: number;
}

export interface ResearchJobSummary {
  id: string;
  lead_id: string;
  research_version: number;
  priority: number;
  status: ResearchJobStatus;
  stage?: string;
  progress_pct?: number;
  attempts: number;
  max_attempts: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  last_attempt_at?: string | null;
  next_retry_at: string | null;
  last_error: string;
  duration_ms: number | null;
  provider_used: string;
  model_used: string;
  provider_attempted?: string;
  model_attempted?: string;
  key_id_used?: string;
  key_name_used?: string;
  crawl_endpoint_used?: string;
  crawl_status?: string;
  crawl_error?: string;
  updated_at?: string;
  lead_email?: string;
  company_name?: string;
  website?: string;
}

export interface ResearchDashboardStats {
  waiting: number;
  processing: number;
  completed: number;
  retrying: number;
  failed: number;
  paused: number;
  partial?: number;
  totalQueued: number;
  activeWorkers?: number;
  completionPct?: number;
  completionRate?: number;
  avgConfidenceScore?: number;
  researchDepth?: ResearchDepth;
  avgDurationMs: number;
  estimatedRemainingMs: number;
  leadsPerMinute: number;
  workerRunning: boolean;
  isPaused: boolean;
  concurrency: number;
  activeProvider: string;
  activeModel: string;
  apiErrorCountToday?: number;
  rateLimitErrorCountToday?: number;
  providerStatuses?: Array<{
    provider: string;
    model: string;
    inCooldown: boolean;
    cooldownUntil: string | null;
    tpmUsed60s: number;
    tpmLimit: number;
  }>;
  cooldown: {
    inCooldown: boolean;
    cooldownUntil: string | null;
    cooldownReason: string;
    tpmUsed60s: number;
    tpmLimit: number;
    otpmUsed60s: number;
    otpmLimit: number;
    activeKeysAvailable: number;
    totalConfiguredKeys: number;
    undecryptableKeys?: number;
  };
  crawlHealth?: {
    primaryUrl: string;
    fallbackUrl: string;
    recentSuccessRatePct?: number;
  };
  recentJobs: ResearchJobSummary[];
}

export type VariantCode = 'A' | 'B' | 'C';
export type AbTestingMode = 'auto_ai_decide' | 'ab_split_rotate';

export interface LeadResearch {
  id: string;
  lead_id: string;
  company_overview: string;
  main_services: string[];
  target_audience: string;
  business_positioning: string;
  website_observations: string[];
  operational_challenges: string[];
  bottleneck_hypotheses: string[];
  opportunities: string[];
  personalization_angles: string[];
  recommended_framework: VariantCode;
  recommended_reason: string;
  verified_facts: string[];
  unknown_fields: string[];
  confidence_score: number;
  source_urls: string[];
  raw_markdown: string;
  is_partial?: boolean;
  research_depth?: ResearchDepth;
  business_profile?: ResearchBusinessProfile | null;
  supporting_evidence?: string[];
  contradictions?: string[];
  confidence_breakdown?: ConfidenceBreakdown | null;
  business_intelligence?: BusinessIntelligenceProfile | null;
  opportunity_discovery?: OpportunityDiscovery | null;
  service_matches?: ServiceMatchItem[];
  service_fit_summary?: ServiceFitSummary | null;
  outreach_strategy?: OutreachStrategyDecision | null;
  research_sufficiency?: ResearchSufficiency | null;
  updated_at: string;
}

export interface SafeMailbox {
  id: string;
  email: string;
  display_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  imap_host: string;
  imap_port: number;
  imap_user: string;
  daily_limit: number;
  sent_today: number;
  total_sent: number;
  last_reset_date: string;
  is_enabled: boolean;
  health_status: 'healthy' | 'unverified' | 'error' | 'disabled';
  last_checked_at: string | null;
  last_error: string;
  has_smtp_password: boolean;
  has_imap_password: boolean;
}

export interface EvaluationBreakdown {
  personalization: number;
  research_accuracy: number;
  relevance: number;
  natural_language: number;
  subject_quality: number;
  clarity: number;
  value_proposition: number;
  cta_quality: number;
  spam_risk_safety: number;
  compliance: number;
  compliance_passed: boolean;
  issues: string[];
  evidence_accuracy?: number;
  opportunity_relevance?: number;
  opening_quality?: number;
  generic_risk_score?: number;
  repetition_risk_score?: number;
  template_swap_detected?: boolean;
  chosen_strategy?: string;
}

export interface SentEmailSnapshot {
  subject: string;
  body: string;
  mailbox_email: string;
  sent_at: string;
  variant_code: VariantCode;
  message_id: string;
}

export type OfferAngleType =
  | 'auto'
  | 'estimate_appointments'
  | 'online_presence'
  | 'missed_call_recovery'
  | 'website_improvement'
  | 'combined_growth';

export interface CampaignOfferStrategy {
  offer_angle: OfferAngleType;
  primary_offer: string;
  secondary_offer: string;
  services_to_emphasize: string[];
  services_to_avoid: string[];
  value_proposition: string;
  cta_style: string;
  offer_messaging: string;
}

export interface Campaign {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'paused' | 'completed' | 'stopped';
  target_audience: string;
  selected_services: string[];
  offer_strategy?: CampaignOfferStrategy;
  daily_limit: number;
  sending_days: string[];
  start_time: string;
  end_time: string;
  timezone: string;
  mailbox_ids: string[];
  track_opens: boolean;
  auto_reply_policy: 'manual_approval' | 'notify_only';
  ab_testing_mode: AbTestingMode;
  autonomous_approval: boolean;
  min_quality_score: number;
  max_regeneration_attempts: number;
  variation_count: number;
  auto_send: boolean;
  priority: number;
  ab_testing_guidelines: string;
  campaign_mode?: 'standard' | 'fast';
  archived_at?: string | null;
  archived_by?: string | null;
  status_before_archive?: 'draft' | 'active' | 'paused' | 'completed' | 'stopped' | null;
  leads_count?: number;
  sent_count?: number;
  pending_count?: number;
  failed_count?: number;
  completed_count?: number;
  needs_attention_count?: number;
  replies_count?: number;
  positive_count?: number;
  created_at: string;
  updated_at?: string;
}

export interface EmailSequenceStep {
  id: string;
  campaign_id: string;
  step_number: number;
  delay_days: number;
  subject_guidance: string;
  angle_guidance: string;
}

export interface EmailVariation {
  id: string;
  campaign_lead_id: string;
  step_number: number;
  variation_index: number;
  variant_code: VariantCode;
  angle_name: string;
  subject: string;
  body: string;
  score: number;
  evaluation_notes: string;
  evaluation_breakdown: EvaluationBreakdown | null;
  selection_reason: string;
  chosen_strategy?: string;
  is_selected: boolean;
}

export interface CampaignLeadDetail {
  id: string;
  campaign_id: string;
  lead_id: string;
  current_step: number;
  status: string;
  assigned_mailbox_id: string | null;
  next_send_at: string | null;
  last_sent_at: string | null;
  attention_reason?: string;
  regeneration_count?: number;
  lead: Lead | null;
  variations: EmailVariation[];
}

export interface ScheduledEmail {
  id: string;
  campaign_id: string;
  campaign_lead_id?: string;
  lead_id: string;
  mailbox_id: string | null;
  step_number: number;
  variant_code: VariantCode;
  framework_name: string;
  subject: string;
  body: string;
  scheduled_for_utc: string;
  status: 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';
  approval_status?: 'approved' | 'pending_review' | 'rejected';
  approved_by?: 'ai_autonomous' | 'manual' | null;
  approved_at?: string | null;
  quality_score?: number;
  selection_reason?: string;
  sent_snapshot?: SentEmailSnapshot | null;
  retry_count: number;
  last_error: string;
  sent_at: string | null;
}

export interface CampaignMetrics {
  total_leads: number;
  research_completed: number;
  research_pending: number;
  research_failed?: number;
  waiting_for_eligibility: number;
  waiting_email_generation?: number;
  scheduled_leads?: number;
  completed_leads?: number;
  completion_pct?: number;
  needs_attention: number;
  emails_generated: number;
  ai_approved: number;
  pending_manual_review: number;
  scheduled_for_sending: number;
  emails_sent?: number;
  emails_accepted?: number;
  emails_delivered_confirmed?: number;
  emails_pending?: number;
  sent_today: number;
  remaining_daily_capacity: number;
  queued_for_tomorrow: number;
  failed_emails: number;
  bounced_emails?: number;
  hard_bounces?: number;
  soft_bounces?: number;
  spam_complaints?: number;
  unsubscribed_emails?: number;
  unique_opens_estimated?: number;
  total_opens?: number;
  open_rate_estimated?: number;
  unique_clicks?: number;
  total_clicks?: number;
  click_rate?: number;
  human_replies?: number;
  auto_replies_ooo?: number;
  replies: number;
  interested_prospects: number;
  negative_replies?: number;
  neutral_replies?: number;
  meetings_booked?: number;
  eligible_delivered_recipients?: number;
  delivery_rate?: number;
  bounce_rate?: number;
  reply_rate?: number;
  positive_reply_rate?: number;
  meeting_booking_rate?: number;
  open_tracking_disclaimer?: string;
  last_activity_at?: string | null;
  daily_stats?: Array<{
    date: string;
    sent: number;
    delivered?: number;
    failed: number;
    opens?: number;
    clicks?: number;
    replies: number;
    positive_replies?: number;
    negative_replies?: number;
    meetings_booked?: number;
    bounces?: number;
  }>;
}

export type AnalyticsDateRangePreset = 'today' | '7d' | '30d' | 'all' | 'custom';

export interface AnalyticsDateRangeInfo {
  range: AnalyticsDateRangePreset;
  startDate: string | null;
  endDate: string | null;
  startIso: string | null;
  endIso: string | null;
  label: string;
}

export interface CampaignDetailedAnalytics {
  campaignId: string;
  dateRange?: AnalyticsDateRangeInfo;
  disclaimer: string;
  formulaDefinitions?: Record<string, string>;
  totals: {
    totalRecipients?: number;
    accepted: number;
    confirmedDelivered: number;
    pending?: number;
    failed: number;
    hardBounces: number;
    softBounces: number;
    complaints: number;
    unsubscribes: number;
    uniqueOpensEstimated: number;
    totalOpens: number;
    openRateEstimated: number;
    uniqueClicks: number;
    totalClicks: number;
    clickRate: number;
    humanReplies: number;
    autoRepliesOoo: number;
    positiveReplies: number;
    negativeReplies?: number;
    neutralReplies?: number;
    meetingsBooked?: number;
    eligibleDeliveredEmails?: number;
    eligibleDeliveredRecipients?: number;
    deliveryRate?: number;
    bounceRate?: number;
    replyRate: number;
    positiveReplyRate?: number;
    meetingBookingRate?: number;
  };
  dailyChart?: Array<{
    date: string;
    sent: number;
    delivered: number;
    opens: number;
    clicks: number;
    replies: number;
    positiveReplies: number;
    negativeReplies: number;
    bounces: number;
    meetingsBooked: number;
  }>;
  byStep: Array<{
    step_number: number;
    accepted: number;
    confirmedDelivered: number;
    uniqueOpensEstimated: number;
    totalOpens: number;
    uniqueClicks: number;
    totalClicks: number;
    humanReplies: number;
    autoRepliesOoo: number;
    hardBounces: number;
    softBounces: number;
  }>;
  byEmail: Array<{
    scheduled_email_id: string;
    lead_id: string;
    lead_name: string;
    lead_email: string;
    company_name: string;
    step_number: number;
    variant_code: VariantCode;
    chosen_strategy: string;
    subject: string;
    status: string;
    delivery_state: string;
    sent_at: string | null;
    opens_total: number;
    opened_unique: boolean;
    clicks_total: number;
    clicked_unique: boolean;
    human_replied: boolean;
    auto_replied_ooo: boolean;
  }>;
  variantPerformance: VariantPerformance[];
  topLinks: Array<{ destination_url: string; unique_clicks: number; total_clicks: number }>;
}

export interface PaginatedCampaignsResponse {
  campaigns: Campaign[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statusCounts: {
    all: number;
    active: number;
    paused: number;
    draft: number;
    completed: number;
    stopped: number;
    archived: number;
  };
}

export interface PaginatedCampaignLeadsResponse {
  campaignLeads: CampaignLeadDetail[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginatedCampaignQueueResponse {
  scheduledEmails: Array<
    ScheduledEmail & {
      lead_name?: string;
      lead_email?: string;
      company_name?: string;
      mailbox_email?: string;
    }
  >;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statusCounts: {
    all: number;
    pending: number;
    pending_review: number;
    sent: number;
    failed: number;
    cancelled: number;
  };
}

export interface EmailHistoryItem extends ScheduledEmail {
  lead_name: string;
  lead_email: string;
  company_name: string;
  campaign_name: string;
  mailbox_email: string;
}

export interface LeadDetailResponse {
  lead: Lead;
  research: LeadResearch | null;
  leadLists?: Array<{ id: string; name: string; description: string; added_at: string }>;
  campaignLeads: Array<{
    id: string;
    campaign_id: string;
    lead_id: string;
    current_step: number;
    status: string;
    assigned_mailbox_id: string | null;
    next_send_at: string | null;
    last_sent_at: string | null;
    attention_reason: string;
    regeneration_count: number;
    campaign_name: string;
    campaign_status: string;
  }>;
  variations: EmailVariation[];
  scheduledEmails: EmailHistoryItem[];
  activityLogs: Array<{
    id: string;
    entity_type: string;
    entity_id: string;
    action: string;
    summary: string;
    level: 'info' | 'warning' | 'error';
    created_at: string;
  }>;
  emailEvents?: Array<{
    id: string;
    scheduled_email_id: string | null;
    campaign_id: string | null;
    lead_id: string | null;
    mailbox_id: string | null;
    event_type: string;
    email_step?: number | null;
    is_unique?: boolean;
    is_automated?: boolean;
    metadata: Record<string, unknown>;
    created_at: string;
  }>;
  timeline?: Array<{
    id: string;
    type: string;
    title: string;
    detail: string;
    timestamp: string;
    is_automated?: boolean;
    is_estimate?: boolean;
    metadata?: Record<string, unknown>;
  }>;
  conversations: Array<Conversation & { messages: Message[] }>;
}

export interface Conversation {
  id: string;
  lead_id: string | null;
  campaign_id: string | null;
  mailbox_id: string | null;
  scheduled_email_id?: string | null;
  prospect_email: string;
  prospect_name: string;
  subject: string;
  classification: string;
  classification_confidence: number;
  classification_reason: string;
  is_read: boolean;
  is_archived: boolean;
  meeting_booked?: boolean;
  meeting_booked_at?: string | null;
  meeting_notes?: string;
  last_message_at: string;
  campaign_name?: string;
  lead?: Lead | null;
}

export interface Message {
  id: string;
  conversation_id: string;
  direction: 'outbound' | 'inbound';
  from_email: string;
  to_email: string;
  subject: string;
  body_text: string;
  body_html: string;
  received_at: string;
}

export interface KnowledgeEntry {
  id: string;
  title: string;
  category: string;
  content: string;
  status: 'pending' | 'indexed' | 'error';
  chunk_count: number;
  updated_at: string;
}

export type AIProvider =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'custom';

export type AgentProviderSetting = 'auto' | AIProvider;

export interface AgentWithConfig {
  id: string;
  slug: 'research' | 'copywriter' | 'quality_control' | 'reply_classifier' | 'optimizer';
  name: string;
  description: string;
  is_enabled: boolean;
  config: {
    id: string;
    agent_id: string;
    provider: AgentProviderSetting;
    model: string;
    fallback_provider: AgentProviderSetting;
    fallback_model: string;
    key_pool_mode: 'all_eligible' | 'specific_keys';
    assigned_key_ids: string[];
    max_retries: number;
    retry_backoff_ms: number;
    last_model_check_status: string;
    last_model_checked_at: string | null;
    system_instructions: string;
    temperature: number;
    thinking_level: 'LOW' | 'MEDIUM' | 'HIGH';
    active_version: number;
    updated_at: string;
  };
  versions: Array<{
    id: string;
    version_number: number;
    model: string;
    system_instructions: string;
    temperature: number;
    change_note: string;
    created_by: string;
    created_at: string;
  }>;
}

export interface SuppressionRecord {
  id: string;
  email: string;
  scope: 'global' | 'campaign';
  campaign_id: string | null;
  reason: 'unsubscribe' | 'bounce' | 'complaint' | 'do_not_contact' | 'manual';
  source: string;
  notes: string;
  created_at: string;
}

export interface OverviewResponse {
  dateRange?: AnalyticsDateRangeInfo;
  formulaDefinitions?: Record<string, string>;
  kpis: {
    totalLeads: number;
    researchedLeads: number;
    totalCampaigns: number;
    activeCampaigns: number;
    totalRecipients?: number;
    emailsSent: number;
    emailsAccepted?: number;
    emailsDelivered: number;
    emailsDeliveredConfirmed?: number;
    emailsPending?: number;
    deliveryFailures: number;
    eligibleDeliveredEmails?: number;
    eligibleDeliveredRecipients?: number;
    deliveryRate?: number;
    openRate: number;
    uniqueOpensEstimated?: number;
    totalOpens?: number;
    clickRate?: number;
    uniqueClicks?: number;
    totalClicks?: number;
    replyRate: number;
    humanReplies?: number;
    autoRepliesOoo?: number;
    positiveReplyRate: number;
    positiveReplies?: number;
    negativeReplies?: number;
    neutralReplies?: number;
    bounceRate: number;
    hardBounces?: number;
    softBounces?: number;
    spamComplaints?: number;
    interestedProspects: number;
    meetingsBooked?: number;
    meetingBookingRate?: number;
    meetingsRequested: number;
    activeMailboxes: number;
    totalMailboxes: number;
    scheduledEmails: number;
    openTrackingDisclaimer?: string;
  };
  dailyChart: Array<{
    date: string;
    sent: number;
    delivered?: number;
    opens: number;
    clicks?: number;
    replies: number;
    positiveReplies?: number;
    negativeReplies?: number;
    meetingsBooked?: number;
    bounces: number;
  }>;
  campaignBreakdown: Array<{
    id: string;
    name: string;
    status: string;
    leadsCount: number;
    sent: number;
    delivered?: number;
    opens: number;
    replies: number;
    positiveReplies: number;
    negativeReplies?: number;
    meetingsBooked?: number;
    bounces: number;
    deliveryRate?: number;
    bounceRate?: number;
    openRate?: number;
    replyRate: number;
    positiveReplyRate?: number;
    meetingBookingRate?: number;
  }>;
  mailboxBreakdown: Array<{
    id: string;
    email: string;
    health_status: string;
    is_enabled: boolean;
    sent_today: number;
    daily_limit: number;
    total_sent: number;
    bounces: number;
    replies: number;
  }>;
  variantPerformance: VariantPerformance[];
  classificationBreakdown: Array<{ name: string; value: number }>;
  recentActivity: Array<{
    id: string;
    entity_type: string;
    action: string;
    summary: string;
    level: 'info' | 'warning' | 'error';
    created_at: string;
  }>;
  recentJobs: Array<{
    id: string;
    job_type: string;
    status: string;
    attempts: number;
    last_error: string;
    created_at: string;
  }>;
  notifications: Array<{
    id: string;
    type: string;
    title: string;
    message: string;
    sent_to_discord: boolean;
    created_at: string;
  }>;
  systemHealth: {
    databaseDriver: 'sqlite' | 'supabase';
    wsClients: number;
    geminiConfigured: boolean;
    pendingJobs: number;
    failedJobs: number;
  };
}

export interface LearningInsight {
  id: string;
  insight_type: 'winning_pattern' | 'mistake_to_avoid' | 'subject_rule' | 'cta_rule';
  framework_code: 'A' | 'B' | 'C' | 'ALL';
  title: string;
  rule_text: string;
  evidence_summary: string;
  confidence: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VariantPerformance {
  variant_code: VariantCode;
  framework_name: string;
  sent: number;
  delivered: number;
  opens: number;
  unique_opens?: number;
  clicks?: number;
  unique_clicks?: number;
  ctr?: number;
  replies: number;
  positive_replies: number;
  negative_replies: number;
  meetings_booked?: number;
  bounces: number;
  reply_rate: number;
  positive_rate: number;
  meeting_rate?: number;
  bounce_rate: number;
  is_statistically_significant: boolean;
  min_sample_size: number;
}

export interface SafeGeminiApiKey {
  id: string;
  organization_id: string;
  name: string;
  provider: AIProvider;
  base_url: string;
  default_model: string;
  key_hint: string;
  google_cloud_project: string;
  is_enabled: boolean;
  status: 'untested' | 'active' | 'rate_limited' | 'error' | 'disabled';
  supported_models: string[];
  last_error: string;
  last_tested_at: string | null;
  request_count: number;
  success_count: number;
  error_count: number;
  rate_limit_count: number;
  has_key: boolean;
  is_decryptable?: boolean;
  project_scope: string;
  active_cooldowns: Array<{
    model: string;
    cooldown_until: string;
    last_status_code: number | null;
    last_error: string;
  }>;
  created_at: string;
  updated_at: string;
}

export interface GeminiUsageResponse {
  summary: {
    requestsToday: number;
    successToday: number;
    failedToday: number;
    rateLimits429Today: number;
    unavailable503Today: number;
    avgLatencyMsToday: number;
    total7d: number;
    activeCooldownCount: number;
  };
  byAgent: Array<{
    agent_slug: string;
    requests_today: number;
    total_7d: number;
    success_today: number;
    failed_today: number;
    rate_limits_today: number;
  }>;
  byModel: Array<{
    model: string;
    provider?: string;
    requests_today: number;
    total_7d: number;
    success_today: number;
    failed_today: number;
    rate_limits_today: number;
  }>;
  byProvider?: Array<{
    provider: string;
    requests_today: number;
    total_7d: number;
    success_today: number;
    failed_today: number;
    rate_limits_today: number;
  }>;
  byProject: Array<{
    project: string;
    requests_today: number;
    total_7d: number;
    success_today: number;
    failed_today: number;
    rate_limits_today: number;
  }>;
  byKey: Array<{
    id: string;
    name: string;
    provider?: AIProvider;
    base_url?: string;
    key_hint: string;
    google_cloud_project: string;
    status: string;
    is_enabled: boolean;
    requests_today: number;
    total_requests: number;
    success_count: number;
    error_count: number;
    rate_limit_count: number;
    active_cooldowns: Array<{
      model: string;
      cooldown_until: string;
      last_status_code: number | null;
      last_error: string;
    }>;
  }>;
  activeCooldowns: Array<{
    project_scope: string;
    model: string;
    cooldown_until: string;
    consecutive_errors: number;
    last_status_code: number | null;
    last_error: string;
  }>;
  recentLogs: Array<{
    id: string;
    key_name: string;
    provider?: AIProvider;
    google_cloud_project: string;
    agent_slug: string;
    model: string;
    operation: string;
    status: string;
    http_status: number | null;
    latency_ms: number;
    error_message: string;
    created_at: string;
  }>;
  quotaInfo: {
    telemetrySource: string;
    googleQuotaExposed: boolean;
    remainingQuotaAvailable: boolean;
    explanation: string;
  };
}
