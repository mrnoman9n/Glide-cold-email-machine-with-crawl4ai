export type UserRole = 'owner' | 'admin' | 'member';

export type ResearchStatus = 'pending' | 'researching' | 'completed' | 'failed' | 'skipped';
export type OutreachStatus =
  | 'new'
  | 'queued'
  | 'in_sequence'
  | 'replied'
  | 'interested'
  | 'bounced'
  | 'unsubscribed'
  | 'suppressed'
  | 'completed';

export type CampaignStatus = 'draft' | 'active' | 'paused' | 'completed' | 'stopped';
export type CampaignLeadStatus =
  | 'queued'
  | 'waiting_eligibility'
  | 'copy_generating'
  | 'scheduled'
  | 'in_sequence'
  | 'replied'
  | 'completed'
  | 'bounced'
  | 'unsubscribed'
  | 'suppressed'
  | 'paused'
  | 'needs_attention';

export type AgentSlug =
  | 'research'
  | 'copywriter'
  | 'quality_control'
  | 'reply_classifier'
  | 'optimizer';

export type UsageAgentSlug = AgentSlug | 'knowledge_embedding' | 'system_test';

export type GeminiKeyStatus = 'untested' | 'active' | 'rate_limited' | 'error' | 'disabled';
export type AgentKeyPoolMode = 'all_eligible' | 'specific_keys';

export type AIProvider =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'custom';

export type AgentProviderSetting = 'auto' | AIProvider;

export type ReplyClassification =
  | 'Interested'
  | 'Positive'
  | 'Meeting request'
  | 'Question'
  | 'Not interested'
  | 'Objection'
  | 'Out of office'
  | 'Unsubscribe'
  | 'Bounce'
  | 'Other';

export type VariantCode = 'A' | 'B' | 'C';
export type AbTestingMode = 'auto_ai_decide' | 'ab_split_rotate';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  created_at: string;
}

export interface User {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  role: UserRole;
  password_hash: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface SafeUser {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  role: UserRole;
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
}

export interface Lead {
  id: string;
  organization_id: string;
  first_name: string;
  last_name: string;
  email: string;
  company_name: string;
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
  research_status: ResearchStatus;
  outreach_status: OutreachStatus;
  created_at: string;
  updated_at: string;
}

export interface ResearchJob {
  id: string;
  organization_id: string;
  lead_id: string;
  research_version: number;
  priority: number;
  status: ResearchJobStatus;
  stage?: string;
  progress_pct?: number;
  attempts: number;
  max_attempts: number;
  worker_id: string | null;
  lease_expires_at: string | null;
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
  context_budget_override?: number | null;
  cached_crawl_json?: string;
  updated_at: string;
}

export interface LeadResearch {
  id: string;
  organization_id: string;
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
  created_at: string;
  updated_at: string;
}

export interface CrawlCacheEntry {
  url_key: string;
  canonical_url: string;
  source_urls: string[];
  raw_markdown: string;
  fetched_at: string;
  expires_at: string;
}

export interface Mailbox {
  id: string;
  organization_id: string;
  email: string;
  display_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_user: string;
  smtp_pass_enc: string;
  imap_host: string;
  imap_port: number;
  imap_user: string;
  imap_pass_enc: string;
  daily_limit: number;
  sent_today: number;
  total_sent: number;
  last_reset_date: string;
  is_enabled: boolean;
  health_status: 'healthy' | 'unverified' | 'error' | 'disabled';
  last_checked_at: string | null;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export type SafeMailbox = Omit<Mailbox, 'smtp_pass_enc' | 'imap_pass_enc'> & {
  has_smtp_password: boolean;
  has_imap_password: boolean;
};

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
}

export interface SentEmailSnapshot {
  subject: string;
  body: string;
  mailbox_email: string;
  sent_at: string;
  variant_code: VariantCode;
  message_id: string;
}

export interface Campaign {
  id: string;
  organization_id: string;
  name: string;
  status: CampaignStatus;
  target_audience: string;
  selected_services: string[];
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
  status_before_archive?: CampaignStatus | null;
  created_at: string;
  updated_at: string;
}

export interface EmailSequenceStep {
  id: string;
  organization_id: string;
  campaign_id: string;
  step_number: number;
  delay_days: number;
  subject_guidance: string;
  angle_guidance: string;
}

export interface CampaignLead {
  id: string;
  organization_id: string;
  campaign_id: string;
  lead_id: string;
  current_step: number;
  status: CampaignLeadStatus;
  assigned_mailbox_id: string | null;
  next_send_at: string | null;
  last_sent_at: string | null;
  attention_reason: string;
  regeneration_count: number;
  created_at: string;
  updated_at: string;
}

export interface EmailVariation {
  id: string;
  organization_id: string;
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
  is_selected: boolean;
  created_at: string;
}

export interface ScheduledEmail {
  id: string;
  organization_id: string;
  campaign_id: string;
  campaign_lead_id: string;
  lead_id: string;
  mailbox_id: string | null;
  step_number: number;
  variant_code: VariantCode;
  framework_name: string;
  subject: string;
  body: string;
  scheduled_for_utc: string;
  status: 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled';
  approval_status: 'approved' | 'pending_review' | 'rejected';
  approved_by: 'ai_autonomous' | 'manual' | null;
  approved_at: string | null;
  quality_score: number;
  selection_reason: string;
  sent_snapshot: SentEmailSnapshot | null;
  idempotency_key: string;
  unsubscribe_token: string;
  retry_count: number;
  next_retry_at: string | null;
  last_error: string;
  message_id: string;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmailEvent {
  id: string;
  organization_id: string;
  scheduled_email_id: string | null;
  campaign_id: string | null;
  lead_id: string | null;
  mailbox_id: string | null;
  event_type: 'sent' | 'delivered' | 'opened' | 'clicked' | 'replied' | 'bounced' | 'unsubscribed' | 'failed';
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Conversation {
  id: string;
  organization_id: string;
  lead_id: string | null;
  campaign_id: string | null;
  mailbox_id: string | null;
  prospect_email: string;
  prospect_name: string;
  subject: string;
  classification: ReplyClassification;
  classification_confidence: number;
  classification_reason: string;
  is_read: boolean;
  is_archived: boolean;
  last_message_at: string;
  created_at: string;
}

export interface Message {
  id: string;
  organization_id: string;
  conversation_id: string;
  direction: 'outbound' | 'inbound';
  from_email: string;
  to_email: string;
  subject: string;
  body_text: string;
  body_html: string;
  message_id: string;
  in_reply_to: string;
  received_at: string;
}

export interface SuppressionRecord {
  id: string;
  organization_id: string;
  email: string;
  scope: 'global' | 'campaign';
  campaign_id: string | null;
  reason: 'unsubscribe' | 'bounce' | 'do_not_contact' | 'manual';
  source: string;
  notes: string;
  created_at: string;
}

export interface KnowledgeEntry {
  id: string;
  organization_id: string;
  title: string;
  category: string;
  content: string;
  status: 'pending' | 'indexed' | 'error';
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeEmbedding {
  id: string;
  organization_id: string;
  knowledge_id: string;
  chunk_index: number;
  chunk_text: string;
  embedding: number[];
  created_at: string;
}

export interface AIAgent {
  id: string;
  organization_id: string;
  slug: AgentSlug;
  name: string;
  description: string;
  is_enabled: boolean;
  created_at: string;
}

export interface AgentConfiguration {
  id: string;
  organization_id: string;
  agent_id: string;
  provider: AgentProviderSetting;
  model: string;
  fallback_provider: AgentProviderSetting;
  fallback_model: string;
  key_pool_mode: AgentKeyPoolMode;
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
}

export interface PromptVersion {
  id: string;
  organization_id: string;
  agent_id: string;
  version_number: number;
  model: string;
  system_instructions: string;
  temperature: number;
  change_note: string;
  created_by: string;
  created_at: string;
}

export interface GeminiApiKey {
  id: string;
  organization_id: string;
  name: string;
  provider: AIProvider;
  base_url: string;
  default_model: string;
  key_enc: string;
  key_fingerprint: string;
  key_hint: string;
  google_cloud_project: string;
  is_enabled: boolean;
  status: GeminiKeyStatus;
  supported_models: string[];
  last_error: string;
  last_tested_at: string | null;
  request_count: number;
  success_count: number;
  error_count: number;
  rate_limit_count: number;
  created_at: string;
  updated_at: string;
}

export type SafeGeminiApiKey = Omit<GeminiApiKey, 'key_enc' | 'key_fingerprint'> & {
  has_key: boolean;
  is_decryptable?: boolean;
  project_scope: string;
  active_cooldowns: Array<{
    model: string;
    cooldown_until: string;
    last_status_code: number | null;
    last_error: string;
  }>;
};

export interface GeminiRateLimit {
  id: string;
  organization_id: string;
  project_scope: string;
  model: string;
  cooldown_until: string | null;
  consecutive_errors: number;
  last_status_code: number | null;
  last_error: string;
  updated_at: string;
}

export interface GeminiUsageLog {
  id: string;
  organization_id: string;
  key_id: string | null;
  key_name: string;
  provider: AIProvider;
  google_cloud_project: string;
  agent_slug: UsageAgentSlug;
  model: string;
  operation: string;
  status: 'success' | 'rate_limited' | 'unavailable' | 'error';
  http_status: number | null;
  latency_ms: number;
  error_message: string;
  created_at: string;
}

export interface BackgroundJob {
  id: string;
  organization_id: string;
  job_type: 'research_lead' | 'generate_sequence' | 'send_email' | 'poll_imap' | 'assign_leads_to_list';
  payload: Record<string, unknown>;
  status: 'pending' | 'running' | 'completed' | 'failed';
  attempts: number;
  max_attempts: number;
  run_at: string;
  locked_at: string | null;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export interface ActivityLog {
  id: string;
  organization_id: string;
  actor_id: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  summary: string;
  level: 'info' | 'warning' | 'error';
  created_at: string;
}

export interface NotificationRecord {
  id: string;
  organization_id: string;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  sent_to_discord: boolean;
  created_at: string;
}

export interface ApplicationSettings {
  id: string;
  organization_id: string;
  crawl4ai_base_url: string;
  crawl4ai_fallback_url?: string;
  crawl4ai_token_enc: string;
  discord_webhook_enc: string;
  default_timezone: string;
  default_daily_limit: number;
  sending_window_start: string;
  sending_window_end: string;
  research_worker_paused?: boolean;
  research_auto_backfill?: boolean;
  research_concurrency?: number;
  research_max_completion_tokens?: number;
  research_input_token_budget?: number;
  research_request_delay_ms?: number;
  research_tpm_limit?: number;
  research_otpm_limit?: number;
  research_depth?: ResearchDepth;
  updated_at: string;
}

export interface PaginatedLeadsQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  statusFilter?: string;
  tag?: string;
  listId?: string;
  sortBy?: 'created_at' | 'updated_at' | 'company_name' | 'email' | 'research_status' | 'outreach_status';
  sortDir?: 'asc' | 'desc';
}

export interface PaginatedLeadsResult {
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
  recentJobs: Array<ResearchJob & { lead_email?: string; company_name?: string; website?: string }>;
}

export interface LearningInsight {
  id: string;
  organization_id: string;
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
  replies: number;
  positive_replies: number;
  negative_replies: number;
  bounces: number;
  reply_rate: number;
  positive_rate: number;
  bounce_rate: number;
  is_statistically_significant: boolean;
  min_sample_size: number;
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
  emails_pending?: number;
  sent_today: number;
  remaining_daily_capacity: number;
  queued_for_tomorrow: number;
  failed_emails: number;
  bounced_emails?: number;
  unsubscribed_emails?: number;
  replies: number;
  interested_prospects: number;
  last_activity_at?: string | null;
  daily_stats?: Array<{ date: string; sent: number; failed: number; replies: number }>;
}

export interface EmailHistoryItem extends ScheduledEmail {
  lead_name: string;
  lead_email: string;
  company_name: string;
  campaign_name: string;
  mailbox_email: string;
}

export interface LeadList {
  id: string;
  organization_id: string;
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

export interface LeadListMember {
  id: string;
  organization_id: string;
  list_id: string;
  lead_id: string;
  created_at: string;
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

export interface LeadDetailResponse {
  lead: Lead;
  research: LeadResearch | null;
  leadLists?: Array<{ id: string; name: string; description: string; added_at: string }>;
  campaignLeads: Array<CampaignLead & { campaign_name: string; campaign_status: CampaignStatus }>;
  variations: EmailVariation[];
  scheduledEmails: EmailHistoryItem[];
  activityLogs: ActivityLog[];
  conversations: Array<Conversation & { messages: Message[] }>;
}

export interface CampaignSummaryItem extends Campaign {
  leads_count: number;
  sent_count: number;
  pending_count: number;
  failed_count: number;
  completed_count: number;
  needs_attention_count: number;
  replies_count: number;
  positive_count: number;
}

export interface PaginatedCampaignsResponse {
  campaigns: CampaignSummaryItem[];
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
  campaignLeads: Array<CampaignLead & { lead: Lead | null; variations: EmailVariation[] }>;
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

