import Database from 'better-sqlite3';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'node:fs';
import path from 'node:path';
import { newId } from './crypto.ts';
import { DEFAULT_AGENTS, DEFAULT_KNOWLEDGE_ENTRIES } from './seedDefaults.ts';
import type {
  ActivityLog,
  AgentConfiguration,
  AgentKeyPoolMode,
  AgentProviderSetting,
  AgentSlug,
  AIAgent,
  AIProvider,
  AnalyticsDateRangeInfo,
  ApplicationSettings,
  BackgroundJob,
  BusinessIntelligenceProfile,
  Campaign,
  CampaignDetailedAnalytics,
  CampaignLead,
  CampaignMetrics,
  CampaignOfferStrategy,
  CampaignSummaryItem,
  ConfidenceBreakdown,
  Conversation,
  CrawlCacheEntry,
  EmailEvent,
  EmailEventType,
  EmailHistoryItem,
  EmailSequenceStep,
  EmailVariation,
  EvaluationBreakdown,
  GeminiApiKey,
  GeminiKeyStatus,
  GeminiRateLimit,
  GeminiUsageLog,
  KnowledgeEmbedding,
  KnowledgeEntry,
  Lead,
  LeadDetailResponse,
  LeadList,
  LeadListMember,
  LeadListWithStats,
  LeadResearch,
  LeadTimelineItem,
  LearningInsight,
  Mailbox,
  Message,
  NotificationRecord,
  OfferAngleType,
  OpportunityDiscovery,
  Organization,
  OutreachStrategyDecision,
  PaginatedCampaignLeadsResponse,
  PaginatedCampaignQueueResponse,
  PaginatedCampaignsResponse,
  PaginatedLeadsQuery,
  PaginatedLeadsResult,
  PromptVersion,
  ResearchBusinessProfile,
  ResearchDepth,
  ResearchJob,
  ResearchJobStatus,
  ResearchSufficiency,
  ScheduledEmail,
  SentEmailSnapshot,
  ServiceFitSummary,
  ServiceMatchItem,
  SuppressionRecord,
  TrackedLink,
  UsageAgentSlug,
  User,
  VariantCode,
  VariantPerformance,
} from './types.ts';

const DB_FILE = process.env.GLIDE_DB_PATH?.trim()
  ? path.resolve(process.env.GLIDE_DB_PATH.trim())
  : path.resolve(process.cwd(), 'data', 'glide.db');
const DATA_DIR = path.dirname(DB_FILE);
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const sqlite = new Database(DB_FILE);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

// Initialize relational SQLite schema mirroring supabase/schema.sql
sqlite.exec(`
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  company_name TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  industry TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT 'US',
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  phone TEXT NOT NULL DEFAULT '',
  custom_notes TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  research_version INTEGER NOT NULL DEFAULT 1,
  research_error TEXT NOT NULL DEFAULT '',
  last_researched_at TEXT,
  research_status TEXT NOT NULL DEFAULT 'pending',
  outreach_status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, email)
);

CREATE TABLE IF NOT EXISTS lead_research (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  company_overview TEXT NOT NULL DEFAULT '',
  main_services TEXT NOT NULL DEFAULT '[]',
  target_audience TEXT NOT NULL DEFAULT '',
  business_positioning TEXT NOT NULL DEFAULT '',
  website_observations TEXT NOT NULL DEFAULT '[]',
  operational_challenges TEXT NOT NULL DEFAULT '[]',
  bottleneck_hypotheses TEXT NOT NULL DEFAULT '[]',
  opportunities TEXT NOT NULL DEFAULT '[]',
  personalization_angles TEXT NOT NULL DEFAULT '[]',
  recommended_framework TEXT NOT NULL DEFAULT 'A',
  recommended_reason TEXT NOT NULL DEFAULT '',
  verified_facts TEXT NOT NULL DEFAULT '[]',
  unknown_fields TEXT NOT NULL DEFAULT '[]',
  confidence_score INTEGER NOT NULL DEFAULT 0,
  source_urls TEXT NOT NULL DEFAULT '[]',
  raw_markdown TEXT NOT NULL DEFAULT '',
  is_partial INTEGER NOT NULL DEFAULT 0,
  research_depth TEXT NOT NULL DEFAULT 'standard',
  business_profile TEXT,
  supporting_evidence TEXT NOT NULL DEFAULT '[]',
  contradictions TEXT NOT NULL DEFAULT '[]',
  confidence_breakdown TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  smtp_host TEXT NOT NULL DEFAULT 'mail.spacemail.com',
  smtp_port INTEGER NOT NULL DEFAULT 465,
  smtp_user TEXT NOT NULL,
  smtp_pass_enc TEXT NOT NULL,
  imap_host TEXT NOT NULL DEFAULT 'mail.spacemail.com',
  imap_port INTEGER NOT NULL DEFAULT 993,
  imap_user TEXT NOT NULL,
  imap_pass_enc TEXT NOT NULL,
  daily_limit INTEGER NOT NULL DEFAULT 30,
  sent_today INTEGER NOT NULL DEFAULT 0,
  total_sent INTEGER NOT NULL DEFAULT 0,
  last_reset_date TEXT NOT NULL,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  health_status TEXT NOT NULL DEFAULT 'unverified',
  last_checked_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, email)
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  target_audience TEXT NOT NULL DEFAULT '',
  selected_services TEXT NOT NULL DEFAULT '[]',
  daily_limit INTEGER NOT NULL DEFAULT 50,
  sending_days TEXT NOT NULL DEFAULT '["Mon","Tue","Wed","Thu","Fri"]',
  start_time TEXT NOT NULL DEFAULT '08:30',
  end_time TEXT NOT NULL DEFAULT '17:00',
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  mailbox_ids TEXT NOT NULL DEFAULT '[]',
  track_opens INTEGER NOT NULL DEFAULT 0,
  auto_reply_policy TEXT NOT NULL DEFAULT 'manual_approval',
  ab_testing_mode TEXT NOT NULL DEFAULT 'auto_ai_decide',
  autonomous_approval INTEGER NOT NULL DEFAULT 1,
  min_quality_score INTEGER NOT NULL DEFAULT 75,
  max_regeneration_attempts INTEGER NOT NULL DEFAULT 2,
  variation_count INTEGER NOT NULL DEFAULT 3,
  auto_send INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 5,
  ab_testing_guidelines TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_sequences (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  delay_days INTEGER NOT NULL DEFAULT 0,
  subject_guidance TEXT NOT NULL DEFAULT '',
  angle_guidance TEXT NOT NULL DEFAULT '',
  UNIQUE (campaign_id, step_number)
);

CREATE TABLE IF NOT EXISTS campaign_leads (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  current_step INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued',
  assigned_mailbox_id TEXT,
  next_send_at TEXT,
  last_sent_at TEXT,
  attention_reason TEXT NOT NULL DEFAULT '',
  regeneration_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (campaign_id, lead_id)
);

CREATE TABLE IF NOT EXISTS email_variations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_lead_id TEXT NOT NULL REFERENCES campaign_leads(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  variation_index INTEGER NOT NULL,
  variant_code TEXT NOT NULL DEFAULT 'A',
  angle_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  evaluation_notes TEXT NOT NULL DEFAULT '',
  evaluation_breakdown TEXT,
  selection_reason TEXT NOT NULL DEFAULT '',
  is_selected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (campaign_lead_id, step_number, variation_index)
);

CREATE TABLE IF NOT EXISTS scheduled_emails (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_lead_id TEXT NOT NULL REFERENCES campaign_leads(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  mailbox_id TEXT,
  step_number INTEGER NOT NULL,
  variant_code TEXT NOT NULL DEFAULT 'A',
  framework_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  scheduled_for_utc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approval_status TEXT NOT NULL DEFAULT 'approved',
  approved_by TEXT DEFAULT 'ai_autonomous',
  approved_at TEXT,
  quality_score INTEGER NOT NULL DEFAULT 0,
  selection_reason TEXT NOT NULL DEFAULT '',
  sent_snapshot TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scheduled_email_id TEXT,
  campaign_id TEXT,
  lead_id TEXT,
  mailbox_id TEXT,
  event_type TEXT NOT NULL,
  email_step INTEGER,
  is_unique INTEGER NOT NULL DEFAULT 0,
  is_automated INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  occurred_at TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracked_links (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scheduled_email_id TEXT NOT NULL REFERENCES scheduled_emails(id) ON DELETE CASCADE,
  campaign_id TEXT,
  lead_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  destination_url TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id TEXT,
  campaign_id TEXT,
  mailbox_id TEXT,
  prospect_email TEXT NOT NULL,
  prospect_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  classification TEXT NOT NULL DEFAULT 'Other',
  classification_confidence INTEGER NOT NULL DEFAULT 0,
  classification_reason TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL UNIQUE,
  in_reply_to TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppression_records (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  campaign_id TEXT,
  reason TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'system',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_base (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'services',
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'indexed',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_embeddings (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  knowledge_id TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  chunk_text TEXT NOT NULL,
  embedding TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_agents (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (organization_id, slug)
);

CREATE TABLE IF NOT EXISTS agent_configurations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL UNIQUE REFERENCES ai_agents(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'auto',
  model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  fallback_provider TEXT NOT NULL DEFAULT 'auto',
  system_instructions TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.4,
  thinking_level TEXT NOT NULL DEFAULT 'LOW',
  active_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  model TEXT NOT NULL,
  system_instructions TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.4,
  change_note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TEXT NOT NULL,
  UNIQUE (agent_id, version_number)
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_at TEXT NOT NULL,
  locked_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  sent_to_discord INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS application_settings (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  crawl4ai_base_url TEXT NOT NULL DEFAULT '',
  crawl4ai_token_enc TEXT NOT NULL DEFAULT '',
  discord_webhook_enc TEXT NOT NULL DEFAULT '',
  default_timezone TEXT NOT NULL DEFAULT 'America/New_York',
  default_daily_limit INTEGER NOT NULL DEFAULT 40,
  sending_window_start TEXT NOT NULL DEFAULT '08:30',
  sending_window_end TEXT NOT NULL DEFAULT '17:00',
  research_worker_paused INTEGER NOT NULL DEFAULT 0,
  research_auto_backfill INTEGER NOT NULL DEFAULT 1,
  research_concurrency INTEGER NOT NULL DEFAULT 1,
  research_max_completion_tokens INTEGER NOT NULL DEFAULT 800,
  research_input_token_budget INTEGER NOT NULL DEFAULT 2800,
  research_request_delay_ms INTEGER NOT NULL DEFAULT 4000,
  research_tpm_limit INTEGER NOT NULL DEFAULT 8000,
  research_otpm_limit INTEGER NOT NULL DEFAULT 2000,
  research_depth TEXT NOT NULL DEFAULT 'standard',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_jobs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  research_version INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'waiting',
  stage TEXT NOT NULL DEFAULT 'queued',
  progress_pct INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 7,
  worker_id TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  last_attempt_at TEXT,
  next_retry_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER,
  provider_used TEXT NOT NULL DEFAULT '',
  model_used TEXT NOT NULL DEFAULT '',
  provider_attempted TEXT NOT NULL DEFAULT '',
  model_attempted TEXT NOT NULL DEFAULT '',
  context_budget_override INTEGER,
  cached_crawl_json TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawl_cache (
  url_key TEXT PRIMARY KEY,
  canonical_url TEXT NOT NULL,
  source_urls TEXT NOT NULL DEFAULT '[]',
  raw_markdown TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runtime_integration_config (
  id TEXT PRIMARY KEY,
  supabase_url TEXT NOT NULL DEFAULT '',
  supabase_secret_enc TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_insights (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  insight_type TEXT NOT NULL,
  framework_code TEXT NOT NULL DEFAULT 'ALL',
  title TEXT NOT NULL,
  rule_text TEXT NOT NULL,
  evidence_summary TEXT NOT NULL DEFAULT '',
  confidence INTEGER NOT NULL DEFAULT 75,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gemini_api_keys (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  key_enc TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  google_cloud_project TEXT NOT NULL DEFAULT '',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'untested',
  supported_models TEXT NOT NULL DEFAULT '[]',
  last_error TEXT NOT NULL DEFAULT '',
  last_tested_at TEXT,
  request_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  rate_limit_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, key_fingerprint)
);

CREATE TABLE IF NOT EXISTS gemini_rate_limits (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_scope TEXT NOT NULL,
  model TEXT NOT NULL,
  cooldown_until TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  last_status_code INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (organization_id, project_scope, model)
);

CREATE TABLE IF NOT EXISTS gemini_usage_logs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key_id TEXT,
  key_name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  google_cloud_project TEXT NOT NULL DEFAULT '',
  agent_slug TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL DEFAULT 'generateContent',
  status TEXT NOT NULL,
  http_status INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lead_lists (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lead_list_members (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  list_id TEXT NOT NULL REFERENCES lead_lists(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE (list_id, lead_id)
);

CREATE TABLE IF NOT EXISTS shadow_lead_lists (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shadow_lead_list_members (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  list_id TEXT NOT NULL REFERENCES shadow_lead_lists(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (list_id, lead_id)
);
`);

function ensureColumn(tableName: string, columnName: string, alterSql: string): void {
  const cols = sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    sqlite.exec(`ALTER TABLE ${tableName} ADD COLUMN ${alterSql}`);
  }
}

ensureColumn('lead_research', 'bottleneck_hypotheses', "bottleneck_hypotheses TEXT NOT NULL DEFAULT '[]'");
ensureColumn('lead_research', 'recommended_framework', "recommended_framework TEXT NOT NULL DEFAULT 'A'");
ensureColumn('lead_research', 'recommended_reason', "recommended_reason TEXT NOT NULL DEFAULT ''");
ensureColumn('campaigns', 'ab_testing_mode', "ab_testing_mode TEXT NOT NULL DEFAULT 'auto_ai_decide'");
ensureColumn('email_variations', 'variant_code', "variant_code TEXT NOT NULL DEFAULT 'A'");
ensureColumn('scheduled_emails', 'variant_code', "variant_code TEXT NOT NULL DEFAULT 'A'");
ensureColumn('scheduled_emails', 'framework_name', "framework_name TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_configurations', 'fallback_model', "fallback_model TEXT NOT NULL DEFAULT 'gemini-3.1-flash-lite'");
ensureColumn('agent_configurations', 'key_pool_mode', "key_pool_mode TEXT NOT NULL DEFAULT 'all_eligible'");
ensureColumn('agent_configurations', 'assigned_key_ids', "assigned_key_ids TEXT NOT NULL DEFAULT '[]'");
ensureColumn('agent_configurations', 'max_retries', 'max_retries INTEGER NOT NULL DEFAULT 2');
ensureColumn('agent_configurations', 'retry_backoff_ms', 'retry_backoff_ms INTEGER NOT NULL DEFAULT 1200');
ensureColumn('agent_configurations', 'last_model_check_status', "last_model_check_status TEXT NOT NULL DEFAULT 'unverified'");
ensureColumn('agent_configurations', 'last_model_checked_at', 'last_model_checked_at TEXT');
ensureColumn('application_settings', 'crawl4ai_base_url', "crawl4ai_base_url TEXT NOT NULL DEFAULT ''");
ensureColumn('application_settings', 'crawl4ai_fallback_url', "crawl4ai_fallback_url TEXT NOT NULL DEFAULT ''");
ensureColumn('application_settings', 'crawl4ai_token_enc', "crawl4ai_token_enc TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_configurations', 'provider', "provider TEXT NOT NULL DEFAULT 'auto'");
ensureColumn('agent_configurations', 'fallback_provider', "fallback_provider TEXT NOT NULL DEFAULT 'auto'");
ensureColumn('gemini_api_keys', 'provider', "provider TEXT NOT NULL DEFAULT 'gemini'");
ensureColumn('gemini_api_keys', 'base_url', "base_url TEXT NOT NULL DEFAULT ''");
ensureColumn('gemini_api_keys', 'default_model', "default_model TEXT NOT NULL DEFAULT ''");
ensureColumn('gemini_usage_logs', 'provider', "provider TEXT NOT NULL DEFAULT 'gemini'");
ensureColumn('campaigns', 'autonomous_approval', 'autonomous_approval INTEGER NOT NULL DEFAULT 1');
ensureColumn('campaigns', 'min_quality_score', 'min_quality_score INTEGER NOT NULL DEFAULT 75');
ensureColumn('campaigns', 'max_regeneration_attempts', 'max_regeneration_attempts INTEGER NOT NULL DEFAULT 2');
ensureColumn('campaigns', 'variation_count', 'variation_count INTEGER NOT NULL DEFAULT 3');
ensureColumn('campaigns', 'auto_send', 'auto_send INTEGER NOT NULL DEFAULT 1');
ensureColumn('campaigns', 'priority', 'priority INTEGER NOT NULL DEFAULT 5');
ensureColumn('campaigns', 'ab_testing_guidelines', "ab_testing_guidelines TEXT NOT NULL DEFAULT ''");
ensureColumn('campaigns', 'offer_strategy', "offer_strategy TEXT NOT NULL DEFAULT '{}'");
ensureColumn('campaigns', 'campaign_mode', "campaign_mode TEXT NOT NULL DEFAULT 'standard'");
ensureColumn('campaigns', 'archived_at', 'archived_at TEXT');
ensureColumn('campaigns', 'archived_by', 'archived_by TEXT');
ensureColumn('campaigns', 'status_before_archive', 'status_before_archive TEXT');
ensureColumn('campaign_leads', 'attention_reason', "attention_reason TEXT NOT NULL DEFAULT ''");
ensureColumn('campaign_leads', 'regeneration_count', 'regeneration_count INTEGER NOT NULL DEFAULT 0');
ensureColumn('email_variations', 'evaluation_breakdown', 'evaluation_breakdown TEXT');
ensureColumn('email_variations', 'selection_reason', "selection_reason TEXT NOT NULL DEFAULT ''");
ensureColumn('scheduled_emails', 'approval_status', "approval_status TEXT NOT NULL DEFAULT 'approved'");
ensureColumn('scheduled_emails', 'approved_by', "approved_by TEXT DEFAULT 'ai_autonomous'");
ensureColumn('scheduled_emails', 'approved_at', 'approved_at TEXT');
ensureColumn('scheduled_emails', 'quality_score', 'quality_score INTEGER NOT NULL DEFAULT 0');
ensureColumn('scheduled_emails', 'selection_reason', "selection_reason TEXT NOT NULL DEFAULT ''");
ensureColumn('scheduled_emails', 'sent_snapshot', 'sent_snapshot TEXT');
ensureColumn('leads', 'tags', "tags TEXT NOT NULL DEFAULT '[]'");
ensureColumn('leads', 'job_title', "job_title TEXT NOT NULL DEFAULT ''");
ensureColumn('leads', 'research_version', 'research_version INTEGER NOT NULL DEFAULT 1');
ensureColumn('leads', 'research_error', "research_error TEXT NOT NULL DEFAULT ''");
ensureColumn('leads', 'last_researched_at', 'last_researched_at TEXT');
ensureColumn('application_settings', 'research_worker_paused', 'research_worker_paused INTEGER NOT NULL DEFAULT 0');
ensureColumn('application_settings', 'research_auto_backfill', 'research_auto_backfill INTEGER NOT NULL DEFAULT 1');
ensureColumn('application_settings', 'research_concurrency', 'research_concurrency INTEGER NOT NULL DEFAULT 1');
ensureColumn('application_settings', 'research_max_completion_tokens', 'research_max_completion_tokens INTEGER NOT NULL DEFAULT 800');
ensureColumn('application_settings', 'research_input_token_budget', 'research_input_token_budget INTEGER NOT NULL DEFAULT 2800');
ensureColumn('application_settings', 'research_request_delay_ms', 'research_request_delay_ms INTEGER NOT NULL DEFAULT 4000');
ensureColumn('application_settings', 'research_tpm_limit', 'research_tpm_limit INTEGER NOT NULL DEFAULT 8000');
ensureColumn('application_settings', 'research_otpm_limit', 'research_otpm_limit INTEGER NOT NULL DEFAULT 2000');
ensureColumn('application_settings', 'research_depth', "research_depth TEXT NOT NULL DEFAULT 'standard'");
ensureColumn('lead_research', 'is_partial', 'is_partial INTEGER NOT NULL DEFAULT 0');
ensureColumn('lead_research', 'research_depth', "research_depth TEXT NOT NULL DEFAULT 'standard'");
ensureColumn('lead_research', 'business_profile', 'business_profile TEXT');
ensureColumn('lead_research', 'supporting_evidence', "supporting_evidence TEXT NOT NULL DEFAULT '[]'");
ensureColumn('lead_research', 'contradictions', "contradictions TEXT NOT NULL DEFAULT '[]'");
ensureColumn('lead_research', 'confidence_breakdown', 'confidence_breakdown TEXT');
ensureColumn('research_jobs', 'stage', "stage TEXT NOT NULL DEFAULT 'queued'");
ensureColumn('research_jobs', 'progress_pct', 'progress_pct INTEGER NOT NULL DEFAULT 0');
ensureColumn('research_jobs', 'last_attempt_at', 'last_attempt_at TEXT');
ensureColumn('research_jobs', 'provider_attempted', "provider_attempted TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'model_attempted', "model_attempted TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'key_id_used', "key_id_used TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'key_name_used', "key_name_used TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'crawl_endpoint_used', "crawl_endpoint_used TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'crawl_status', "crawl_status TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'crawl_error', "crawl_error TEXT NOT NULL DEFAULT ''");
ensureColumn('research_jobs', 'context_budget_override', 'context_budget_override INTEGER');
ensureColumn('research_jobs', 'cached_crawl_json', "cached_crawl_json TEXT NOT NULL DEFAULT ''");
ensureColumn('lead_research', 'business_intelligence', 'business_intelligence TEXT');
ensureColumn('lead_research', 'opportunity_discovery', 'opportunity_discovery TEXT');
ensureColumn('lead_research', 'service_matches', "service_matches TEXT NOT NULL DEFAULT '[]'");
ensureColumn('lead_research', 'service_fit_summary', 'service_fit_summary TEXT');
ensureColumn('lead_research', 'outreach_strategy', 'outreach_strategy TEXT');
ensureColumn('lead_research', 'research_sufficiency', 'research_sufficiency TEXT');
ensureColumn('email_variations', 'chosen_strategy', "chosen_strategy TEXT NOT NULL DEFAULT ''");
ensureColumn('email_events', 'email_step', 'email_step INTEGER');
ensureColumn('email_events', 'is_unique', 'is_unique INTEGER NOT NULL DEFAULT 0');
ensureColumn('email_events', 'is_automated', 'is_automated INTEGER NOT NULL DEFAULT 0');
ensureColumn('email_events', 'idempotency_key', 'idempotency_key TEXT');
ensureColumn('email_events', 'occurred_at', 'occurred_at TEXT');
ensureColumn('conversations', 'scheduled_email_id', 'scheduled_email_id TEXT');
ensureColumn('conversations', 'meeting_booked', 'meeting_booked INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'meeting_booked_at', 'meeting_booked_at TEXT');
ensureColumn('conversations', 'meeting_notes', "meeting_notes TEXT NOT NULL DEFAULT ''");

sqlite.exec(`
CREATE INDEX IF NOT EXISTS idx_leads_org_created ON leads (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_org_status ON leads (organization_id, research_status, outreach_status);
CREATE INDEX IF NOT EXISTS idx_leads_org_research_created ON leads (organization_id, research_status, created_at DESC, id ASC);
CREATE INDEX IF NOT EXISTS idx_research_jobs_claim ON research_jobs (organization_id, status, priority DESC, next_retry_at, created_at);
CREATE INDEX IF NOT EXISTS idx_research_jobs_org_lead_status ON research_jobs (organization_id, lead_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_jobs_org_lead_created ON research_jobs (organization_id, lead_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_jobs_active_dedupe ON research_jobs (organization_id, lead_id, research_version) WHERE status IN ('waiting', 'processing', 'retrying', 'paused');
CREATE INDEX IF NOT EXISTS idx_campaigns_org_created ON campaigns (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_org_status ON campaigns (organization_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_sequences_org_camp ON email_sequences (organization_id, campaign_id, step_number);
CREATE INDEX IF NOT EXISTS idx_campaign_leads_org_camp_status ON campaign_leads (organization_id, campaign_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaign_leads_org_lead ON campaign_leads (organization_id, lead_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_org_camp_status ON scheduled_emails (organization_id, campaign_id, status, scheduled_for_utc);
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_org_camp_step ON scheduled_emails (organization_id, campaign_id, campaign_lead_id, step_number, status);
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_org_camplead ON scheduled_emails (organization_id, campaign_lead_id, step_number, status);
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_org_lead_approval ON scheduled_emails (organization_id, lead_id, status, approval_status);
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_msgid ON scheduled_emails (organization_id, message_id);
CREATE INDEX IF NOT EXISTS idx_email_variations_org_camplead ON email_variations (organization_id, campaign_lead_id);
CREATE INDEX IF NOT EXISTS idx_email_variations_org_camplead_step ON email_variations (organization_id, campaign_lead_id, step_number);
CREATE INDEX IF NOT EXISTS idx_email_events_org_type ON email_events (organization_id, event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_events_org_sched ON email_events (organization_id, scheduled_email_id, event_type);
CREATE INDEX IF NOT EXISTS idx_email_events_org_lead ON email_events (organization_id, lead_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_events_idempotency ON email_events (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
CREATE INDEX IF NOT EXISTS idx_tracked_links_org_sched ON tracked_links (organization_id, scheduled_email_id);
CREATE INDEX IF NOT EXISTS idx_conversations_org_camp ON conversations (organization_id, campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_org_conv ON messages (organization_id, conversation_id, received_at ASC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_org_entity ON activity_logs (organization_id, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_lists_org ON lead_lists (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_list_members_org_list ON lead_list_members (organization_id, list_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_list_members_org_lead ON lead_list_members (organization_id, lead_id);
CREATE INDEX IF NOT EXISTS idx_shadow_lead_lists_org ON shadow_lead_lists (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shadow_lead_list_members_org_list ON shadow_lead_list_members (organization_id, list_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shadow_lead_list_members_org_lead ON shadow_lead_list_members (organization_id, lead_id);
`);

// Non-destructive startup backfill: ONLY inserts missing rows for brand-new/incomplete workspaces;
// NEVER overwrites user-customized agents, prompts, knowledge base entries, or application settings.
function ensureMissingOrganizationDefaultsForSqlite(): void {
  const orgs = sqlite.prepare('SELECT id FROM organizations').all() as Array<{ id: string }>;
  const now = new Date().toISOString();
  for (const org of orgs) {
    for (const tmpl of DEFAULT_AGENTS) {
      const existingAgent = sqlite
        .prepare('SELECT id FROM ai_agents WHERE organization_id = ? AND slug = ?')
        .get(org.id, tmpl.slug) as { id: string } | undefined;
      if (!existingAgent) {
        const agentId = newId();
        const configId = newId();
        const versionId = newId();
        sqlite
          .prepare('INSERT OR IGNORE INTO ai_agents (id, organization_id, slug, name, description, is_enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
          .run(agentId, org.id, tmpl.slug, tmpl.name, tmpl.description, now);
        sqlite
          .prepare(
            `INSERT OR IGNORE INTO agent_configurations
             (id, organization_id, agent_id, model, fallback_model, key_pool_mode, assigned_key_ids, max_retries, retry_backoff_ms, last_model_check_status, last_model_checked_at, system_instructions, temperature, thinking_level, active_version, updated_at)
             VALUES (?, ?, ?, ?, 'gemini-3.1-flash-lite', 'all_eligible', '[]', 2, 1200, 'unverified', NULL, ?, ?, ?, 1, ?)`
          )
          .run(configId, org.id, agentId, tmpl.model, tmpl.system_instructions, tmpl.temperature, tmpl.thinking_level, now);
        sqlite
          .prepare(
            'INSERT OR IGNORE INTO prompt_versions (id, organization_id, agent_id, version_number, model, system_instructions, temperature, change_note, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)'
          )
          .run(versionId, org.id, agentId, tmpl.model, tmpl.system_instructions, tmpl.temperature, 'Initial GLIDE AI production prompt', 'system', now);
      }
    }

    const kbCountRow = sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM knowledge_base WHERE organization_id = ?')
      .get(org.id) as { cnt: number } | undefined;
    if (Number(kbCountRow?.cnt || 0) === 0) {
      for (const kb of DEFAULT_KNOWLEDGE_ENTRIES) {
        sqlite
          .prepare(
            'INSERT INTO knowledge_base (id, organization_id, title, category, content, status, chunk_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
          )
          .run(newId(), org.id, kb.title, kb.category, kb.content, 'pending', now, now);
      }
    }
  }
}

ensureMissingOrganizationDefaultsForSqlite();

function isLegacyUneditedV1Prompt(slug: AgentSlug, instructions: string): boolean {
  const s = instructions || '';
  switch (slug) {
    case 'research':
      return (
        s.includes('GLIDE AI Prospect Research & Bottleneck Analyst') ||
        s.includes('Autonomous B2B Business Intelligence Analyst for GLIDE Media')
      );
    case 'copywriter':
      return (
        s.includes('serving US & UK local home-service businesses: HVAC, plumbing, roofing, electrical') ||
        s.includes('driven by autonomous business intelligence') ||
        s.includes('1. Personal Opening: Always open with a personalized greeting') ||
        s.includes('CONTRACTOR LANGUAGE RULE (when targeting traditional local trades') ||
        s.includes("combine GLIDE's expanded offer naturally:") ||
        s.includes('HYPER-PERSONALIZED 7-STEP FLOW & 5-PART GLIDE EMAIL STRUCTURE')
      );
    case 'quality_control':
      return (
        s.includes('1. Problem-first, owner-to-owner tone & zero fabrication') ||
        s.includes('1. Business-specific intelligence & zero fabrication') ||
        s.includes('1. Business-specific intelligence & zero template swaps:') ||
        s.includes("2. Honest offer framing & zero guarantees: When pitching GLIDE's 3-5 additional estimate appointments")
      );
    case 'reply_classifier':
      return s.includes('Classify the incoming email reply into EXACTLY ONE of these categories') ||
        s.includes('Classify the incoming email message into EXACTLY ONE of these categories');
    case 'optimizer':
      return (
        s.includes('Analyze real database analytics (A/B variant performance') ||
        s.includes('ANALYTICS INTEGRITY RULES:') ||
        s.includes('HVAC offer hooks, online-presence/after-hours positioning')
      );
    default:
      return false;
  }
}

function upgradeLegacyDefaultAgentPromptsForSqlite(): void {
  const now = new Date().toISOString();
  const rows = sqlite
    .prepare(
      `SELECT a.id AS agent_id, a.organization_id, a.slug, a.description, c.active_version, c.system_instructions, c.model, c.temperature
       FROM ai_agents a
       JOIN agent_configurations c ON c.agent_id = a.id
       WHERE c.active_version IN (1, 2, 3)`
    )
    .all() as Array<{
    agent_id: string;
    organization_id: string;
    slug: AgentSlug;
    description: string;
    active_version: number;
    system_instructions: string;
    model: string;
    temperature: number;
  }>;

  for (const row of rows) {
    const tmpl = DEFAULT_AGENTS.find((t) => t.slug === row.slug);
    if (!tmpl) continue;
    if (row.system_instructions === tmpl.system_instructions) continue;
    if (!isLegacyUneditedV1Prompt(row.slug, row.system_instructions)) continue;

    // Preserve any prompt where the user manually saved a custom edit in AI Agent Studio
    const latestVer = sqlite
      .prepare('SELECT created_by FROM prompt_versions WHERE agent_id = ? AND version_number = ? LIMIT 1')
      .get(row.agent_id, row.active_version) as { created_by?: string } | undefined;
    if (latestVer?.created_by && latestVer.created_by !== 'system') continue;

    const nextVersion = row.active_version + 1;
    sqlite
      .prepare('UPDATE ai_agents SET description = ? WHERE id = ?')
      .run(tmpl.description, row.agent_id);
    sqlite
      .prepare('UPDATE agent_configurations SET system_instructions = ?, active_version = ?, updated_at = ? WHERE agent_id = ?')
      .run(tmpl.system_instructions, nextVersion, now, row.agent_id);
    sqlite
      .prepare(
        'INSERT INTO prompt_versions (id, organization_id, agent_id, version_number, model, system_instructions, temperature, change_note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        newId(),
        row.organization_id,
        row.agent_id,
        nextVersion,
        row.model,
        tmpl.system_instructions,
        row.temperature,
        'Upgraded system prompt for GLIDE Multi-Service HVAC Growth & Configurable Offer Angles',
        'system',
        now
      );
  }
}

const LEGACY_DEFAULT_KNOWLEDGE_SNIPPETS = [
  'GLIDE Media builds practical after-hours call answering',
  '1. 24/7 Call Coverage & After-Hours Receptionist:',
  'Merged Hyper-Personalized Cold Email Playbook',
  'Subject Line Training (Synthesized from 10M+ Cold Email Data',
  'Speak directly to operational realities of local trade owners',
  'Objection: "We already have an office receptionist',
  'GLIDE Media combines four practical growth pillars',
  '1. Estimate Appointment Growth (3-5 Estimates Offer, $0 Upfront):',
  'GLIDE Expanded Cold Email Structure (5 Core Parts',
  'Speak directly to the growth and operational realities of HVAC',
];

function upgradeLegacyDefaultKnowledgeForSqlite(): void {
  const now = new Date().toISOString();
  const rows = sqlite
    .prepare('SELECT id, organization_id, title, category, content FROM knowledge_base')
    .all() as Array<{ id: string; organization_id: string; title: string; category: string; content: string }>;

  for (const row of rows) {
    const tmpl = DEFAULT_KNOWLEDGE_ENTRIES.find(
      (t) => t.title.trim().toLowerCase() === row.title.trim().toLowerCase()
    );
    if (!tmpl) continue;
    if (row.content.trim() === tmpl.content.trim()) continue;
    if (!LEGACY_DEFAULT_KNOWLEDGE_SNIPPETS.some((snip) => row.content.includes(snip))) continue;

    sqlite
      .prepare('UPDATE knowledge_base SET category = ?, content = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(tmpl.category, tmpl.content, 'pending', now, row.id);
  }
}

upgradeLegacyDefaultAgentPromptsForSqlite();
upgradeLegacyDefaultKnowledgeForSqlite();

function nowIso(): string {
  return new Date().toISOString();
}

function parseJson<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val !== 'string') return val as T;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

function escapePostgrestLikeValue(val: string): string {
  return val.replace(/[,()*'"]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function fetchAllSupabaseRows<T = Record<string, unknown>>(
  buildPage: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  pageSize = 1000
): Promise<T[]> {
  const all: T[] = [];
  let from = 0;
  const maxPages = 500;
  for (let p = 0; p < maxPages; p++) {
    const to = from + pageSize - 1;
    const { data, error } = await buildPage(from, to);
    if (error) {
      throw new Error(error.message);
    }
    const batch = (data || []) as T[];
    all.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    from += pageSize;
  }
  return all;
}

async function runInBatches<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await fn(items[idx], idx);
      }
    })
  );
  return results;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

interface LeadFilterSets {
  queuedIds: Set<string>;
  processingIds: Set<string>;
  draftIds: Set<string>;
  approvedIds: Set<string>;
  sentIds: Set<string>;
}

const DIRECT_SUPABASE_STATUS_FILTERS = new Set(['all', 'researched', 'pending_research', 'failed', 'interested']);

function matchesLeadStatusFilter(
  row: { id: string; research_status?: unknown; outreach_status?: unknown },
  statusFilter: string,
  sets: LeadFilterSets
): boolean {
  const id = String(row.id);
  const rs = String(row.research_status || 'pending');
  const os = String(row.outreach_status || 'new');

  if (statusFilter === 'all' || !statusFilter) return true;
  if (statusFilter === 'queued') {
    return rs === 'pending' && (sets.queuedIds.has(id) || os === 'queued');
  }
  if (statusFilter === 'new') {
    return (
      (rs === 'pending' && !sets.queuedIds.has(id) && !sets.processingIds.has(id) && os !== 'queued') ||
      (rs === 'skipped' && os === 'new')
    );
  }
  if (statusFilter === 'researching' || statusFilter === 'processing') {
    return rs === 'researching' || sets.processingIds.has(id);
  }
  if (statusFilter === 'researched') return rs === 'completed';
  if (statusFilter === 'pending_research') return rs === 'pending';
  if (statusFilter === 'failed') return rs === 'failed';
  if (statusFilter === 'draft_generated') return sets.draftIds.has(id);
  if (statusFilter === 'approved') return sets.approvedIds.has(id);
  if (statusFilter === 'sent') {
    return sets.sentIds.has(id) || os === 'in_sequence' || os === 'replied' || os === 'interested' || os === 'completed';
  }
  if (statusFilter === 'interested') return os === 'interested' || os === 'replied';
  return true;
}

function buildSqliteLeadStatusClause(statusFilter: string, alias = ''): string | null {
  const a = alias ? `${alias}.` : '';
  if (statusFilter === 'researched') return `${a}research_status = 'completed'`;
  if (statusFilter === 'pending_research') return `${a}research_status = 'pending'`;
  if (statusFilter === 'failed') return `${a}research_status = 'failed'`;
  if (statusFilter === 'interested') return `${a}outreach_status IN ('interested', 'replied')`;
  if (statusFilter === 'queued') {
    return `(${a}research_status = 'pending' AND (${a}outreach_status = 'queued' OR EXISTS (SELECT 1 FROM research_jobs rjf WHERE rjf.organization_id = ${a}organization_id AND rjf.lead_id = ${a}id AND rjf.status IN ('waiting', 'retrying', 'paused'))))`;
  }
  if (statusFilter === 'new') {
    return `((${a}research_status = 'pending' AND ${a}outreach_status <> 'queued' AND NOT EXISTS (SELECT 1 FROM research_jobs rjf WHERE rjf.organization_id = ${a}organization_id AND rjf.lead_id = ${a}id AND rjf.status IN ('waiting', 'processing', 'retrying', 'paused'))) OR (${a}research_status = 'skipped' AND ${a}outreach_status = 'new'))`;
  }
  if (statusFilter === 'researching' || statusFilter === 'processing') {
    return `(${a}research_status = 'researching' OR EXISTS (SELECT 1 FROM research_jobs rjf WHERE rjf.organization_id = ${a}organization_id AND rjf.lead_id = ${a}id AND rjf.status = 'processing'))`;
  }
  if (statusFilter === 'draft_generated') {
    return `(EXISTS (SELECT 1 FROM email_variations evf JOIN campaign_leads clf ON clf.id = evf.campaign_lead_id WHERE clf.organization_id = ${a}organization_id AND clf.lead_id = ${a}id) OR EXISTS (SELECT 1 FROM scheduled_emails sef WHERE sef.organization_id = ${a}organization_id AND sef.lead_id = ${a}id AND sef.status <> 'cancelled'))`;
  }
  if (statusFilter === 'approved') {
    return `EXISTS (SELECT 1 FROM scheduled_emails sef WHERE sef.organization_id = ${a}organization_id AND sef.lead_id = ${a}id AND sef.approval_status = 'approved' AND sef.status IN ('pending', 'processing'))`;
  }
  if (statusFilter === 'sent') {
    return `(${a}outreach_status IN ('in_sequence', 'replied', 'interested', 'completed') OR EXISTS (SELECT 1 FROM scheduled_emails sef WHERE sef.organization_id = ${a}organization_id AND sef.lead_id = ${a}id AND sef.status = 'sent'))`;
  }
  return null;
}

async function getSupabaseLeadFilterSets(client: SupabaseClient, organizationId: string): Promise<LeadFilterSets> {
  const [activeJobs, campLeads, emailVars, schedEmails] = await Promise.all([
    fetchAllSupabaseRows<{ lead_id?: string; status?: string }>((from, to) =>
      client
        .from('research_jobs')
        .select('lead_id, status')
        .eq('organization_id', organizationId)
        .in('status', ['waiting', 'processing', 'retrying', 'paused'])
        .order('id', { ascending: true })
        .range(from, to)
    ),
    fetchAllSupabaseRows<{ id?: string; lead_id?: string }>((from, to) =>
      client
        .from('campaign_leads')
        .select('id, lead_id')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .range(from, to)
    ),
    fetchAllSupabaseRows<{ campaign_lead_id?: string }>((from, to) =>
      client
        .from('email_variations')
        .select('campaign_lead_id')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .range(from, to)
    ),
    fetchAllSupabaseRows<{ lead_id?: string; status?: string; approval_status?: string }>((from, to) =>
      client
        .from('scheduled_emails')
        .select('lead_id, status, approval_status')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true })
        .range(from, to)
    ),
  ]);

  const queuedIds = new Set<string>();
  const processingIds = new Set<string>();
  for (const r of activeJobs) {
    const lid = r.lead_id ? String(r.lead_id) : '';
    if (!lid) continue;
    if (r.status === 'processing') processingIds.add(lid);
    else queuedIds.add(lid);
  }

  const campLeadToLead = new Map<string, string>();
  for (const cl of campLeads) {
    if (cl.id && cl.lead_id) campLeadToLead.set(String(cl.id), String(cl.lead_id));
  }
  const draftIds = new Set<string>();
  for (const ev of emailVars) {
    const lid = ev.campaign_lead_id ? campLeadToLead.get(String(ev.campaign_lead_id)) : undefined;
    if (lid) draftIds.add(lid);
  }

  const approvedIds = new Set<string>();
  const sentIds = new Set<string>();
  for (const se of schedEmails) {
    const lid = se.lead_id ? String(se.lead_id) : '';
    if (!lid) continue;
    const st = String(se.status || '');
    const appSt = String(se.approval_status || '');
    if (st !== 'cancelled') draftIds.add(lid);
    if (appSt === 'approved' && (st === 'pending' || st === 'processing')) approvedIds.add(lid);
    if (st === 'sent') sentIds.add(lid);
  }

  return { queuedIds, processingIds, draftIds, approvedIds, sentIds };
}

function applySupabaseLeadFilters<Q>(
  q: Q,
  filters: { search?: string; statusFilter?: string; tag?: string }
): Q {
  let next = q as unknown as {
    eq: (col: string, val: string) => typeof next;
    in: (col: string, vals: string[]) => typeof next;
    contains: (col: string, val: string[]) => typeof next;
    or: (filters: string) => typeof next;
  };
  const statusFilter = (filters.statusFilter || 'all').trim();
  const tag = (filters.tag || '').trim();
  const search = (filters.search || '').trim().toLowerCase();

  if (statusFilter === 'researched') next = next.eq('research_status', 'completed');
  else if (statusFilter === 'pending_research') next = next.eq('research_status', 'pending');
  else if (statusFilter === 'failed') next = next.eq('research_status', 'failed');
  else if (statusFilter === 'interested') next = next.in('outreach_status', ['interested', 'replied']);

  if (tag) {
    next = next.contains('tags', [tag]);
  }

  if (search) {
    const safeSearch = escapePostgrestLikeValue(search);
    if (safeSearch) {
      const s = `%${safeSearch}%`;
      next = next.or(
        `first_name.ilike.${s},last_name.ilike.${s},email.ilike.${s},company_name.ilike.${s},industry.ilike.${s},location.ilike.${s},website.ilike.${s}`
      );
    }
  }

  return next as unknown as Q;
}

let supabaseClient: SupabaseClient | null = null;
let activeDriver: 'sqlite' | 'supabase' = 'sqlite';
let supabaseStatusMessage = 'Using local SQLite storage. Configure SUPABASE_URL and SUPABASE_SECRET_KEY in environment secrets and apply supabase/schema.sql to switch to cloud PostgreSQL.';

// Tracks columns absent in remote PostgREST schema cache so upgrades never break writes on older Supabase deployments.
const supabaseUnsupportedColumns = new Map<string, Set<string>>();

// Bounded in-memory diagnostic enrichment for active/recent research jobs (supplements DB columns when PostgREST omits new columns)
interface LiveJobDiag {
  stage?: string;
  progress_pct?: number;
  last_attempt_at?: string | null;
  provider_attempted?: string;
  model_attempted?: string;
  key_id_used?: string;
  key_name_used?: string;
  crawl_endpoint_used?: string;
  crawl_status?: string;
  crawl_error?: string;
  context_budget_override?: number | null;
  cached_crawl_json?: string;
}
const liveJobDiagnostics = new Map<string, LiveJobDiag>();
const liveLeadDiagnostics = new Map<string, LiveJobDiag>();
const inMemoryCrawlCache = new Map<string, CrawlCacheEntry>();
let supabaseCrawlCacheAvailable: boolean | null = null;
let supabaseLeadListsAvailable: boolean | null = null;

async function canUseSupabaseLeadLists(client: SupabaseClient): Promise<boolean> {
  if (supabaseLeadListsAvailable !== null) return supabaseLeadListsAvailable;
  try {
    const [r1, r2] = await Promise.all([
      client.from('lead_lists').select('id').limit(1),
      client.from('lead_list_members').select('id').limit(1),
    ]);
    const isMissingTable = (err: { message?: string; code?: string } | null) =>
      Boolean(
        err &&
          (err.code === 'PGRST205' ||
            err.code === '42P01' ||
            /schema cache|does not exist/i.test(err.message || ''))
      );
    if (isMissingTable(r1.error) || isMissingTable(r2.error)) {
      supabaseLeadListsAvailable = false;
      return false;
    }
    if (!r1.error && !r2.error) {
      supabaseLeadListsAvailable = true;
      return true;
    }
    supabaseLeadListsAvailable = false;
    return false;
  } catch {
    supabaseLeadListsAvailable = false;
    return false;
  }
}

async function fetchLeadListMemberIdSet(organizationId: string, listId: string): Promise<Set<string>> {
  if (supabaseClient && activeDriver === 'supabase') {
    const client = supabaseClient;
    if (await canUseSupabaseLeadLists(client)) {
      const rows = await fetchAllSupabaseRows<{ lead_id: string }>((from, to) =>
        client
          .from('lead_list_members')
          .select('lead_id')
          .eq('organization_id', organizationId)
          .eq('list_id', listId)
          .order('id', { ascending: true })
          .range(from, to)
      );
      return new Set(rows.map((r) => String(r.lead_id)));
    }
    const shadowRows = sqlite
      .prepare('SELECT lead_id FROM shadow_lead_list_members WHERE organization_id = ? AND list_id = ?')
      .all(organizationId, listId) as Array<{ lead_id: string }>;
    return new Set(shadowRows.map((r) => String(r.lead_id)));
  }
  const rows = sqlite
    .prepare('SELECT lead_id FROM lead_list_members WHERE organization_id = ? AND list_id = ?')
    .all(organizationId, listId) as Array<{ lead_id: string }>;
  return new Set(rows.map((r) => String(r.lead_id)));
}

function setLiveJobDiag(jobId: string, leadId: string | undefined, patch: Partial<LiveJobDiag>): void {
  const prev = liveJobDiagnostics.get(jobId) || {};
  const merged = { ...prev, ...patch };
  liveJobDiagnostics.set(jobId, merged);
  if (leadId) {
    liveLeadDiagnostics.set(leadId, merged);
  }
  if (liveJobDiagnostics.size > 2500) {
    const firstKey = liveJobDiagnostics.keys().next().value;
    if (firstKey) liveJobDiagnostics.delete(firstKey);
  }
  if (liveLeadDiagnostics.size > 2500) {
    const firstLead = liveLeadDiagnostics.keys().next().value;
    if (firstLead) liveLeadDiagnostics.delete(firstLead);
  }
}

function extractMissingPostgrestColumn(errMsg: string): string | null {
  const m1 = /Could not find the '([a-zA-Z0-9_]+)' column of '[^']+'/i.exec(errMsg);
  if (m1) return m1[1];
  const m2 = /column ["']?([a-zA-Z0-9_]+)["']? of relation/i.exec(errMsg);
  if (m2) return m2[1];
  return null;
}

function pruneUnsupportedCols(table: string, payload: Record<string, unknown>): Record<string, unknown> {
  const blocked = supabaseUnsupportedColumns.get(table);
  if (!blocked || blocked.size === 0) return { ...payload };
  const next: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!blocked.has(k)) next[k] = v;
  }
  return next;
}

async function runSupabaseMutationWithColFallback<T>(
  table: string,
  payload: Record<string, unknown>,
  exec: (sanitized: Record<string, unknown>) => PromiseLike<{ data: T | null; error: { message: string } | null }>
): Promise<{ data: T | null; error: { message: string } | null; usedPayload: Record<string, unknown> }> {
  let working = pruneUnsupportedCols(table, payload);
  for (let attempt = 0; attempt < 15; attempt++) {
    if (Object.keys(working).length === 0) {
      return { data: null, error: null, usedPayload: working };
    }
    const res = await exec(working);
    if (!res.error) {
      return { data: res.data, error: null, usedPayload: working };
    }
    const missingCol = extractMissingPostgrestColumn(res.error.message || '');
    if (missingCol && Object.prototype.hasOwnProperty.call(working, missingCol)) {
      let set = supabaseUnsupportedColumns.get(table);
      if (!set) {
        set = new Set<string>();
        supabaseUnsupportedColumns.set(table, set);
      }
      set.add(missingCol);
      delete working[missingCol];
      continue;
    }
    return { data: res.data, error: res.error, usedPayload: working };
  }
  return { data: null, error: { message: `Exhausted column fallback retries on ${table}` }, usedPayload: working };
}

export function getDatabaseStatus(): {
  driver: 'sqlite' | 'supabase';
  supabaseConfigured: boolean;
  supabaseUrl: string;
  message: string;
} {
  const url = process.env.SUPABASE_URL?.trim() || getRuntimeSupabaseConfig().supabaseUrl;
  const hasSecret = Boolean(process.env.SUPABASE_SECRET_KEY?.trim() || getRuntimeSupabaseConfig().supabaseSecretEnc);
  return {
    driver: activeDriver,
    supabaseConfigured: Boolean(url && hasSecret),
    supabaseUrl: url ? url.replace(/\/+$/, '') : '',
    message: supabaseStatusMessage,
  };
}

export function checkpointSqlite(): void {
  if (activeDriver === 'sqlite') {
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
  }
}

function getRuntimeSupabaseConfig(): { supabaseUrl: string; supabaseSecretEnc: string } {
  const row = sqlite
    .prepare('SELECT supabase_url, supabase_secret_enc FROM runtime_integration_config WHERE id = ?')
    .get('default') as { supabase_url: string; supabase_secret_enc: string } | undefined;
  return {
    supabaseUrl: row?.supabase_url || '',
    supabaseSecretEnc: row?.supabase_secret_enc || '',
  };
}

export function saveRuntimeSupabaseConfig(supabaseUrl: string, supabaseSecretEnc: string): void {
  sqlite
    .prepare(
      `INSERT INTO runtime_integration_config (id, supabase_url, supabase_secret_enc, updated_at)
       VALUES ('default', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         supabase_url = excluded.supabase_url,
         supabase_secret_enc = CASE WHEN excluded.supabase_secret_enc <> '' THEN excluded.supabase_secret_enc ELSE runtime_integration_config.supabase_secret_enc END,
         updated_at = excluded.updated_at`
    )
    .run(supabaseUrl.trim(), supabaseSecretEnc, nowIso());
}

export async function initSupabaseIfAvailable(decryptFn: (enc: string) => string): Promise<{
  connected: boolean;
  driver: 'sqlite' | 'supabase';
  message: string;
}> {
  const runtimeCfg = getRuntimeSupabaseConfig();
  const url = process.env.SUPABASE_URL?.trim() || runtimeCfg.supabaseUrl;
  const secret = process.env.SUPABASE_SECRET_KEY?.trim() || decryptFn(runtimeCfg.supabaseSecretEnc);

  if (!url || !secret) {
    supabaseClient = null;
    activeDriver = 'sqlite';
    supabaseStatusMessage =
      'Supabase environment variables (SUPABASE_URL, SUPABASE_SECRET_KEY) not detected. Using local persistent SQLite database.';
    return { connected: false, driver: activeDriver, message: supabaseStatusMessage };
  }

  try {
    const client = createClient(url, secret, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await client.from('organizations').select('id').limit(1);
    if (error) {
      supabaseClient = null;
      activeDriver = 'sqlite';
      supabaseStatusMessage = `Supabase reachable but schema check returned: ${error.message}. Run supabase/schema.sql in Supabase SQL Editor. Currently running on local SQLite.`;
      return { connected: false, driver: activeDriver, message: supabaseStatusMessage };
    }
    supabaseUnsupportedColumns.clear();
    supabaseLeadListsAvailable = null;
    supabaseClient = client;
    activeDriver = 'supabase';
    supabaseStatusMessage = 'Connected to Supabase PostgreSQL + pgvector.';
    return { connected: true, driver: activeDriver, message: supabaseStatusMessage };
  } catch (err) {
    supabaseClient = null;
    activeDriver = 'sqlite';
    supabaseStatusMessage = `Supabase connection error: ${err instanceof Error ? err.message : String(err)}. Running on local SQLite.`;
    return { connected: false, driver: activeDriver, message: supabaseStatusMessage };
  }
}

export function getSupabaseClient(): SupabaseClient | null {
  return activeDriver === 'supabase' ? supabaseClient : null;
}

function mapLeadRow(r: Record<string, unknown>): Lead {
  const tagsRaw = parseJson<string[]>(r.tags, []);
  const leadId = String(r.id);
  const liveDiag = liveLeadDiagnostics.get(leadId);
  return {
    id: leadId,
    organization_id: String(r.organization_id),
    first_name: String(r.first_name || ''),
    last_name: String(r.last_name || ''),
    email: String(r.email),
    company_name: String(r.company_name || ''),
    job_title: String(r.job_title || ''),
    website: String(r.website || ''),
    industry: String(r.industry || ''),
    location: String(r.location || ''),
    country: String(r.country || 'US'),
    timezone: String(r.timezone || 'America/New_York'),
    phone: String(r.phone || ''),
    custom_notes: String(r.custom_notes || ''),
    tags: Array.isArray(tagsRaw) ? tagsRaw.map((t) => String(t).trim()).filter(Boolean) : [],
    research_version: Number(r.research_version ?? 1),
    research_error: String(r.research_error || ''),
    last_researched_at: r.last_researched_at ? String(r.last_researched_at) : null,
    research_job_status: (r.research_job_status as ResearchJobStatus | null) ?? null,
    research_priority: r.research_priority !== undefined && r.research_priority !== null ? Number(r.research_priority) : null,
    research_stage: r.research_stage ? String(r.research_stage) : (liveDiag?.stage ?? null),
    research_progress_pct:
      r.research_progress_pct !== undefined && r.research_progress_pct !== null
        ? Number(r.research_progress_pct)
        : (liveDiag?.progress_pct ?? null),
    research_attempts: r.research_attempts !== undefined && r.research_attempts !== null ? Number(r.research_attempts) : null,
    research_max_attempts: r.research_max_attempts !== undefined && r.research_max_attempts !== null ? Number(r.research_max_attempts) : null,
    research_last_attempt_at: r.research_last_attempt_at
      ? String(r.research_last_attempt_at)
      : (liveDiag?.last_attempt_at ?? null),
    research_provider_attempted: r.research_provider_attempted
      ? String(r.research_provider_attempted)
      : (liveDiag?.provider_attempted ?? null),
    research_model_attempted: r.research_model_attempted
      ? String(r.research_model_attempted)
      : (liveDiag?.model_attempted ?? null),
    research_key_name: r.research_key_name ? String(r.research_key_name) : (liveDiag?.key_name_used ?? null),
    research_crawl_endpoint: r.research_crawl_endpoint
      ? String(r.research_crawl_endpoint)
      : (liveDiag?.crawl_endpoint_used ?? null),
    research_crawl_status: r.research_crawl_status
      ? String(r.research_crawl_status)
      : (liveDiag?.crawl_status ?? null),
    research_status: (r.research_status as Lead['research_status']) || 'pending',
    outreach_status: (r.outreach_status as Lead['outreach_status']) || 'new',
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapSettingsRow(row: Partial<ApplicationSettings> & Record<string, unknown>): ApplicationSettings {
  return {
    id: String(row.id || ''),
    organization_id: String(row.organization_id || ''),
    crawl4ai_base_url: String(row.crawl4ai_base_url ?? ''),
    crawl4ai_fallback_url: String(row.crawl4ai_fallback_url ?? ''),
    crawl4ai_token_enc: String(row.crawl4ai_token_enc ?? ''),
    discord_webhook_enc: String(row.discord_webhook_enc ?? ''),
    default_timezone: String(row.default_timezone || 'America/New_York'),
    default_daily_limit: Number(row.default_daily_limit ?? 40),
    sending_window_start: String(row.sending_window_start || '08:30'),
    sending_window_end: String(row.sending_window_end || '17:00'),
    research_worker_paused: Boolean(row.research_worker_paused),
    research_auto_backfill: row.research_auto_backfill === undefined ? true : Boolean(row.research_auto_backfill),
    research_concurrency: Math.max(1, Math.min(10, Number(row.research_concurrency ?? 1))),
    research_max_completion_tokens: Math.max(250, Math.min(4096, Number(row.research_max_completion_tokens ?? 800))),
    research_input_token_budget: Math.max(800, Math.min(12000, Number(row.research_input_token_budget ?? 2800))),
    research_request_delay_ms: Math.max(0, Math.min(30000, Number(row.research_request_delay_ms ?? 4000))),
    research_tpm_limit: Math.max(1000, Math.min(2000000, Number(row.research_tpm_limit ?? 8000))),
    research_otpm_limit: Math.max(500, Math.min(500000, Number(row.research_otpm_limit ?? 2000))),
    research_depth:
      row.research_depth === 'fast' || row.research_depth === 'deep' || row.research_depth === 'standard'
        ? row.research_depth
        : 'standard',
    updated_at: String(row.updated_at || nowIso()),
  };
}

function mapResearchJobRow(r: Record<string, unknown>): ResearchJob {
  const id = String(r.id);
  const live = liveJobDiagnostics.get(id);
  const status = (r.status as ResearchJobStatus) || 'waiting';
  const defaultStage =
    status === 'completed'
      ? 'completed'
      : status === 'failed'
      ? 'failed'
      : status === 'paused'
      ? 'paused'
      : status === 'retrying'
      ? 'retry_scheduled'
      : status === 'processing'
      ? 'processing'
      : 'queued';
  return {
    id,
    organization_id: String(r.organization_id),
    lead_id: String(r.lead_id),
    research_version: Number(r.research_version ?? 1),
    priority: Number(r.priority ?? 50),
    status,
    stage: String(r.stage || live?.stage || defaultStage),
    progress_pct: Number(
      r.progress_pct !== undefined && r.progress_pct !== null
        ? r.progress_pct
        : live?.progress_pct ?? (status === 'completed' ? 100 : 0)
    ),
    attempts: Number(r.attempts ?? 0),
    max_attempts: Number(r.max_attempts ?? 7),
    worker_id: r.worker_id ? String(r.worker_id) : null,
    lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
    created_at: String(r.created_at),
    started_at: r.started_at ? String(r.started_at) : null,
    completed_at: r.completed_at ? String(r.completed_at) : null,
    last_attempt_at: r.last_attempt_at ? String(r.last_attempt_at) : (live?.last_attempt_at ?? null),
    next_retry_at: r.next_retry_at ? String(r.next_retry_at) : null,
    last_error: String(r.last_error || ''),
    duration_ms: r.duration_ms !== undefined && r.duration_ms !== null ? Number(r.duration_ms) : null,
    provider_used: String(r.provider_used || ''),
    model_used: String(r.model_used || ''),
    provider_attempted: String(r.provider_attempted || live?.provider_attempted || r.provider_used || ''),
    model_attempted: String(r.model_attempted || live?.model_attempted || r.model_used || ''),
    key_id_used: String(r.key_id_used || live?.key_id_used || ''),
    key_name_used: String(r.key_name_used || live?.key_name_used || ''),
    crawl_endpoint_used: String(r.crawl_endpoint_used || live?.crawl_endpoint_used || ''),
    crawl_status: String(r.crawl_status || live?.crawl_status || ''),
    crawl_error: String(r.crawl_error || live?.crawl_error || ''),
    context_budget_override:
      r.context_budget_override !== undefined && r.context_budget_override !== null
        ? Number(r.context_budget_override)
        : (live?.context_budget_override ?? null),
    cached_crawl_json: String(r.cached_crawl_json || live?.cached_crawl_json || ''),
    updated_at: String(r.updated_at),
  };
}

function normalizeVariantCode(val: unknown, fallbackIndex = 1): VariantCode {
  if (val === 'A' || val === 'B' || val === 'C') return val;
  if (fallbackIndex === 2) return 'B';
  if (fallbackIndex === 3) return 'C';
  return 'A';
}

function mapResearchRow(r: Record<string, unknown>): LeadResearch {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    lead_id: String(r.lead_id),
    company_overview: String(r.company_overview || ''),
    main_services: parseJson<string[]>(r.main_services, []),
    target_audience: String(r.target_audience || ''),
    business_positioning: String(r.business_positioning || ''),
    website_observations: parseJson<string[]>(r.website_observations, []),
    operational_challenges: parseJson<string[]>(r.operational_challenges, []),
    bottleneck_hypotheses: parseJson<string[]>(r.bottleneck_hypotheses, []),
    opportunities: parseJson<string[]>(r.opportunities, []),
    personalization_angles: parseJson<string[]>(r.personalization_angles, []),
    recommended_framework: normalizeVariantCode(r.recommended_framework, 1),
    recommended_reason: String(r.recommended_reason || ''),
    verified_facts: parseJson<string[]>(r.verified_facts, []),
    unknown_fields: parseJson<string[]>(r.unknown_fields, []),
    confidence_score: Number(r.confidence_score || 0),
    source_urls: parseJson<string[]>(r.source_urls, []),
    raw_markdown: String(r.raw_markdown || ''),
    is_partial: Boolean(r.is_partial),
    research_depth:
      r.research_depth === 'fast' || r.research_depth === 'deep' || r.research_depth === 'standard'
        ? r.research_depth
        : 'standard',
    business_profile: parseJson<ResearchBusinessProfile | null>(r.business_profile, null),
    supporting_evidence: parseJson<string[]>(r.supporting_evidence, []),
    contradictions: parseJson<string[]>(r.contradictions, []),
    confidence_breakdown: parseJson<ConfidenceBreakdown | null>(r.confidence_breakdown, null),
    business_intelligence: parseJson<BusinessIntelligenceProfile | null>(r.business_intelligence, null),
    opportunity_discovery: parseJson<OpportunityDiscovery | null>(r.opportunity_discovery, null),
    service_matches: parseJson<ServiceMatchItem[]>(r.service_matches, []),
    service_fit_summary: parseJson<ServiceFitSummary | null>(r.service_fit_summary, null),
    outreach_strategy: parseJson<OutreachStrategyDecision | null>(r.outreach_strategy, null),
    research_sufficiency: parseJson<ResearchSufficiency | null>(r.research_sufficiency, null),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapMailboxRow(r: Record<string, unknown>): Mailbox {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    email: String(r.email),
    display_name: String(r.display_name || ''),
    smtp_host: String(r.smtp_host),
    smtp_port: Number(r.smtp_port),
    smtp_user: String(r.smtp_user),
    smtp_pass_enc: String(r.smtp_pass_enc),
    imap_host: String(r.imap_host),
    imap_port: Number(r.imap_port),
    imap_user: String(r.imap_user),
    imap_pass_enc: String(r.imap_pass_enc),
    daily_limit: Number(r.daily_limit),
    sent_today: Number(r.sent_today),
    total_sent: Number(r.total_sent),
    last_reset_date: String(r.last_reset_date),
    is_enabled: Boolean(r.is_enabled),
    health_status: (r.health_status as Mailbox['health_status']) || 'unverified',
    last_checked_at: r.last_checked_at ? String(r.last_checked_at) : null,
    last_error: String(r.last_error || ''),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

const VALID_OFFER_ANGLES: OfferAngleType[] = [
  'auto',
  'estimate_appointments',
  'online_presence',
  'missed_call_recovery',
  'website_improvement',
  'combined_growth',
];

function normalizeOfferStrategy(raw: unknown): CampaignOfferStrategy {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string') {
    obj = parseJson<Record<string, unknown>>(raw, {});
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  const rawAngle = typeof obj.offer_angle === 'string' ? obj.offer_angle.trim() : 'auto';
  const offer_angle: OfferAngleType = VALID_OFFER_ANGLES.includes(rawAngle as OfferAngleType)
    ? (rawAngle as OfferAngleType)
    : 'auto';
  const cleanStringArray = (val: unknown): string[] => {
    if (Array.isArray(val)) return Array.from(new Set(val.map((v) => String(v || '').trim()).filter(Boolean)));
    if (typeof val === 'string') {
      return Array.from(
        new Set(
          val
            .split(/[,;\n]+/)
            .map((v) => v.trim())
            .filter(Boolean)
        )
      );
    }
    return [];
  };
  return {
    offer_angle,
    primary_offer: typeof obj.primary_offer === 'string' ? obj.primary_offer.trim() : '',
    secondary_offer: typeof obj.secondary_offer === 'string' ? obj.secondary_offer.trim() : '',
    services_to_emphasize: cleanStringArray(obj.services_to_emphasize),
    services_to_avoid: cleanStringArray(obj.services_to_avoid),
    value_proposition: typeof obj.value_proposition === 'string' ? obj.value_proposition.trim() : '',
    cta_style: typeof obj.cta_style === 'string' ? obj.cta_style.trim() : '',
    offer_messaging: typeof obj.offer_messaging === 'string' ? obj.offer_messaging.trim() : '',
  };
}

function mapCampaignRow(r: Record<string, unknown>): Campaign {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    name: String(r.name),
    status: (r.status as Campaign['status']) || 'draft',
    target_audience: String(r.target_audience || ''),
    selected_services: parseJson<string[]>(r.selected_services, []),
    offer_strategy: normalizeOfferStrategy(r.offer_strategy),
    daily_limit: Number(r.daily_limit || 50),
    sending_days: parseJson<string[]>(r.sending_days, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']),
    start_time: String(r.start_time || '08:30'),
    end_time: String(r.end_time || '17:00'),
    timezone: String(r.timezone || 'America/New_York'),
    mailbox_ids: parseJson<string[]>(r.mailbox_ids, []),
    track_opens: Boolean(r.track_opens),
    auto_reply_policy: (r.auto_reply_policy as Campaign['auto_reply_policy']) || 'manual_approval',
    ab_testing_mode: (r.ab_testing_mode as Campaign['ab_testing_mode']) || 'auto_ai_decide',
    autonomous_approval: r.autonomous_approval === undefined || r.autonomous_approval === null ? true : Boolean(r.autonomous_approval),
    min_quality_score: r.min_quality_score !== undefined && r.min_quality_score !== null ? Number(r.min_quality_score) : 75,
    max_regeneration_attempts:
      r.max_regeneration_attempts !== undefined && r.max_regeneration_attempts !== null
        ? Number(r.max_regeneration_attempts)
        : 2,
    variation_count: Number(r.variation_count) === 2 ? 2 : 3,
    auto_send: r.auto_send === undefined || r.auto_send === null ? true : Boolean(r.auto_send),
    priority: r.priority !== undefined && r.priority !== null ? Number(r.priority) : 5,
    ab_testing_guidelines: String(r.ab_testing_guidelines || ''),
    campaign_mode: r.campaign_mode === 'fast' ? 'fast' : 'standard',
    archived_at: r.archived_at ? String(r.archived_at) : null,
    archived_by: r.archived_by ? String(r.archived_by) : null,
    status_before_archive: r.status_before_archive ? (String(r.status_before_archive) as Campaign['status']) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapCampaignLeadRow(r: Record<string, unknown>): CampaignLead {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    campaign_id: String(r.campaign_id),
    lead_id: String(r.lead_id),
    current_step: Number(r.current_step || 1),
    status: (r.status as CampaignLead['status']) || 'queued',
    assigned_mailbox_id: r.assigned_mailbox_id ? String(r.assigned_mailbox_id) : null,
    next_send_at: r.next_send_at ? String(r.next_send_at) : null,
    last_sent_at: r.last_sent_at ? String(r.last_sent_at) : null,
    attention_reason: String(r.attention_reason || ''),
    regeneration_count: Number(r.regeneration_count || 0),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function mapVariationRow(r: Record<string, unknown>): EmailVariation {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    campaign_lead_id: String(r.campaign_lead_id),
    step_number: Number(r.step_number || 1),
    variation_index: Number(r.variation_index || 1),
    variant_code: normalizeVariantCode(r.variant_code, Number(r.variation_index || 1)),
    angle_name: String(r.angle_name || ''),
    subject: String(r.subject || ''),
    body: String(r.body || ''),
    score: Number(r.score || 0),
    evaluation_notes: String(r.evaluation_notes || ''),
    evaluation_breakdown: parseJson<EvaluationBreakdown | null>(r.evaluation_breakdown, null),
    selection_reason: String(r.selection_reason || ''),
    chosen_strategy: String(r.chosen_strategy || parseJson<EvaluationBreakdown | null>(r.evaluation_breakdown, null)?.chosen_strategy || ''),
    is_selected: Boolean(r.is_selected),
    created_at: String(r.created_at),
  };
}

function mapScheduledEmailRow(r: Record<string, unknown>): ScheduledEmail {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    campaign_id: String(r.campaign_id),
    campaign_lead_id: String(r.campaign_lead_id),
    lead_id: String(r.lead_id),
    mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
    step_number: Number(r.step_number || 1),
    variant_code: normalizeVariantCode(r.variant_code, 1),
    framework_name: String(r.framework_name || ''),
    subject: String(r.subject || ''),
    body: String(r.body || ''),
    scheduled_for_utc: String(r.scheduled_for_utc),
    status: (r.status as ScheduledEmail['status']) || 'pending',
    approval_status: (r.approval_status as ScheduledEmail['approval_status']) || 'approved',
    approved_by: r.approved_by === 'manual' ? 'manual' : r.approved_by === 'ai_autonomous' ? 'ai_autonomous' : null,
    approved_at: r.approved_at ? String(r.approved_at) : null,
    quality_score: Number(r.quality_score || 0),
    selection_reason: String(r.selection_reason || ''),
    sent_snapshot: parseJson<SentEmailSnapshot | null>(r.sent_snapshot, null),
    idempotency_key: String(r.idempotency_key),
    unsubscribe_token: String(r.unsubscribe_token),
    retry_count: Number(r.retry_count || 0),
    next_retry_at: r.next_retry_at ? String(r.next_retry_at) : null,
    last_error: String(r.last_error || ''),
    message_id: String(r.message_id || ''),
    sent_at: r.sent_at ? String(r.sent_at) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export const db = {
  // ===== Auth & Organizations =====
  async hasAnyUsers(): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { count } = await supabaseClient.from('users').select('id', { count: 'exact', head: true });
      return (count || 0) > 0;
    }
    const row = sqlite.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number };
    return row.c > 0;
  },

  async createOrganizationWithOwner(input: {
    orgName: string;
    fullName: string;
    email: string;
    passwordHash: string;
  }): Promise<{ org: Organization; user: User }> {
    const now = nowIso();
    const org: Organization = {
      id: newId(),
      name: input.orgName.trim(),
      slug: `${input.orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}-${Math.floor(Math.random() * 9000 + 1000)}`,
      created_at: now,
    };
    const user: User = {
      id: newId(),
      organization_id: org.id,
      email: input.email.trim().toLowerCase(),
      full_name: input.fullName.trim(),
      role: 'owner',
      password_hash: input.passwordHash,
      is_active: true,
      last_login_at: now,
      created_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error: orgErr } = await supabaseClient.from('organizations').insert(org);
      if (orgErr) throw new Error(orgErr.message);
      const { error: userErr } = await supabaseClient.from('users').insert(user);
      if (userErr) throw new Error(userErr.message);
    } else {
      sqlite
        .prepare('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
        .run(org.id, org.name, org.slug, org.created_at);
      sqlite
        .prepare(
          'INSERT INTO users (id, organization_id, email, full_name, role, password_hash, is_active, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
        )
        .run(
          user.id,
          user.organization_id,
          user.email,
          user.full_name,
          user.role,
          user.password_hash,
          user.last_login_at,
          user.created_at
        );
    }

    await this.seedOrganizationDefaults(org.id, user.email);
    return { org, user };
  },

  async seedOrganizationDefaults(organizationId: string, createdBy: string): Promise<void> {
    const now = nowIso();
    // 1. Default application settings
    await this.upsertSettings(organizationId, {});

    // 2. Seed 5 AI Agents + Configurations + Version 1 History
    for (const tmpl of DEFAULT_AGENTS) {
      const agentId = newId();
      const configId = newId();
      const versionId = newId();
      if (supabaseClient && activeDriver === 'supabase') {
        await supabaseClient.from('ai_agents').insert({
          id: agentId,
          organization_id: organizationId,
          slug: tmpl.slug,
          name: tmpl.name,
          description: tmpl.description,
          is_enabled: true,
          created_at: now,
        });
        await supabaseClient.from('agent_configurations').insert({
          id: configId,
          organization_id: organizationId,
          agent_id: agentId,
          model: tmpl.model,
          fallback_model: 'gemini-3.1-flash-lite',
          key_pool_mode: 'all_eligible',
          assigned_key_ids: [],
          max_retries: 2,
          retry_backoff_ms: 1200,
          last_model_check_status: 'unverified',
          last_model_checked_at: null,
          system_instructions: tmpl.system_instructions,
          temperature: tmpl.temperature,
          thinking_level: tmpl.thinking_level,
          active_version: 1,
          updated_at: now,
        });
        await supabaseClient.from('prompt_versions').insert({
          id: versionId,
          organization_id: organizationId,
          agent_id: agentId,
          version_number: 1,
          model: tmpl.model,
          system_instructions: tmpl.system_instructions,
          temperature: tmpl.temperature,
          change_note: 'Initial GLIDE AI production prompt',
          created_by: createdBy,
          created_at: now,
        });
      } else {
        sqlite
          .prepare(
            'INSERT OR IGNORE INTO ai_agents (id, organization_id, slug, name, description, is_enabled, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
          )
          .run(agentId, organizationId, tmpl.slug, tmpl.name, tmpl.description, now);
        sqlite
          .prepare(
            `INSERT OR IGNORE INTO agent_configurations
             (id, organization_id, agent_id, model, fallback_model, key_pool_mode, assigned_key_ids, max_retries, retry_backoff_ms, last_model_check_status, last_model_checked_at, system_instructions, temperature, thinking_level, active_version, updated_at)
             VALUES (?, ?, ?, ?, 'gemini-3.1-flash-lite', 'all_eligible', '[]', 2, 1200, 'unverified', NULL, ?, ?, ?, 1, ?)`
          )
          .run(
            configId,
            organizationId,
            agentId,
            tmpl.model,
            tmpl.system_instructions,
            tmpl.temperature,
            tmpl.thinking_level,
            now
          );
        sqlite
          .prepare(
            'INSERT OR IGNORE INTO prompt_versions (id, organization_id, agent_id, version_number, model, system_instructions, temperature, change_note, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            versionId,
            organizationId,
            agentId,
            tmpl.model,
            tmpl.system_instructions,
            tmpl.temperature,
            'Initial GLIDE AI production prompt',
            createdBy,
            now
          );
      }
    }

    // 3. Seed GLIDE Media Knowledge Base
    for (const kb of DEFAULT_KNOWLEDGE_ENTRIES) {
      await this.createKnowledgeEntry({
        organization_id: organizationId,
        title: kb.title,
        category: kb.category,
        content: kb.content,
        status: 'pending',
        chunk_count: 0,
      });
    }
  },

  async findUserByEmail(email: string): Promise<(User & { organization_name: string }) | null> {
    const norm = email.trim().toLowerCase();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('users')
        .select('*, organizations(name)')
        .eq('email', norm)
        .maybeSingle();
      if (!data) return null;
      const orgRel = data.organizations as { name?: string } | null;
      return {
        id: data.id,
        organization_id: data.organization_id,
        email: data.email,
        full_name: data.full_name,
        role: data.role,
        password_hash: data.password_hash,
        is_active: Boolean(data.is_active),
        last_login_at: data.last_login_at,
        created_at: data.created_at,
        organization_name: orgRel?.name || 'GLIDE Media',
      };
    }
    const row = sqlite
      .prepare(
        `SELECT u.*, o.name as organization_name
         FROM users u
         JOIN organizations o ON o.id = u.organization_id
         WHERE u.email = ?`
      )
      .get(norm) as (Record<string, unknown> & { organization_name: string }) | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      organization_id: String(row.organization_id),
      email: String(row.email),
      full_name: String(row.full_name),
      role: row.role as User['role'],
      password_hash: String(row.password_hash),
      is_active: Boolean(row.is_active),
      last_login_at: row.last_login_at ? String(row.last_login_at) : null,
      created_at: String(row.created_at),
      organization_name: String(row.organization_name),
    };
  },

  async createTeamUser(input: {
    organization_id: string;
    email: string;
    full_name: string;
    role: User['role'];
    password_hash: string;
  }): Promise<User> {
    const now = nowIso();
    const user: User = {
      id: newId(),
      organization_id: input.organization_id,
      email: input.email.trim().toLowerCase(),
      full_name: input.full_name.trim(),
      role: input.role,
      password_hash: input.password_hash,
      is_active: true,
      last_login_at: null,
      created_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('users').insert(user);
      if (error) throw new Error(error.message);
    } else {
      sqlite
        .prepare(
          'INSERT INTO users (id, organization_id, email, full_name, role, password_hash, is_active, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?)'
        )
        .run(user.id, user.organization_id, user.email, user.full_name, user.role, user.password_hash, now);
    }
    return user;
  },

  async listUsers(organizationId: string): Promise<Array<Omit<User, 'password_hash'>>> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('users')
        .select('id, organization_id, email, full_name, role, is_active, last_login_at, created_at')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: true });
      return (data || []) as Array<Omit<User, 'password_hash'>>;
    }
    const rows = sqlite
      .prepare(
        'SELECT id, organization_id, email, full_name, role, is_active, last_login_at, created_at FROM users WHERE organization_id = ? ORDER BY created_at ASC'
      )
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      email: String(r.email),
      full_name: String(r.full_name),
      role: r.role as User['role'],
      is_active: Boolean(r.is_active),
      last_login_at: r.last_login_at ? String(r.last_login_at) : null,
      created_at: String(r.created_at),
    }));
  },

  async createSession(userId: string, organizationId: string, tokenHash: string, expiresAt: string): Promise<void> {
    const id = newId();
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('user_sessions').insert({
        id,
        user_id: userId,
        organization_id: organizationId,
        token_hash: tokenHash,
        expires_at: expiresAt,
        created_at: now,
      });
      await supabaseClient.from('users').update({ last_login_at: now }).eq('id', userId);
    } else {
      sqlite
        .prepare('INSERT INTO user_sessions (id, user_id, organization_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, userId, organizationId, tokenHash, expiresAt, now);
      sqlite.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, userId);
    }
  },

  async findSessionUser(tokenHash: string): Promise<(User & { organization_name: string }) | null> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('user_sessions')
        .select('expires_at, users(*, organizations(name))')
        .eq('token_hash', tokenHash)
        .gt('expires_at', now)
        .maybeSingle();
      if (!data || !data.users) return null;
      const u = data.users as unknown as Record<string, unknown>;
      if (u.is_active === false) return null;
      const org = u.organizations as { name?: string } | null;
      return {
        id: String(u.id),
        organization_id: String(u.organization_id),
        email: String(u.email),
        full_name: String(u.full_name),
        role: u.role as User['role'],
        password_hash: String(u.password_hash),
        is_active: Boolean(u.is_active),
        last_login_at: u.last_login_at ? String(u.last_login_at) : null,
        created_at: String(u.created_at),
        organization_name: org?.name || 'GLIDE Media',
      };
    }
    const row = sqlite
      .prepare(
        `SELECT u.*, o.name as organization_name
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN organizations o ON o.id = s.organization_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1`
      )
      .get(tokenHash, now) as (Record<string, unknown> & { organization_name: string }) | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      organization_id: String(row.organization_id),
      email: String(row.email),
      full_name: String(row.full_name),
      role: row.role as User['role'],
      password_hash: String(row.password_hash),
      is_active: Boolean(row.is_active),
      last_login_at: row.last_login_at ? String(row.last_login_at) : null,
      created_at: String(row.created_at),
      organization_name: String(row.organization_name),
    };
  },

  async deleteSession(tokenHash: string): Promise<void> {
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('user_sessions').delete().eq('token_hash', tokenHash);
    } else {
      sqlite.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
    }
  },

  async listOrganizationIds(): Promise<string[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient.from('organizations').select('id');
      return (data || []).map((r) => r.id);
    }
    const rows = sqlite.prepare('SELECT id FROM organizations').all() as Array<{ id: string }>;
    return rows.map((r) => r.id);
  },

  // ===== Settings =====
  async getSettings(organizationId: string): Promise<ApplicationSettings> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('application_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (data) {
        return mapSettingsRow(data as Record<string, unknown>);
      }
    } else {
      const row = sqlite
        .prepare('SELECT * FROM application_settings WHERE organization_id = ?')
        .get(organizationId) as Record<string, unknown> | undefined;
      if (row) {
        return mapSettingsRow(row);
      }
    }
    return this.upsertSettings(organizationId, {});
  },

  async upsertSettings(
    organizationId: string,
    patch: Partial<Omit<ApplicationSettings, 'id' | 'organization_id' | 'updated_at'>>
  ): Promise<ApplicationSettings> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { data: existing } = await client
        .from('application_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (!existing) {
        const record: ApplicationSettings = {
          id: newId(),
          organization_id: organizationId,
          crawl4ai_base_url: patch.crawl4ai_base_url ?? '',
          crawl4ai_fallback_url: patch.crawl4ai_fallback_url ?? '',
          crawl4ai_token_enc: patch.crawl4ai_token_enc ?? '',
          discord_webhook_enc: patch.discord_webhook_enc ?? '',
          default_timezone: patch.default_timezone ?? 'America/New_York',
          default_daily_limit: patch.default_daily_limit ?? 40,
          sending_window_start: patch.sending_window_start ?? '08:30',
          sending_window_end: patch.sending_window_end ?? '17:00',
          research_worker_paused: patch.research_worker_paused ?? false,
          research_auto_backfill: patch.research_auto_backfill ?? true,
          research_concurrency: patch.research_concurrency ?? 1,
          research_max_completion_tokens: patch.research_max_completion_tokens ?? 800,
          research_input_token_budget: patch.research_input_token_budget ?? 2800,
          research_request_delay_ms: patch.research_request_delay_ms ?? 4000,
          research_tpm_limit: patch.research_tpm_limit ?? 8000,
          research_otpm_limit: patch.research_otpm_limit ?? 2000,
          research_depth: patch.research_depth ?? 'standard',
          updated_at: now,
        };
        await runSupabaseMutationWithColFallback('application_settings', record as unknown as Record<string, unknown>, (san) =>
          client.from('application_settings').insert(san).select('*').maybeSingle()
        );
        return record;
      }
      const { data: updated, error: upErr } = await runSupabaseMutationWithColFallback(
        'application_settings',
        { ...patch, updated_at: now } as Record<string, unknown>,
        (san) =>
          client
            .from('application_settings')
            .update(san)
            .eq('organization_id', organizationId)
            .select('*')
            .single()
      );
      if (upErr) throw new Error(upErr.message);
      return mapSettingsRow(((updated || existing) as Record<string, unknown>));
    }

    const existingRow = sqlite
      .prepare('SELECT * FROM application_settings WHERE organization_id = ?')
      .get(organizationId) as Record<string, unknown> | undefined;
    if (!existingRow) {
      const record = mapSettingsRow({
        id: newId(),
        organization_id: organizationId,
        ...patch,
        updated_at: now,
      });
      sqlite
        .prepare(
          `INSERT INTO application_settings (
            id, organization_id, crawl4ai_base_url, crawl4ai_fallback_url, crawl4ai_token_enc, discord_webhook_enc,
            default_timezone, default_daily_limit, sending_window_start, sending_window_end,
            research_worker_paused, research_auto_backfill, research_concurrency,
            research_max_completion_tokens, research_input_token_budget, research_request_delay_ms,
            research_tpm_limit, research_otpm_limit, research_depth, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.organization_id,
          record.crawl4ai_base_url,
          record.crawl4ai_fallback_url ?? '',
          record.crawl4ai_token_enc,
          record.discord_webhook_enc,
          record.default_timezone,
          record.default_daily_limit,
          record.sending_window_start,
          record.sending_window_end,
          record.research_worker_paused ? 1 : 0,
          record.research_auto_backfill ? 1 : 0,
          record.research_concurrency ?? 1,
          record.research_max_completion_tokens ?? 800,
          record.research_input_token_budget ?? 2800,
          record.research_request_delay_ms ?? 4000,
          record.research_tpm_limit ?? 8000,
          record.research_otpm_limit ?? 2000,
          record.research_depth ?? 'standard',
          record.updated_at
        );
      return record;
    }

    const existing = mapSettingsRow(existingRow);
    const next = mapSettingsRow({
      ...existing,
      ...patch,
      updated_at: now,
    });
    sqlite
      .prepare(
        `UPDATE application_settings SET
          crawl4ai_base_url = ?,
          crawl4ai_fallback_url = ?,
          crawl4ai_token_enc = ?,
          discord_webhook_enc = ?,
          default_timezone = ?,
          default_daily_limit = ?,
          sending_window_start = ?,
          sending_window_end = ?,
          research_worker_paused = ?,
          research_auto_backfill = ?,
          research_concurrency = ?,
          research_max_completion_tokens = ?,
          research_input_token_budget = ?,
          research_request_delay_ms = ?,
          research_tpm_limit = ?,
          research_otpm_limit = ?,
          research_depth = ?,
          updated_at = ?
         WHERE organization_id = ?`
      )
      .run(
        next.crawl4ai_base_url,
        next.crawl4ai_fallback_url ?? '',
        next.crawl4ai_token_enc,
        next.discord_webhook_enc,
        next.default_timezone,
        next.default_daily_limit,
        next.sending_window_start,
        next.sending_window_end,
        next.research_worker_paused ? 1 : 0,
        next.research_auto_backfill ? 1 : 0,
        next.research_concurrency ?? 1,
        next.research_max_completion_tokens ?? 800,
        next.research_input_token_budget ?? 2800,
        next.research_request_delay_ms ?? 4000,
        next.research_tpm_limit ?? 8000,
        next.research_otpm_limit ?? 2000,
        next.research_depth ?? 'standard',
        next.updated_at,
        organizationId
      );
    return next;
  },

  // ===== Leads & Research =====
  async getLeadCounts(organizationId: string): Promise<{
    totalLeads: number;
    researchedLeads: number;
    pendingLeads: number;
    processingLeads: number;
    failedLeads: number;
  }> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const countByStatus = async (status?: string) => {
        let q = client.from('leads').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
        if (status) q = q.eq('research_status', status);
        const { count, error } = await q;
        if (error) throw new Error(error.message);
        return Number(count ?? 0);
      };
      const [totalLeads, researchedLeads, pendingLeads, processingLeads, failedLeads] = await Promise.all([
        countByStatus(),
        countByStatus('completed'),
        countByStatus('pending'),
        countByStatus('researching'),
        countByStatus('failed'),
      ]);
      return { totalLeads, researchedLeads, pendingLeads, processingLeads, failedLeads };
    }

    const row = sqlite
      .prepare(
        `SELECT
          COUNT(*) AS total_cnt,
          SUM(CASE WHEN research_status = 'completed' THEN 1 ELSE 0 END) AS researched_cnt,
          SUM(CASE WHEN research_status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
          SUM(CASE WHEN research_status = 'researching' THEN 1 ELSE 0 END) AS processing_cnt,
          SUM(CASE WHEN research_status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt
         FROM leads WHERE organization_id = ?`
      )
      .get(organizationId) as Record<string, number | null>;
    return {
      totalLeads: Number(row?.total_cnt || 0),
      researchedLeads: Number(row?.researched_cnt || 0),
      pendingLeads: Number(row?.pending_cnt || 0),
      processingLeads: Number(row?.processing_cnt || 0),
      failedLeads: Number(row?.failed_cnt || 0),
    };
  },

  async listLeads(organizationId: string): Promise<Lead[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        client
          .from('leads')
          .select('*')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      return rows.map(mapLeadRow);
    }
    const rows = sqlite
      .prepare('SELECT * FROM leads WHERE organization_id = ? ORDER BY created_at DESC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map(mapLeadRow);
  },

  async getLead(organizationId: string, leadId: string): Promise<Lead | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('leads')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', leadId)
        .maybeSingle();
      return data ? mapLeadRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM leads WHERE organization_id = ? AND id = ?')
      .get(organizationId, leadId) as Record<string, unknown> | undefined;
    return row ? mapLeadRow(row) : null;
  },

  async findLeadByEmail(organizationId: string, email: string): Promise<Lead | null> {
    const norm = email.trim().toLowerCase();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('leads')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('email', norm)
        .maybeSingle();
      return data ? mapLeadRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM leads WHERE organization_id = ? AND email = ?')
      .get(organizationId, norm) as Record<string, unknown> | undefined;
    return row ? mapLeadRow(row) : null;
  },

  async createLead(
    organizationId: string,
    input: Partial<Lead> & { email: string }
  ): Promise<{ lead: Lead; duplicate: boolean }> {
    const normEmail = input.email.trim().toLowerCase();
    const existing = await this.findLeadByEmail(organizationId, normEmail);
    if (existing) {
      return { lead: existing, duplicate: true };
    }
    const now = nowIso();
    const tags = Array.isArray(input.tags)
      ? Array.from(new Set(input.tags.map((t) => String(t).trim()).filter(Boolean)))
      : [];
    const lead: Lead = {
      id: newId(),
      organization_id: organizationId,
      first_name: (input.first_name || '').trim(),
      last_name: (input.last_name || '').trim(),
      email: normEmail,
      company_name: (input.company_name || '').trim(),
      job_title: (input.job_title || '').trim(),
      website: (input.website || '').trim(),
      industry: (input.industry || '').trim(),
      location: (input.location || '').trim(),
      country: (input.country || 'US').trim(),
      timezone: (input.timezone || 'America/New_York').trim(),
      phone: (input.phone || '').trim(),
      custom_notes: (input.custom_notes || '').trim(),
      tags,
      research_version: Number(input.research_version ?? 1),
      research_error: (input.research_error || '').trim(),
      last_researched_at: input.last_researched_at ?? null,
      research_status: input.website ? 'pending' : 'skipped',
      outreach_status: 'new',
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('leads').insert(lead);
      if (error) {
        if (/job_title/i.test(error.message)) {
          const { job_title: _omitJobTitle, ...legacyLead } = lead;
          const retry = await supabaseClient.from('leads').insert(legacyLead);
          if (retry.error) throw new Error(retry.error.message);
        } else {
          throw new Error(error.message);
        }
      }
    } else {
      sqlite
        .prepare(
          `INSERT INTO leads (
            id, organization_id, first_name, last_name, email, company_name, job_title, website,
            industry, location, country, timezone, phone, custom_notes, tags,
            research_version, research_error, last_researched_at, research_status, outreach_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          lead.id,
          lead.organization_id,
          lead.first_name,
          lead.last_name,
          lead.email,
          lead.company_name,
          lead.job_title || '',
          lead.website,
          lead.industry,
          lead.location,
          lead.country,
          lead.timezone,
          lead.phone,
          lead.custom_notes,
          JSON.stringify(lead.tags || []),
          lead.research_version ?? 1,
          lead.research_error ?? '',
          lead.last_researched_at ?? null,
          lead.research_status,
          lead.outreach_status,
          lead.created_at,
          lead.updated_at
        );
    }
    return { lead, duplicate: false };
  },

  async updateLead(organizationId: string, leadId: string, patch: Partial<Lead>): Promise<Lead | null> {
    const now = nowIso();
    const allowedLeadFields: Array<keyof Lead> = [
      'first_name',
      'last_name',
      'email',
      'company_name',
      'job_title',
      'website',
      'industry',
      'location',
      'country',
      'timezone',
      'phone',
      'custom_notes',
      'tags',
      'research_version',
      'research_error',
      'last_researched_at',
      'research_status',
      'outreach_status',
    ];
    const cleanPatch: Record<string, unknown> = { updated_at: now };
    const rawPatch = patch as Record<string, unknown>;
    for (const key of allowedLeadFields) {
      if (rawPatch[key] !== undefined) {
        cleanPatch[key] = rawPatch[key];
      }
    }
    if (typeof cleanPatch.email === 'string') {
      cleanPatch.email = cleanPatch.email.trim().toLowerCase();
    }
    if (Array.isArray(cleanPatch.tags)) {
      cleanPatch.tags = Array.from(new Set(cleanPatch.tags.map((t) => String(t).trim()).filter(Boolean)));
    }

    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('leads')
        .update(cleanPatch)
        .eq('organization_id', organizationId)
        .eq('id', leadId)
        .select('*')
        .maybeSingle();
      if (error && /job_title/i.test(error.message)) {
        const { job_title: _omitJobTitle, ...legacyPatch } = cleanPatch;
        const retry = await supabaseClient
          .from('leads')
          .update(legacyPatch)
          .eq('organization_id', organizationId)
          .eq('id', leadId)
          .select('*')
          .maybeSingle();
        return retry.data ? mapLeadRow(retry.data as Record<string, unknown>) : null;
      }
      return data ? mapLeadRow(data as Record<string, unknown>) : null;
    }

    const existing = await this.getLead(organizationId, leadId);
    if (!existing) return null;
    const merged = { ...existing, ...cleanPatch } as Lead;
    sqlite
      .prepare(
        `UPDATE leads SET
          first_name=?, last_name=?, email=?, company_name=?, job_title=?, website=?, industry=?,
          location=?, country=?, timezone=?, phone=?, custom_notes=?, tags=?,
          research_version=?, research_error=?, last_researched_at=?, research_status=?, outreach_status=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.first_name,
        merged.last_name,
        merged.email,
        merged.company_name,
        merged.job_title || '',
        merged.website,
        merged.industry,
        merged.location,
        merged.country,
        merged.timezone,
        merged.phone,
        merged.custom_notes,
        JSON.stringify(merged.tags || []),
        merged.research_version ?? 1,
        merged.research_error ?? '',
        merged.last_researched_at ?? null,
        merged.research_status,
        merged.outreach_status,
        now,
        organizationId,
        leadId
      );
    return merged;
  },

  async deleteLead(organizationId: string, leadId: string): Promise<boolean> {
    const deleted = await this.bulkDeleteLeads(organizationId, [leadId]);
    return deleted > 0;
  },

  async queryLeadsPaginated(organizationId: string, query: PaginatedLeadsQuery = {}): Promise<PaginatedLeadsResult> {
    const pageSize = Math.max(10, Math.min(200, Number(query.pageSize || 50)));
    const requestedPage = Math.max(1, Number(query.page || 1));
    const search = (query.search || '').trim().toLowerCase();
    const statusFilter = (query.statusFilter || 'all').trim();
    const tag = (query.tag || '').trim();
    const listId = (query.listId || '').trim();
    const sortByAllowed = new Set(['created_at', 'updated_at', 'company_name', 'email', 'research_status', 'outreach_status']);
    const sortBy = sortByAllowed.has(String(query.sortBy)) ? String(query.sortBy) : 'created_at';
    const sortDir = query.sortDir === 'asc' ? 'ASC' : 'DESC';

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const sortCol =
        sortBy === 'company_name'
          ? 'company_name'
          : sortBy === 'email'
          ? 'email'
          : sortBy === 'research_status'
          ? 'research_status'
          : sortBy === 'outreach_status'
          ? 'outreach_status'
          : sortBy === 'updated_at'
          ? 'updated_at'
          : 'created_at';

      const [filterSets, allSummaryRows, listMemberSet] = await Promise.all([
        getSupabaseLeadFilterSets(client, organizationId),
        fetchAllSupabaseRows<{ id: string; research_status?: string; outreach_status?: string; tags?: unknown }>((from, to) =>
          client
            .from('leads')
            .select('id, research_status, outreach_status, tags')
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .range(from, to)
        ),
        listId ? fetchLeadListMemberIdSet(organizationId, listId) : Promise.resolve<Set<string> | null>(null),
      ]);

      const summaryRows = listMemberSet
        ? allSummaryRows.filter((row) => listMemberSet.has(String(row.id)))
        : allSummaryRows;

      const tagSet = new Set<string>();
      const counts = {
        all: 0,
        new: 0,
        queued: 0,
        researching: 0,
        researched: 0,
        pending_research: 0,
        processing: 0,
        failed: 0,
        draft_generated: 0,
        approved: 0,
        sent: 0,
        interested: 0,
      };

      for (const row of summaryRows) {
        counts.all++;
        if (matchesLeadStatusFilter(row, 'new', filterSets)) counts.new++;
        if (matchesLeadStatusFilter(row, 'queued', filterSets)) counts.queued++;
        if (matchesLeadStatusFilter(row, 'researching', filterSets)) {
          counts.researching++;
          counts.processing++;
        }
        if (matchesLeadStatusFilter(row, 'researched', filterSets)) counts.researched++;
        if (matchesLeadStatusFilter(row, 'pending_research', filterSets)) counts.pending_research++;
        if (matchesLeadStatusFilter(row, 'failed', filterSets)) counts.failed++;
        if (matchesLeadStatusFilter(row, 'draft_generated', filterSets)) counts.draft_generated++;
        if (matchesLeadStatusFilter(row, 'approved', filterSets)) counts.approved++;
        if (matchesLeadStatusFilter(row, 'sent', filterSets)) counts.sent++;
        if (matchesLeadStatusFilter(row, 'interested', filterSets)) counts.interested++;

        const arr = Array.isArray(row.tags) ? row.tags : parseJson<string[]>(row.tags, []);
        for (const t of arr) {
          const clean = String(t).trim();
          if (clean) tagSet.add(clean);
        }
      }

      let total = 0;
      let page = 1;
      let totalPages = 1;
      let pageRows: Array<Record<string, unknown>> = [];

      if (!listMemberSet && DIRECT_SUPABASE_STATUS_FILTERS.has(statusFilter)) {
        const fetchSupabasePage = async (targetPage: number) => {
          const offset = (targetPage - 1) * pageSize;
          let q = client.from('leads').select('*', { count: 'exact' }).eq('organization_id', organizationId);
          q = applySupabaseLeadFilters(q, { search, statusFilter, tag });
          q = q
            .order(sortCol, { ascending: sortDir === 'ASC' })
            .order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
          const { data, count, error } = await q;
          if (error) throw new Error(error.message);
          return {
            rows: (data || []) as Array<Record<string, unknown>>,
            totalCount: Number(count ?? 0),
          };
        };

        const initial = await fetchSupabasePage(requestedPage);
        total = initial.totalCount;
        totalPages = Math.max(1, Math.ceil(total / pageSize));
        page = Math.min(requestedPage, totalPages);
        pageRows = page !== requestedPage && total > 0 ? (await fetchSupabasePage(page)).rows : initial.rows;
      } else {
        const orderedMatches = await fetchAllSupabaseRows<{ id: string; research_status?: string; outreach_status?: string }>(
          (from, to) => {
            let q = client
              .from('leads')
              .select('id, research_status, outreach_status')
              .eq('organization_id', organizationId);
            q = applySupabaseLeadFilters(q, { search, statusFilter: 'all', tag });
            return q
              .order(sortCol, { ascending: sortDir === 'ASC' })
              .order('id', { ascending: true })
              .range(from, to);
          }
        );

        const filteredIds = orderedMatches
          .filter((r) => (!listMemberSet || listMemberSet.has(String(r.id))) && matchesLeadStatusFilter(r, statusFilter, filterSets))
          .map((r) => String(r.id));

        total = filteredIds.length;
        totalPages = Math.max(1, Math.ceil(total / pageSize));
        page = Math.min(requestedPage, totalPages);
        const offset = (page - 1) * pageSize;
        const pageIds = filteredIds.slice(offset, offset + pageSize);

        if (pageIds.length > 0) {
          const rowMap = new Map<string, Record<string, unknown>>();
          for (let i = 0; i < pageIds.length; i += 100) {
            const chunk = pageIds.slice(i, i + 100);
            const { data, error } = await client
              .from('leads')
              .select('*')
              .eq('organization_id', organizationId)
              .in('id', chunk);
            if (error) throw new Error(error.message);
            for (const r of (data || []) as Array<Record<string, unknown>>) {
              rowMap.set(String(r.id), r);
            }
          }
          pageRows = pageIds.map((id) => rowMap.get(id)).filter((r): r is Record<string, unknown> => Boolean(r));
        }
      }

      let leads = pageRows.map(mapLeadRow);
      if (leads.length > 0) {
        const pageIds = leads.map((l) => l.id);
        const jobMap = new Map<string, ResearchJob>();
        for (let i = 0; i < pageIds.length; i += 100) {
          const chunk = pageIds.slice(i, i + 100);
          const { data: jobRows } = await client
            .from('research_jobs')
            .select('*')
            .eq('organization_id', organizationId)
            .in('lead_id', chunk)
            .order('created_at', { ascending: false });
          for (const jr of (jobRows || []) as Array<Record<string, unknown>>) {
            const lid = String(jr.lead_id);
            if (!jobMap.has(lid)) {
              jobMap.set(lid, mapResearchJobRow(jr));
            }
          }
        }
        leads = leads.map((l) => {
          const j = jobMap.get(l.id);
          return j
            ? {
                ...l,
                research_job_status: j.status,
                research_priority: j.priority,
                research_stage: j.stage ?? null,
                research_progress_pct: j.progress_pct ?? null,
                research_attempts: j.attempts,
                research_max_attempts: j.max_attempts,
                research_last_attempt_at: j.last_attempt_at ?? null,
                research_provider_attempted: j.provider_used || j.provider_attempted || null,
                research_model_attempted: j.model_used || j.model_attempted || null,
                research_key_name: j.key_name_used || null,
                research_crawl_endpoint: j.crawl_endpoint_used || null,
                research_crawl_status: j.crawl_status || null,
              }
            : l;
        });
      }

      return {
        leads,
        total,
        page,
        pageSize,
        totalPages,
        counts,
        availableTags: Array.from(tagSet).sort(),
      };
    }

    const whereClauses: string[] = ['l.organization_id = ?'];
    const params: unknown[] = [organizationId];

    if (listId) {
      whereClauses.push(
        'EXISTS (SELECT 1 FROM lead_list_members llm WHERE llm.organization_id = l.organization_id AND llm.list_id = ? AND llm.lead_id = l.id)'
      );
      params.push(listId);
    }

    const statusClause = buildSqliteLeadStatusClause(statusFilter, 'l');
    if (statusClause) {
      whereClauses.push(statusClause);
    }

    if (tag) {
      whereClauses.push('json_valid(l.tags) AND EXISTS (SELECT 1 FROM json_each(l.tags) je WHERE je.value = ?)');
      params.push(tag);
    }

    if (search) {
      const like = `%${search}%`;
      whereClauses.push(
        '(LOWER(l.first_name) LIKE ? OR LOWER(l.last_name) LIKE ? OR LOWER(l.email) LIKE ? OR LOWER(l.company_name) LIKE ? OR LOWER(l.industry) LIKE ? OR LOWER(l.location) LIKE ? OR LOWER(l.website) LIKE ? OR LOWER(l.tags) LIKE ?)'
      );
      params.push(like, like, like, like, like, like, like, like);
    }

    const whereSql = whereClauses.join(' AND ');
    const totalRow = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM leads l WHERE ${whereSql}`)
      .get(...params) as { cnt: number };
    const total = Number(totalRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    const rows = sqlite
      .prepare(
        `SELECT l.*,
          rj.status AS research_job_status,
          rj.priority AS research_priority,
          rj.stage AS research_stage,
          rj.progress_pct AS research_progress_pct,
          rj.attempts AS research_attempts,
          rj.max_attempts AS research_max_attempts,
          rj.last_attempt_at AS research_last_attempt_at,
          COALESCE(NULLIF(rj.provider_used, ''), rj.provider_attempted) AS research_provider_attempted,
          COALESCE(NULLIF(rj.model_used, ''), rj.model_attempted) AS research_model_attempted,
          rj.key_name_used AS research_key_name,
          rj.crawl_endpoint_used AS research_crawl_endpoint,
          rj.crawl_status AS research_crawl_status
         FROM leads l
         LEFT JOIN research_jobs rj
           ON rj.id = (
             SELECT rj2.id FROM research_jobs rj2
             WHERE rj2.organization_id = l.organization_id AND rj2.lead_id = l.id
             ORDER BY rj2.created_at DESC LIMIT 1
           )
         WHERE ${whereSql}
         ORDER BY l.${sortBy} ${sortDir}, l.id ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const scopeWhere = listId
      ? 'l.organization_id = ? AND EXISTS (SELECT 1 FROM lead_list_members llm WHERE llm.organization_id = l.organization_id AND llm.list_id = ? AND llm.lead_id = l.id)'
      : 'l.organization_id = ?';
    const scopeParams = listId ? [organizationId, listId] : [organizationId];

    const countsRow = sqlite
      .prepare(
        `SELECT
          COUNT(*) AS all_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('new', 'l')} THEN 1 ELSE 0 END) AS new_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('queued', 'l')} THEN 1 ELSE 0 END) AS queued_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('researching', 'l')} THEN 1 ELSE 0 END) AS researching_cnt,
          SUM(CASE WHEN l.research_status = 'completed' THEN 1 ELSE 0 END) AS researched_cnt,
          SUM(CASE WHEN l.research_status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
          SUM(CASE WHEN l.research_status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('draft_generated', 'l')} THEN 1 ELSE 0 END) AS draft_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('approved', 'l')} THEN 1 ELSE 0 END) AS approved_cnt,
          SUM(CASE WHEN ${buildSqliteLeadStatusClause('sent', 'l')} THEN 1 ELSE 0 END) AS sent_cnt,
          SUM(CASE WHEN l.outreach_status IN ('interested', 'replied') THEN 1 ELSE 0 END) AS interested_cnt
         FROM leads l WHERE ${scopeWhere}`
      )
      .get(...scopeParams) as Record<string, number | null>;

    const tagRows = sqlite
      .prepare(`SELECT DISTINCT l.tags FROM leads l WHERE ${scopeWhere} AND l.tags <> '[]'`)
      .all(...scopeParams) as Array<{ tags: string }>;
    const tagSet = new Set<string>();
    for (const tr of tagRows) {
      for (const t of parseJson<string[]>(tr.tags, [])) {
        if (t && t.trim()) tagSet.add(t.trim());
      }
    }

    const researchingCnt = Number(countsRow?.researching_cnt || 0);
    return {
      leads: rows.map(mapLeadRow),
      total,
      page,
      pageSize,
      totalPages,
      counts: {
        all: Number(countsRow?.all_cnt || 0),
        new: Number(countsRow?.new_cnt || 0),
        queued: Number(countsRow?.queued_cnt || 0),
        researching: researchingCnt,
        researched: Number(countsRow?.researched_cnt || 0),
        pending_research: Number(countsRow?.pending_cnt || 0),
        processing: researchingCnt,
        failed: Number(countsRow?.failed_cnt || 0),
        draft_generated: Number(countsRow?.draft_cnt || 0),
        approved: Number(countsRow?.approved_cnt || 0),
        sent: Number(countsRow?.sent_cnt || 0),
        interested: Number(countsRow?.interested_cnt || 0),
      },
      availableTags: Array.from(tagSet).sort(),
    };
  },

  async listMatchingLeadIds(organizationId: string, query: PaginatedLeadsQuery = {}): Promise<string[]> {
    const search = (query.search || '').trim().toLowerCase();
    const statusFilter = (query.statusFilter || 'all').trim();
    const tag = (query.tag || '').trim();
    const listId = (query.listId || '').trim();

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const listMemberSet = listId ? await fetchLeadListMemberIdSet(organizationId, listId) : null;
      if (!listMemberSet && DIRECT_SUPABASE_STATUS_FILTERS.has(statusFilter)) {
        const rows = await fetchAllSupabaseRows<{ id: string }>((from, to) => {
          let q = client.from('leads').select('id').eq('organization_id', organizationId);
          q = applySupabaseLeadFilters(q, { search, statusFilter, tag });
          return q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
        });
        return rows.map((r) => String(r.id));
      }

      const [filterSets, rows] = await Promise.all([
        getSupabaseLeadFilterSets(client, organizationId),
        fetchAllSupabaseRows<{ id: string; research_status?: string; outreach_status?: string }>((from, to) => {
          let q = client
            .from('leads')
            .select('id, research_status, outreach_status')
            .eq('organization_id', organizationId);
          q = applySupabaseLeadFilters(q, { search, statusFilter: 'all', tag });
          return q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
        }),
      ]);
      return rows
        .filter((r) => (!listMemberSet || listMemberSet.has(String(r.id))) && matchesLeadStatusFilter(r, statusFilter, filterSets))
        .map((r) => String(r.id));
    }

    const whereClauses: string[] = ['l.organization_id = ?'];
    const params: unknown[] = [organizationId];
    if (listId) {
      whereClauses.push(
        'EXISTS (SELECT 1 FROM lead_list_members llm WHERE llm.organization_id = l.organization_id AND llm.list_id = ? AND llm.lead_id = l.id)'
      );
      params.push(listId);
    }
    const statusClause = buildSqliteLeadStatusClause(statusFilter, 'l');
    if (statusClause) whereClauses.push(statusClause);

    if (tag) {
      whereClauses.push('json_valid(l.tags) AND EXISTS (SELECT 1 FROM json_each(l.tags) je WHERE je.value = ?)');
      params.push(tag);
    }
    if (search) {
      const like = `%${search}%`;
      whereClauses.push(
        '(LOWER(l.first_name) LIKE ? OR LOWER(l.last_name) LIKE ? OR LOWER(l.email) LIKE ? OR LOWER(l.company_name) LIKE ? OR LOWER(l.industry) LIKE ? OR LOWER(l.location) LIKE ? OR LOWER(l.website) LIKE ? OR LOWER(l.tags) LIKE ?)'
      );
      params.push(like, like, like, like, like, like, like, like);
    }

    const rows = sqlite
      .prepare(`SELECT l.id FROM leads l WHERE ${whereClauses.join(' AND ')} ORDER BY l.created_at DESC, l.id ASC`)
      .all(...params) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  },

  async listLeadsByIds(organizationId: string, leadIds: string[]): Promise<Lead[]> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const chunks = chunkArray(cleanIds, 200);
      const batchRows = await runInBatches(chunks, 5, async (chunk) => {
        const { data, error } = await client
          .from('leads')
          .select('*')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        return ((data || []) as Array<Record<string, unknown>>).map(mapLeadRow);
      });
      return batchRows.flat();
    }
    const results: Lead[] = [];
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = sqlite
        .prepare(`SELECT * FROM leads WHERE organization_id = ? AND id IN (${placeholders})`)
        .all(organizationId, ...chunk) as Array<Record<string, unknown>>;
      results.push(...rows.map(mapLeadRow));
    }
    return results;
  },

  async listLeadStatusesByIds(organizationId: string, leadIds: string[]): Promise<Map<string, Lead['research_status']>> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    const map = new Map<string, Lead['research_status']>();
    if (cleanIds.length === 0) return map;
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const chunks = chunkArray(cleanIds, 250);
      const batches = await runInBatches(chunks, 5, async (chunk) => {
        const { data, error } = await client
          .from('leads')
          .select('id, research_status')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        return (data || []) as Array<{ id: string; research_status?: Lead['research_status'] }>;
      });
      for (const batch of batches) {
        for (const r of batch) {
          map.set(String(r.id), (r.research_status || 'pending') as Lead['research_status']);
        }
      }
      return map;
    }
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = sqlite
        .prepare(`SELECT id, research_status FROM leads WHERE organization_id = ? AND id IN (${placeholders})`)
        .all(organizationId, ...chunk) as Array<{ id: string; research_status?: Lead['research_status'] }>;
      for (const r of rows) {
        map.set(String(r.id), (r.research_status || 'pending') as Lead['research_status']);
      }
    }
    return map;
  },

  async listLeadsSlimByIds(
    organizationId: string,
    leadIds: string[]
  ): Promise<
    Map<
      string,
      {
        id: string;
        first_name: string;
        last_name: string;
        email: string;
        company_name: string;
        website: string;
        research_status: Lead['research_status'];
        outreach_status: Lead['outreach_status'];
      }
    >
  > {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    const map = new Map<
      string,
      {
        id: string;
        first_name: string;
        last_name: string;
        email: string;
        company_name: string;
        website: string;
        research_status: Lead['research_status'];
        outreach_status: Lead['outreach_status'];
      }
    >();
    if (cleanIds.length === 0) return map;
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const chunks = chunkArray(cleanIds, 250);
      const batches = await runInBatches(chunks, 5, async (chunk) => {
        const { data, error } = await client
          .from('leads')
          .select('id, first_name, last_name, email, company_name, website, research_status, outreach_status')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        return (data || []) as Array<Record<string, unknown>>;
      });
      for (const batch of batches) {
        for (const r of batch) {
          const id = String(r.id);
          map.set(id, {
            id,
            first_name: String(r.first_name || ''),
            last_name: String(r.last_name || ''),
            email: String(r.email || ''),
            company_name: String(r.company_name || ''),
            website: String(r.website || ''),
            research_status: String(r.research_status || 'pending') as Lead['research_status'],
            outreach_status: String(r.outreach_status || 'new') as Lead['outreach_status'],
          });
        }
      }
      return map;
    }
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = sqlite
        .prepare(
          `SELECT id, first_name, last_name, email, company_name, website, research_status, outreach_status
           FROM leads WHERE organization_id = ? AND id IN (${placeholders})`
        )
        .all(organizationId, ...chunk) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const id = String(r.id);
        map.set(id, {
          id,
          first_name: String(r.first_name || ''),
          last_name: String(r.last_name || ''),
          email: String(r.email || ''),
          company_name: String(r.company_name || ''),
          website: String(r.website || ''),
          research_status: String(r.research_status || 'pending') as Lead['research_status'],
          outreach_status: String(r.outreach_status || 'new') as Lead['outreach_status'],
        });
      }
    }
    return map;
  },

  async bulkDeleteLeads(organizationId: string, leadIds: string[]): Promise<number> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const useSupaLists = await canUseSupabaseLeadLists(client);
      let deletedCount = 0;
      for (let i = 0; i < cleanIds.length; i += 100) {
        const chunk = cleanIds.slice(i, i + 100);
        const deps = await Promise.all([
          client.from('lead_research').delete().eq('organization_id', organizationId).in('lead_id', chunk),
          client.from('campaign_leads').delete().eq('organization_id', organizationId).in('lead_id', chunk),
          client.from('scheduled_emails').delete().eq('organization_id', organizationId).in('lead_id', chunk),
          client.from('email_events').delete().eq('organization_id', organizationId).in('lead_id', chunk),
          client.from('research_jobs').delete().eq('organization_id', organizationId).in('lead_id', chunk),
          client.from('conversations').update({ lead_id: null }).eq('organization_id', organizationId).in('lead_id', chunk),
          ...(useSupaLists
            ? [client.from('lead_list_members').delete().eq('organization_id', organizationId).in('lead_id', chunk)]
            : []),
        ]);
        for (const d of deps) {
          if (d.error) throw new Error(d.error.message);
        }
        const placeholders = chunk.map(() => '?').join(',');
        sqlite.prepare(`DELETE FROM shadow_lead_list_members WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        const { data, error } = await client
          .from('leads')
          .delete()
          .eq('organization_id', organizationId)
          .in('id', chunk)
          .select('id');
        if (error) throw new Error(error.message);
        deletedCount += Array.isArray(data) ? data.length : chunk.length;
      }
      return deletedCount;
    }

    let deleted = 0;
    const tx = sqlite.transaction((ids: string[]) => {
      for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        sqlite.prepare(`DELETE FROM lead_list_members WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`DELETE FROM lead_research WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`DELETE FROM campaign_leads WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`DELETE FROM scheduled_emails WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`DELETE FROM email_events WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`DELETE FROM research_jobs WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);
        sqlite.prepare(`UPDATE conversations SET lead_id = NULL WHERE organization_id = ? AND lead_id IN (${placeholders})`).run(organizationId, ...chunk);

        const info = sqlite
          .prepare(`DELETE FROM leads WHERE organization_id = ? AND id IN (${placeholders})`)
          .run(organizationId, ...chunk);
        deleted += info.changes;
      }
    });
    tx(cleanIds);
    return deleted;
  },

  async bulkUpdateLeadsStatus(
    organizationId: string,
    leadIds: string[],
    outreachStatus: Lead['outreach_status']
  ): Promise<number> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      let updatedCount = 0;
      for (let i = 0; i < cleanIds.length; i += 100) {
        const chunk = cleanIds.slice(i, i + 100);
        const { data, error } = await client
          .from('leads')
          .update({ outreach_status: outreachStatus, updated_at: now })
          .eq('organization_id', organizationId)
          .in('id', chunk)
          .select('id');
        if (error) throw new Error(error.message);
        updatedCount += Array.isArray(data) ? data.length : chunk.length;
      }
      return updatedCount;
    }
    let updated = 0;
    const tx = sqlite.transaction((ids: string[]) => {
      for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        const info = sqlite
          .prepare(`UPDATE leads SET outreach_status = ?, updated_at = ? WHERE organization_id = ? AND id IN (${placeholders})`)
          .run(outreachStatus, now, organizationId, ...chunk);
        updated += info.changes;
      }
    });
    tx(cleanIds);
    return updated;
  },

  async bulkAddTagToLeads(organizationId: string, leadIds: string[], rawTag: string): Promise<number> {
    const tag = rawTag.trim();
    if (!tag || leadIds.length === 0) return 0;
    const leads = await this.listLeadsByIds(organizationId, leadIds);
    let updated = 0;
    for (const l of leads) {
      const existingTags = l.tags || [];
      if (!existingTags.includes(tag)) {
        await this.updateLead(organizationId, l.id, { tags: [...existingTags, tag] });
        updated++;
      }
    }
    return updated;
  },

  async getLeadResearch(organizationId: string, leadId: string): Promise<LeadResearch | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('lead_research')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .maybeSingle();
      return data ? mapResearchRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM lead_research WHERE organization_id = ? AND lead_id = ?')
      .get(organizationId, leadId) as Record<string, unknown> | undefined;
    return row ? mapResearchRow(row) : null;
  },

  async upsertLeadResearch(
    organizationId: string,
    leadId: string,
    report: Omit<LeadResearch, 'id' | 'organization_id' | 'lead_id' | 'created_at' | 'updated_at'>
  ): Promise<LeadResearch> {
    const hasNonEmptyArray = (arr: unknown) =>
      Array.isArray(arr) && arr.some((item) => typeof item === 'string' && item.trim().length > 0);
    if (
      typeof report.company_overview !== 'string' ||
      !report.company_overview.trim() ||
      typeof report.target_audience !== 'string' ||
      !report.target_audience.trim() ||
      typeof report.business_positioning !== 'string' ||
      !report.business_positioning.trim() ||
      typeof report.recommended_reason !== 'string' ||
      !report.recommended_reason.trim() ||
      (report.recommended_framework !== 'A' &&
        report.recommended_framework !== 'B' &&
        report.recommended_framework !== 'C') ||
      !Array.isArray(report.main_services) ||
      !Array.isArray(report.verified_facts) ||
      typeof report.confidence_score !== 'number' ||
      !Number.isFinite(report.confidence_score) ||
      report.confidence_score < 0 ||
      report.confidence_score > 100
    ) {
      throw new Error('Incomplete or invalid research report rejected before database insertion.');
    }
    const now = nowIso();
    const existing = await this.getLeadResearch(organizationId, leadId);
    const id = existing?.id || newId();
    const createdAt = existing?.created_at || now;

    const full: LeadResearch = {
      id,
      organization_id: organizationId,
      lead_id: leadId,
      ...report,
      is_partial: Boolean(report.is_partial),
      research_depth: report.research_depth || 'standard',
      business_profile: report.business_profile ?? null,
      supporting_evidence: Array.isArray(report.supporting_evidence) ? report.supporting_evidence : [],
      contradictions: Array.isArray(report.contradictions) ? report.contradictions : [],
      confidence_breakdown: report.confidence_breakdown ?? null,
      business_intelligence: report.business_intelligence ?? null,
      opportunity_discovery: report.opportunity_discovery ?? null,
      service_matches: Array.isArray(report.service_matches) ? report.service_matches : [],
      service_fit_summary: report.service_fit_summary ?? null,
      outreach_strategy: report.outreach_strategy ?? null,
      research_sufficiency: report.research_sufficiency ?? null,
      created_at: createdAt,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { error } = await runSupabaseMutationWithColFallback(
        'lead_research',
        full as unknown as Record<string, unknown>,
        (san) => client.from('lead_research').upsert(san, { onConflict: 'lead_id' }).select('id').maybeSingle()
      );
      if (error) throw new Error(error.message);
      return full;
    }

    sqlite
      .prepare(
        `INSERT INTO lead_research (
          id, organization_id, lead_id, company_overview, main_services, target_audience, business_positioning,
          website_observations, operational_challenges, bottleneck_hypotheses, opportunities, personalization_angles,
          recommended_framework, recommended_reason, verified_facts,
          unknown_fields, confidence_score, source_urls, raw_markdown, is_partial,
          research_depth, business_profile, supporting_evidence, contradictions, confidence_breakdown,
          business_intelligence, opportunity_discovery, service_matches, service_fit_summary, outreach_strategy, research_sufficiency,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(lead_id) DO UPDATE SET
          company_overview = excluded.company_overview,
          main_services = excluded.main_services,
          target_audience = excluded.target_audience,
          business_positioning = excluded.business_positioning,
          website_observations = excluded.website_observations,
          operational_challenges = excluded.operational_challenges,
          bottleneck_hypotheses = excluded.bottleneck_hypotheses,
          opportunities = excluded.opportunities,
          personalization_angles = excluded.personalization_angles,
          recommended_framework = excluded.recommended_framework,
          recommended_reason = excluded.recommended_reason,
          verified_facts = excluded.verified_facts,
          unknown_fields = excluded.unknown_fields,
          confidence_score = excluded.confidence_score,
          source_urls = excluded.source_urls,
          raw_markdown = excluded.raw_markdown,
          is_partial = excluded.is_partial,
          research_depth = excluded.research_depth,
          business_profile = excluded.business_profile,
          supporting_evidence = excluded.supporting_evidence,
          contradictions = excluded.contradictions,
          confidence_breakdown = excluded.confidence_breakdown,
          business_intelligence = excluded.business_intelligence,
          opportunity_discovery = excluded.opportunity_discovery,
          service_matches = excluded.service_matches,
          service_fit_summary = excluded.service_fit_summary,
          outreach_strategy = excluded.outreach_strategy,
          research_sufficiency = excluded.research_sufficiency,
          updated_at = excluded.updated_at`
      )
      .run(
        full.id,
        full.organization_id,
        full.lead_id,
        full.company_overview,
        JSON.stringify(full.main_services),
        full.target_audience,
        full.business_positioning,
        JSON.stringify(full.website_observations),
        JSON.stringify(full.operational_challenges),
        JSON.stringify(full.bottleneck_hypotheses),
        JSON.stringify(full.opportunities),
        JSON.stringify(full.personalization_angles),
        full.recommended_framework,
        full.recommended_reason,
        JSON.stringify(full.verified_facts),
        JSON.stringify(full.unknown_fields),
        full.confidence_score,
        JSON.stringify(full.source_urls),
        full.raw_markdown,
        full.is_partial ? 1 : 0,
        full.research_depth,
        full.business_profile ? JSON.stringify(full.business_profile) : null,
        JSON.stringify(full.supporting_evidence || []),
        JSON.stringify(full.contradictions || []),
        full.confidence_breakdown ? JSON.stringify(full.confidence_breakdown) : null,
        full.business_intelligence ? JSON.stringify(full.business_intelligence) : null,
        full.opportunity_discovery ? JSON.stringify(full.opportunity_discovery) : null,
        JSON.stringify(full.service_matches || []),
        full.service_fit_summary ? JSON.stringify(full.service_fit_summary) : null,
        full.outreach_strategy ? JSON.stringify(full.outreach_strategy) : null,
        full.research_sufficiency ? JSON.stringify(full.research_sufficiency) : null,
        full.created_at,
        full.updated_at
      );
    return full;
  },

  // ===== Mailboxes =====
  async listMailboxes(organizationId: string): Promise<Mailbox[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('mailboxes')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });
      return (data || []).map((r) => mapMailboxRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM mailboxes WHERE organization_id = ? ORDER BY created_at DESC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map(mapMailboxRow);
  },

  async getMailbox(organizationId: string, mailboxId: string): Promise<Mailbox | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('mailboxes')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', mailboxId)
        .maybeSingle();
      return data ? mapMailboxRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM mailboxes WHERE organization_id = ? AND id = ?')
      .get(organizationId, mailboxId) as Record<string, unknown> | undefined;
    return row ? mapMailboxRow(row) : null;
  },

  async createMailbox(organizationId: string, input: Omit<Mailbox, 'id' | 'organization_id' | 'sent_today' | 'total_sent' | 'last_reset_date' | 'created_at' | 'updated_at'>): Promise<Mailbox> {
    const now = nowIso();
    const today = now.slice(0, 10);
    const mb: Mailbox = {
      id: newId(),
      organization_id: organizationId,
      ...input,
      email: input.email.trim().toLowerCase(),
      sent_today: 0,
      total_sent: 0,
      last_reset_date: today,
      created_at: now,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('mailboxes').insert(mb);
      if (error) throw new Error(error.message);
      return mb;
    }
    sqlite
      .prepare(
        `INSERT INTO mailboxes (id, organization_id, email, display_name, smtp_host, smtp_port, smtp_user, smtp_pass_enc, imap_host, imap_port, imap_user, imap_pass_enc, daily_limit, sent_today, total_sent, last_reset_date, is_enabled, health_status, last_checked_at, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        mb.id,
        mb.organization_id,
        mb.email,
        mb.display_name,
        mb.smtp_host,
        mb.smtp_port,
        mb.smtp_user,
        mb.smtp_pass_enc,
        mb.imap_host,
        mb.imap_port,
        mb.imap_user,
        mb.imap_pass_enc,
        mb.daily_limit,
        mb.last_reset_date,
        mb.is_enabled ? 1 : 0,
        mb.health_status,
        mb.last_checked_at,
        mb.last_error,
        mb.created_at,
        mb.updated_at
      );
    return mb;
  },

  async updateMailbox(organizationId: string, mailboxId: string, patch: Partial<Mailbox>): Promise<Mailbox | null> {
    const existing = await this.getMailbox(organizationId, mailboxId);
    if (!existing) return null;
    const now = nowIso();
    const allowedMailboxFields: Array<keyof Mailbox> = [
      'email',
      'display_name',
      'smtp_host',
      'smtp_port',
      'smtp_user',
      'smtp_pass_enc',
      'imap_host',
      'imap_port',
      'imap_user',
      'imap_pass_enc',
      'daily_limit',
      'sent_today',
      'total_sent',
      'last_reset_date',
      'is_enabled',
      'health_status',
      'last_checked_at',
      'last_error',
    ];
    const cleanPatch: Record<string, unknown> = { updated_at: now };
    const rawPatch = patch as Record<string, unknown>;
    for (const key of allowedMailboxFields) {
      if (rawPatch[key] !== undefined) {
        cleanPatch[key] = rawPatch[key];
      }
    }
    const merged: Mailbox = { ...existing, ...(cleanPatch as Partial<Mailbox>), updated_at: now };

    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('mailboxes')
        .update(cleanPatch)
        .eq('organization_id', organizationId)
        .eq('id', mailboxId)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return mapMailboxRow(data as Record<string, unknown>);
    }

    sqlite
      .prepare(
        `UPDATE mailboxes SET email=?, display_name=?, smtp_host=?, smtp_port=?, smtp_user=?, smtp_pass_enc=?, imap_host=?, imap_port=?, imap_user=?, imap_pass_enc=?, daily_limit=?, sent_today=?, total_sent=?, last_reset_date=?, is_enabled=?, health_status=?, last_checked_at=?, last_error=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.email,
        merged.display_name,
        merged.smtp_host,
        merged.smtp_port,
        merged.smtp_user,
        merged.smtp_pass_enc,
        merged.imap_host,
        merged.imap_port,
        merged.imap_user,
        merged.imap_pass_enc,
        merged.daily_limit,
        merged.sent_today,
        merged.total_sent,
        merged.last_reset_date,
        merged.is_enabled ? 1 : 0,
        merged.health_status,
        merged.last_checked_at,
        merged.last_error,
        merged.updated_at,
        organizationId,
        mailboxId
      );
    return merged;
  },

  async deleteMailbox(organizationId: string, mailboxId: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const campaigns = await this.listCampaigns(organizationId);
      const now = nowIso();
      for (const c of campaigns) {
        if (c.mailbox_ids.includes(mailboxId)) {
          await supabaseClient
            .from('campaigns')
            .update({ mailbox_ids: c.mailbox_ids.filter((id) => id !== mailboxId), updated_at: now })
            .eq('organization_id', organizationId)
            .eq('id', c.id);
        }
      }
      await supabaseClient
        .from('campaign_leads')
        .update({ assigned_mailbox_id: null, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('assigned_mailbox_id', mailboxId);
      await supabaseClient
        .from('scheduled_emails')
        .update({ mailbox_id: null, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('mailbox_id', mailboxId)
        .in('status', ['pending', 'processing']);
      const { error } = await supabaseClient
        .from('mailboxes')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', mailboxId);
      return !error;
    }

    const tx = sqlite.transaction((): boolean => {
      const info = sqlite
        .prepare('DELETE FROM mailboxes WHERE organization_id = ? AND id = ?')
        .run(organizationId, mailboxId);
      if (info.changes === 0) return false;
      const now = nowIso();
      const campRows = sqlite
        .prepare('SELECT id, mailbox_ids FROM campaigns WHERE organization_id = ?')
        .all(organizationId) as Array<{ id: string; mailbox_ids: string }>;
      for (const cr of campRows) {
        const ids = parseJson<string[]>(cr.mailbox_ids, []);
        if (ids.includes(mailboxId)) {
          sqlite
            .prepare('UPDATE campaigns SET mailbox_ids = ?, updated_at = ? WHERE organization_id = ? AND id = ?')
            .run(JSON.stringify(ids.filter((id) => id !== mailboxId)), now, organizationId, cr.id);
        }
      }
      sqlite
        .prepare('UPDATE campaign_leads SET assigned_mailbox_id = NULL, updated_at = ? WHERE organization_id = ? AND assigned_mailbox_id = ?')
        .run(now, organizationId, mailboxId);
      sqlite
        .prepare("UPDATE scheduled_emails SET mailbox_id = NULL, updated_at = ? WHERE organization_id = ? AND mailbox_id = ? AND status IN ('pending', 'processing')")
        .run(now, organizationId, mailboxId);
      return true;
    });
    return tx();
  },

  // ===== Campaigns & Sequences =====
  async listCampaigns(
    organizationId: string,
    options?: { archived?: 'exclude' | 'only' | 'all' }
  ): Promise<Campaign[]> {
    const mode = options?.archived || 'exclude';
    let allCampaigns: Campaign[];
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        client
          .from('campaigns')
          .select('*')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      allCampaigns = rows.map(mapCampaignRow);
    } else {
      const rows = sqlite
        .prepare('SELECT * FROM campaigns WHERE organization_id = ? ORDER BY created_at DESC')
        .all(organizationId) as Array<Record<string, unknown>>;
      allCampaigns = rows.map(mapCampaignRow);
    }

    if (mode === 'all') return allCampaigns;
    if (mode === 'only') return allCampaigns.filter((c) => Boolean(c.archived_at));
    return allCampaigns.filter((c) => !c.archived_at);
  },

  async getCampaignsPaginated(
    organizationId: string,
    options?: {
      status?: string;
      search?: string;
      archived?: 'exclude' | 'only' | 'all';
      sortBy?: string;
      sortDir?: 'asc' | 'desc';
      page?: number;
      pageSize?: number;
    }
  ): Promise<PaginatedCampaignsResponse> {
    const allCampaigns = await this.listCampaigns(organizationId, { archived: 'all' });

    const statusCounts = {
      all: 0,
      active: 0,
      paused: 0,
      draft: 0,
      completed: 0,
      stopped: 0,
      archived: 0,
    };
    for (const c of allCampaigns) {
      if (c.archived_at) {
        statusCounts.archived += 1;
      } else {
        statusCounts.all += 1;
        if (c.status === 'active') statusCounts.active += 1;
        else if (c.status === 'paused') statusCounts.paused += 1;
        else if (c.status === 'draft') statusCounts.draft += 1;
        else if (c.status === 'completed') statusCounts.completed += 1;
        else if (c.status === 'stopped') statusCounts.stopped += 1;
      }
    }

    const reqStatus = (options?.status || 'all').trim().toLowerCase();
    const archivedMode = reqStatus === 'archived' ? 'only' : options?.archived || 'exclude';
    const searchQ = (options?.search || '').trim().toLowerCase();

    let filtered = allCampaigns.filter((c) => {
      if (archivedMode === 'exclude' && c.archived_at) return false;
      if (archivedMode === 'only' && !c.archived_at) return false;
      if (reqStatus && reqStatus !== 'all' && reqStatus !== 'archived' && c.status !== reqStatus) return false;
      if (searchQ) {
        const haystack = [c.name, c.target_audience, c.selected_services.join(' '), c.timezone, c.status]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(searchQ)) return false;
      }
      return true;
    });

    const sortBy = options?.sortBy || 'created_at';
    const sortDir = options?.sortDir === 'asc' ? 1 : -1;
    filtered = filtered.slice().sort((a, b) => {
      if (sortBy === 'priority') {
        const diff = (a.priority || 5) - (b.priority || 5);
        if (diff !== 0) return diff * sortDir;
      } else if (sortBy === 'name') {
        const diff = a.name.localeCompare(b.name);
        if (diff !== 0) return diff * sortDir;
      } else if (sortBy === 'updated_at') {
        const diff = (a.updated_at || a.created_at).localeCompare(b.updated_at || b.created_at);
        if (diff !== 0) return diff * sortDir;
      }
      return a.created_at.localeCompare(b.created_at) * sortDir;
    });

    const total = filtered.length;
    const usePaging = options?.page !== undefined || options?.pageSize !== undefined;
    const pageSize = usePaging ? Math.max(1, Math.min(200, Number(options?.pageSize || 20))) : Math.max(1, total);
    const totalPages = usePaging ? Math.max(1, Math.ceil(total / pageSize)) : 1;
    const page = usePaging ? Math.max(1, Math.min(totalPages, Number(options?.page || 1))) : 1;
    const slice = usePaging ? filtered.slice((page - 1) * pageSize, page * pageSize) : filtered;
    const targetIds = slice.map((c) => c.id);

    const clAgg = new Map<string, { leads: number; completed: number; attention: number }>();
    const seAgg = new Map<string, { sent: number; pending: number; failed: number }>();
    const convAgg = new Map<string, { replies: number; positive: number }>();

    if (targetIds.length > 0) {
      if (supabaseClient && activeDriver === 'supabase') {
        const client = supabaseClient!;
        const [clRows, seRows, convRows] = await Promise.all([
          fetchAllSupabaseRows<{ campaign_id: string; status: string }>((from, to) =>
            client
              .from('campaign_leads')
              .select('campaign_id, status')
              .eq('organization_id', organizationId)
              .in('campaign_id', targetIds)
              .range(from, to)
          ),
          fetchAllSupabaseRows<{ campaign_id: string; status: string }>((from, to) =>
            client
              .from('scheduled_emails')
              .select('campaign_id, status')
              .eq('organization_id', organizationId)
              .in('campaign_id', targetIds)
              .range(from, to)
          ),
          fetchAllSupabaseRows<{ campaign_id: string | null; classification: string }>((from, to) =>
            client
              .from('conversations')
              .select('campaign_id, classification')
              .eq('organization_id', organizationId)
              .in('campaign_id', targetIds)
              .range(from, to)
          ),
        ]);
        for (const r of clRows) {
          const cur = clAgg.get(r.campaign_id) || { leads: 0, completed: 0, attention: 0 };
          cur.leads += 1;
          if (r.status === 'completed') cur.completed += 1;
          if (r.status === 'needs_attention') cur.attention += 1;
          clAgg.set(r.campaign_id, cur);
        }
        for (const r of seRows) {
          const cur = seAgg.get(r.campaign_id) || { sent: 0, pending: 0, failed: 0 };
          if (r.status === 'sent') cur.sent += 1;
          else if (r.status === 'pending' || r.status === 'processing') cur.pending += 1;
          else if (r.status === 'failed') cur.failed += 1;
          seAgg.set(r.campaign_id, cur);
        }
        for (const r of convRows) {
          if (!r.campaign_id || ['Bounce', 'Out of office'].includes(r.classification)) continue;
          const cur = convAgg.get(r.campaign_id) || { replies: 0, positive: 0 };
          cur.replies += 1;
          if (['Interested', 'Positive', 'Meeting request'].includes(r.classification)) cur.positive += 1;
          convAgg.set(r.campaign_id, cur);
        }
      } else {
        const placeholders = targetIds.map(() => '?').join(',');
        const clRows = sqlite
          .prepare(
            `SELECT campaign_id,
                    COUNT(*) AS leads_cnt,
                    SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_cnt,
                    SUM(CASE WHEN status = 'needs_attention' THEN 1 ELSE 0 END) AS attention_cnt
             FROM campaign_leads
             WHERE organization_id = ? AND campaign_id IN (${placeholders})
             GROUP BY campaign_id`
          )
          .all(organizationId, ...targetIds) as Array<{
          campaign_id: string;
          leads_cnt: number;
          completed_cnt: number;
          attention_cnt: number;
        }>;
        for (const r of clRows) {
          clAgg.set(r.campaign_id, {
            leads: Number(r.leads_cnt || 0),
            completed: Number(r.completed_cnt || 0),
            attention: Number(r.attention_cnt || 0),
          });
        }

        const seRows = sqlite
          .prepare(
            `SELECT campaign_id,
                    SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent_cnt,
                    SUM(CASE WHEN status IN ('pending', 'processing') THEN 1 ELSE 0 END) AS pending_cnt,
                    SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt
             FROM scheduled_emails
             WHERE organization_id = ? AND campaign_id IN (${placeholders})
             GROUP BY campaign_id`
          )
          .all(organizationId, ...targetIds) as Array<{
          campaign_id: string;
          sent_cnt: number;
          pending_cnt: number;
          failed_cnt: number;
        }>;
        for (const r of seRows) {
          seAgg.set(r.campaign_id, {
            sent: Number(r.sent_cnt || 0),
            pending: Number(r.pending_cnt || 0),
            failed: Number(r.failed_cnt || 0),
          });
        }

        const convRows = sqlite
          .prepare(
            `SELECT campaign_id,
                    COUNT(*) AS replies_cnt,
                    SUM(CASE WHEN classification IN ('Interested', 'Positive', 'Meeting request') THEN 1 ELSE 0 END) AS pos_cnt
             FROM conversations
             WHERE organization_id = ? AND campaign_id IN (${placeholders})
               AND classification NOT IN ('Bounce', 'Out of office')
             GROUP BY campaign_id`
          )
          .all(organizationId, ...targetIds) as Array<{
          campaign_id: string;
          replies_cnt: number;
          pos_cnt: number;
        }>;
        for (const r of convRows) {
          convAgg.set(r.campaign_id, {
            replies: Number(r.replies_cnt || 0),
            positive: Number(r.pos_cnt || 0),
          });
        }
      }
    }

    const campaigns: CampaignSummaryItem[] = slice.map((c) => {
      const cl = clAgg.get(c.id) || { leads: 0, completed: 0, attention: 0 };
      const se = seAgg.get(c.id) || { sent: 0, pending: 0, failed: 0 };
      const cv = convAgg.get(c.id) || { replies: 0, positive: 0 };
      return {
        ...c,
        leads_count: cl.leads,
        sent_count: se.sent,
        pending_count: se.pending,
        failed_count: se.failed,
        completed_count: cl.completed,
        needs_attention_count: cl.attention,
        replies_count: cv.replies,
        positive_count: cv.positive,
      };
    });

    return {
      campaigns,
      total,
      page,
      pageSize,
      totalPages,
      statusCounts,
    };
  },

  async getCampaign(organizationId: string, campaignId: string): Promise<Campaign | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('campaigns')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', campaignId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? mapCampaignRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM campaigns WHERE organization_id = ? AND id = ?')
      .get(organizationId, campaignId) as Record<string, unknown> | undefined;
    return row ? mapCampaignRow(row) : null;
  },

  async createCampaign(
    organizationId: string,
    input: Partial<Campaign> & { name: string },
    sequences?: Array<{ step_number: number; delay_days: number; subject_guidance: string; angle_guidance: string }>
  ): Promise<Campaign> {
    const now = nowIso();
    const camp: Campaign = {
      id: newId(),
      organization_id: organizationId,
      name: input.name.trim(),
      status: input.status || 'draft',
      target_audience: input.target_audience || 'Local HVAC & home-service business owners',
      selected_services: input.selected_services || [
        'Estimate Appointment Generation (3–5 Estimates, $0 Upfront)',
        'Website Design & Improvement',
        'Online Presence & Local Credibility',
        'Social Media Presence & Management',
        'Lead Capture & Follow-Up Automation',
      ],
      offer_strategy: normalizeOfferStrategy(input.offer_strategy),
      daily_limit: Math.max(1, Number(input.daily_limit || 50)),
      sending_days: input.sending_days || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      start_time: input.start_time || '08:30',
      end_time: input.end_time || '17:00',
      timezone: input.timezone || 'America/New_York',
      mailbox_ids: input.mailbox_ids || [],
      track_opens: Boolean(input.track_opens),
      auto_reply_policy: input.auto_reply_policy || 'manual_approval',
      ab_testing_mode: input.ab_testing_mode || 'auto_ai_decide',
      autonomous_approval: input.autonomous_approval !== undefined ? Boolean(input.autonomous_approval) : true,
      min_quality_score:
        input.min_quality_score !== undefined ? Math.max(1, Math.min(100, Number(input.min_quality_score))) : 75,
      max_regeneration_attempts:
        input.max_regeneration_attempts !== undefined
          ? Math.max(0, Math.min(5, Number(input.max_regeneration_attempts)))
          : 2,
      variation_count: Number(input.variation_count) === 2 ? 2 : 3,
      auto_send: input.auto_send !== undefined ? Boolean(input.auto_send) : true,
      priority: input.priority !== undefined ? Math.max(1, Math.min(10, Number(input.priority))) : 5,
      ab_testing_guidelines: input.ab_testing_guidelines || '',
      campaign_mode: input.campaign_mode === 'fast' ? 'fast' : 'standard',
      archived_at: null,
      archived_by: null,
      status_before_archive: null,
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { error } = await runSupabaseMutationWithColFallback(
        'campaigns',
        camp as unknown as Record<string, unknown>,
        (san) => client.from('campaigns').insert(san).select('id').maybeSingle()
      );
      if (error) throw new Error(error.message);
    } else {
      sqlite
        .prepare(
          `INSERT INTO campaigns (id, organization_id, name, status, target_audience, selected_services, offer_strategy, daily_limit, sending_days, start_time, end_time, timezone, mailbox_ids, track_opens, auto_reply_policy, ab_testing_mode, autonomous_approval, min_quality_score, max_regeneration_attempts, variation_count, auto_send, priority, ab_testing_guidelines, campaign_mode, archived_at, archived_by, status_before_archive, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          camp.id,
          camp.organization_id,
          camp.name,
          camp.status,
          camp.target_audience,
          JSON.stringify(camp.selected_services),
          JSON.stringify(camp.offer_strategy || normalizeOfferStrategy({})),
          camp.daily_limit,
          JSON.stringify(camp.sending_days),
          camp.start_time,
          camp.end_time,
          camp.timezone,
          JSON.stringify(camp.mailbox_ids),
          camp.track_opens ? 1 : 0,
          camp.auto_reply_policy,
          camp.ab_testing_mode,
          camp.autonomous_approval ? 1 : 0,
          camp.min_quality_score,
          camp.max_regeneration_attempts,
          camp.variation_count,
          camp.auto_send ? 1 : 0,
          camp.priority,
          camp.ab_testing_guidelines,
          camp.campaign_mode,
          camp.created_at,
          camp.updated_at
        );
    }

    const defaultSteps = sequences && sequences.length > 0
      ? sequences
      : [
          { step_number: 1, delay_days: 0, subject_guidance: 'Company/question-about-company or short lowercase open loop (30-50 chars, zero fake Re:)', angle_guidance: 'Lead with verified business/online-presence/operational research, pick the single best-matching GLIDE offer angle for this prospect & campaign configuration without cramming every service, frame any 3-5 estimate offer strictly as an offer (never a guarantee), and end with a low-pressure question (no video, no AI jargon).' },
          { step_number: 2, delay_days: 3, subject_guidance: 'Re: previous subject', angle_guidance: 'Brief thread follow-up staying strictly consistent with Step 1’s selected angle and offer—offer one concrete next-step example or observation tied to Step 1 (never switch to an unrelated or excluded service).' },
          { step_number: 3, delay_days: 5, subject_guidance: 'Re: previous subject', angle_guidance: 'Practical scenario anchored to Step 1’s offer angle (e.g., extra estimate flow, website conversion friction, online credibility, or call capture—only what matches Step 1 and campaign settings).' },
          { step_number: 4, delay_days: 7, subject_guidance: 'closing the loop', angle_guidance: 'Polite final check-in closing the loop on Step 1’s offer without pressure.' },
        ];
    await this.upsertCampaignSequences(organizationId, camp.id, defaultSteps);
    return camp;
  },

  async updateCampaign(organizationId: string, campaignId: string, patch: Partial<Campaign>): Promise<Campaign | null> {
    const existing = await this.getCampaign(organizationId, campaignId);
    if (!existing) return null;
    const now = nowIso();

    const safePatch: Partial<Campaign> = {};
    if (typeof patch.name === 'string' && patch.name.trim()) safePatch.name = patch.name.trim();
    if (patch.status !== undefined && ['draft', 'active', 'paused', 'completed', 'stopped'].includes(patch.status)) {
      safePatch.status = patch.status;
    }
    if (typeof patch.target_audience === 'string') safePatch.target_audience = patch.target_audience;
    if (Array.isArray(patch.selected_services)) {
      safePatch.selected_services = patch.selected_services.map(String).filter(Boolean);
    }
    if (patch.offer_strategy !== undefined) {
      safePatch.offer_strategy = normalizeOfferStrategy(patch.offer_strategy);
    }
    if (patch.daily_limit !== undefined && Number.isFinite(Number(patch.daily_limit))) {
      safePatch.daily_limit = Math.max(1, Math.min(5000, Math.round(Number(patch.daily_limit))));
    }
    if (Array.isArray(patch.sending_days)) {
      const cleanedDays = patch.sending_days.map(String).filter((d) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].includes(d));
      if (cleanedDays.length > 0) safePatch.sending_days = cleanedDays;
    }
    if (typeof patch.start_time === 'string' && /^\d{2}:\d{2}$/.test(patch.start_time.trim())) {
      safePatch.start_time = patch.start_time.trim();
    }
    if (typeof patch.end_time === 'string' && /^\d{2}:\d{2}$/.test(patch.end_time.trim())) {
      safePatch.end_time = patch.end_time.trim();
    }
    if (typeof patch.timezone === 'string' && patch.timezone.trim()) {
      safePatch.timezone = patch.timezone.trim();
    }
    if (Array.isArray(patch.mailbox_ids)) {
      safePatch.mailbox_ids = Array.from(new Set(patch.mailbox_ids.map(String).filter(Boolean)));
    }
    if (patch.track_opens !== undefined) safePatch.track_opens = Boolean(patch.track_opens);
    if (patch.auto_reply_policy !== undefined && ['manual_approval', 'notify_only'].includes(patch.auto_reply_policy)) {
      safePatch.auto_reply_policy = patch.auto_reply_policy;
    }
    if (patch.ab_testing_mode !== undefined && ['auto_ai_decide', 'ab_split_rotate'].includes(patch.ab_testing_mode)) {
      safePatch.ab_testing_mode = patch.ab_testing_mode;
    }
    if (patch.autonomous_approval !== undefined) safePatch.autonomous_approval = Boolean(patch.autonomous_approval);
    if (patch.min_quality_score !== undefined && Number.isFinite(Number(patch.min_quality_score))) {
      safePatch.min_quality_score = Math.max(1, Math.min(100, Math.round(Number(patch.min_quality_score))));
    }
    if (patch.max_regeneration_attempts !== undefined && Number.isFinite(Number(patch.max_regeneration_attempts))) {
      safePatch.max_regeneration_attempts = Math.max(0, Math.min(5, Math.round(Number(patch.max_regeneration_attempts))));
    }
    if (patch.variation_count !== undefined) {
      safePatch.variation_count = Number(patch.variation_count) === 2 ? 2 : 3;
    }
    if (patch.auto_send !== undefined) safePatch.auto_send = Boolean(patch.auto_send);
    if (patch.priority !== undefined && Number.isFinite(Number(patch.priority))) {
      safePatch.priority = Math.max(1, Math.min(10, Math.round(Number(patch.priority))));
    }
    if (typeof patch.ab_testing_guidelines === 'string') {
      safePatch.ab_testing_guidelines = patch.ab_testing_guidelines;
    }
    if (patch.campaign_mode === 'fast' || patch.campaign_mode === 'standard') {
      safePatch.campaign_mode = patch.campaign_mode;
    }
    if (patch.archived_at !== undefined) safePatch.archived_at = patch.archived_at;
    if (patch.archived_by !== undefined) safePatch.archived_by = patch.archived_by;
    if (patch.status_before_archive !== undefined) safePatch.status_before_archive = patch.status_before_archive;

    const merged: Campaign = {
      ...existing,
      ...safePatch,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { data, error } = await runSupabaseMutationWithColFallback(
        'campaigns',
        { ...safePatch, updated_at: now } as Record<string, unknown>,
        (san) =>
          client
            .from('campaigns')
            .update(san)
            .eq('organization_id', organizationId)
            .eq('id', campaignId)
            .select('*')
            .single()
      );
      if (error) throw new Error(error.message);
      return data ? mapCampaignRow(data as Record<string, unknown>) : merged;
    }
    sqlite
      .prepare(
        `UPDATE campaigns SET name=?, status=?, target_audience=?, selected_services=?, offer_strategy=?, daily_limit=?, sending_days=?, start_time=?, end_time=?, timezone=?, mailbox_ids=?, track_opens=?, auto_reply_policy=?, ab_testing_mode=?, autonomous_approval=?, min_quality_score=?, max_regeneration_attempts=?, variation_count=?, auto_send=?, priority=?, ab_testing_guidelines=?, campaign_mode=?, archived_at=?, archived_by=?, status_before_archive=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.name,
        merged.status,
        merged.target_audience,
        JSON.stringify(merged.selected_services),
        JSON.stringify(merged.offer_strategy || normalizeOfferStrategy({})),
        merged.daily_limit,
        JSON.stringify(merged.sending_days),
        merged.start_time,
        merged.end_time,
        merged.timezone,
        JSON.stringify(merged.mailbox_ids),
        merged.track_opens ? 1 : 0,
        merged.auto_reply_policy,
        merged.ab_testing_mode,
        merged.autonomous_approval ? 1 : 0,
        merged.min_quality_score,
        merged.max_regeneration_attempts,
        merged.variation_count,
        merged.auto_send ? 1 : 0,
        merged.priority,
        merged.ab_testing_guidelines,
        merged.campaign_mode || 'standard',
        merged.archived_at ?? null,
        merged.archived_by ?? null,
        merged.status_before_archive ?? null,
        merged.updated_at,
        organizationId,
        campaignId
      );
    return merged;
  },

  async archiveCampaign(organizationId: string, campaignId: string, actorUserId?: string): Promise<Campaign | null> {
    const existing = await this.getCampaign(organizationId, campaignId);
    if (!existing) return null;
    if (existing.archived_at) return existing;

    await this.cancelPendingJobsForCampaign(organizationId, campaignId);
    const now = nowIso();
    const priorStatus = existing.status;
    const safeStatus: Campaign['status'] = existing.status === 'active' ? 'paused' : existing.status;

    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('campaigns')
        .update({
          status: safeStatus,
          archived_at: now,
          archived_by: actorUserId || null,
          status_before_archive: priorStatus,
          updated_at: now,
        })
        .eq('organization_id', organizationId)
        .eq('id', campaignId)
        .select('*')
        .single();
      if (error) {
        if (/archived_at|archived_by|status_before_archive/i.test(error.message || '')) {
          throw new Error(
            'Supabase campaigns table is missing archive columns. Run the latest supabase/schema.sql migration in Supabase SQL Editor first.'
          );
        }
        throw new Error(error.message);
      }
      return mapCampaignRow(data as Record<string, unknown>);
    }

    return this.updateCampaign(organizationId, campaignId, {
      status: safeStatus,
      archived_at: now,
      archived_by: actorUserId || null,
      status_before_archive: priorStatus,
    });
  },

  async restoreCampaign(organizationId: string, campaignId: string): Promise<Campaign | null> {
    const existing = await this.getCampaign(organizationId, campaignId);
    if (!existing) return null;
    if (!existing.archived_at) return existing;

    const restoredStatus: Campaign['status'] =
      existing.status_before_archive === 'active'
        ? 'paused'
        : existing.status_before_archive || existing.status;

    return this.updateCampaign(organizationId, campaignId, {
      status: restoredStatus,
      archived_at: null,
      archived_by: null,
      status_before_archive: null,
    });
  },

  async duplicateCampaign(
    organizationId: string,
    campaignId: string,
    overrides?: Partial<Campaign>
  ): Promise<Campaign | null> {
    const existing = await this.getCampaign(organizationId, campaignId);
    if (!existing) return null;
    const sequences = await this.listCampaignSequences(organizationId, campaignId);
    const seqSteps = sequences.map((s) => ({
      step_number: s.step_number,
      delay_days: s.delay_days,
      subject_guidance: s.subject_guidance,
      angle_guidance: s.angle_guidance,
    }));
    const cloneName =
      typeof overrides?.name === 'string' && overrides.name.trim()
        ? overrides.name.trim()
        : `${existing.name} (Copy)`;
    return this.createCampaign(
      organizationId,
      {
        target_audience: overrides?.target_audience ?? existing.target_audience,
        selected_services: overrides?.selected_services ?? existing.selected_services,
        offer_strategy: overrides?.offer_strategy ?? existing.offer_strategy,
        daily_limit: overrides?.daily_limit ?? existing.daily_limit,
        sending_days: overrides?.sending_days ?? existing.sending_days,
        start_time: overrides?.start_time ?? existing.start_time,
        end_time: overrides?.end_time ?? existing.end_time,
        timezone: overrides?.timezone ?? existing.timezone,
        mailbox_ids: overrides?.mailbox_ids ?? existing.mailbox_ids,
        track_opens: overrides?.track_opens ?? existing.track_opens,
        auto_reply_policy: overrides?.auto_reply_policy ?? existing.auto_reply_policy,
        ab_testing_mode: overrides?.ab_testing_mode ?? existing.ab_testing_mode,
        autonomous_approval: overrides?.autonomous_approval ?? existing.autonomous_approval,
        min_quality_score: overrides?.min_quality_score ?? existing.min_quality_score,
        max_regeneration_attempts: overrides?.max_regeneration_attempts ?? existing.max_regeneration_attempts,
        variation_count: overrides?.variation_count ?? existing.variation_count,
        auto_send: overrides?.auto_send ?? existing.auto_send,
        priority: overrides?.priority ?? existing.priority,
        ab_testing_guidelines: overrides?.ab_testing_guidelines ?? existing.ab_testing_guidelines,
        campaign_mode: existing.campaign_mode || 'standard',
        status: 'draft',
        name: cloneName,
      },
      seqSteps
    );
  },

  async hasSentEmailsForCampaign(organizationId: string, campaignId: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { count, error } = await supabaseClient
        .from('scheduled_emails')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .eq('status', 'sent');
      if (error) throw new Error(error.message);
      return (count || 0) > 0;
    }
    const row = sqlite
      .prepare("SELECT 1 AS found FROM scheduled_emails WHERE organization_id = ? AND campaign_id = ? AND status = 'sent' LIMIT 1")
      .get(organizationId, campaignId) as { found?: number } | undefined;
    return Boolean(row?.found);
  },

  async deleteCampaign(organizationId: string, campaignId: string): Promise<boolean> {
    return this.permanentlyDeleteCampaign(organizationId, campaignId);
  },

  async permanentlyDeleteCampaign(organizationId: string, campaignId: string): Promise<boolean> {
    // Safety: cancel background jobs and unlink conversations/email_events so leads, mailboxes,
    // user accounts, inbox threads, and unrelated analytics telemetry are NEVER destroyed.
    await this.cancelPendingJobsForCampaign(organizationId, campaignId);
    if (supabaseClient && activeDriver === 'supabase') {
      await Promise.all([
        supabaseClient
          .from('conversations')
          .update({ campaign_id: null })
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId),
        supabaseClient
          .from('email_events')
          .update({ campaign_id: null })
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId),
      ]);
      const { data, error } = await supabaseClient
        .from('campaigns')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', campaignId)
        .select('id');
      if (error) throw new Error(error.message);
      return Array.isArray(data) && data.length > 0;
    }
    const tx = sqlite.transaction(() => {
      sqlite
        .prepare('UPDATE conversations SET campaign_id = NULL WHERE organization_id = ? AND campaign_id = ?')
        .run(organizationId, campaignId);
      sqlite
        .prepare('UPDATE email_events SET campaign_id = NULL WHERE organization_id = ? AND campaign_id = ?')
        .run(organizationId, campaignId);
      return sqlite
        .prepare('DELETE FROM campaigns WHERE organization_id = ? AND id = ?')
        .run(organizationId, campaignId);
    });
    const info = tx();
    return info.changes > 0;
  },

  async listCampaignSequences(organizationId: string, campaignId: string): Promise<EmailSequenceStep[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('email_sequences')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .order('step_number', { ascending: true });
      if (error) throw new Error(error.message);
      return (data || []) as EmailSequenceStep[];
    }
    return sqlite
      .prepare('SELECT * FROM email_sequences WHERE organization_id = ? AND campaign_id = ? ORDER BY step_number ASC')
      .all(organizationId, campaignId) as EmailSequenceStep[];
  },

  async upsertCampaignSequences(
    organizationId: string,
    campaignId: string,
    steps: Array<{ step_number: number; delay_days: number; subject_guidance: string; angle_guidance: string }>
  ): Promise<EmailSequenceStep[]> {
    const out: EmailSequenceStep[] = [];
    for (const s of steps) {
      const rec: EmailSequenceStep = {
        id: newId(),
        organization_id: organizationId,
        campaign_id: campaignId,
        step_number: s.step_number,
        delay_days: s.delay_days,
        subject_guidance: s.subject_guidance,
        angle_guidance: s.angle_guidance,
      };
      if (supabaseClient && activeDriver === 'supabase') {
        await supabaseClient.from('email_sequences').upsert(rec, { onConflict: 'campaign_id,step_number' });
      } else {
        sqlite
          .prepare(
            `INSERT INTO email_sequences (id, organization_id, campaign_id, step_number, delay_days, subject_guidance, angle_guidance)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(campaign_id, step_number) DO UPDATE SET
               delay_days = excluded.delay_days,
               subject_guidance = excluded.subject_guidance,
               angle_guidance = excluded.angle_guidance`
          )
          .run(rec.id, rec.organization_id, rec.campaign_id, rec.step_number, rec.delay_days, rec.subject_guidance, rec.angle_guidance);
      }
      out.push(rec);
    }
    return this.listCampaignSequences(organizationId, campaignId);
  },

  // ===== Campaign Leads & Variations =====
  async listCampaignLeads(organizationId: string, campaignId: string): Promise<CampaignLead[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        client
          .from('campaign_leads')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      return rows.map(mapCampaignLeadRow);
    }
    const rows = sqlite
      .prepare('SELECT * FROM campaign_leads WHERE organization_id = ? AND campaign_id = ? ORDER BY created_at DESC')
      .all(organizationId, campaignId) as Array<Record<string, unknown>>;
    return rows.map(mapCampaignLeadRow);
  },

  async listCampaignLeadsByLead(organizationId: string, leadId: string): Promise<CampaignLead[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('campaign_leads')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false });
      return (data || []).map((r) => mapCampaignLeadRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM campaign_leads WHERE organization_id = ? AND lead_id = ? ORDER BY created_at DESC')
      .all(organizationId, leadId) as Array<Record<string, unknown>>;
    return rows.map(mapCampaignLeadRow);
  },

  async getCampaignLead(organizationId: string, campaignLeadId: string): Promise<CampaignLead | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('campaign_leads')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', campaignLeadId)
        .maybeSingle();
      return data ? mapCampaignLeadRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM campaign_leads WHERE organization_id = ? AND id = ?')
      .get(organizationId, campaignLeadId) as Record<string, unknown> | undefined;
    return row ? mapCampaignLeadRow(row) : null;
  },

  async addLeadToCampaign(organizationId: string, campaignId: string, leadId: string): Promise<{ record: CampaignLead; created: boolean }> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: existing } = await supabaseClient
        .from('campaign_leads')
        .select('*')
        .eq('campaign_id', campaignId)
        .eq('lead_id', leadId)
        .maybeSingle();
      if (existing) return { record: mapCampaignLeadRow(existing as Record<string, unknown>), created: false };
      const rec: CampaignLead = {
        id: newId(),
        organization_id: organizationId,
        campaign_id: campaignId,
        lead_id: leadId,
        current_step: 1,
        status: 'queued',
        assigned_mailbox_id: null,
        next_send_at: null,
        last_sent_at: null,
        attention_reason: '',
        regeneration_count: 0,
        created_at: now,
        updated_at: now,
      };
      const { error } = await supabaseClient.from('campaign_leads').insert(rec);
      if (error) throw new Error(error.message);
      return { record: rec, created: true };
    }

    const existing = sqlite
      .prepare('SELECT * FROM campaign_leads WHERE campaign_id = ? AND lead_id = ?')
      .get(campaignId, leadId) as Record<string, unknown> | undefined;
    if (existing) return { record: mapCampaignLeadRow(existing), created: false };
    const rec: CampaignLead = {
      id: newId(),
      organization_id: organizationId,
      campaign_id: campaignId,
      lead_id: leadId,
      current_step: 1,
      status: 'queued',
      assigned_mailbox_id: null,
      next_send_at: null,
      last_sent_at: null,
      attention_reason: '',
      regeneration_count: 0,
      created_at: now,
      updated_at: now,
    };
    sqlite
      .prepare(
        `INSERT INTO campaign_leads (id, organization_id, campaign_id, lead_id, current_step, status, assigned_mailbox_id, next_send_at, last_sent_at, attention_reason, regeneration_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 'queued', NULL, NULL, NULL, '', 0, ?, ?)`
      )
      .run(rec.id, rec.organization_id, rec.campaign_id, rec.lead_id, rec.created_at, rec.updated_at);
    return { record: rec, created: true };
  },

  async bulkAddLeadsToCampaign(
    organizationId: string,
    campaignId: string,
    leadIds: string[]
  ): Promise<CampaignLead[]> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    const now = nowIso();
    const createdRecords: CampaignLead[] = [];

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const existingRows = await fetchAllSupabaseRows<{ lead_id: string }>((from, to) =>
        client
          .from('campaign_leads')
          .select('lead_id')
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId)
          .order('id', { ascending: true })
          .range(from, to)
      );
      const existingSet = new Set(existingRows.map((r) => String(r.lead_id)));
      const toInsert = cleanIds
        .filter((id) => !existingSet.has(id))
        .map(
          (leadId): CampaignLead => ({
            id: newId(),
            organization_id: organizationId,
            campaign_id: campaignId,
            lead_id: leadId,
            current_step: 1,
            status: 'queued',
            assigned_mailbox_id: null,
            next_send_at: null,
            last_sent_at: null,
            attention_reason: '',
            regeneration_count: 0,
            created_at: now,
            updated_at: now,
          })
        );
      for (let i = 0; i < toInsert.length; i += 500) {
        const chunk = toInsert.slice(i, i + 500);
        const { error } = await client
          .from('campaign_leads')
          .upsert(chunk, { onConflict: 'campaign_id,lead_id', ignoreDuplicates: true });
        if (error) throw new Error(error.message);
        createdRecords.push(...chunk);
      }
      return createdRecords;
    }

    const existingRows = sqlite
      .prepare('SELECT lead_id FROM campaign_leads WHERE organization_id = ? AND campaign_id = ?')
      .all(organizationId, campaignId) as Array<{ lead_id: string }>;
    const existingSet = new Set(existingRows.map((r) => String(r.lead_id)));
    const insertStmt = sqlite.prepare(
      `INSERT OR IGNORE INTO campaign_leads (id, organization_id, campaign_id, lead_id, current_step, status, assigned_mailbox_id, next_send_at, last_sent_at, attention_reason, regeneration_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 'queued', NULL, NULL, NULL, '', 0, ?, ?)`
    );
    const tx = sqlite.transaction((batch: string[]) => {
      for (const leadId of batch) {
        if (existingSet.has(leadId)) continue;
        existingSet.add(leadId);
        const rec: CampaignLead = {
          id: newId(),
          organization_id: organizationId,
          campaign_id: campaignId,
          lead_id: leadId,
          current_step: 1,
          status: 'queued',
          assigned_mailbox_id: null,
          next_send_at: null,
          last_sent_at: null,
          attention_reason: '',
          regeneration_count: 0,
          created_at: now,
          updated_at: now,
        };
        const info = insertStmt.run(rec.id, rec.organization_id, rec.campaign_id, rec.lead_id, rec.created_at, rec.updated_at);
        if (info.changes > 0) {
          createdRecords.push(rec);
        }
      }
    });
    for (let i = 0; i < cleanIds.length; i += 500) {
      tx(cleanIds.slice(i, i + 500));
    }
    return createdRecords;
  },

  async updateCampaignLead(organizationId: string, campaignLeadId: string, patch: Partial<CampaignLead>): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('campaign_leads')
        .update({ ...patch, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', campaignLeadId);
      return;
    }
    const existing = await this.getCampaignLead(organizationId, campaignLeadId);
    if (!existing) return;
    const merged = { ...existing, ...patch, updated_at: now };
    sqlite
      .prepare(
        `UPDATE campaign_leads SET current_step=?, status=?, assigned_mailbox_id=?, next_send_at=?, last_sent_at=?, attention_reason=?, regeneration_count=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.current_step,
        merged.status,
        merged.assigned_mailbox_id,
        merged.next_send_at,
        merged.last_sent_at,
        merged.attention_reason || '',
        Number(merged.regeneration_count || 0),
        merged.updated_at,
        organizationId,
        campaignLeadId
      );
  },

  async bulkUpdateCampaignLeads(
    organizationId: string,
    campaignLeadIds: string[],
    patch: Partial<Pick<CampaignLead, 'status' | 'current_step' | 'next_send_at' | 'assigned_mailbox_id' | 'attention_reason'>>
  ): Promise<void> {
    const cleanIds = Array.from(new Set(campaignLeadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return;
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const chunks = chunkArray(cleanIds, 200);
      await runInBatches(chunks, 5, async (chunk) => {
        const { error } = await client
          .from('campaign_leads')
          .update({ ...patch, updated_at: now })
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
      });
      return;
    }

    const setCols: string[] = [];
    const vals: unknown[] = [];
    if (patch.status !== undefined) {
      setCols.push('status = ?');
      vals.push(patch.status);
    }
    if (patch.current_step !== undefined) {
      setCols.push('current_step = ?');
      vals.push(patch.current_step);
    }
    if (patch.next_send_at !== undefined) {
      setCols.push('next_send_at = ?');
      vals.push(patch.next_send_at);
    }
    if (patch.assigned_mailbox_id !== undefined) {
      setCols.push('assigned_mailbox_id = ?');
      vals.push(patch.assigned_mailbox_id);
    }
    if (patch.attention_reason !== undefined) {
      setCols.push('attention_reason = ?');
      vals.push(patch.attention_reason);
    }
    if (setCols.length === 0) return;
    setCols.push('updated_at = ?');
    vals.push(now);

    const tx = sqlite.transaction((batch: string[]) => {
      const placeholders = batch.map(() => '?').join(',');
      sqlite
        .prepare(
          `UPDATE campaign_leads SET ${setCols.join(', ')} WHERE organization_id = ? AND id IN (${placeholders})`
        )
        .run(...vals, organizationId, ...batch);
    });
    for (const chunk of chunkArray(cleanIds, 400)) {
      tx(chunk);
    }
  },

  async listCampaignLeadIds(organizationId: string, campaignId: string): Promise<string[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<{ id: string }>((from, to) =>
        client
          .from('campaign_leads')
          .select('id')
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      return rows.map((r) => String(r.id));
    }
    const rows = sqlite
      .prepare('SELECT id FROM campaign_leads WHERE organization_id = ? AND campaign_id = ? ORDER BY created_at DESC')
      .all(organizationId, campaignId) as Array<{ id: string }>;
    return rows.map((r) => String(r.id));
  },

  async markLeadCampaignsStatusByLead(organizationId: string, leadId: string, status: CampaignLead['status']): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('campaign_leads')
        .update({ status, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .in('status', ['queued', 'waiting_eligibility', 'copy_generating', 'scheduled', 'in_sequence', 'paused', 'needs_attention']);
      return;
    }
    sqlite
      .prepare(
        `UPDATE campaign_leads SET status=?, updated_at=?
         WHERE organization_id=? AND lead_id=? AND status IN ('queued','waiting_eligibility','copy_generating','scheduled','in_sequence','paused','needs_attention')`
      )
      .run(status, now, organizationId, leadId);
  },

  async bulkRemoveCampaignLeads(
    organizationId: string,
    campaignId: string,
    campaignLeadIds: string[]
  ): Promise<{ removed: number; leadIds: string[] }> {
    const cleanIds = Array.from(new Set(campaignLeadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return { removed: 0, leadIds: [] };

    const allCampLeads = await this.listCampaignLeads(organizationId, campaignId);
    const idSet = new Set(cleanIds);
    const matching = allCampLeads.filter((cl) => idSet.has(cl.id));
    if (matching.length === 0) return { removed: 0, leadIds: [] };

    const targetClIds = matching.map((m) => m.id);
    const leadIds = matching.map((m) => m.lead_id);

    await this.cancelPendingJobsForCampaign(organizationId, campaignId, targetClIds);

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      let removed = 0;
      for (let i = 0; i < targetClIds.length; i += 200) {
        const chunk = targetClIds.slice(i, i + 200);
        const { data, error } = await client
          .from('campaign_leads')
          .delete()
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId)
          .in('id', chunk)
          .select('id');
        if (error) throw new Error(error.message);
        removed += (data || []).length;
      }
      return { removed, leadIds };
    }

    let removed = 0;
    const tx = sqlite.transaction((batch: string[]) => {
      const placeholders = batch.map(() => '?').join(',');
      const info = sqlite
        .prepare(`DELETE FROM campaign_leads WHERE organization_id = ? AND campaign_id = ? AND id IN (${placeholders})`)
        .run(organizationId, campaignId, ...batch);
      removed += info.changes;
    });
    for (let i = 0; i < targetClIds.length; i += 200) {
      tx(targetClIds.slice(i, i + 200));
    }
    return { removed, leadIds };
  },

  async removeCampaignLead(organizationId: string, campaignId: string, campaignLeadId: string): Promise<boolean> {
    const res = await this.bulkRemoveCampaignLeads(organizationId, campaignId, [campaignLeadId]);
    return res.removed > 0;
  },

  async saveEmailVariations(
    organizationId: string,
    campaignLeadId: string,
    stepNumber: number,
    variations: Array<{
      variation_index: number;
      variant_code?: VariantCode;
      angle_name: string;
      subject: string;
      body: string;
      score: number;
      evaluation_notes: string;
      evaluation_breakdown?: EvaluationBreakdown | null;
      selection_reason?: string;
      chosen_strategy?: string;
      is_selected: boolean;
    }>
  ): Promise<EmailVariation[]> {
    const now = nowIso();
    for (const v of variations) {
      const code = normalizeVariantCode(v.variant_code, v.variation_index);
      const rec: EmailVariation = {
        id: newId(),
        organization_id: organizationId,
        campaign_lead_id: campaignLeadId,
        step_number: stepNumber,
        variation_index: v.variation_index,
        variant_code: code,
        angle_name: v.angle_name,
        subject: v.subject,
        body: v.body,
        score: v.score,
        evaluation_notes: v.evaluation_notes,
        evaluation_breakdown: v.evaluation_breakdown ?? null,
        selection_reason: v.selection_reason || '',
        chosen_strategy: v.chosen_strategy || v.evaluation_breakdown?.chosen_strategy || '',
        is_selected: v.is_selected,
        created_at: now,
      };
      if (supabaseClient && activeDriver === 'supabase') {
        await runSupabaseMutationWithColFallback(
          'email_variations',
          rec as unknown as Record<string, unknown>,
          (san) =>
            supabaseClient!
              .from('email_variations')
              .upsert(san, { onConflict: 'campaign_lead_id,step_number,variation_index' })
        );
      } else {
        sqlite
          .prepare(
            `INSERT INTO email_variations (id, organization_id, campaign_lead_id, step_number, variation_index, variant_code, angle_name, subject, body, score, evaluation_notes, evaluation_breakdown, selection_reason, chosen_strategy, is_selected, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(campaign_lead_id, step_number, variation_index) DO UPDATE SET
               variant_code = excluded.variant_code,
               angle_name = excluded.angle_name,
               subject = excluded.subject,
               body = excluded.body,
               score = excluded.score,
               evaluation_notes = excluded.evaluation_notes,
               evaluation_breakdown = excluded.evaluation_breakdown,
               selection_reason = excluded.selection_reason,
               chosen_strategy = excluded.chosen_strategy,
               is_selected = excluded.is_selected`
          )
          .run(
            rec.id,
            rec.organization_id,
            rec.campaign_lead_id,
            rec.step_number,
            rec.variation_index,
            rec.variant_code,
            rec.angle_name,
            rec.subject,
            rec.body,
            rec.score,
            rec.evaluation_notes,
            rec.evaluation_breakdown ? JSON.stringify(rec.evaluation_breakdown) : null,
            rec.selection_reason,
            rec.chosen_strategy || '',
            rec.is_selected ? 1 : 0,
            rec.created_at
          );
      }
    }
    return this.listEmailVariations(organizationId, campaignLeadId);
  },

  async listRecentCampaignOutboundBodies(
    organizationId: string,
    campaignId: string,
    excludeLeadId?: string,
    limit = 12
  ): Promise<
    Array<{ lead_id: string; company_name: string; subject: string; body: string; chosen_strategy: string; step_number: number }>
  > {
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('scheduled_emails')
        .select('lead_id, subject, body, framework_name, step_number, status, leads(company_name)')
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .neq('status', 'cancelled')
        .order('created_at', { ascending: false })
        .limit(limit * 2);
      if (excludeLeadId) query = query.neq('lead_id', excludeLeadId);
      const { data } = await query;
      return (data || []).slice(0, limit).map((r: Record<string, unknown>) => {
        const leadObj = r.leads as { company_name?: string } | null | undefined;
        return {
          lead_id: String(r.lead_id),
          company_name: String(leadObj?.company_name || ''),
          subject: String(r.subject || ''),
          body: String(r.body || ''),
          chosen_strategy: String(r.framework_name || ''),
          step_number: Number(r.step_number || 1),
        };
      });
    }
    const rows = sqlite
      .prepare(
        `SELECT se.lead_id, COALESCE(l.company_name, '') AS company_name, se.subject, se.body, se.framework_name, se.step_number
         FROM scheduled_emails se
         LEFT JOIN leads l ON l.id = se.lead_id
         WHERE se.organization_id = ? AND se.campaign_id = ? AND se.status != 'cancelled' ${excludeLeadId ? 'AND se.lead_id != ?' : ''}
         ORDER BY se.created_at DESC
         LIMIT ?`
      )
      .all(...(excludeLeadId ? [organizationId, campaignId, excludeLeadId, limit] : [organizationId, campaignId, limit])) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      lead_id: String(r.lead_id),
      company_name: String(r.company_name || ''),
      subject: String(r.subject || ''),
      body: String(r.body || ''),
      chosen_strategy: String(r.framework_name || ''),
      step_number: Number(r.step_number || 1),
    }));
  },

  async listEmailVariations(organizationId: string, campaignLeadId: string): Promise<EmailVariation[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('email_variations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_lead_id', campaignLeadId)
        .order('step_number', { ascending: true })
        .order('variation_index', { ascending: true });
      if (error) throw new Error(error.message);
      return (data || []).map((r) => mapVariationRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare(
        'SELECT * FROM email_variations WHERE organization_id = ? AND campaign_lead_id = ? ORDER BY step_number ASC, variation_index ASC'
      )
      .all(organizationId, campaignLeadId) as Array<Record<string, unknown>>;
    return rows.map(mapVariationRow);
  },

  async listEmailVariationsByCampaignLeadIds(
    organizationId: string,
    campaignLeadIds: string[]
  ): Promise<Map<string, EmailVariation[]>> {
    const map = new Map<string, EmailVariation[]>();
    const cleanIds = Array.from(new Set(campaignLeadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return map;

    const pushRows = (rows: Array<Record<string, unknown>>) => {
      for (const r of rows) {
        const v = mapVariationRow(r);
        let list = map.get(v.campaign_lead_id);
        if (!list) {
          list = [];
          map.set(v.campaign_lead_id, list);
        }
        list.push(v);
      }
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const chunks = chunkArray(cleanIds, 200);
      const batches = await runInBatches(chunks, 5, async (chunk) => {
        const { data, error } = await client
          .from('email_variations')
          .select('*')
          .eq('organization_id', organizationId)
          .in('campaign_lead_id', chunk)
          .order('step_number', { ascending: true })
          .order('variation_index', { ascending: true });
        if (error) throw new Error(error.message);
        return (data || []) as Array<Record<string, unknown>>;
      });
      for (const b of batches) pushRows(b);
      return map;
    }

    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const rows = sqlite
        .prepare(
          `SELECT * FROM email_variations WHERE organization_id = ? AND campaign_lead_id IN (${placeholders}) ORDER BY step_number ASC, variation_index ASC`
        )
        .all(organizationId, ...chunk) as Array<Record<string, unknown>>;
      pushRows(rows);
    }
    return map;
  },

  async selectVariation(organizationId: string, variationId: string, customSubject?: string, customBody?: string): Promise<EmailVariation | null> {
    let selectedVar: EmailVariation | null = null;
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: target } = await supabaseClient
        .from('email_variations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', variationId)
        .maybeSingle();
      if (!target) return null;
      await supabaseClient
        .from('email_variations')
        .update({ is_selected: false })
        .eq('organization_id', organizationId)
        .eq('campaign_lead_id', target.campaign_lead_id)
        .eq('step_number', target.step_number);
      const { data: updated } = await supabaseClient
        .from('email_variations')
        .update({
          is_selected: true,
          subject: customSubject ?? target.subject,
          body: customBody ?? target.body,
        })
        .eq('organization_id', organizationId)
        .eq('id', variationId)
        .select('*')
        .single();
      selectedVar = updated ? mapVariationRow(updated as Record<string, unknown>) : null;
    } else {
      const target = sqlite
        .prepare('SELECT * FROM email_variations WHERE organization_id = ? AND id = ?')
        .get(organizationId, variationId) as Record<string, unknown> | undefined;
      if (!target) return null;
      sqlite
        .prepare('UPDATE email_variations SET is_selected = 0 WHERE organization_id = ? AND campaign_lead_id = ? AND step_number = ?')
        .run(organizationId, target.campaign_lead_id, target.step_number);
      sqlite
        .prepare('UPDATE email_variations SET is_selected = 1, subject = ?, body = ? WHERE organization_id = ? AND id = ?')
        .run(customSubject ?? target.subject, customBody ?? target.body, organizationId, variationId);
      const updated = sqlite.prepare('SELECT * FROM email_variations WHERE organization_id = ? AND id = ?').get(organizationId, variationId) as Record<string, unknown>;
      selectedVar = mapVariationRow(updated);
    }

    if (selectedVar) {
      await this.syncPendingScheduledEmailFromVariation(organizationId, selectedVar, { allowApprovedOverride: true });
    }
    return selectedVar;
  },

  async syncPendingScheduledEmailFromVariation(
    organizationId: string,
    variation: EmailVariation,
    options?: { allowApprovedOverride?: boolean }
  ): Promise<void> {
    const now = nowIso();
    const allowApprovedOverride = Boolean(options?.allowApprovedOverride);
    const patch = {
      subject: variation.subject,
      body: variation.body,
      variant_code: variation.variant_code,
      framework_name: variation.angle_name || '',
      quality_score: variation.score,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('scheduled_emails')
        .update(patch)
        .eq('organization_id', organizationId)
        .eq('campaign_lead_id', variation.campaign_lead_id)
        .eq('step_number', variation.step_number)
        .eq('status', 'pending');
      if (!allowApprovedOverride) {
        query = query.neq('approval_status', 'approved');
      }
      await query;
      return;
    }
    sqlite
      .prepare(
        allowApprovedOverride
          ? `UPDATE scheduled_emails
             SET subject = ?, body = ?, variant_code = ?, framework_name = ?, quality_score = ?, updated_at = ?
             WHERE organization_id = ? AND campaign_lead_id = ? AND step_number = ? AND status = 'pending'`
          : `UPDATE scheduled_emails
             SET subject = ?, body = ?, variant_code = ?, framework_name = ?, quality_score = ?, updated_at = ?
             WHERE organization_id = ? AND campaign_lead_id = ? AND step_number = ? AND status = 'pending' AND approval_status <> 'approved'`
      )
      .run(
        patch.subject,
        patch.body,
        patch.variant_code,
        patch.framework_name,
        patch.quality_score,
        patch.updated_at,
        organizationId,
        variation.campaign_lead_id,
        variation.step_number
      );
  },

  // ===== Scheduled Emails & Events =====
  async listScheduledEmails(organizationId: string, campaignId?: string): Promise<ScheduledEmail[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let query = client
          .from('scheduled_emails')
          .select('*')
          .eq('organization_id', organizationId);
        if (campaignId) query = query.eq('campaign_id', campaignId);
        return query.order('scheduled_for_utc', { ascending: true }).order('id', { ascending: true }).range(from, to);
      });
      return rows.map(mapScheduledEmailRow);
    }
    const rows = (campaignId
      ? sqlite
          .prepare('SELECT * FROM scheduled_emails WHERE organization_id = ? AND campaign_id = ? ORDER BY scheduled_for_utc ASC')
          .all(organizationId, campaignId)
      : sqlite
          .prepare('SELECT * FROM scheduled_emails WHERE organization_id = ? ORDER BY scheduled_for_utc ASC')
          .all(organizationId)) as Array<Record<string, unknown>>;
    return rows.map(mapScheduledEmailRow);
  },

  async listScheduledEmailsForCampaignLead(organizationId: string, campaignLeadId: string): Promise<ScheduledEmail[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('scheduled_emails')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_lead_id', campaignLeadId)
        .order('step_number', { ascending: true });
      if (error) throw new Error(error.message);
      return ((data || []) as Array<Record<string, unknown>>).map(mapScheduledEmailRow);
    }
    const rows = sqlite
      .prepare('SELECT * FROM scheduled_emails WHERE organization_id = ? AND campaign_lead_id = ? ORDER BY step_number ASC')
      .all(organizationId, campaignLeadId) as Array<Record<string, unknown>>;
    return rows.map(mapScheduledEmailRow);
  },

  async listScheduledEmailsByIds(organizationId: string, ids: string[]): Promise<ScheduledEmail[]> {
    const cleanIds = Array.from(new Set(ids.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const batches = await runInBatches(chunkArray(cleanIds, 200), 5, async (chunk) => {
        const { data, error } = await client
          .from('scheduled_emails')
          .select('*')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        return ((data || []) as Array<Record<string, unknown>>).map(mapScheduledEmailRow);
      });
      return batches.flat();
    }
    const results: ScheduledEmail[] = [];
    for (const chunk of chunkArray(cleanIds, 400)) {
      const placeholders = chunk.map(() => '?').join(',');
      const rows = sqlite
        .prepare(`SELECT * FROM scheduled_emails WHERE organization_id = ? AND id IN (${placeholders})`)
        .all(organizationId, ...chunk) as Array<Record<string, unknown>>;
      results.push(...rows.map(mapScheduledEmailRow));
    }
    return results;
  },

  async createScheduledEmail(
    input: Omit<
      ScheduledEmail,
      | 'id'
      | 'created_at'
      | 'updated_at'
      | 'approval_status'
      | 'approved_by'
      | 'approved_at'
      | 'quality_score'
      | 'selection_reason'
      | 'sent_snapshot'
    > &
      Partial<
        Pick<
          ScheduledEmail,
          'approval_status' | 'approved_by' | 'approved_at' | 'quality_score' | 'selection_reason' | 'sent_snapshot'
        >
      >
  ): Promise<ScheduledEmail | null> {
    const now = nowIso();
    const rec: ScheduledEmail = {
      id: newId(),
      ...input,
      variant_code: normalizeVariantCode(input.variant_code, 1),
      framework_name: input.framework_name || '',
      approval_status: input.approval_status || 'approved',
      approved_by: input.approved_by !== undefined ? input.approved_by : 'ai_autonomous',
      approved_at: input.approved_at !== undefined ? input.approved_at : now,
      quality_score: Number(input.quality_score || 0),
      selection_reason: input.selection_reason || '',
      sent_snapshot: input.sent_snapshot ?? null,
      created_at: now,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: existing } = await supabaseClient
        .from('scheduled_emails')
        .select('id, status')
        .eq('idempotency_key', rec.idempotency_key)
        .maybeSingle();
      if (existing) {
        const st = String((existing as { status?: string }).status || '');
        if (!['failed', 'cancelled'].includes(st)) {
          return null;
        }
        const archivedKey = `${rec.idempotency_key}:superseded:${Date.now()}:${newId().slice(0, 6)}`;
        await supabaseClient
          .from('scheduled_emails')
          .update({ idempotency_key: archivedKey, updated_at: now })
          .eq('id', (existing as { id: string }).id);
      }
      const { error } = await supabaseClient.from('scheduled_emails').insert(rec);
      if (error) return null;
      return rec;
    }
    const existing = sqlite
      .prepare('SELECT id, status FROM scheduled_emails WHERE idempotency_key = ?')
      .get(rec.idempotency_key) as { id: string; status: string } | undefined;
    if (existing) {
      if (!['failed', 'cancelled'].includes(existing.status)) {
        return null;
      }
      const archivedKey = `${rec.idempotency_key}:superseded:${Date.now()}:${newId().slice(0, 6)}`;
      sqlite
        .prepare('UPDATE scheduled_emails SET idempotency_key = ?, updated_at = ? WHERE id = ?')
        .run(archivedKey, now, existing.id);
    }
    sqlite
      .prepare(
        `INSERT INTO scheduled_emails (id, organization_id, campaign_id, campaign_lead_id, lead_id, mailbox_id, step_number, variant_code, framework_name, subject, body, scheduled_for_utc, status, approval_status, approved_by, approved_at, quality_score, selection_reason, sent_snapshot, idempotency_key, unsubscribe_token, retry_count, next_retry_at, last_error, message_id, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.campaign_id,
        rec.campaign_lead_id,
        rec.lead_id,
        rec.mailbox_id,
        rec.step_number,
        rec.variant_code,
        rec.framework_name,
        rec.subject,
        rec.body,
        rec.scheduled_for_utc,
        rec.status,
        rec.approval_status,
        rec.approved_by,
        rec.approved_at,
        rec.quality_score,
        rec.selection_reason,
        rec.sent_snapshot ? JSON.stringify(rec.sent_snapshot) : null,
        rec.idempotency_key,
        rec.unsubscribe_token,
        rec.retry_count,
        rec.next_retry_at,
        rec.last_error,
        rec.message_id,
        rec.sent_at,
        rec.created_at,
        rec.updated_at
      );
    return rec;
  },

  async listScheduledSlotUsage(organizationId: string): Promise<
    Array<{
      id: string;
      campaign_id: string;
      mailbox_id: string | null;
      status: string;
      approval_status: string;
      scheduled_for_utc: string;
      sent_at: string | null;
    }>
  > {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      return fetchAllSupabaseRows<{
        id: string;
        campaign_id: string;
        mailbox_id: string | null;
        status: string;
        approval_status: string;
        scheduled_for_utc: string;
        sent_at: string | null;
      }>((from, to) =>
        client
          .from('scheduled_emails')
          .select('id, campaign_id, mailbox_id, status, approval_status, scheduled_for_utc, sent_at')
          .eq('organization_id', organizationId)
          .in('status', ['pending', 'processing', 'sent'])
          .range(from, to)
      );
    }
    return sqlite
      .prepare(
        `SELECT id, campaign_id, mailbox_id, status, approval_status, scheduled_for_utc, sent_at
         FROM scheduled_emails
         WHERE organization_id = ? AND status IN ('pending', 'processing', 'sent')`
      )
      .all(organizationId) as Array<{
      id: string;
      campaign_id: string;
      mailbox_id: string | null;
      status: string;
      approval_status: string;
      scheduled_for_utc: string;
      sent_at: string | null;
    }>;
  },

  async listDueScheduledEmails(nowUtc: string): Promise<ScheduledEmail[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: activeCampaigns, error: campErr } = await supabaseClient
        .from('campaigns')
        .select('*')
        .eq('status', 'active');
      if (campErr) throw new Error(campErr.message);
      const nonArchivedActive = (activeCampaigns || []).filter((c) => !(c as { archived_at?: string | null }).archived_at);
      const activeIds = nonArchivedActive.map((c) => String((c as { id: string }).id));
      if (activeIds.length === 0) return [];
      const priorityMap = new Map<string, number>(
        nonArchivedActive.map((c) => [String((c as { id: string }).id), Number((c as { priority?: number }).priority ?? 5)])
      );
      const { data } = await supabaseClient
        .from('scheduled_emails')
        .select('*')
        .eq('status', 'pending')
        .eq('approval_status', 'approved')
        .in('campaign_id', activeIds)
        .lte('scheduled_for_utc', nowUtc)
        .order('scheduled_for_utc', { ascending: true })
        .limit(50);
      return (data || [])
        .map((r) => mapScheduledEmailRow(r as Record<string, unknown>))
        .sort((a, b) => {
          const pa = priorityMap.get(a.campaign_id) ?? 5;
          const pb = priorityMap.get(b.campaign_id) ?? 5;
          if (pb !== pa) return pb - pa;
          return a.scheduled_for_utc.localeCompare(b.scheduled_for_utc);
        });
    }
    const rows = sqlite
      .prepare(
        `SELECT se.* FROM scheduled_emails se
         INNER JOIN campaigns c ON c.id = se.campaign_id
         WHERE c.status = 'active'
           AND (c.archived_at IS NULL OR c.archived_at = '')
           AND se.status = 'pending'
           AND se.approval_status = 'approved'
           AND se.scheduled_for_utc <= ?
         ORDER BY COALESCE(c.priority, 5) DESC, se.scheduled_for_utc ASC LIMIT 50`
      )
      .all(nowUtc) as Array<Record<string, unknown>>;
    return rows.map(mapScheduledEmailRow);
  },

  async claimScheduledEmail(id: string): Promise<boolean> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('scheduled_emails')
        .update({ status: 'processing', updated_at: now })
        .eq('id', id)
        .eq('status', 'pending')
        .eq('approval_status', 'approved')
        .select('id');
      return Array.isArray(data) && data.length > 0;
    }
    const info = sqlite
      .prepare("UPDATE scheduled_emails SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending' AND approval_status = 'approved'")
      .run(now, id);
    return info.changes > 0;
  },

  async updateScheduledEmail(id: string, patch: Partial<ScheduledEmail>): Promise<void> {
    const now = nowIso();
    const existingRow = await this.findScheduledEmailById(id);
    if (!existingRow) return;

    // Immutable Sent Snapshot protection: once sent, never mutate delivered content or snapshot
    const safePatch: Partial<ScheduledEmail> =
      existingRow.status === 'sent'
        ? patch.last_error !== undefined
          ? { last_error: patch.last_error }
          : {}
        : patch;

    if (existingRow.status === 'sent' && Object.keys(safePatch).length === 0) {
      return;
    }

    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('scheduled_emails')
        .update({ ...safePatch, updated_at: now })
        .eq('id', id);
      return;
    }
    const m = { ...existingRow, ...safePatch, updated_at: now };
    sqlite
      .prepare(
        `UPDATE scheduled_emails SET mailbox_id=?, subject=?, body=?, scheduled_for_utc=?, status=?, approval_status=?, approved_by=?, approved_at=?, quality_score=?, selection_reason=?, sent_snapshot=?, retry_count=?, next_retry_at=?, last_error=?, message_id=?, sent_at=?, updated_at=?
         WHERE id=?`
      )
      .run(
        m.mailbox_id,
        m.subject,
        m.body,
        m.scheduled_for_utc,
        m.status,
        m.approval_status,
        m.approved_by,
        m.approved_at,
        m.quality_score,
        m.selection_reason,
        m.sent_snapshot ? JSON.stringify(m.sent_snapshot) : null,
        m.retry_count,
        m.next_retry_at,
        m.last_error,
        m.message_id,
        m.sent_at,
        m.updated_at,
        id
      );
  },

  async cancelPendingEmailsForLead(organizationId: string, leadId: string, campaignId?: string): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('scheduled_emails')
        .update({ status: 'cancelled', updated_at: now })
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .eq('status', 'pending');
      if (campaignId) query = query.eq('campaign_id', campaignId);
      await query;
      return;
    }
    if (campaignId) {
      sqlite
        .prepare("UPDATE scheduled_emails SET status = 'cancelled', updated_at = ? WHERE organization_id = ? AND lead_id = ? AND campaign_id = ? AND status = 'pending'")
        .run(now, organizationId, leadId, campaignId);
    } else {
      sqlite
        .prepare("UPDATE scheduled_emails SET status = 'cancelled', updated_at = ? WHERE organization_id = ? AND lead_id = ? AND status = 'pending'")
        .run(now, organizationId, leadId);
    }
  },

  async cancelPendingEmailsForCampaign(organizationId: string, campaignId: string): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('scheduled_emails')
        .update({ status: 'cancelled', updated_at: now })
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .eq('status', 'pending');
      return;
    }
    sqlite
      .prepare("UPDATE scheduled_emails SET status = 'cancelled', updated_at = ? WHERE organization_id = ? AND campaign_id = ? AND status = 'pending'")
      .run(now, organizationId, campaignId);
  },

  async findScheduledEmailByUnsubscribeToken(token: string): Promise<ScheduledEmail | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('scheduled_emails')
        .select('*')
        .eq('unsubscribe_token', token)
        .maybeSingle();
      return data ? mapScheduledEmailRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM scheduled_emails WHERE unsubscribe_token = ?')
      .get(token) as Record<string, unknown> | undefined;
    return row ? mapScheduledEmailRow(row) : null;
  },

  async findScheduledEmailById(id: string): Promise<ScheduledEmail | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient.from('scheduled_emails').select('*').eq('id', id).maybeSingle();
      return data ? mapScheduledEmailRow(data as Record<string, unknown>) : null;
    }
    const row = sqlite.prepare('SELECT * FROM scheduled_emails WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapScheduledEmailRow(row) : null;
  },

  async findScheduledEmailByMessageIdGlobal(messageId: string): Promise<ScheduledEmail | null> {
    const raw = String(messageId || '').trim();
    if (!raw) return null;
    const stripped = raw.replace(/^<+|>+$/g, '').trim();
    const candidates = Array.from(new Set([raw, stripped, `<${stripped}>`].filter(Boolean)));
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('scheduled_emails')
        .select('*')
        .in('message_id', candidates)
        .order('sent_at', { ascending: false })
        .limit(1);
      return data && data.length > 0 ? mapScheduledEmailRow(data[0] as Record<string, unknown>) : null;
    }
    const placeholders = candidates.map(() => '?').join(',');
    const row = sqlite
      .prepare(
        `SELECT * FROM scheduled_emails WHERE message_id IN (${placeholders}) ORDER BY sent_at DESC LIMIT 1`
      )
      .get(...candidates) as Record<string, unknown> | undefined;
    return row ? mapScheduledEmailRow(row) : null;
  },

  async findLeadsByEmailGlobal(email: string): Promise<Lead[]> {
    const norm = String(email || '').trim().toLowerCase();
    if (!norm) return [];
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient.from('leads').select('*').eq('email', norm).limit(10);
      return (data || []).map((r) => mapLeadRow(r as Record<string, unknown>));
    }
    const rows = sqlite.prepare('SELECT * FROM leads WHERE lower(email) = ? LIMIT 10').all(norm) as Array<
      Record<string, unknown>
    >;
    return rows.map(mapLeadRow);
  },

  async findScheduledEmailByThreadHeaders(
    organizationId: string,
    input: {
      inReplyTo?: string;
      references?: string[];
      leadId?: string | null;
      mailboxId?: string | null;
      subject?: string;
    }
  ): Promise<ScheduledEmail | null> {
    const rawIds: string[] = [];
    if (input.inReplyTo) rawIds.push(input.inReplyTo);
    if (Array.isArray(input.references)) rawIds.push(...input.references);
    const candidates = Array.from(
      new Set(
        rawIds
          .flatMap((v) => String(v || '').split(/\s+/))
          .map((v) => v.trim())
          .filter(Boolean)
          .flatMap((v) => {
            const stripped = v.replace(/^<+|>+$/g, '').trim();
            return stripped ? [v, stripped, `<${stripped}>`] : [];
          })
      )
    );

    if (candidates.length > 0) {
      if (supabaseClient && activeDriver === 'supabase') {
        const { data } = await supabaseClient
          .from('scheduled_emails')
          .select('*')
          .eq('organization_id', organizationId)
          .in('message_id', candidates)
          .order('sent_at', { ascending: false })
          .limit(1);
        if (data && data.length > 0) return mapScheduledEmailRow(data[0] as Record<string, unknown>);
      } else {
        const placeholders = candidates.map(() => '?').join(',');
        const row = sqlite
          .prepare(
            `SELECT * FROM scheduled_emails
             WHERE organization_id = ? AND message_id IN (${placeholders})
             ORDER BY sent_at DESC LIMIT 1`
          )
          .get(organizationId, ...candidates) as Record<string, unknown> | undefined;
        if (row) return mapScheduledEmailRow(row);
      }
    }

    if (input.leadId) {
      const stripSubj = (s: string) => s.replace(/^(re|fwd?):\s*/gi, '').trim().toLowerCase();
      const targetSubj = input.subject ? stripSubj(input.subject) : '';
      const leadEmails = await this.listScheduledEmails(organizationId);
      const sentForLead = leadEmails
        .filter((s) => s.lead_id === input.leadId && s.status === 'sent')
        .sort((a, b) => (b.sent_at || b.created_at).localeCompare(a.sent_at || a.created_at));
      if (sentForLead.length > 0) {
        if (targetSubj) {
          const exactSubj = sentForLead.find((s) => stripSubj(s.subject) === targetSubj);
          if (exactSubj) return exactSubj;
        }
        if (input.mailboxId) {
          const byMb = sentForLead.find((s) => s.mailbox_id === input.mailboxId);
          if (byMb) return byMb;
        }
        return sentForLead[0];
      }
    }
    return null;
  },

  async createTrackedLink(input: {
    organization_id: string;
    scheduled_email_id: string;
    campaign_id: string | null;
    lead_id: string | null;
    token_hash: string;
    destination_url: string;
  }): Promise<TrackedLink> {
    const rec: TrackedLink = {
      id: newId(),
      ...input,
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('tracked_links').insert(rec);
      if (error) {
        const { data: existing } = await supabaseClient
          .from('tracked_links')
          .select('*')
          .eq('token_hash', rec.token_hash)
          .maybeSingle();
        if (existing) return existing as TrackedLink;
      }
      return rec;
    }
    const existing = sqlite
      .prepare('SELECT * FROM tracked_links WHERE token_hash = ?')
      .get(rec.token_hash) as TrackedLink | undefined;
    if (existing) return existing;
    sqlite
      .prepare(
        `INSERT INTO tracked_links (id, organization_id, scheduled_email_id, campaign_id, lead_id, token_hash, destination_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.scheduled_email_id,
        rec.campaign_id,
        rec.lead_id,
        rec.token_hash,
        rec.destination_url,
        rec.created_at
      );
    return rec;
  },

  async getTrackedLinkByTokenHash(tokenHash: string): Promise<TrackedLink | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('tracked_links')
        .select('*')
        .eq('token_hash', tokenHash)
        .maybeSingle();
      return (data as TrackedLink) || null;
    }
    const row = sqlite
      .prepare('SELECT * FROM tracked_links WHERE token_hash = ?')
      .get(tokenHash) as TrackedLink | undefined;
    return row || null;
  },

  async listEmailsWithContext(
    organizationId: string,
    filters?: { campaignId?: string; status?: string; approvalStatus?: string; leadId?: string }
  ): Promise<EmailHistoryItem[]> {
    const [scheduled, campaigns, mailboxes] = await Promise.all([
      this.listScheduledEmails(organizationId, filters?.campaignId),
      this.listCampaigns(organizationId, { archived: 'all' }),
      this.listMailboxes(organizationId),
    ]);
    const filteredScheduled = scheduled.filter((s) => {
      if (filters?.status && s.status !== filters.status) return false;
      if (filters?.approvalStatus && s.approval_status !== filters.approvalStatus) return false;
      if (filters?.leadId && s.lead_id !== filters.leadId) return false;
      return true;
    });
    const neededLeadIds = Array.from(new Set(filteredScheduled.map((s) => s.lead_id).filter(Boolean)));
    const leads = await this.listLeadsByIds(organizationId, neededLeadIds);
    const leadMap = new Map(leads.map((l) => [l.id, l]));
    const campMap = new Map(campaigns.map((c) => [c.id, c]));
    const mbMap = new Map(mailboxes.map((m) => [m.id, m]));

    return filteredScheduled
      .sort((a, b) => (b.sent_at || b.scheduled_for_utc).localeCompare(a.sent_at || a.scheduled_for_utc))
      .map((s) => {
        const l = leadMap.get(s.lead_id);
        const c = campMap.get(s.campaign_id);
        const m = s.mailbox_id ? mbMap.get(s.mailbox_id) : undefined;
        const leadName = l ? `${l.first_name} ${l.last_name}`.trim() || l.email : 'Unknown Prospect';
        return {
          ...s,
          lead_name: leadName,
          lead_email: l?.email || '',
          company_name: l?.company_name || '',
          campaign_name: c?.name || 'Unknown Campaign',
          mailbox_email: s.sent_snapshot?.mailbox_email || m?.email || '',
        };
      });
  },

  async queryCampaignLeadsPaginated(
    organizationId: string,
    campaignId: string,
    options?: {
      page?: number;
      pageSize?: number;
      search?: string;
      stageFilter?: string;
      researchFilter?: string;
      replyFilter?: string;
    }
  ): Promise<PaginatedCampaignLeadsResponse> {
    const q = (options?.search || '').trim().toLowerCase();
    const stageFilter = (options?.stageFilter || 'all').trim();
    const researchFilter = (options?.researchFilter || 'all').trim();
    const replyFilter = (options?.replyFilter || 'all').trim();
    const pageSize = Math.max(1, Math.min(200, Number(options?.pageSize || 25)));
    const requestedPage = Math.max(1, Number(options?.page || 1));

    // Fast DB-level path when we do not need cross-table search or research status filtering
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      if (!q && researchFilter === 'all') {
        const buildQuery = (withCount: boolean) => {
          let query = client
            .from('campaign_leads')
            .select('*', withCount ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId)
            .eq('campaign_id', campaignId);

          if (stageFilter !== 'all') {
            if (stageFilter === 'queued_or_waiting') {
              query = query.in('status', ['queued', 'waiting_eligibility', 'copy_generating']);
            } else {
              query = query.eq('status', stageFilter);
            }
          }
          if (replyFilter === 'replied') {
            query = query.eq('status', 'replied');
          } else if (replyFilter === 'not_replied') {
            query = query.neq('status', 'replied');
          }
          return query.order('created_at', { ascending: false }).order('id', { ascending: true });
        };

        const offset = (requestedPage - 1) * pageSize;
        let { data, count, error } = await buildQuery(true).range(offset, offset + pageSize - 1);
        if (error) throw new Error(error.message);

        const total = Number(count || 0);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        let page = Math.min(totalPages, requestedPage);

        if (total > 0 && (!data || data.length === 0) && requestedPage > totalPages) {
          page = totalPages;
          const clampedOffset = (page - 1) * pageSize;
          const retry = await buildQuery(false).range(clampedOffset, clampedOffset + pageSize - 1);
          if (retry.error) throw new Error(retry.error.message);
          data = retry.data;
        }

        const pageItems = ((data || []) as Array<Record<string, unknown>>).map(mapCampaignLeadRow);
        const pageLeadIds = Array.from(new Set(pageItems.map((cl) => cl.lead_id).filter(Boolean)));
        const [pageLeadRows, varMap] = await Promise.all([
          this.listLeadsByIds(organizationId, pageLeadIds),
          this.listEmailVariationsByCampaignLeadIds(
            organizationId,
            pageItems.map((cl) => cl.id)
          ),
        ]);
        const leadMap = new Map(pageLeadRows.map((l) => [l.id, l]));

        return {
          campaignLeads: pageItems.map((cl) => ({
            ...cl,
            lead: leadMap.get(cl.lead_id) || null,
            variations: varMap.get(cl.id) || [],
          })),
          total,
          page,
          pageSize,
          totalPages,
        };
      }

      // Filtered path (search or research_status): fetch only matching campaign_leads & slim lead columns, slice to 25, then hydrate full objects
      const clRowsRaw = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) => {
        let query = client
          .from('campaign_leads')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('campaign_id', campaignId);
        if (stageFilter !== 'all') {
          if (stageFilter === 'queued_or_waiting') {
            query = query.in('status', ['queued', 'waiting_eligibility', 'copy_generating']);
          } else {
            query = query.eq('status', stageFilter);
          }
        }
        if (replyFilter === 'replied') {
          query = query.eq('status', 'replied');
        } else if (replyFilter === 'not_replied') {
          query = query.neq('status', 'replied');
        }
        return query.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
      });
      const campaignLeads = clRowsRaw.map(mapCampaignLeadRow);
      const neededLeadIds = Array.from(new Set(campaignLeads.map((cl) => cl.lead_id).filter(Boolean)));
      const slimLeadMap = await this.listLeadsSlimByIds(organizationId, neededLeadIds);

      const filtered = campaignLeads.filter((cl) => {
        const lead = slimLeadMap.get(cl.lead_id) || null;
        if (researchFilter !== 'all' && (lead?.research_status || 'pending') !== researchFilter) {
          return false;
        }
        if (q) {
          const haystack = [
            lead?.first_name || '',
            lead?.last_name || '',
            lead?.email || '',
            lead?.company_name || '',
            lead?.website || '',
            cl.status,
            cl.attention_reason || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      });

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.max(1, Math.min(totalPages, requestedPage));
      const pageItems = filtered.slice((page - 1) * pageSize, page * pageSize);

      const [pageLeads, varMap] = await Promise.all([
        this.listLeadsByIds(
          organizationId,
          Array.from(new Set(pageItems.map((cl) => cl.lead_id).filter(Boolean)))
        ),
        this.listEmailVariationsByCampaignLeadIds(
          organizationId,
          pageItems.map((cl) => cl.id)
        ),
      ]);
      const fullLeadMap = new Map(pageLeads.map((l) => [l.id, l]));

      return {
        campaignLeads: pageItems.map((cl) => ({
          ...cl,
          lead: fullLeadMap.get(cl.lead_id) || null,
          variations: varMap.get(cl.id) || [],
        })),
        total,
        page,
        pageSize,
        totalPages,
      };
    }

    // SQLite indexed JOIN path
    const whereClauses: string[] = ['cl.organization_id = ?', 'cl.campaign_id = ?'];
    const params: unknown[] = [organizationId, campaignId];
    if (stageFilter !== 'all') {
      if (stageFilter === 'queued_or_waiting') {
        whereClauses.push("cl.status IN ('queued', 'waiting_eligibility', 'copy_generating')");
      } else {
        whereClauses.push('cl.status = ?');
        params.push(stageFilter);
      }
    }
    if (replyFilter === 'replied') {
      whereClauses.push("cl.status = 'replied'");
    } else if (replyFilter === 'not_replied') {
      whereClauses.push("cl.status != 'replied'");
    }
    if (researchFilter !== 'all') {
      whereClauses.push("COALESCE(l.research_status, 'pending') = ?");
      params.push(researchFilter);
    }
    if (q) {
      const like = `%${q}%`;
      whereClauses.push(
        `(LOWER(COALESCE(l.first_name, '')) LIKE ? OR LOWER(COALESCE(l.last_name, '')) LIKE ? OR LOWER(COALESCE(l.email, '')) LIKE ? OR LOWER(COALESCE(l.company_name, '')) LIKE ? OR LOWER(COALESCE(l.website, '')) LIKE ? OR LOWER(cl.status) LIKE ? OR LOWER(COALESCE(cl.attention_reason, '')) LIKE ?)`
      );
      params.push(like, like, like, like, like, like, like);
    }

    const whereSql = whereClauses.join(' AND ');
    const countRow = sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM campaign_leads cl
         LEFT JOIN leads l ON l.id = cl.lead_id AND l.organization_id = cl.organization_id
         WHERE ${whereSql}`
      )
      .get(...params) as { cnt?: number } | undefined;

    const total = Number(countRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, requestedPage));
    const offset = (page - 1) * pageSize;

    const rawPageRows = sqlite
      .prepare(
        `SELECT cl.*
         FROM campaign_leads cl
         LEFT JOIN leads l ON l.id = cl.lead_id AND l.organization_id = cl.organization_id
         WHERE ${whereSql}
         ORDER BY cl.created_at DESC, cl.id ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const pageItems = rawPageRows.map(mapCampaignLeadRow);
    const [pageLeads, varMap] = await Promise.all([
      this.listLeadsByIds(
        organizationId,
        Array.from(new Set(pageItems.map((cl) => cl.lead_id).filter(Boolean)))
      ),
      this.listEmailVariationsByCampaignLeadIds(
        organizationId,
        pageItems.map((cl) => cl.id)
      ),
    ]);
    const leadMap = new Map(pageLeads.map((l) => [l.id, l]));

    return {
      campaignLeads: pageItems.map((cl) => ({
        ...cl,
        lead: leadMap.get(cl.lead_id) || null,
        variations: varMap.get(cl.id) || [],
      })),
      total,
      page,
      pageSize,
      totalPages,
    };
  },

  async queryCampaignScheduledEmailsPaginated(
    organizationId: string,
    campaignId: string,
    options?: {
      page?: number;
      pageSize?: number;
      statusFilter?: string;
      search?: string;
    }
  ): Promise<PaginatedCampaignQueueResponse> {
    const q = (options?.search || '').trim().toLowerCase();
    const sf = (options?.statusFilter || 'all').trim();
    const pageSize = Math.max(1, Math.min(200, Number(options?.pageSize || 25)));

    type SlimQueueRow = {
      id: string;
      lead_id: string;
      mailbox_id: string | null;
      status: string;
      approval_status: string;
      scheduled_for_utc: string;
      sent_at: string | null;
      subject: string;
      variant_code: string;
      last_error: string;
    };

    const [slimRows, mailboxes] = await Promise.all([
      supabaseClient && activeDriver === 'supabase'
        ? fetchAllSupabaseRows<SlimQueueRow>((from, to) =>
            supabaseClient!
              .from('scheduled_emails')
              .select('id, lead_id, mailbox_id, status, approval_status, scheduled_for_utc, sent_at, subject, variant_code, last_error')
              .eq('organization_id', organizationId)
              .eq('campaign_id', campaignId)
              .order('scheduled_for_utc', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to)
          )
        : Promise.resolve(
            sqlite
              .prepare(
                `SELECT id, lead_id, mailbox_id, status, approval_status, scheduled_for_utc, sent_at, subject, variant_code, last_error
                 FROM scheduled_emails WHERE organization_id = ? AND campaign_id = ?`
              )
              .all(organizationId, campaignId) as SlimQueueRow[]
          ),
      this.listMailboxes(organizationId),
    ]);

    const mbMap = new Map(mailboxes.map((m) => [m.id, m.email]));
    const statusCounts = {
      all: slimRows.length,
      pending: 0,
      pending_review: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const s of slimRows) {
      if (s.status === 'pending' && s.approval_status === 'pending_review') statusCounts.pending_review += 1;
      else if (s.status === 'pending' || s.status === 'processing') statusCounts.pending += 1;
      else if (s.status === 'sent') statusCounts.sent += 1;
      else if (s.status === 'failed') statusCounts.failed += 1;
      else if (s.status === 'cancelled') statusCounts.cancelled += 1;
    }

    let slimLeadMap = new Map<
      string,
      {
        id: string;
        first_name: string;
        last_name: string;
        email: string;
        company_name: string;
      }
    >();
    if (q) {
      const allLeadIds = Array.from(new Set(slimRows.map((s) => s.lead_id).filter(Boolean)));
      slimLeadMap = await this.listLeadsSlimByIds(organizationId, allLeadIds);
    }

    const filtered = slimRows
      .filter((s) => {
        if (sf === 'pending_review') {
          if (!(s.status === 'pending' && s.approval_status === 'pending_review')) return false;
        } else if (sf === 'pending') {
          if (!((s.status === 'pending' || s.status === 'processing') && s.approval_status !== 'pending_review')) return false;
        } else if (sf !== 'all' && s.status !== sf) {
          return false;
        }
        if (q) {
          const l = slimLeadMap.get(s.lead_id);
          const hay = [
            s.subject,
            s.last_error,
            s.variant_code,
            l?.email || '',
            l?.company_name || '',
            l?.first_name || '',
            l?.last_name || '',
            mbMap.get(s.mailbox_id || '') || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.sent_at || b.scheduled_for_utc).localeCompare(a.sent_at || a.scheduled_for_utc));

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.max(1, Math.min(totalPages, Number(options?.page || 1)));
    const pageSlim = filtered.slice((page - 1) * pageSize, page * pageSize);

    const pageIds = pageSlim.map((s) => s.id);
    const pageLeadIds = Array.from(new Set(pageSlim.map((s) => s.lead_id).filter(Boolean)));

    const [fullEmailRows, pageLeads] = await Promise.all([
      this.listScheduledEmailsByIds(organizationId, pageIds),
      q ? Promise.resolve([] as Lead[]) : this.listLeadsByIds(organizationId, pageLeadIds),
    ]);
    const emailById = new Map(fullEmailRows.map((e) => [e.id, e]));
    const fullLeadMap = new Map(pageLeads.map((l) => [l.id, l]));

    return {
      scheduledEmails: pageSlim
        .map((slim) => emailById.get(slim.id))
        .filter((s): s is ScheduledEmail => Boolean(s))
        .map((s) => {
          const l = fullLeadMap.get(s.lead_id) || slimLeadMap.get(s.lead_id);
          const leadName = l ? `${l.first_name} ${l.last_name}`.trim() || l.email : '';
          return {
            ...s,
            lead_name: leadName,
            lead_email: l?.email || '',
            company_name: l?.company_name || '',
            mailbox_email: s.sent_snapshot?.mailbox_email || (s.mailbox_id ? mbMap.get(s.mailbox_id) || '' : ''),
          };
        }),
      total,
      page,
      pageSize,
      totalPages,
      statusCounts,
    };
  },

  async getLeadDetail(organizationId: string, leadId: string): Promise<LeadDetailResponse | null> {
    const lead = await this.getLead(organizationId, leadId);
    if (!lead) return null;
    const [research, leadLists, campaignLeads, campaigns, scheduledEmails, allActivity, conversations, emailEvents] = await Promise.all([
      this.getLeadResearch(organizationId, leadId),
      this.listListsForLead(organizationId, leadId),
      this.listCampaignLeadsByLead(organizationId, leadId),
      this.listCampaigns(organizationId, { archived: 'all' }),
      this.listEmailsWithContext(organizationId, { leadId }),
      this.listActivityLogs(organizationId, 300),
      this.listConversations(organizationId),
      this.listEmailEventsForLead(organizationId, leadId, 300),
    ]);
    const campMap = new Map(campaigns.map((c) => [c.id, c]));
    const varMap = await this.listEmailVariationsByCampaignLeadIds(
      organizationId,
      campaignLeads.map((cl) => cl.id)
    );
    const variations = campaignLeads.flatMap((cl) => varMap.get(cl.id) || []);
    const clIds = new Set(campaignLeads.map((cl) => cl.id));
    const emailIds = new Set(scheduledEmails.map((se) => se.id));
    const activityLogs = allActivity.filter(
      (a) => a.entity_id === leadId || clIds.has(a.entity_id) || emailIds.has(a.entity_id)
    );
    const leadConversations = conversations.filter((c) => c.lead_id === leadId);
    const conversationsWithMessages = await Promise.all(
      leadConversations.map(async (c) => ({
        ...c,
        messages: await this.listMessages(organizationId, c.id),
      }))
    );

    const timeline: LeadTimelineItem[] = [];
    timeline.push({
      id: `lead-added-${lead.id}`,
      type: 'lead_added',
      title: 'Lead added to workspace',
      detail: `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || lead.email,
      timestamp: lead.created_at,
    });
    if (research) {
      timeline.push({
        id: `research-done-${research.id}`,
        type: 'research_completed',
        title: `Research completed (${research.confidence_score}% confidence)`,
        detail: research.outreach_strategy?.angle_summary || research.company_overview.slice(0, 140),
        timestamp: research.updated_at || research.created_at,
        metadata: {
          strategy: research.outreach_strategy?.strategy_type || null,
          sufficiency: research.research_sufficiency?.status || 'sufficient',
        },
      });
    } else if (lead.research_status === 'failed') {
      timeline.push({
        id: `research-failed-${lead.id}`,
        type: 'research_failed',
        title: 'Research failed',
        detail: lead.research_error || 'Website research did not complete.',
        timestamp: lead.updated_at,
      });
    }

    const stepGenSeen = new Set<string>();
    for (const v of variations) {
      const k = `${v.campaign_lead_id}:${v.step_number}`;
      if (!stepGenSeen.has(k) && v.is_selected) {
        stepGenSeen.add(k);
        timeline.push({
          id: `gen-${v.id}`,
          type: 'email_generated',
          title: `Step ${v.step_number} draft generated (Variant ${v.variant_code}, score ${v.score}/100)`,
          detail: v.chosen_strategy ? `Strategy: ${v.chosen_strategy} — ${v.subject}` : v.subject,
          timestamp: v.created_at,
        });
      }
    }

    for (const se of scheduledEmails) {
      if (se.status === 'pending' && se.step_number > 1) {
        timeline.push({
          id: `followup-${se.id}`,
          type: 'follow_up_scheduled',
          title: `Follow-up Step ${se.step_number} scheduled`,
          detail: `Scheduled for ${se.scheduled_for_utc} — ${se.subject}`,
          timestamp: se.created_at,
        });
      }
    }

    for (const ev of emailEvents) {
      const labelMap: Record<string, string> = {
        accepted: 'Accepted by SMTP server (not guaranteed inbox delivery)',
        sent: 'Accepted / sent via SMTP',
        delivered: 'Delivery confirmed via webhook/DSN',
        opened: ev.is_automated ? 'Estimated open (likely proxy/scanner prefetch)' : 'Estimated email open (pixel)',
        clicked: 'Tracked link clicked',
        replied: 'Human reply received',
        auto_replied: 'Automated / Out-of-Office reply received',
        bounced: 'Hard bounce recorded',
        soft_bounced: 'Soft bounce recorded',
        complained: 'Spam complaint recorded',
        unsubscribed: 'Unsubscribed',
        failed: 'Send failed',
        meeting_booked: 'Meeting booked',
      };
      timeline.push({
        id: `ev-${ev.id}`,
        type: ev.event_type,
        title: `${labelMap[ev.event_type] || ev.event_type}${ev.email_step ? ` (Step ${ev.email_step})` : ''}`,
        detail:
          (typeof ev.metadata?.destination_url === 'string' && ev.metadata.destination_url) ||
          (typeof ev.metadata?.classification === 'string' && `Classified: ${ev.metadata.classification}`) ||
          (typeof ev.metadata?.reason === 'string' && ev.metadata.reason) ||
          (typeof ev.metadata?.error === 'string' && ev.metadata.error) ||
          '',
        timestamp: ev.occurred_at || ev.created_at,
        is_automated: Boolean(ev.is_automated),
        is_estimate: ev.event_type === 'opened',
        metadata: ev.metadata,
      });
    }

    for (const a of activityLogs) {
      if (a.action === 'research_started' || a.action === 'research_failed' || a.action === 'needs_attention') {
        timeline.push({
          id: `act-${a.id}`,
          type: a.action === 'research_started' ? 'research_started' : a.action === 'research_failed' ? 'research_failed' : 'note',
          title: a.action.replace(/_/g, ' '),
          detail: a.summary,
          timestamp: a.created_at,
        });
      }
    }

    timeline.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    return {
      lead,
      research,
      leadLists,
      campaignLeads: campaignLeads.map((cl) => {
        const c = campMap.get(cl.campaign_id);
        return {
          ...cl,
          campaign_name: c?.name || 'Unknown Campaign',
          campaign_status: c?.status || 'draft',
        };
      }),
      variations,
      scheduledEmails,
      activityLogs,
      emailEvents,
      timeline,
      conversations: conversationsWithMessages,
    };
  },

  async listActivityLogsForCampaign(
    organizationId: string,
    campaignId: string,
    limit = 80,
    preloaded?: { campaignLeads?: CampaignLead[]; scheduledEmails?: ScheduledEmail[] }
  ): Promise<ActivityLog[]> {
    if (!supabaseClient || activeDriver !== 'supabase') {
      const rows = sqlite
        .prepare(
          `SELECT * FROM activity_logs
           WHERE organization_id = ?
             AND (
               entity_id = ?
               OR entity_id IN (SELECT id FROM campaign_leads WHERE organization_id = ? AND campaign_id = ?)
               OR entity_id IN (SELECT id FROM scheduled_emails WHERE organization_id = ? AND campaign_id = ?)
             )
           ORDER BY created_at DESC
           LIMIT ?`
        )
        .all(organizationId, campaignId, organizationId, campaignId, organizationId, campaignId, limit) as ActivityLog[];
      return rows;
    }

    const client = supabaseClient!;
    const [campaignRes, clIds, emailIds, recentSubRes] = await Promise.all([
      client
        .from('activity_logs')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('entity_id', campaignId)
        .order('created_at', { ascending: false })
        .limit(limit),
      preloaded?.campaignLeads
        ? Promise.resolve(preloaded.campaignLeads.map((cl) => cl.id))
        : this.listCampaignLeadIds(organizationId, campaignId),
      preloaded?.scheduledEmails
        ? Promise.resolve(preloaded.scheduledEmails.map((se) => se.id))
        : fetchAllSupabaseRows<{ id: string }>((from, to) =>
            client
              .from('scheduled_emails')
              .select('id')
              .eq('organization_id', organizationId)
              .eq('campaign_id', campaignId)
              .order('created_at', { ascending: false })
              .range(from, to)
          ).then((rows) => rows.map((r) => String(r.id))),
      client
        .from('activity_logs')
        .select('*')
        .eq('organization_id', organizationId)
        .in('entity_type', ['campaign_lead', 'email'])
        .order('created_at', { ascending: false })
        .limit(Math.max(limit * 4, 240)),
    ]);

    if (campaignRes.error) throw new Error(campaignRes.error.message);

    const clIdSet = new Set(clIds);
    const seIdSet = new Set(emailIds);
    const combined = new Map<string, ActivityLog>();
    for (const row of (campaignRes.data || []) as ActivityLog[]) {
      combined.set(row.id, row);
    }
    for (const row of (recentSubRes.data || []) as ActivityLog[]) {
      if (clIdSet.has(row.entity_id) || seIdSet.has(row.entity_id)) {
        combined.set(row.id, row);
      }
    }

    // If recent window did not yield enough sub-entity logs and scheduled emails exist, query recent email IDs directly
    if (combined.size < limit && emailIds.length > 0 && emailIds.length <= 600) {
      const chunks = chunkArray(emailIds, 200);
      const emailLogs = await runInBatches(chunks, 3, async (chunk) => {
        const { data } = await client
          .from('activity_logs')
          .select('*')
          .eq('organization_id', organizationId)
          .in('entity_id', chunk)
          .order('created_at', { ascending: false })
          .limit(limit);
        return (data || []) as ActivityLog[];
      });
      for (const batch of emailLogs) {
        for (const row of batch) combined.set(row.id, row);
      }
    }

    return Array.from(combined.values())
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  },

  async getCampaignDashboardMetrics(
    organizationId: string,
    campaignId: string,
    nowDate: Date = new Date(),
    preloaded?: {
      campaign?: Campaign;
      campaignLeads?: Array<{ id: string; lead_id: string; status: string; updated_at?: string }>;
      scheduled?: Array<{
        id?: string;
        status: string;
        approval_status: string;
        scheduled_for_utc: string;
        sent_at: string | null;
        created_at?: string;
        updated_at?: string;
      }>;
      mailboxes?: Mailbox[];
      conversations?: Array<{
        id?: string;
        campaign_id: string | null;
        lead_id?: string | null;
        prospect_email?: string;
        classification: string;
        meeting_booked?: boolean | number;
        last_message_at?: string;
        created_at?: string;
      }>;
      leadStatusMap?: Map<string, Lead['research_status']>;
      leads?: Lead[];
      emailsGeneratedCount?: number;
    }
  ): Promise<CampaignMetrics | null> {
    const campaign = preloaded?.campaign || (await this.getCampaign(organizationId, campaignId));
    if (!campaign) return null;

    type SlimCampLead = { id: string; lead_id: string; status: string; updated_at?: string };
    type SlimScheduled = {
      id?: string;
      status: string;
      approval_status: string;
      scheduled_for_utc: string;
      sent_at: string | null;
      created_at?: string;
      updated_at?: string;
    };

    const [campaignLeads, scheduled, mailboxes, conversations] = await Promise.all([
      preloaded?.campaignLeads
        ? Promise.resolve(preloaded.campaignLeads)
        : supabaseClient && activeDriver === 'supabase'
        ? fetchAllSupabaseRows<SlimCampLead>((from, to) =>
            supabaseClient!
              .from('campaign_leads')
              .select('id, lead_id, status, updated_at')
              .eq('organization_id', organizationId)
              .eq('campaign_id', campaignId)
              .order('id', { ascending: true })
              .range(from, to)
          )
        : Promise.resolve(
            sqlite
              .prepare('SELECT id, lead_id, status, updated_at FROM campaign_leads WHERE organization_id = ? AND campaign_id = ?')
              .all(organizationId, campaignId) as SlimCampLead[]
          ),
      preloaded?.scheduled
        ? Promise.resolve(preloaded.scheduled)
        : supabaseClient && activeDriver === 'supabase'
        ? fetchAllSupabaseRows<SlimScheduled>((from, to) =>
            supabaseClient!
              .from('scheduled_emails')
              .select('id, status, approval_status, scheduled_for_utc, sent_at, created_at, updated_at')
              .eq('organization_id', organizationId)
              .eq('campaign_id', campaignId)
              .order('id', { ascending: true })
              .range(from, to)
          )
        : Promise.resolve(
            sqlite
              .prepare(
                'SELECT id, status, approval_status, scheduled_for_utc, sent_at, created_at, updated_at FROM scheduled_emails WHERE organization_id = ? AND campaign_id = ?'
              )
              .all(organizationId, campaignId) as SlimScheduled[]
          ),
      preloaded?.mailboxes ? Promise.resolve(preloaded.mailboxes) : this.listMailboxes(organizationId),
      preloaded?.conversations
        ? Promise.resolve(preloaded.conversations)
        : supabaseClient && activeDriver === 'supabase'
        ? supabaseClient
            .from('conversations')
            .select('id, campaign_id, lead_id, scheduled_email_id, prospect_email, classification, meeting_booked, meeting_booked_at, last_message_at, created_at')
            .eq('organization_id', organizationId)
            .eq('campaign_id', campaignId)
            .then(({ data, error }) => {
              if (error) throw new Error(error.message);
              return (data || []) as Conversation[];
            })
        : Promise.resolve(
            sqlite
              .prepare(
                'SELECT id, campaign_id, lead_id, scheduled_email_id, prospect_email, classification, meeting_booked, meeting_booked_at, last_message_at, created_at FROM conversations WHERE organization_id = ? AND campaign_id = ?'
              )
              .all(organizationId, campaignId) as Conversation[]
          ),
    ]);

    const neededLeadIds = Array.from(new Set(campaignLeads.map((cl) => cl.lead_id).filter(Boolean)));
    const clIds = campaignLeads.map((cl) => cl.id);

    const resolveLeadStatusMap = async (): Promise<Map<string, Lead['research_status']>> => {
      if (preloaded?.leadStatusMap) return preloaded.leadStatusMap;
      if (preloaded?.leads) {
        return new Map(preloaded.leads.map((l) => [l.id, l.research_status]));
      }
      return this.listLeadStatusesByIds(organizationId, neededLeadIds);
    };

    const resolveEmailsGeneratedCount = async (): Promise<number> => {
      if (preloaded?.emailsGeneratedCount !== undefined) return preloaded.emailsGeneratedCount;
      if (supabaseClient && activeDriver === 'supabase') {
        const chunks = chunkArray(clIds, 250);
        const counts = await runInBatches(chunks, 5, async (chunk) => {
          const { count, error } = await supabaseClient!
            .from('email_variations')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .in('campaign_lead_id', chunk);
          if (error) throw new Error(error.message);
          return count || 0;
        });
        return counts.reduce((sum, n) => sum + n, 0);
      }
      const row = sqlite
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM email_variations ev
           INNER JOIN campaign_leads cl ON cl.id = ev.campaign_lead_id
           WHERE ev.organization_id = ? AND cl.campaign_id = ?`
        )
        .get(organizationId, campaignId) as { cnt?: number } | undefined;
      return Number(row?.cnt || 0);
    };

    const [leadStatusMap, emailsGeneratedCount, campEvents] = await Promise.all([
      resolveLeadStatusMap(),
      resolveEmailsGeneratedCount(),
      this.listEmailEventsForCampaign(organizationId, campaignId, 5000),
    ]);

    let researchCompleted = 0;
    let researchPending = 0;
    let researchFailed = 0;
    let waitingEligibility = 0;
    let waitingEmailGeneration = 0;
    let scheduledLeads = 0;
    let completedLeads = 0;
    let needsAttention = 0;
    let bouncedLeads = 0;
    let unsubscribedLeads = 0;
    let exitedOrCompleted = 0;
    let latestActivityMs = campaign.updated_at ? Date.parse(campaign.updated_at) || 0 : 0;

    for (const cl of campaignLeads) {
      const clUpdatedMs = cl.updated_at ? Date.parse(cl.updated_at) || 0 : 0;
      if (clUpdatedMs > latestActivityMs) latestActivityMs = clUpdatedMs;
      const rs = leadStatusMap.get(cl.lead_id);
      if (rs === 'completed') researchCompleted += 1;
      else if (rs === 'failed') researchFailed += 1;
      else if (rs === 'pending' || rs === 'researching') {
        researchPending += 1;
      }

      if (cl.status === 'waiting_eligibility' || cl.status === 'queued') waitingEligibility += 1;
      if (cl.status === 'queued' || cl.status === 'copy_generating') waitingEmailGeneration += 1;
      if (cl.status === 'scheduled' || cl.status === 'in_sequence') scheduledLeads += 1;
      if (cl.status === 'completed') completedLeads += 1;
      if (cl.status === 'needs_attention') needsAttention += 1;
      if (cl.status === 'bounced') bouncedLeads += 1;
      if (cl.status === 'unsubscribed') unsubscribedLeads += 1;
      if (['completed', 'replied', 'bounced', 'unsubscribed', 'suppressed'].includes(cl.status)) {
        exitedOrCompleted += 1;
      }
    }

    const todayUtc = nowDate.toISOString().slice(0, 10);
    const tomorrowStartIso = `${todayUtc}T23:59:59.999Z`;

    const aiApproved = scheduled.filter((s) => s.approval_status === 'approved').length;
    const pendingManualReview = scheduled.filter((s) => s.status === 'pending' && s.approval_status === 'pending_review').length;
    const scheduledForSending = scheduled.filter((s) => s.status === 'pending' && s.approval_status === 'approved').length;
    const emailsSent = scheduled.filter((s) => s.status === 'sent').length;
    const emailsPending = scheduled.filter((s) => s.status === 'pending' || s.status === 'processing').length;
    const sentToday = scheduled.filter((s) => s.status === 'sent' && s.sent_at && s.sent_at.slice(0, 10) === todayUtc).length;
    const queuedForTomorrow = scheduled.filter(
      (s) => s.status === 'pending' && s.scheduled_for_utc > tomorrowStartIso
    ).length;
    const failedEmails = scheduled.filter((s) => s.status === 'failed').length;

    const dailyMap = new Map<
      string,
      {
        date: string;
        sent: number;
        delivered: number;
        failed: number;
        opens: number;
        clicks: number;
        replies: number;
        positive_replies: number;
        negative_replies: number;
        meetings_booked: number;
        bounces: number;
      }
    >();
    const touchDay = (day: string) => {
      let entry = dailyMap.get(day);
      if (!entry) {
        entry = {
          date: day,
          sent: 0,
          delivered: 0,
          failed: 0,
          opens: 0,
          clicks: 0,
          replies: 0,
          positive_replies: 0,
          negative_replies: 0,
          meetings_booked: 0,
          bounces: 0,
        };
        dailyMap.set(day, entry);
      }
      return entry;
    };

    const sentLeadSet = new Set<string>();
    const scheduledToLeadMap = new Map<string, string>();
    for (const s of scheduled) {
      const sAny = s as { id?: string; lead_id?: string; status: string; sent_at: string | null; updated_at?: string; created_at?: string; scheduled_for_utc: string };
      if (sAny.id && sAny.lead_id) scheduledToLeadMap.set(sAny.id, sAny.lead_id);
      const seTs = s.sent_at || s.updated_at || s.created_at;
      const seMs = seTs ? Date.parse(seTs) || 0 : 0;
      if (seMs > latestActivityMs) latestActivityMs = seMs;
      if (s.status === 'sent') {
        if (sAny.lead_id) sentLeadSet.add(sAny.lead_id);
        if (s.sent_at) touchDay(s.sent_at.slice(0, 10)).sent += 1;
      } else if (s.status === 'failed') {
        const failDay = (s.updated_at || s.scheduled_for_utc || s.created_at || todayUtc).slice(0, 10);
        touchDay(failDay).failed += 1;
      }
    }

    const acceptedKeys = new Set<string>();
    const deliveredKeys = new Set<string>();
    const deliveredLeadSet = new Set<string>();
    const openKeys = new Set<string>();
    const clickKeys = new Set<string>();
    const hardBounceKeys = new Set<string>();
    const hardBounceLeadSet = new Set<string>();
    const softBounceKeys = new Set<string>();
    const complaintKeys = new Set<string>();
    const meetingEventLeadOrConvSet = new Set<string>();
    let totalOpens = 0;
    let totalClicks = 0;
    let autoRepliesOoo = 0;
    const humanReplyLeads = new Set<string>();

    for (const ev of campEvents) {
      const key = ev.scheduled_email_id || ev.lead_id || ev.id;
      const evLeadId = ev.lead_id || (ev.scheduled_email_id ? scheduledToLeadMap.get(ev.scheduled_email_id) : undefined);
      const evDay = (ev.occurred_at || ev.created_at || todayUtc).slice(0, 10);
      if (ev.event_type === 'accepted' || ev.event_type === 'sent') {
        acceptedKeys.add(key);
        if (evLeadId) sentLeadSet.add(evLeadId);
      }
      if (ev.event_type === 'delivered') {
        deliveredKeys.add(key);
        if (evLeadId) deliveredLeadSet.add(evLeadId);
        touchDay(evDay).delivered += 1;
      }
      if (ev.event_type === 'opened') {
        totalOpens += 1;
        openKeys.add(key);
        touchDay(evDay).opens += 1;
      }
      if (ev.event_type === 'clicked') {
        totalClicks += 1;
        clickKeys.add(key);
        touchDay(evDay).clicks += 1;
      }
      if (ev.event_type === 'bounced') {
        hardBounceKeys.add(key);
        if (evLeadId) hardBounceLeadSet.add(evLeadId);
        touchDay(evDay).bounces += 1;
      }
      if (ev.event_type === 'soft_bounced') softBounceKeys.add(key);
      if (ev.event_type === 'complained') complaintKeys.add(key);
      if (ev.event_type === 'auto_replied') autoRepliesOoo += 1;
      if (ev.event_type === 'replied' && !ev.is_automated && evLeadId) humanReplyLeads.add(evLeadId);
      if (ev.event_type === 'meeting_booked') {
        const convRef = typeof ev.metadata?.conversation_id === 'string' ? ev.metadata.conversation_id : '';
        meetingEventLeadOrConvSet.add(convRef || evLeadId || ev.id);
        touchDay(evDay).meetings_booked += 1;
      }
    }

    const assignedMailboxes = mailboxes.filter(
      (m) => m.is_enabled && m.health_status !== 'error' && m.health_status !== 'disabled' && (campaign.mailbox_ids.length === 0 || campaign.mailbox_ids.includes(m.id))
    );
    const mailboxRemainingSum = assignedMailboxes.reduce((sum, m) => {
      const sentForDate = m.last_reset_date === todayUtc ? m.sent_today : 0;
      return sum + Math.max(0, m.daily_limit - sentForDate);
    }, 0);
    const campaignRemaining = Math.max(0, campaign.daily_limit - sentToday);
    const remainingDailyCapacity = assignedMailboxes.length > 0 ? Math.min(campaignRemaining, mailboxRemainingSum) : 0;

    const campAllConvs = conversations.filter((c) => c.campaign_id === campaignId);
    const campConvs = campAllConvs.filter((c) => !['Bounce', 'Out of office'].includes(c.classification));
    const oooConvsCount = campAllConvs.filter((c) => c.classification === 'Out of office').length;
    const positiveConvKeys = new Set<string>();
    const negativeConvKeys = new Set<string>();
    const neutralConvKeys = new Set<string>();
    const bookedConvSet = new Set<string>();

    for (const c of campConvs) {
      const convDay = (c.last_message_at || c.created_at || todayUtc).slice(0, 10);
      const dayBucket = touchDay(convDay);
      dayBucket.replies += 1;
      const recipientKey = c.lead_id || c.prospect_email || c.id || `${convDay}-${campConvs.indexOf(c)}`;
      humanReplyLeads.add(recipientKey);
      if (['Interested', 'Positive', 'Meeting request'].includes(c.classification)) {
        positiveConvKeys.add(recipientKey);
        dayBucket.positive_replies += 1;
      } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(c.classification)) {
        negativeConvKeys.add(recipientKey);
        dayBucket.negative_replies += 1;
      } else {
        neutralConvKeys.add(recipientKey);
      }
      if (c.meeting_booked) {
        bookedConvSet.add(c.id || recipientKey);
      }
      const convMs = c.last_message_at ? Date.parse(c.last_message_at) || 0 : 0;
      if (convMs > latestActivityMs) latestActivityMs = convMs;
    }

    const emailsAccepted = Math.max(emailsSent, acceptedKeys.size);
    const confirmedDelivered = deliveredKeys.size;
    const hardBouncesTotal = Math.max(bouncedLeads, hardBounceKeys.size);
    const eligibleDeliveredEmails = Math.max(confirmedDelivered, Math.max(0, emailsAccepted - hardBouncesTotal));
    const nonBouncedSentRecipients = Array.from(sentLeadSet).filter((lid) => !hardBounceLeadSet.has(lid)).length;
    const eligibleDeliveredRecipients = Math.max(
      deliveredLeadSet.size,
      nonBouncedSentRecipients > 0 ? nonBouncedSentRecipients : Math.max(0, Math.min(campaignLeads.length, emailsAccepted) - hardBounceLeadSet.size)
    );

    const humanRepliesCount = Math.max(campConvs.length, humanReplyLeads.size);
    const interestedProspects = positiveConvKeys.size;
    const negativeRepliesCount = negativeConvKeys.size;
    const neutralRepliesCount = neutralConvKeys.size;
    const meetingsBookedCount = new Set([...bookedConvSet, ...meetingEventLeadOrConvSet]).size;
    const oooCount = Math.max(oooConvsCount, autoRepliesOoo);

    const dailyStats = Array.from(dailyMap.values())
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 14);

    return {
      total_leads: campaignLeads.length,
      research_completed: researchCompleted,
      research_pending: researchPending,
      research_failed: researchFailed,
      waiting_for_eligibility: waitingEligibility,
      waiting_email_generation: waitingEmailGeneration,
      scheduled_leads: scheduledLeads,
      completed_leads: completedLeads,
      completion_pct: campaignLeads.length > 0 ? Math.round((exitedOrCompleted / campaignLeads.length) * 100) : 0,
      needs_attention: needsAttention,
      emails_generated: emailsGeneratedCount,
      ai_approved: aiApproved,
      pending_manual_review: pendingManualReview,
      scheduled_for_sending: scheduledForSending,
      emails_sent: emailsSent,
      emails_accepted: emailsAccepted,
      emails_delivered_confirmed: confirmedDelivered,
      emails_pending: emailsPending,
      sent_today: sentToday,
      remaining_daily_capacity: remainingDailyCapacity,
      queued_for_tomorrow: queuedForTomorrow,
      failed_emails: failedEmails,
      bounced_emails: hardBouncesTotal,
      hard_bounces: hardBouncesTotal,
      soft_bounces: softBounceKeys.size,
      spam_complaints: complaintKeys.size,
      unsubscribed_emails: unsubscribedLeads,
      unique_opens_estimated: openKeys.size,
      total_opens: totalOpens,
      open_rate_estimated:
        eligibleDeliveredEmails > 0 ? Number(((openKeys.size / eligibleDeliveredEmails) * 100).toFixed(1)) : 0,
      unique_clicks: clickKeys.size,
      total_clicks: totalClicks,
      click_rate:
        eligibleDeliveredEmails > 0 ? Number(((clickKeys.size / eligibleDeliveredEmails) * 100).toFixed(1)) : 0,
      human_replies: humanRepliesCount,
      auto_replies_ooo: oooCount,
      replies: humanRepliesCount,
      interested_prospects: interestedProspects,
      negative_replies: negativeRepliesCount,
      neutral_replies: neutralRepliesCount,
      meetings_booked: meetingsBookedCount,
      eligible_delivered_recipients: eligibleDeliveredRecipients,
      delivery_rate: emailsAccepted > 0 ? Number(((confirmedDelivered / emailsAccepted) * 100).toFixed(1)) : 0,
      bounce_rate: emailsAccepted > 0 ? Number(((hardBouncesTotal / emailsAccepted) * 100).toFixed(1)) : 0,
      reply_rate:
        eligibleDeliveredRecipients > 0 ? Number(((humanRepliesCount / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0,
      positive_reply_rate:
        eligibleDeliveredRecipients > 0 ? Number(((interestedProspects / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0,
      meeting_booking_rate:
        eligibleDeliveredRecipients > 0 ? Number(((meetingsBookedCount / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0,
      open_tracking_disclaimer:
        'Open counts and open rates are estimates. Apple MPP, proxy image caching, scanners, and blocked images can inflate or hide opens.',
      last_activity_at: latestActivityMs > 0 ? new Date(latestActivityMs).toISOString() : campaign.updated_at || campaign.created_at,
      daily_stats: dailyStats,
    };
  },

  async getCampaignDetailedAnalytics(
    organizationId: string,
    campaignId: string,
    dateRange?: AnalyticsDateRangeInfo
  ): Promise<CampaignDetailedAnalytics | null> {
    const campaign = await this.getCampaign(organizationId, campaignId);
    if (!campaign) return null;

    const [campaignLeads, allScheduled, allEvents, conversations] = await Promise.all([
      this.listCampaignLeads(organizationId, campaignId),
      this.listScheduledEmails(organizationId, campaignId),
      this.listEmailEventsForCampaign(organizationId, campaignId, 8000),
      this.listConversations(organizationId),
    ]);

    const inRange = (iso: string | null | undefined): boolean => {
      if (!dateRange || (!dateRange.startIso && !dateRange.endIso)) return true;
      if (!iso) return false;
      if (dateRange.startIso && iso < dateRange.startIso) return false;
      if (dateRange.endIso && iso > dateRange.endIso) return false;
      return true;
    };

    const scheduled = allScheduled.filter((s) => {
      if (!dateRange || (!dateRange.startIso && !dateRange.endIso)) return true;
      const ts = s.status === 'sent' ? s.sent_at || s.updated_at : s.status === 'pending' ? s.scheduled_for_utc : s.updated_at || s.created_at;
      return inRange(ts);
    });
    const events = allEvents.filter((e) => inRange(e.occurred_at || e.created_at));

    const neededLeadIds = Array.from(new Set(allScheduled.map((s) => s.lead_id).filter(Boolean)));
    const leadRows = await this.listLeadsByIds(organizationId, neededLeadIds);
    const leadMap = new Map(leadRows.map((l) => [l.id, l]));
    const campConvs = conversations.filter(
      (c) => c.campaign_id === campaignId && inRange(c.last_message_at || c.created_at)
    );

    const eventsByEmail = new Map<string, EmailEvent[]>();
    for (const ev of events) {
      if (ev.scheduled_email_id) {
        const list = eventsByEmail.get(ev.scheduled_email_id) || [];
        list.push(ev);
        eventsByEmail.set(ev.scheduled_email_id, list);
      }
    }

    const variantPerformance = await this.getVariantPerformance(organizationId, {
      scheduled,
      events,
      conversations: campConvs,
    });

    const stepMap = new Map<
      number,
      {
        step_number: number;
        accepted: number;
        confirmedDelivered: number;
        uniqueOpensSet: Set<string>;
        totalOpens: number;
        uniqueClicksSet: Set<string>;
        totalClicks: number;
        humanRepliesSet: Set<string>;
        autoRepliesOoo: number;
        hardBouncesSet: Set<string>;
        softBouncesSet: Set<string>;
      }
    >();
    const ensureStep = (step: number) => {
      let row = stepMap.get(step);
      if (!row) {
        row = {
          step_number: step,
          accepted: 0,
          confirmedDelivered: 0,
          uniqueOpensSet: new Set(),
          totalOpens: 0,
          uniqueClicksSet: new Set(),
          totalClicks: 0,
          humanRepliesSet: new Set(),
          autoRepliesOoo: 0,
          hardBouncesSet: new Set(),
          softBouncesSet: new Set(),
        };
        stepMap.set(step, row);
      }
      return row;
    };

    const dailyMap = new Map<
      string,
      {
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
      }
    >();
    const touchDay = (day: string) => {
      let row = dailyMap.get(day);
      if (!row) {
        row = {
          date: day,
          sent: 0,
          delivered: 0,
          opens: 0,
          clicks: 0,
          replies: 0,
          positiveReplies: 0,
          negativeReplies: 0,
          bounces: 0,
          meetingsBooked: 0,
        };
        dailyMap.set(day, row);
      }
      return row;
    };

    const schedLeadMap = new Map(allScheduled.map((s) => [s.id, s.lead_id]));
    const linkAgg = new Map<string, { destination_url: string; uniqueSet: Set<string>; total_clicks: number }>();
    const deliveredSet = new Set<string>();
    const deliveredLeadSet = new Set<string>();
    const hardBounceSet = new Set<string>();
    const hardBounceLeadSet = new Set<string>();
    const softBounceSet = new Set<string>();
    const complaintSet = new Set<string>();
    const unsubSet = new Set<string>();
    const openEmailSet = new Set<string>();
    const clickEmailSet = new Set<string>();
    const humanReplyLeadSet = new Set<string>();
    const sentLeadSet = new Set<string>();
    const bookedSet = new Set<string>();
    let totalOpens = 0;
    let totalClicks = 0;
    let autoRepliesOoo = 0;

    for (const ev of events) {
      const step =
        ev.email_step ||
        (ev.scheduled_email_id ? allScheduled.find((s) => s.id === ev.scheduled_email_id)?.step_number : undefined) ||
        1;
      const st = ensureStep(step);
      const key = ev.scheduled_email_id || ev.lead_id || ev.id;
      const evLeadId = ev.lead_id || (ev.scheduled_email_id ? schedLeadMap.get(ev.scheduled_email_id) : undefined);
      const evDay = (ev.occurred_at || ev.created_at).slice(0, 10);
      if (ev.event_type === 'accepted' || ev.event_type === 'sent') {
        if (evLeadId) sentLeadSet.add(evLeadId);
        touchDay(evDay).sent += 1;
      } else if (ev.event_type === 'delivered') {
        deliveredSet.add(key);
        if (evLeadId) deliveredLeadSet.add(evLeadId);
        st.confirmedDelivered += 1;
        touchDay(evDay).delivered += 1;
      } else if (ev.event_type === 'opened') {
        totalOpens += 1;
        openEmailSet.add(key);
        st.totalOpens += 1;
        st.uniqueOpensSet.add(key);
        touchDay(evDay).opens += 1;
      } else if (ev.event_type === 'clicked') {
        totalClicks += 1;
        clickEmailSet.add(key);
        st.totalClicks += 1;
        st.uniqueClicksSet.add(key);
        touchDay(evDay).clicks += 1;
        const dest = typeof ev.metadata?.destination_url === 'string' ? ev.metadata.destination_url : '';
        if (dest) {
          const entry = linkAgg.get(dest) || { destination_url: dest, uniqueSet: new Set<string>(), total_clicks: 0 };
          entry.total_clicks += 1;
          entry.uniqueSet.add(evLeadId || key);
          linkAgg.set(dest, entry);
        }
      } else if (ev.event_type === 'bounced') {
        hardBounceSet.add(key);
        if (evLeadId) hardBounceLeadSet.add(evLeadId);
        st.hardBouncesSet.add(key);
        touchDay(evDay).bounces += 1;
      } else if (ev.event_type === 'soft_bounced') {
        softBounceSet.add(key);
        st.softBouncesSet.add(key);
      } else if (ev.event_type === 'complained') {
        complaintSet.add(key);
      } else if (ev.event_type === 'unsubscribed') {
        unsubSet.add(key);
      } else if (ev.event_type === 'auto_replied') {
        autoRepliesOoo += 1;
        st.autoRepliesOoo += 1;
      } else if (ev.event_type === 'replied' && !ev.is_automated) {
        if (evLeadId) humanReplyLeadSet.add(evLeadId);
        st.humanRepliesSet.add(evLeadId || key);
        touchDay(evDay).replies += 1;
      } else if (ev.event_type === 'meeting_booked') {
        const convRef = typeof ev.metadata?.conversation_id === 'string' ? ev.metadata.conversation_id : '';
        bookedSet.add(convRef || evLeadId || ev.id);
        touchDay(evDay).meetingsBooked += 1;
      }
    }

    const byEmail = scheduled
      .sort((a, b) => (b.sent_at || b.scheduled_for_utc).localeCompare(a.sent_at || a.scheduled_for_utc))
      .map((se) => {
        const l = leadMap.get(se.lead_id);
        const evs = eventsByEmail.get(se.id) || [];
        if (se.status === 'sent') {
          ensureStep(se.step_number).accepted += 1;
          if (se.lead_id) sentLeadSet.add(se.lead_id);
        }
        const opensTotal = evs.filter((e) => e.event_type === 'opened').length;
        const clicksTotal = evs.filter((e) => e.event_type === 'clicked').length;
        const hasDelivered = evs.some((e) => e.event_type === 'delivered');
        const hasHardBounce = evs.some((e) => e.event_type === 'bounced');
        const hasSoftBounce = evs.some((e) => e.event_type === 'soft_bounced');
        const hasComplaint = evs.some((e) => e.event_type === 'complained');
        const humanReplied = evs.some((e) => e.event_type === 'replied' && !e.is_automated);
        const autoReplied = evs.some((e) => e.event_type === 'auto_replied');
        const deliveryState: CampaignDetailedAnalytics['byEmail'][number]['delivery_state'] = hasComplaint
          ? 'complained'
          : hasHardBounce
          ? 'hard_bounced'
          : hasSoftBounce
          ? 'soft_bounced'
          : hasDelivered
          ? 'confirmed_delivered'
          : se.status === 'sent'
          ? 'accepted'
          : se.status === 'failed'
          ? 'failed'
          : se.status === 'cancelled'
          ? 'cancelled'
          : 'pending';

        return {
          scheduled_email_id: se.id,
          lead_id: se.lead_id,
          lead_name: l ? `${l.first_name} ${l.last_name}`.trim() || l.email : 'Unknown',
          lead_email: l?.email || '',
          company_name: l?.company_name || '',
          step_number: se.step_number,
          variant_code: se.variant_code,
          chosen_strategy: se.framework_name || '',
          subject: se.subject,
          status: se.status,
          delivery_state: deliveryState,
          sent_at: se.sent_at,
          opens_total: opensTotal,
          opened_unique: opensTotal > 0,
          clicks_total: clicksTotal,
          clicked_unique: clicksTotal > 0,
          human_replied: humanReplied,
          auto_replied_ooo: autoReplied,
        };
      });

    const acceptedCount = scheduled.filter((s) => s.status === 'sent').length;
    const pendingCount = scheduled.filter((s) => s.status === 'pending' || s.status === 'processing').length;
    const failedCount = scheduled.filter((s) => s.status === 'failed').length;
    const humanConvs = campConvs.filter((c) => !['Bounce', 'Out of office'].includes(c.classification));
    const positiveSet = new Set<string>();
    const negativeSet = new Set<string>();
    const neutralSet = new Set<string>();
    for (const c of humanConvs) {
      const rKey = c.lead_id || c.prospect_email || c.id;
      humanReplyLeadSet.add(rKey);
      const convDay = (c.last_message_at || c.created_at).slice(0, 10);
      if (['Interested', 'Positive', 'Meeting request'].includes(c.classification)) {
        positiveSet.add(rKey);
        touchDay(convDay).positiveReplies += 1;
      } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(c.classification)) {
        negativeSet.add(rKey);
        touchDay(convDay).negativeReplies += 1;
      } else {
        neutralSet.add(rKey);
      }
      if (c.meeting_booked) {
        bookedSet.add(c.id);
      }
    }

    const humanReplies = Math.max(humanConvs.length, humanReplyLeadSet.size);
    const positiveReplies = positiveSet.size;
    const negativeReplies = negativeSet.size;
    const neutralReplies = neutralSet.size;
    const meetingsBooked = bookedSet.size;
    const eligibleDeliveredEmails = Math.max(deliveredSet.size, Math.max(0, acceptedCount - hardBounceSet.size));
    const nonBouncedSentRecipients = Array.from(sentLeadSet).filter((lid) => !hardBounceLeadSet.has(lid)).length;
    const eligibleDeliveredRecipients = Math.max(
      deliveredLeadSet.size,
      nonBouncedSentRecipients > 0 ? nonBouncedSentRecipients : Math.max(0, acceptedCount - hardBounceSet.size)
    );

    const deliveryRate = acceptedCount > 0 ? Number(((deliveredSet.size / acceptedCount) * 100).toFixed(1)) : 0;
    const bounceRate = acceptedCount > 0 ? Number(((hardBounceSet.size / acceptedCount) * 100).toFixed(1)) : 0;
    const openRateEstimated =
      eligibleDeliveredEmails > 0 ? Number(((openEmailSet.size / eligibleDeliveredEmails) * 100).toFixed(1)) : 0;
    const clickRate =
      eligibleDeliveredEmails > 0 ? Number(((clickEmailSet.size / eligibleDeliveredEmails) * 100).toFixed(1)) : 0;
    const replyRate =
      eligibleDeliveredRecipients > 0 ? Number(((humanReplies / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;
    const positiveReplyRate =
      eligibleDeliveredRecipients > 0 ? Number(((positiveReplies / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;
    const meetingBookingRate =
      eligibleDeliveredRecipients > 0 ? Number(((meetingsBooked / eligibleDeliveredRecipients) * 100).toFixed(1)) : 0;

    return {
      campaignId,
      dateRange,
      disclaimer:
        'Open counts/rates are estimates affected by Apple MPP, image proxies, and blocked images. SMTP acceptance means the receiving server accepted the message, whereas Confirmed Delivered requires a provider webhook or DSN. Meetings Booked counts only explicitly confirmed bookings.',
      formulaDefinitions: {
        deliveryRate: 'Confirmed Delivered Emails (webhook/DSN) / Emails Sent × 100',
        bounceRate: 'Hard Bounced Emails / Emails Sent × 100',
        openRate: 'Unique Tracked Opens / Eligible Delivered Emails × 100 (estimate due to Apple MPP/proxies)',
        replyRate: 'Unique Human Replied Recipients (excluding OOO & bounces) / Eligible Delivered Recipients × 100',
        positiveReplyRate: 'Unique Positive Replied Recipients / Eligible Delivered Recipients × 100',
        meetingBookingRate: 'Explicitly Booked Meetings / Eligible Delivered Recipients × 100',
      },
      totals: {
        totalRecipients: campaignLeads.length,
        accepted: acceptedCount,
        confirmedDelivered: deliveredSet.size,
        pending: pendingCount,
        failed: failedCount,
        hardBounces: hardBounceSet.size,
        softBounces: softBounceSet.size,
        complaints: complaintSet.size,
        unsubscribes: unsubSet.size,
        uniqueOpensEstimated: openEmailSet.size,
        totalOpens,
        openRateEstimated,
        uniqueClicks: clickEmailSet.size,
        totalClicks,
        clickRate,
        humanReplies,
        autoRepliesOoo: Math.max(
          autoRepliesOoo,
          campConvs.filter((c) => c.classification === 'Out of office').length
        ),
        positiveReplies,
        negativeReplies,
        neutralReplies,
        meetingsBooked,
        eligibleDeliveredEmails,
        eligibleDeliveredRecipients,
        deliveryRate,
        bounceRate,
        replyRate,
        positiveReplyRate,
        meetingBookingRate,
      },
      dailyChart: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
      byStep: Array.from(stepMap.values())
        .sort((a, b) => a.step_number - b.step_number)
        .map((st) => ({
          step_number: st.step_number,
          accepted: st.accepted,
          confirmedDelivered: st.confirmedDelivered,
          uniqueOpensEstimated: st.uniqueOpensSet.size,
          totalOpens: st.totalOpens,
          uniqueClicks: st.uniqueClicksSet.size,
          totalClicks: st.totalClicks,
          humanReplies: st.humanRepliesSet.size,
          autoRepliesOoo: st.autoRepliesOoo,
          hardBounces: st.hardBouncesSet.size,
          softBounces: st.softBouncesSet.size,
        })),
      byEmail,
      variantPerformance,
      topLinks: Array.from(linkAgg.values())
        .map((l) => ({
          destination_url: l.destination_url,
          unique_clicks: l.uniqueSet.size,
          total_clicks: l.total_clicks,
        }))
        .sort((a, b) => b.total_clicks - a.total_clicks)
        .slice(0, 15),
    };
  },

  async getSidebarBadgesData(organizationId: string): Promise<{
    unreadInbox: number;
    activeCampaigns: number;
    failedEmails: number;
    pendingApproval: number;
    databaseDriver: 'supabase' | 'sqlite';
  }> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const [unreadRes, campRes, failedRes, pendingRes] = await Promise.all([
        client
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('is_read', false)
          .eq('is_archived', false),
        client
          .from('campaigns')
          .select('id, archived_at')
          .eq('organization_id', organizationId)
          .eq('status', 'active'),
        client
          .from('scheduled_emails')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('status', 'failed'),
        client
          .from('scheduled_emails')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('status', 'pending')
          .eq('approval_status', 'pending_review'),
      ]);
      const activeCampaigns = ((campRes.data || []) as Array<{ archived_at?: string | null }>).filter(
        (c) => !c.archived_at
      ).length;
      return {
        unreadInbox: Number(unreadRes.count || 0),
        activeCampaigns,
        failedEmails: Number(failedRes.count || 0),
        pendingApproval: Number(pendingRes.count || 0),
        databaseDriver: 'supabase',
      };
    }
    const row = sqlite
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM conversations WHERE organization_id = ? AND is_read = 0 AND is_archived = 0) AS unread_inbox,
          (SELECT COUNT(*) FROM campaigns WHERE organization_id = ? AND status = 'active' AND (archived_at IS NULL OR archived_at = '')) AS active_campaigns,
          (SELECT COUNT(*) FROM scheduled_emails WHERE organization_id = ? AND status = 'failed') AS failed_emails,
          (SELECT COUNT(*) FROM scheduled_emails WHERE organization_id = ? AND status = 'pending' AND approval_status = 'pending_review') AS pending_approval`
      )
      .get(organizationId, organizationId, organizationId, organizationId) as {
      unread_inbox?: number;
      active_campaigns?: number;
      failed_emails?: number;
      pending_approval?: number;
    };
    return {
      unreadInbox: Number(row?.unread_inbox || 0),
      activeCampaigns: Number(row?.active_campaigns || 0),
      failedEmails: Number(row?.failed_emails || 0),
      pendingApproval: Number(row?.pending_approval || 0),
      databaseDriver: 'sqlite',
    };
  },

  async getOverviewLightData(organizationId: string): Promise<{
    totalLeads: number;
    researchedLeads: number;
    campaigns: Campaign[];
    mailboxes: Mailbox[];
    scheduledSlim: Array<{
      id: string;
      campaign_id: string;
      lead_id: string;
      status: string;
      approval_status: string;
      variant_code: VariantCode;
      sent_at: string | null;
      scheduled_for_utc: string;
      updated_at: string;
    }>;
    leadCountsByCampaign: Map<string, number>;
    events: EmailEvent[];
    conversations: Conversation[];
  }> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const [
        totalLeadsRes,
        researchedRes,
        campaigns,
        mailboxes,
        scheduledRaw,
        campLeadsRaw,
        events,
        conversations,
      ] = await Promise.all([
        client
          .from('leads')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId),
        client
          .from('leads')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('research_status', 'completed'),
        this.listCampaigns(organizationId, { archived: 'exclude' }),
        this.listMailboxes(organizationId),
        fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
          client
            .from('scheduled_emails')
            .select('id, campaign_id, lead_id, status, approval_status, variant_code, sent_at, scheduled_for_utc, updated_at')
            .eq('organization_id', organizationId)
            .range(from, to)
        ),
        fetchAllSupabaseRows<{ campaign_id: string }>((from, to) =>
          client
            .from('campaign_leads')
            .select('campaign_id')
            .eq('organization_id', organizationId)
            .range(from, to)
        ),
        this.listEmailEvents(organizationId, 3000),
        this.listConversations(organizationId),
      ]);
      const leadCountsByCampaign = new Map<string, number>();
      for (const r of campLeadsRaw) {
        leadCountsByCampaign.set(r.campaign_id, (leadCountsByCampaign.get(r.campaign_id) || 0) + 1);
      }
      return {
        totalLeads: Number(totalLeadsRes.count || 0),
        researchedLeads: Number(researchedRes.count || 0),
        campaigns,
        mailboxes,
        scheduledSlim: scheduledRaw.map((r) => ({
          id: String(r.id),
          campaign_id: String(r.campaign_id),
          lead_id: String(r.lead_id),
          status: String(r.status),
          approval_status: String(r.approval_status || 'approved'),
          variant_code: normalizeVariantCode(r.variant_code, 1),
          sent_at: r.sent_at ? String(r.sent_at) : null,
          scheduled_for_utc: String(r.scheduled_for_utc || ''),
          updated_at: String(r.updated_at || ''),
        })),
        leadCountsByCampaign,
        events,
        conversations,
      };
    }

    const leadStats = sqlite
      .prepare(
        `SELECT
          COUNT(*) AS total_cnt,
          SUM(CASE WHEN research_status = 'completed' THEN 1 ELSE 0 END) AS researched_cnt
         FROM leads WHERE organization_id = ?`
      )
      .get(organizationId) as { total_cnt?: number; researched_cnt?: number } | undefined;

    const [campaigns, mailboxes, events, conversations] = await Promise.all([
      this.listCampaigns(organizationId, { archived: 'exclude' }),
      this.listMailboxes(organizationId),
      this.listEmailEvents(organizationId, 3000),
      this.listConversations(organizationId),
    ]);

    const scheduledRows = sqlite
      .prepare(
        `SELECT id, campaign_id, lead_id, status, approval_status, variant_code, sent_at, scheduled_for_utc, updated_at
         FROM scheduled_emails WHERE organization_id = ?`
      )
      .all(organizationId) as Array<Record<string, unknown>>;

    const campLeadCounts = sqlite
      .prepare('SELECT campaign_id, COUNT(*) AS cnt FROM campaign_leads WHERE organization_id = ? GROUP BY campaign_id')
      .all(organizationId) as Array<{ campaign_id: string; cnt: number }>;
    const leadCountsByCampaign = new Map<string, number>();
    for (const r of campLeadCounts) {
      leadCountsByCampaign.set(String(r.campaign_id), Number(r.cnt || 0));
    }

    return {
      totalLeads: Number(leadStats?.total_cnt || 0),
      researchedLeads: Number(leadStats?.researched_cnt || 0),
      campaigns,
      mailboxes,
      scheduledSlim: scheduledRows.map((r) => ({
        id: String(r.id),
        campaign_id: String(r.campaign_id),
        lead_id: String(r.lead_id),
        status: String(r.status),
        approval_status: String(r.approval_status || 'approved'),
        variant_code: normalizeVariantCode(r.variant_code, 1),
        sent_at: r.sent_at ? String(r.sent_at) : null,
        scheduled_for_utc: String(r.scheduled_for_utc || ''),
        updated_at: String(r.updated_at || ''),
      })),
      leadCountsByCampaign,
      events,
      conversations,
    };
  },

  async recordEmailEvent(
    input: Omit<EmailEvent, 'id' | 'created_at'>
  ): Promise<EmailEvent & { deduplicated?: boolean }> {
    const now = nowIso();
    const idempKey = input.idempotency_key ? String(input.idempotency_key).trim() : null;
    const isAutomated = Boolean(input.is_automated);
    const emailStep = input.email_step ?? null;
    const occurredAt = input.occurred_at || now;

    const mapEvent = (r: Record<string, unknown>): EmailEvent => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      scheduled_email_id: r.scheduled_email_id ? String(r.scheduled_email_id) : null,
      campaign_id: r.campaign_id ? String(r.campaign_id) : null,
      lead_id: r.lead_id ? String(r.lead_id) : null,
      mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
      event_type: r.event_type as EmailEventType,
      email_step: r.email_step !== null && r.email_step !== undefined ? Number(r.email_step) : null,
      is_unique: Boolean(r.is_unique),
      is_automated: Boolean(r.is_automated),
      idempotency_key: r.idempotency_key ? String(r.idempotency_key) : null,
      occurred_at: r.occurred_at ? String(r.occurred_at) : null,
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      created_at: String(r.created_at),
    });

    if (idempKey) {
      if (supabaseClient && activeDriver === 'supabase') {
        const { data: existing } = await supabaseClient
          .from('email_events')
          .select('*')
          .eq('organization_id', input.organization_id)
          .eq('idempotency_key', idempKey)
          .maybeSingle();
        if (existing) {
          return { ...mapEvent(existing as Record<string, unknown>), deduplicated: true };
        }
      } else {
        const existing = sqlite
          .prepare('SELECT * FROM email_events WHERE organization_id = ? AND idempotency_key = ? LIMIT 1')
          .get(input.organization_id, idempKey) as Record<string, unknown> | undefined;
        if (existing) {
          return { ...mapEvent(existing), deduplicated: true };
        }
      }
    }

    let isUnique = input.is_unique;
    if (isUnique === undefined) {
      if (input.event_type === 'opened' || input.event_type === 'clicked') {
        if (input.scheduled_email_id) {
          if (supabaseClient && activeDriver === 'supabase') {
            const { count } = await supabaseClient
              .from('email_events')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', input.organization_id)
              .eq('scheduled_email_id', input.scheduled_email_id)
              .eq('event_type', input.event_type);
            isUnique = Number(count || 0) === 0;
          } else {
            const row = sqlite
              .prepare(
                'SELECT 1 AS found FROM email_events WHERE organization_id = ? AND scheduled_email_id = ? AND event_type = ? LIMIT 1'
              )
              .get(input.organization_id, input.scheduled_email_id, input.event_type) as { found?: number } | undefined;
            isUnique = !row?.found;
          }
        } else {
          isUnique = true;
        }
      } else {
        isUnique = true;
      }
    }

    const rec: EmailEvent = {
      id: newId(),
      ...input,
      email_step: emailStep,
      is_unique: Boolean(isUnique),
      is_automated: isAutomated,
      idempotency_key: idempKey,
      occurred_at: occurredAt,
      created_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await runSupabaseMutationWithColFallback(
        'email_events',
        rec as unknown as Record<string, unknown>,
        (san) => supabaseClient!.from('email_events').insert(san)
      );
      if (error && idempKey && /duplicate|unique/i.test(error.message || '')) {
        const { data: existing } = await supabaseClient
          .from('email_events')
          .select('*')
          .eq('organization_id', input.organization_id)
          .eq('idempotency_key', idempKey)
          .maybeSingle();
        if (existing) return { ...mapEvent(existing as Record<string, unknown>), deduplicated: true };
      }
      return { ...rec, deduplicated: false };
    }
    try {
      sqlite
        .prepare(
          `INSERT INTO email_events (id, organization_id, scheduled_email_id, campaign_id, lead_id, mailbox_id, event_type, email_step, is_unique, is_automated, idempotency_key, occurred_at, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          rec.id,
          rec.organization_id,
          rec.scheduled_email_id,
          rec.campaign_id,
          rec.lead_id,
          rec.mailbox_id,
          rec.event_type,
          rec.email_step,
          rec.is_unique ? 1 : 0,
          rec.is_automated ? 1 : 0,
          rec.idempotency_key,
          rec.occurred_at,
          JSON.stringify(rec.metadata || {}),
          rec.created_at
        );
      return { ...rec, deduplicated: false };
    } catch (err) {
      if (idempKey && err instanceof Error && /unique/i.test(err.message)) {
        const existing = sqlite
          .prepare('SELECT * FROM email_events WHERE organization_id = ? AND idempotency_key = ? LIMIT 1')
          .get(input.organization_id, idempKey) as Record<string, unknown> | undefined;
        if (existing) return { ...mapEvent(existing), deduplicated: true };
      }
      throw err;
    }
  },

  async deleteEmailEventByIdempotencyKey(organizationId: string, idempotencyKey: string): Promise<void> {
    if (!idempotencyKey) return;
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('email_events')
        .delete()
        .eq('organization_id', organizationId)
        .eq('idempotency_key', idempotencyKey);
      return;
    }
    sqlite
      .prepare('DELETE FROM email_events WHERE organization_id = ? AND idempotency_key = ?')
      .run(organizationId, idempotencyKey);
  },

  async listEmailEvents(organizationId: string, limit = 500): Promise<EmailEvent[]> {
    const mapEv = (r: Record<string, unknown>): EmailEvent => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      scheduled_email_id: r.scheduled_email_id ? String(r.scheduled_email_id) : null,
      campaign_id: r.campaign_id ? String(r.campaign_id) : null,
      lead_id: r.lead_id ? String(r.lead_id) : null,
      mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
      event_type: r.event_type as EmailEventType,
      email_step: r.email_step !== null && r.email_step !== undefined ? Number(r.email_step) : null,
      is_unique: Boolean(r.is_unique),
      is_automated: Boolean(r.is_automated),
      idempotency_key: r.idempotency_key ? String(r.idempotency_key) : null,
      occurred_at: r.occurred_at ? String(r.occurred_at) : null,
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      created_at: String(r.created_at),
    });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_events')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []).map((r) => mapEv(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM email_events WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as Array<Record<string, unknown>>;
    return rows.map(mapEv);
  },

  async listEmailEventsForLead(organizationId: string, leadId: string, limit = 300): Promise<EmailEvent[]> {
    const mapEv = (r: Record<string, unknown>): EmailEvent => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      scheduled_email_id: r.scheduled_email_id ? String(r.scheduled_email_id) : null,
      campaign_id: r.campaign_id ? String(r.campaign_id) : null,
      lead_id: r.lead_id ? String(r.lead_id) : null,
      mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
      event_type: r.event_type as EmailEventType,
      email_step: r.email_step !== null && r.email_step !== undefined ? Number(r.email_step) : null,
      is_unique: Boolean(r.is_unique),
      is_automated: Boolean(r.is_automated),
      idempotency_key: r.idempotency_key ? String(r.idempotency_key) : null,
      occurred_at: r.occurred_at ? String(r.occurred_at) : null,
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      created_at: String(r.created_at),
    });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_events')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []).map((r) => mapEv(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM email_events WHERE organization_id = ? AND lead_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, leadId, limit) as Array<Record<string, unknown>>;
    return rows.map(mapEv);
  },

  async listEmailEventsForCampaign(organizationId: string, campaignId: string, limit = 5000): Promise<EmailEvent[]> {
    const mapEv = (r: Record<string, unknown>): EmailEvent => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      scheduled_email_id: r.scheduled_email_id ? String(r.scheduled_email_id) : null,
      campaign_id: r.campaign_id ? String(r.campaign_id) : null,
      lead_id: r.lead_id ? String(r.lead_id) : null,
      mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
      event_type: r.event_type as EmailEventType,
      email_step: r.email_step !== null && r.email_step !== undefined ? Number(r.email_step) : null,
      is_unique: Boolean(r.is_unique),
      is_automated: Boolean(r.is_automated),
      idempotency_key: r.idempotency_key ? String(r.idempotency_key) : null,
      occurred_at: r.occurred_at ? String(r.occurred_at) : null,
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      created_at: String(r.created_at),
    });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_events')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []).map((r) => mapEv(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM email_events WHERE organization_id = ? AND campaign_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, campaignId, limit) as Array<Record<string, unknown>>;
    return rows.map(mapEv);
  },

  // ===== Suppression =====
  async isSuppressed(organizationId: string, email: string, campaignId?: string): Promise<boolean> {
    const norm = email.trim().toLowerCase();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('suppression_records')
        .select('id, scope, campaign_id')
        .eq('organization_id', organizationId)
        .eq('email', norm);
      return (data || []).some(
        (r) => r.scope === 'global' || (campaignId && r.scope === 'campaign' && r.campaign_id === campaignId)
      );
    }
    const rows = sqlite
      .prepare('SELECT scope, campaign_id FROM suppression_records WHERE organization_id = ? AND email = ?')
      .all(organizationId, norm) as Array<{ scope: string; campaign_id: string | null }>;
    return rows.some(
      (r) => r.scope === 'global' || (campaignId && r.scope === 'campaign' && r.campaign_id === campaignId)
    );
  },

  async listSuppressionRecords(organizationId: string): Promise<SuppressionRecord[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      return fetchAllSupabaseRows<SuppressionRecord>((from, to) =>
        client
          .from('suppression_records')
          .select('*')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
    }
    return sqlite
      .prepare('SELECT * FROM suppression_records WHERE organization_id = ? ORDER BY created_at DESC')
      .all(organizationId) as SuppressionRecord[];
  },

  async addSuppressionRecord(
    organizationId: string,
    input: Omit<SuppressionRecord, 'id' | 'organization_id' | 'created_at'>
  ): Promise<SuppressionRecord> {
    const rec: SuppressionRecord = {
      id: newId(),
      organization_id: organizationId,
      ...input,
      campaign_id: input.campaign_id ?? null,
      notes: input.notes ?? '',
      email: input.email.trim().toLowerCase(),
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('suppression_records').insert(rec);
    } else {
      sqlite
        .prepare(
          'INSERT INTO suppression_records (id, organization_id, email, scope, campaign_id, reason, source, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          rec.id,
          rec.organization_id,
          rec.email,
          rec.scope,
          rec.campaign_id,
          rec.reason,
          rec.source,
          rec.notes,
          rec.created_at
        );
    }
    return rec;
  },

  async deleteSuppressionRecord(organizationId: string, id: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('suppression_records')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', id);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM suppression_records WHERE organization_id = ? AND id = ?')
      .run(organizationId, id);
    return info.changes > 0;
  },

  // ===== Conversations & Messages (Unified Inbox) =====
  async listConversations(organizationId: string): Promise<Conversation[]> {
    const mapConv = (r: Record<string, unknown>): Conversation => ({
      ...(r as unknown as Conversation),
      is_read: Boolean(r.is_read),
      is_archived: Boolean(r.is_archived),
      meeting_booked: Boolean(r.meeting_booked),
      meeting_booked_at: r.meeting_booked_at ? String(r.meeting_booked_at) : null,
      meeting_notes: String(r.meeting_notes || ''),
    });
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Record<string, unknown>>((from, to) =>
        client
          .from('conversations')
          .select('*')
          .eq('organization_id', organizationId)
          .order('last_message_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      return rows.map(mapConv);
    }
    const rows = sqlite
      .prepare('SELECT * FROM conversations WHERE organization_id = ? ORDER BY last_message_at DESC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map(mapConv);
  },

  async getConversation(organizationId: string, id: string): Promise<Conversation | null> {
    const mapConv = (r: Record<string, unknown>): Conversation => ({
      ...(r as unknown as Conversation),
      is_read: Boolean(r.is_read),
      is_archived: Boolean(r.is_archived),
      meeting_booked: Boolean(r.meeting_booked),
      meeting_booked_at: r.meeting_booked_at ? String(r.meeting_booked_at) : null,
      meeting_notes: String(r.meeting_notes || ''),
    });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('conversations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', id)
        .maybeSingle();
      return data ? mapConv(data as Record<string, unknown>) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM conversations WHERE organization_id = ? AND id = ?')
      .get(organizationId, id) as Record<string, unknown> | undefined;
    return row ? mapConv(row) : null;
  },

  async findOrCreateConversation(
    organizationId: string,
    input: {
      prospect_email: string;
      prospect_name?: string;
      lead_id?: string | null;
      campaign_id?: string | null;
      mailbox_id?: string | null;
      scheduled_email_id?: string | null;
      subject: string;
    }
  ): Promise<Conversation> {
    const mapConv = (r: Record<string, unknown>): Conversation => ({
      ...(r as unknown as Conversation),
      is_read: Boolean(r.is_read),
      is_archived: Boolean(r.is_archived),
      meeting_booked: Boolean(r.meeting_booked),
      meeting_booked_at: r.meeting_booked_at ? String(r.meeting_booked_at) : null,
      meeting_notes: String(r.meeting_notes || ''),
    });
    const norm = input.prospect_email.trim().toLowerCase();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: existing } = await supabaseClient
        .from('conversations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('prospect_email', norm)
        .order('last_message_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing) return mapConv(existing as Record<string, unknown>);
    } else {
      const existing = sqlite
        .prepare('SELECT * FROM conversations WHERE organization_id = ? AND prospect_email = ? ORDER BY last_message_at DESC LIMIT 1')
        .get(organizationId, norm) as Record<string, unknown> | undefined;
      if (existing) {
        return mapConv(existing);
      }
    }

    const now = nowIso();
    const conv: Conversation = {
      id: newId(),
      organization_id: organizationId,
      lead_id: input.lead_id ?? null,
      campaign_id: input.campaign_id ?? null,
      mailbox_id: input.mailbox_id ?? null,
      scheduled_email_id: input.scheduled_email_id ?? null,
      prospect_email: norm,
      prospect_name: input.prospect_name || norm,
      subject: input.subject || '(No Subject)',
      classification: 'Other',
      classification_confidence: 0,
      classification_reason: '',
      is_read: false,
      is_archived: false,
      meeting_booked: false,
      meeting_booked_at: null,
      meeting_notes: '',
      last_message_at: now,
      created_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await runSupabaseMutationWithColFallback(
        'conversations',
        conv as unknown as Record<string, unknown>,
        (san) => supabaseClient!.from('conversations').insert(san)
      );
    } else {
      sqlite
        .prepare(
          `INSERT INTO conversations (id, organization_id, lead_id, campaign_id, mailbox_id, scheduled_email_id, prospect_email, prospect_name, subject, classification, classification_confidence, classification_reason, is_read, is_archived, meeting_booked, meeting_booked_at, meeting_notes, last_message_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 0, 0, NULL, '', ?, ?)`
        )
        .run(
          conv.id,
          conv.organization_id,
          conv.lead_id,
          conv.campaign_id,
          conv.mailbox_id,
          conv.scheduled_email_id ?? null,
          conv.prospect_email,
          conv.prospect_name,
          conv.subject,
          conv.classification,
          conv.last_message_at,
          conv.created_at
        );
    }
    return conv;
  },

  async updateConversation(organizationId: string, id: string, patch: Partial<Conversation>): Promise<Conversation | null> {
    const existing = await this.getConversation(organizationId, id);
    if (!existing) return null;
    const allowedConvFields: Array<keyof Conversation> = [
      'lead_id',
      'campaign_id',
      'mailbox_id',
      'scheduled_email_id',
      'classification',
      'classification_confidence',
      'classification_reason',
      'is_read',
      'is_archived',
      'meeting_booked',
      'meeting_booked_at',
      'meeting_notes',
      'last_message_at',
    ];
    const cleanPatch: Record<string, unknown> = {};
    const rawPatch = patch as Record<string, unknown>;
    for (const key of allowedConvFields) {
      if (rawPatch[key] !== undefined) {
        cleanPatch[key] = rawPatch[key];
      }
    }
    const merged = { ...existing, ...(cleanPatch as Partial<Conversation>) };
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await runSupabaseMutationWithColFallback(
        'conversations',
        cleanPatch,
        (san) =>
          supabaseClient!
            .from('conversations')
            .update(san)
            .eq('organization_id', organizationId)
            .eq('id', id)
            .select('*')
            .single()
      );
      if (data) {
        return {
          ...(data as Conversation),
          is_read: Boolean((data as Record<string, unknown>).is_read),
          is_archived: Boolean((data as Record<string, unknown>).is_archived),
          meeting_booked: Boolean((data as Record<string, unknown>).meeting_booked),
          meeting_booked_at: (data as Record<string, unknown>).meeting_booked_at
            ? String((data as Record<string, unknown>).meeting_booked_at)
            : null,
          meeting_notes: String((data as Record<string, unknown>).meeting_notes || ''),
        };
      }
      return merged;
    }
    sqlite
      .prepare(
        `UPDATE conversations SET lead_id=?, campaign_id=?, mailbox_id=?, scheduled_email_id=?, classification=?, classification_confidence=?, classification_reason=?, is_read=?, is_archived=?, meeting_booked=?, meeting_booked_at=?, meeting_notes=?, last_message_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.lead_id,
        merged.campaign_id,
        merged.mailbox_id,
        merged.scheduled_email_id ?? null,
        merged.classification,
        merged.classification_confidence,
        merged.classification_reason,
        merged.is_read ? 1 : 0,
        merged.is_archived ? 1 : 0,
        merged.meeting_booked ? 1 : 0,
        merged.meeting_booked_at ?? null,
        merged.meeting_notes ?? '',
        merged.last_message_at,
        organizationId,
        id
      );
    return merged;
  },

  async listMessages(organizationId: string, conversationId: string): Promise<Message[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('messages')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('conversation_id', conversationId)
        .order('received_at', { ascending: true });
      return (data || []) as Message[];
    }
    return sqlite
      .prepare('SELECT * FROM messages WHERE organization_id = ? AND conversation_id = ? ORDER BY received_at ASC')
      .all(organizationId, conversationId) as Message[];
  },

  async addMessage(input: Omit<Message, 'id'>): Promise<{ message: Message; duplicate: boolean }> {
    const rawMsgId = (input.message_id || '').trim();
    const normMessageId = rawMsgId || `<glide-${newId()}@glide.local>`;
    const scopedFallbackId = `${normMessageId}#${input.organization_id.slice(0, 8)}`;

    if (supabaseClient && activeDriver === 'supabase') {
      const { data: existingOrg } = await supabaseClient
        .from('messages')
        .select('*')
        .eq('organization_id', input.organization_id)
        .in('message_id', [normMessageId, scopedFallbackId])
        .limit(1)
        .maybeSingle();
      if (existingOrg) return { message: existingOrg as Message, duplicate: true };

      const { data: globalCollision } = await supabaseClient
        .from('messages')
        .select('id')
        .eq('message_id', normMessageId)
        .limit(1)
        .maybeSingle();
      const finalMsgId = globalCollision ? scopedFallbackId : normMessageId;
      const msg: Message = { id: newId(), ...input, message_id: finalMsgId };
      const { error } = await supabaseClient.from('messages').insert(msg);
      if (error) return { message: msg, duplicate: true };
      return { message: msg, duplicate: false };
    }

    const existingOrg = sqlite
      .prepare('SELECT * FROM messages WHERE organization_id = ? AND message_id IN (?, ?) LIMIT 1')
      .get(input.organization_id, normMessageId, scopedFallbackId) as Message | undefined;
    if (existingOrg) return { message: existingOrg, duplicate: true };

    const globalCollision = sqlite
      .prepare('SELECT id FROM messages WHERE message_id = ? LIMIT 1')
      .get(normMessageId) as { id: string } | undefined;
    const finalMsgId = globalCollision ? scopedFallbackId : normMessageId;
    const msg: Message = { id: newId(), ...input, message_id: finalMsgId };
    sqlite
      .prepare(
        `INSERT INTO messages (id, organization_id, conversation_id, direction, from_email, to_email, subject, body_text, body_html, message_id, in_reply_to, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        msg.id,
        msg.organization_id,
        msg.conversation_id,
        msg.direction,
        msg.from_email,
        msg.to_email,
        msg.subject,
        msg.body_text,
        msg.body_html,
        msg.message_id,
        msg.in_reply_to,
        msg.received_at
      );
    return { message: msg, duplicate: false };
  },

  // ===== Knowledge Base & Embeddings =====
  async listKnowledge(organizationId: string): Promise<KnowledgeEntry[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('knowledge_base')
        .select('*')
        .eq('organization_id', organizationId)
        .order('updated_at', { ascending: false });
      return (data || []) as KnowledgeEntry[];
    }
    return sqlite
      .prepare('SELECT * FROM knowledge_base WHERE organization_id = ? ORDER BY updated_at DESC')
      .all(organizationId) as KnowledgeEntry[];
  },

  async createKnowledgeEntry(
    input: Omit<KnowledgeEntry, 'id' | 'created_at' | 'updated_at'>
  ): Promise<KnowledgeEntry> {
    const now = nowIso();
    const entry: KnowledgeEntry = {
      id: newId(),
      ...input,
      status: input.status ?? 'indexed',
      chunk_count: input.chunk_count ?? 1,
      created_at: now,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('knowledge_base').insert(entry);
    } else {
      sqlite
        .prepare(
          'INSERT INTO knowledge_base (id, organization_id, title, category, content, status, chunk_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          entry.id,
          entry.organization_id,
          entry.title,
          entry.category,
          entry.content,
          entry.status,
          entry.chunk_count,
          entry.created_at,
          entry.updated_at
        );
    }
    return entry;
  },

  async updateKnowledgeEntry(organizationId: string, id: string, patch: Partial<KnowledgeEntry>): Promise<KnowledgeEntry | null> {
    const now = nowIso();
    const allowedKnowledgeFields: Array<keyof KnowledgeEntry> = [
      'title',
      'category',
      'content',
      'status',
      'chunk_count',
    ];
    const cleanPatch: Record<string, unknown> = { updated_at: now };
    const rawPatch = patch as Record<string, unknown>;
    for (const key of allowedKnowledgeFields) {
      if (rawPatch[key] !== undefined) {
        cleanPatch[key] = rawPatch[key];
      }
    }
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('knowledge_base')
        .update(cleanPatch)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select('*')
        .maybeSingle();
      return (data as KnowledgeEntry) || null;
    }
    const existing = sqlite
      .prepare('SELECT * FROM knowledge_base WHERE organization_id = ? AND id = ?')
      .get(organizationId, id) as KnowledgeEntry | undefined;
    if (!existing) return null;
    const m = { ...existing, ...(cleanPatch as Partial<KnowledgeEntry>), updated_at: now };
    sqlite
      .prepare('UPDATE knowledge_base SET title=?, category=?, content=?, status=?, chunk_count=?, updated_at=? WHERE organization_id=? AND id=?')
      .run(m.title, m.category, m.content, m.status, m.chunk_count, m.updated_at, organizationId, id);
    return m;
  },

  async deleteKnowledgeEntry(organizationId: string, id: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('knowledge_base')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', id);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM knowledge_base WHERE organization_id = ? AND id = ?')
      .run(organizationId, id);
    return info.changes > 0;
  },

  async replaceKnowledgeEmbeddings(
    organizationId: string,
    knowledgeId: string,
    chunks: Array<{ chunk_index: number; chunk_text: string; embedding: number[] }>
  ): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('knowledge_embeddings').delete().eq('knowledge_id', knowledgeId);
      if (chunks.length > 0) {
        await supabaseClient.from('knowledge_embeddings').insert(
          chunks.map((c) => ({
            id: newId(),
            organization_id: organizationId,
            knowledge_id: knowledgeId,
            chunk_index: c.chunk_index,
            chunk_text: c.chunk_text,
            embedding: c.embedding.length === 768 ? c.embedding : null,
            created_at: now,
          }))
        );
      }
      return;
    }
    sqlite.prepare('DELETE FROM knowledge_embeddings WHERE knowledge_id = ?').run(knowledgeId);
    const stmt = sqlite.prepare(
      'INSERT INTO knowledge_embeddings (id, organization_id, knowledge_id, chunk_index, chunk_text, embedding, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const c of chunks) {
      stmt.run(newId(), organizationId, knowledgeId, c.chunk_index, c.chunk_text, JSON.stringify(c.embedding), now);
    }
  },

  async listKnowledgeEmbeddings(organizationId: string): Promise<KnowledgeEmbedding[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('knowledge_embeddings')
        .select('*')
        .eq('organization_id', organizationId);
      return (data || []).map((r) => ({
        ...(r as unknown as KnowledgeEmbedding),
        embedding: parseJson<number[]>(r.embedding, []),
      }));
    }
    const rows = sqlite
      .prepare('SELECT * FROM knowledge_embeddings WHERE organization_id = ?')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      knowledge_id: String(r.knowledge_id),
      chunk_index: Number(r.chunk_index),
      chunk_text: String(r.chunk_text),
      embedding: parseJson<number[]>(r.embedding, []),
      created_at: String(r.created_at),
    }));
  },

  // ===== AI Agents & Prompt Versioning =====
  async listAgentsWithConfigs(
    organizationId: string
  ): Promise<Array<AIAgent & { config: AgentConfiguration; versions: PromptVersion[] }>> {
    const mapCfg = (raw: Record<string, unknown>): AgentConfiguration => ({
      id: String(raw.id),
      organization_id: String(raw.organization_id),
      agent_id: String(raw.agent_id),
      provider: (String(raw.provider || 'auto') as AgentProviderSetting) || 'auto',
      model: String(raw.model || 'gemini-4-hydrogen'),
      fallback_provider: (String(raw.fallback_provider || 'auto') as AgentProviderSetting) || 'auto',
      fallback_model: raw.fallback_model !== undefined && raw.fallback_model !== null ? String(raw.fallback_model) : 'gemini-3.1-flash-lite',
      key_pool_mode: (raw.key_pool_mode === 'specific_keys' ? 'specific_keys' : 'all_eligible') as AgentKeyPoolMode,
      assigned_key_ids: parseJson<string[]>(raw.assigned_key_ids, []),
      max_retries: Number(raw.max_retries ?? 2),
      retry_backoff_ms: Number(raw.retry_backoff_ms ?? 1200),
      last_model_check_status: String(raw.last_model_check_status || 'unverified'),
      last_model_checked_at: raw.last_model_checked_at ? String(raw.last_model_checked_at) : null,
      system_instructions: String(raw.system_instructions || ''),
      temperature: Number(raw.temperature ?? 0.4),
      thinking_level: (raw.thinking_level as AgentConfiguration['thinking_level']) || 'LOW',
      active_version: Number(raw.active_version ?? 1),
      updated_at: String(raw.updated_at || nowIso()),
    });

    if (supabaseClient && activeDriver === 'supabase') {
      const { data: agents } = await supabaseClient
        .from('ai_agents')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: true });
      const { data: configs } = await supabaseClient
        .from('agent_configurations')
        .select('*')
        .eq('organization_id', organizationId);
      const { data: versions } = await supabaseClient
        .from('prompt_versions')
        .select('*')
        .eq('organization_id', organizationId)
        .order('version_number', { ascending: false });

      let upgradedAny = false;
      for (const a of agents || []) {
        const rawCfg = (configs || []).find((c) => c.agent_id === a.id) as Record<string, unknown> | undefined;
        if (!rawCfg) continue;
        const cfg = mapCfg(rawCfg);
        const tmpl = DEFAULT_AGENTS.find((t) => t.slug === (a.slug as AgentSlug));
        if (
          tmpl &&
          cfg.active_version >= 1 &&
          cfg.active_version <= 3 &&
          cfg.system_instructions !== tmpl.system_instructions &&
          isLegacyUneditedV1Prompt(a.slug as AgentSlug, cfg.system_instructions)
        ) {
          const matchingVer = (versions || []).find((v) => v.agent_id === a.id && v.version_number === cfg.active_version);
          if (matchingVer?.created_by && matchingVer.created_by !== 'system') continue;
          const now = nowIso();
          const nextVersion = cfg.active_version + 1;
          await supabaseClient.from('ai_agents').update({ description: tmpl.description }).eq('id', a.id);
          await supabaseClient
            .from('agent_configurations')
            .update({
              system_instructions: tmpl.system_instructions,
              active_version: nextVersion,
              updated_at: now,
            })
            .eq('agent_id', a.id);
          await supabaseClient.from('prompt_versions').insert({
            id: newId(),
            organization_id: organizationId,
            agent_id: a.id,
            version_number: nextVersion,
            model: cfg.model,
            system_instructions: tmpl.system_instructions,
            temperature: cfg.temperature,
            change_note: 'Upgraded system prompt for GLIDE Multi-Service HVAC Growth & Configurable Offer Angles',
            created_by: 'system',
            created_at: now,
          });
          upgradedAny = true;
        }
      }

      if (upgradedAny) {
        const { data: agents2 } = await supabaseClient
          .from('ai_agents')
          .select('*')
          .eq('organization_id', organizationId)
          .order('created_at', { ascending: true });
        const { data: configs2 } = await supabaseClient
          .from('agent_configurations')
          .select('*')
          .eq('organization_id', organizationId);
        const { data: versions2 } = await supabaseClient
          .from('prompt_versions')
          .select('*')
          .eq('organization_id', organizationId)
          .order('version_number', { ascending: false });
        return (agents2 || []).map((a) => {
          const rawCfg = (configs2 || []).find((c) => c.agent_id === a.id) as Record<string, unknown>;
          return {
            ...(a as AIAgent),
            is_enabled: Boolean(a.is_enabled),
            config: mapCfg(rawCfg || {}),
            versions: (versions2 || []).filter((v) => v.agent_id === a.id) as PromptVersion[],
          };
        });
      }

      return (agents || []).map((a) => {
        const rawCfg = (configs || []).find((c) => c.agent_id === a.id) as Record<string, unknown>;
        return {
          ...(a as AIAgent),
          is_enabled: Boolean(a.is_enabled),
          config: mapCfg(rawCfg || {}),
          versions: (versions || []).filter((v) => v.agent_id === a.id) as PromptVersion[],
        };
      });
    }

    const agents = sqlite
      .prepare('SELECT * FROM ai_agents WHERE organization_id = ? ORDER BY created_at ASC')
      .all(organizationId) as Array<Record<string, unknown>>;
    const configs = sqlite
      .prepare('SELECT * FROM agent_configurations WHERE organization_id = ?')
      .all(organizationId) as Array<Record<string, unknown>>;
    const versions = sqlite
      .prepare('SELECT * FROM prompt_versions WHERE organization_id = ? ORDER BY version_number DESC')
      .all(organizationId) as PromptVersion[];

    return agents.map((a) => {
      const rawCfg = configs.find((c) => String(c.agent_id) === String(a.id)) || {};
      return {
        id: String(a.id),
        organization_id: String(a.organization_id),
        slug: a.slug as AgentSlug,
        name: String(a.name),
        description: String(a.description),
        is_enabled: Boolean(a.is_enabled),
        created_at: String(a.created_at),
        config: mapCfg(rawCfg),
        versions: versions.filter((v) => v.agent_id === String(a.id)),
      };
    });
  },

  async getAgentConfigBySlug(
    organizationId: string,
    slug: AgentSlug
  ): Promise<{ agent: AIAgent; config: AgentConfiguration } | null> {
    const all = await this.listAgentsWithConfigs(organizationId);
    const found = all.find((a) => a.slug === slug);
    if (!found || !found.config) return null;
    return { agent: found, config: found.config };
  },

  async updateAgentConfig(
    organizationId: string,
    agentId: string,
    input: {
      is_enabled?: boolean;
      provider?: AgentProviderSetting;
      model?: string;
      fallback_provider?: AgentProviderSetting;
      fallback_model?: string;
      key_pool_mode?: AgentKeyPoolMode;
      assigned_key_ids?: string[];
      max_retries?: number;
      retry_backoff_ms?: number;
      last_model_check_status?: string;
      last_model_checked_at?: string | null;
      system_instructions?: string;
      temperature?: number;
      thinking_level?: 'LOW' | 'MEDIUM' | 'HIGH';
      change_note?: string;
      updated_by: string;
    }
  ): Promise<void> {
    const now = nowIso();
    const agents = await this.listAgentsWithConfigs(organizationId);
    const target = agents.find((a) => a.id === agentId);
    if (!target || !target.config) throw new Error('Agent not found.');

    const nextVersion = target.config.active_version + 1;
    const nextProvider = input.provider ?? target.config.provider ?? 'auto';
    const nextModel = input.model ?? target.config.model;
    const nextFallbackProvider = input.fallback_provider ?? target.config.fallback_provider ?? 'auto';
    const nextFallbackModel = input.fallback_model !== undefined ? input.fallback_model : target.config.fallback_model;
    const nextPoolMode = input.key_pool_mode ?? target.config.key_pool_mode;
    const nextAssignedKeyIds = input.assigned_key_ids ?? target.config.assigned_key_ids;
    const nextMaxRetries =
      input.max_retries !== undefined ? Math.min(5, Math.max(0, Number(input.max_retries))) : target.config.max_retries;
    const nextRetryBackoff =
      input.retry_backoff_ms !== undefined
        ? Math.min(10000, Math.max(250, Number(input.retry_backoff_ms)))
        : target.config.retry_backoff_ms;
    const nextModelCheckStatus = input.last_model_check_status ?? target.config.last_model_check_status;
    const nextModelCheckedAt =
      input.last_model_checked_at !== undefined ? input.last_model_checked_at : target.config.last_model_checked_at;
    const nextInstructions = input.system_instructions ?? target.config.system_instructions;
    const nextTemp = input.temperature ?? target.config.temperature;
    const nextThinking = input.thinking_level ?? target.config.thinking_level;
    const nextEnabled = input.is_enabled ?? target.is_enabled;

    const promptChanged =
      nextProvider !== (target.config.provider || 'auto') ||
      nextModel !== target.config.model ||
      nextFallbackProvider !== (target.config.fallback_provider || 'auto') ||
      nextFallbackModel !== target.config.fallback_model ||
      nextInstructions !== target.config.system_instructions ||
      nextTemp !== target.config.temperature ||
      nextThinking !== target.config.thinking_level;

    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('ai_agents').update({ is_enabled: nextEnabled }).eq('id', agentId);
      await supabaseClient
        .from('agent_configurations')
        .update({
          provider: nextProvider,
          model: nextModel,
          fallback_provider: nextFallbackProvider,
          fallback_model: nextFallbackModel,
          key_pool_mode: nextPoolMode,
          assigned_key_ids: nextAssignedKeyIds,
          max_retries: nextMaxRetries,
          retry_backoff_ms: nextRetryBackoff,
          last_model_check_status: nextModelCheckStatus,
          last_model_checked_at: nextModelCheckedAt,
          system_instructions: nextInstructions,
          temperature: nextTemp,
          thinking_level: nextThinking,
          active_version: promptChanged ? nextVersion : target.config.active_version,
          updated_at: now,
        })
        .eq('agent_id', agentId);
      if (promptChanged) {
        await supabaseClient.from('prompt_versions').insert({
          id: newId(),
          organization_id: organizationId,
          agent_id: agentId,
          version_number: nextVersion,
          model: nextModel,
          system_instructions: nextInstructions,
          temperature: nextTemp,
          change_note: input.change_note || 'Updated from AI Agent Studio',
          created_by: input.updated_by,
          created_at: now,
        });
      }
      return;
    }

    sqlite.prepare('UPDATE ai_agents SET is_enabled = ? WHERE id = ?').run(nextEnabled ? 1 : 0, agentId);
    sqlite
      .prepare(
        `UPDATE agent_configurations
         SET provider=?, model=?, fallback_provider=?, fallback_model=?, key_pool_mode=?, assigned_key_ids=?, max_retries=?, retry_backoff_ms=?, last_model_check_status=?, last_model_checked_at=?, system_instructions=?, temperature=?, thinking_level=?, active_version=?, updated_at=?
         WHERE agent_id=?`
      )
      .run(
        nextProvider,
        nextModel,
        nextFallbackProvider,
        nextFallbackModel,
        nextPoolMode,
        JSON.stringify(nextAssignedKeyIds),
        nextMaxRetries,
        nextRetryBackoff,
        nextModelCheckStatus,
        nextModelCheckedAt,
        nextInstructions,
        nextTemp,
        nextThinking,
        promptChanged ? nextVersion : target.config.active_version,
        now,
        agentId
      );
    if (promptChanged) {
      sqlite
        .prepare(
          'INSERT INTO prompt_versions (id, organization_id, agent_id, version_number, model, system_instructions, temperature, change_note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          newId(),
          organizationId,
          agentId,
          nextVersion,
          nextModel,
          nextInstructions,
          nextTemp,
          input.change_note || 'Updated from AI Agent Studio',
          input.updated_by,
          now
        );
    }
  },

  async resetAgentToDefaultPrompt(
    organizationId: string,
    agentId: string,
    updatedBy: string
  ): Promise<void> {
    const agents = await this.listAgentsWithConfigs(organizationId);
    const target = agents.find((a) => a.id === agentId);
    if (!target || !target.config) throw new Error('Agent not found.');
    const tmpl = DEFAULT_AGENTS.find((t) => t.slug === target.slug);
    if (!tmpl) throw new Error('Default template not found for this agent.');

    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('ai_agents').update({ description: tmpl.description }).eq('id', agentId);
    } else {
      sqlite.prepare('UPDATE ai_agents SET description = ? WHERE id = ?').run(tmpl.description, agentId);
    }

    await this.updateAgentConfig(organizationId, agentId, {
      system_instructions: tmpl.system_instructions,
      change_note: 'Loaded recommended GLIDE AI Intelligence & Analytics prompt',
      updated_by: updatedBy,
    });
  },

  // ===== Background Jobs =====
  async enqueueJob(
    organizationId: string,
    jobType: BackgroundJob['job_type'],
    payload: Record<string, unknown>,
    runAt?: string
  ): Promise<BackgroundJob> {
    const now = nowIso();
    const job: BackgroundJob = {
      id: newId(),
      organization_id: organizationId,
      job_type: jobType,
      payload,
      status: 'pending',
      attempts: 0,
      max_attempts: 3,
      run_at: runAt || now,
      locked_at: null,
      last_error: '',
      created_at: now,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('background_jobs').insert(job);
    } else {
      sqlite
        .prepare(
          'INSERT INTO background_jobs (id, organization_id, job_type, payload, status, attempts, max_attempts, run_at, locked_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 3, ?, NULL, ?, ?, ?)'
        )
        .run(
          job.id,
          job.organization_id,
          job.job_type,
          JSON.stringify(job.payload),
          job.status,
          job.run_at,
          job.last_error,
          job.created_at,
          job.updated_at
        );
    }
    return job;
  },

  async bulkEnqueueJobs(
    organizationId: string,
    jobType: BackgroundJob['job_type'],
    payloads: Array<Record<string, unknown>>,
    runAt?: string
  ): Promise<number> {
    if (payloads.length === 0) return 0;
    const now = nowIso();
    const effectiveRunAt = runAt || now;
    const jobs: BackgroundJob[] = payloads.map((payload) => ({
      id: newId(),
      organization_id: organizationId,
      job_type: jobType,
      payload,
      status: 'pending',
      attempts: 0,
      max_attempts: 3,
      run_at: effectiveRunAt,
      locked_at: null,
      last_error: '',
      created_at: now,
      updated_at: now,
    }));

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      for (let i = 0; i < jobs.length; i += 500) {
        const chunk = jobs.slice(i, i + 500);
        const { error } = await client.from('background_jobs').insert(chunk);
        if (error) throw new Error(error.message);
      }
      return jobs.length;
    }

    const stmt = sqlite.prepare(
      'INSERT INTO background_jobs (id, organization_id, job_type, payload, status, attempts, max_attempts, run_at, locked_at, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 3, ?, NULL, ?, ?, ?)'
    );
    const tx = sqlite.transaction((batch: BackgroundJob[]) => {
      for (const job of batch) {
        stmt.run(
          job.id,
          job.organization_id,
          job.job_type,
          JSON.stringify(job.payload),
          job.status,
          job.run_at,
          job.last_error,
          job.created_at,
          job.updated_at
        );
      }
    });
    for (let i = 0; i < jobs.length; i += 500) {
      tx(jobs.slice(i, i + 500));
    }
    return jobs.length;
  },

  async listDueJobs(nowUtc: string, limit = 15): Promise<BackgroundJob[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('background_jobs')
        .select('*')
        .eq('status', 'pending')
        .lte('run_at', nowUtc)
        .order('run_at', { ascending: true })
        .limit(limit);
      return (data || []) as BackgroundJob[];
    }
    const rows = sqlite
      .prepare("SELECT * FROM background_jobs WHERE status = 'pending' AND run_at <= ? ORDER BY run_at ASC LIMIT ?")
      .all(nowUtc, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...(r as unknown as BackgroundJob),
      payload: parseJson<Record<string, unknown>>(r.payload, {}),
    }));
  },

  async claimBackgroundJob(id: string): Promise<boolean> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('background_jobs')
        .update({ status: 'running', locked_at: now, updated_at: now })
        .eq('id', id)
        .eq('status', 'pending')
        .select('id');
      return Array.isArray(data) && data.length > 0;
    }
    const info = sqlite
      .prepare("UPDATE background_jobs SET status = 'running', locked_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(now, now, id);
    return info.changes > 0;
  },

  async updateJob(id: string, patch: Partial<BackgroundJob>): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('background_jobs').update({ ...patch, updated_at: now }).eq('id', id);
      return;
    }
    const existing = sqlite.prepare('SELECT * FROM background_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) return;
    const m = {
      status: patch.status ?? String(existing.status),
      attempts: patch.attempts ?? Number(existing.attempts),
      run_at: patch.run_at ?? String(existing.run_at),
      locked_at: patch.locked_at !== undefined ? patch.locked_at : (existing.locked_at ? String(existing.locked_at) : null),
      last_error: patch.last_error ?? String(existing.last_error || ''),
    };
    sqlite
      .prepare('UPDATE background_jobs SET status=?, attempts=?, run_at=?, locked_at=?, last_error=?, updated_at=? WHERE id=?')
      .run(m.status, m.attempts, m.run_at, m.locked_at, m.last_error, now, id);
  },

  async listRecentJobs(organizationId: string, limit = 30): Promise<BackgroundJob[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('background_jobs')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []) as BackgroundJob[];
    }
    const rows = sqlite
      .prepare('SELECT * FROM background_jobs WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...(r as unknown as BackgroundJob),
      payload: parseJson<Record<string, unknown>>(r.payload, {}),
    }));
  },

  async listActiveJobsForCampaign(organizationId: string, campaignId: string): Promise<BackgroundJob[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const rows = await fetchAllSupabaseRows<BackgroundJob>((from, to) =>
        supabaseClient!
          .from('background_jobs')
          .select('id, organization_id, job_type, payload, status, attempts, max_attempts, run_at, locked_at, last_error, created_at, updated_at')
          .eq('organization_id', organizationId)
          .in('status', ['pending', 'running'])
          .order('created_at', { ascending: true })
          .range(from, to)
      );
      return rows.filter((j) => String((j.payload || {}).campaignId || '') === campaignId);
    }
    const rows = sqlite
      .prepare("SELECT * FROM background_jobs WHERE organization_id = ? AND status IN ('pending', 'running')")
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows
      .map((r) => ({
        ...(r as unknown as BackgroundJob),
        payload: parseJson<Record<string, unknown>>(r.payload, {}),
      }))
      .filter((j) => String(j.payload.campaignId || '') === campaignId);
  },

  async listAllActiveGenerateSequenceKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    if (supabaseClient && activeDriver === 'supabase') {
      const rows = await fetchAllSupabaseRows<{ payload: Record<string, unknown> }>((from, to) =>
        supabaseClient!
          .from('background_jobs')
          .select('payload')
          .eq('job_type', 'generate_sequence')
          .in('status', ['pending', 'running'])
          .order('id', { ascending: true })
          .range(from, to)
      );
      for (const r of rows) {
        const cid = String(r.payload?.campaignId || '');
        const clId = String(r.payload?.campaignLeadId || '');
        const step = Number(r.payload?.stepNumber || 1);
        if (cid && clId) keys.add(`${cid}:${clId}:${step}`);
      }
      return keys;
    }
    const rows = sqlite
      .prepare("SELECT payload FROM background_jobs WHERE job_type = 'generate_sequence' AND status IN ('pending', 'running')")
      .all() as Array<{ payload: unknown }>;
    for (const r of rows) {
      const p = parseJson<Record<string, unknown>>(r.payload, {});
      const cid = String(p.campaignId || '');
      const clId = String(p.campaignLeadId || '');
      const step = Number(p.stepNumber || 1);
      if (cid && clId) keys.add(`${cid}:${clId}:${step}`);
    }
    return keys;
  },

  async hasPendingJobForCampaignLead(
    organizationId: string,
    jobType: BackgroundJob['job_type'],
    campaignId: string,
    campaignLeadId: string,
    stepNumber?: number
  ): Promise<boolean> {
    const activeJobs = await this.listActiveJobsForCampaign(organizationId, campaignId);
    return activeJobs.some((j) => {
      if (j.job_type !== jobType) return false;
      if (String(j.payload.campaignLeadId || '') !== campaignLeadId) return false;
      if (stepNumber !== undefined && Number(j.payload.stepNumber || 1) !== stepNumber) return false;
      return true;
    });
  },

  async cancelPendingJobsForCampaign(
    organizationId: string,
    campaignId: string,
    campaignLeadIds?: string[]
  ): Promise<number> {
    const activeJobs = await this.listActiveJobsForCampaign(organizationId, campaignId);
    const filterSet = campaignLeadIds ? new Set(campaignLeadIds) : null;
    const targets = activeJobs.filter((j) => {
      if (j.status !== 'pending') return false;
      if (filterSet && !filterSet.has(String(j.payload.campaignLeadId || ''))) return false;
      return true;
    });
    if (targets.length === 0) return 0;

    const now = nowIso();
    const targetIds = targets.map((t) => t.id);
    if (supabaseClient && activeDriver === 'supabase') {
      for (let i = 0; i < targetIds.length; i += 200) {
        const chunk = targetIds.slice(i, i + 200);
        await supabaseClient
          .from('background_jobs')
          .update({
            status: 'completed',
            locked_at: null,
            last_error: 'Cancelled: campaign paused, stopped, or lead removed',
            updated_at: now,
          })
          .in('id', chunk)
          .eq('status', 'pending');
      }
      return targetIds.length;
    }

    const tx = sqlite.transaction((batch: string[]) => {
      const placeholders = batch.map(() => '?').join(',');
      sqlite
        .prepare(
          `UPDATE background_jobs SET status = 'completed', locked_at = NULL, last_error = 'Cancelled: campaign paused, stopped, or lead removed', updated_at = ?
           WHERE id IN (${placeholders}) AND status = 'pending'`
        )
        .run(now, ...batch);
    });
    for (let i = 0; i < targetIds.length; i += 200) {
      tx(targetIds.slice(i, i + 200));
    }
    return targetIds.length;
  },

  async deferJobRunAt(id: string, nextRunAtIso: string, reason = ''): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('background_jobs')
        .update({
          status: 'pending',
          run_at: nextRunAtIso,
          locked_at: null,
          last_error: reason,
          updated_at: now,
        })
        .eq('id', id);
      return;
    }
    sqlite
      .prepare('UPDATE background_jobs SET status = ?, run_at = ?, locked_at = NULL, last_error = ?, updated_at = ? WHERE id = ?')
      .run('pending', nextRunAtIso, reason, now, id);
  },

  async resetStaleRunningJobs(): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('background_jobs')
        .update({ status: 'pending', locked_at: null, updated_at: now })
        .eq('status', 'running');
      await supabaseClient
        .from('scheduled_emails')
        .update({ status: 'pending', updated_at: now })
        .eq('status', 'processing');
      return;
    }
    sqlite.prepare("UPDATE background_jobs SET status = 'pending', locked_at = NULL, updated_at = ? WHERE status = 'running'").run(now);
    sqlite.prepare("UPDATE scheduled_emails SET status = 'pending', updated_at = ? WHERE status = 'processing'").run(now);
  },

  // ===== Persistent Lead Research Queue =====
  async enqueueResearchJob(
    organizationId: string,
    input: {
      leadId: string;
      priority?: number;
      researchVersion?: number;
      force?: boolean;
      maxAttempts?: number;
    }
  ): Promise<{ job: ResearchJob | null; created: boolean; reason?: string }> {
    const lead = await this.getLead(organizationId, input.leadId);
    if (!lead || !lead.website?.trim()) {
      return { job: null, created: false, reason: 'no_website' };
    }
    const version = Math.max(1, Number(input.researchVersion ?? lead.research_version ?? 1));
    const priority = Number(input.priority ?? 50);
    const maxAttempts = Math.max(1, Number(input.maxAttempts ?? 7));

    if (!input.force && lead.research_status === 'completed') {
      const existingReport = await this.getLeadResearch(organizationId, lead.id);
      if (existingReport) {
        return { job: null, created: false, reason: 'already_completed' };
      }
    }

    const now = nowIso();
    const settings = await this.getSettings(organizationId);
    const initialStatus: ResearchJobStatus = settings.research_worker_paused ? 'paused' : 'waiting';

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { data: activeRows } = await client
        .from('research_jobs')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('lead_id', lead.id)
        .eq('research_version', version)
        .in('status', ['waiting', 'processing', 'retrying', 'paused'])
        .limit(1);
      const existing = activeRows?.[0] ? mapResearchJobRow(activeRows[0] as Record<string, unknown>) : null;
      if (existing) {
        if (input.force && existing.status !== 'processing') {
          const resetPriority = Math.max(existing.priority, priority);
          const resetStage = initialStatus === 'paused' ? 'paused' : 'queued';
          setLiveJobDiag(existing.id, lead.id, { stage: resetStage, progress_pct: 0 });
          const { data: resetRow } = await runSupabaseMutationWithColFallback(
            'research_jobs',
            {
              status: initialStatus,
              stage: resetStage,
              progress_pct: 0,
              attempts: 0,
              priority: resetPriority,
              next_retry_at: null,
              last_error: '',
              updated_at: now,
            },
            (san) => client.from('research_jobs').update(san).eq('id', existing.id).select('*').single()
          );
          if (lead.research_status !== 'pending' || lead.research_error) {
            await this.updateLead(organizationId, lead.id, { research_status: 'pending', research_error: '' });
          }
          return {
            job: resetRow ? mapResearchJobRow(resetRow as Record<string, unknown>) : { ...existing, status: initialStatus, stage: resetStage, progress_pct: 0, attempts: 0, priority: resetPriority, next_retry_at: null, last_error: '', updated_at: now },
            created: false,
            reason: 'reset_to_waiting',
          };
        }
        if (priority > existing.priority && existing.status !== 'processing') {
          const { data: upgraded } = await client
            .from('research_jobs')
            .update({ priority, updated_at: now })
            .eq('id', existing.id)
            .select('*')
            .single();
          return { job: upgraded ? mapResearchJobRow(upgraded as Record<string, unknown>) : existing, created: false, reason: 'priority_updated' };
        }
        return { job: existing, created: false, reason: 'duplicate_active' };
      }

      const job: ResearchJob = {
        id: newId(),
        organization_id: organizationId,
        lead_id: lead.id,
        research_version: version,
        priority,
        status: initialStatus,
        stage: initialStatus === 'paused' ? 'paused' : 'queued',
        progress_pct: 0,
        attempts: 0,
        max_attempts: maxAttempts,
        worker_id: null,
        lease_expires_at: null,
        created_at: now,
        started_at: null,
        completed_at: null,
        last_attempt_at: null,
        next_retry_at: null,
        last_error: '',
        duration_ms: null,
        provider_used: '',
        model_used: '',
        provider_attempted: '',
        model_attempted: '',
        key_id_used: '',
        key_name_used: '',
        crawl_endpoint_used: '',
        crawl_status: '',
        crawl_error: '',
        context_budget_override: null,
        cached_crawl_json: '',
        updated_at: now,
      };
      setLiveJobDiag(job.id, lead.id, { stage: job.stage, progress_pct: 0 });
      const { error } = await runSupabaseMutationWithColFallback(
        'research_jobs',
        job as unknown as Record<string, unknown>,
        (san) => client.from('research_jobs').insert(san).select('id').maybeSingle()
      );
      if (error) return { job: null, created: false, reason: error.message };
      if (lead.research_status !== 'pending') {
        await this.updateLead(organizationId, lead.id, { research_status: 'pending', research_error: '' });
      }
      return { job, created: true };
    }

    const existingRow = sqlite
      .prepare(
        `SELECT * FROM research_jobs
         WHERE organization_id = ? AND lead_id = ? AND research_version = ?
           AND status IN ('waiting', 'processing', 'retrying', 'paused')
         LIMIT 1`
      )
      .get(organizationId, lead.id, version) as Record<string, unknown> | undefined;

    if (existingRow) {
      const existing = mapResearchJobRow(existingRow);
      if (input.force && existing.status !== 'processing') {
        const resetPriority = Math.max(existing.priority, priority);
        const resetStage = initialStatus === 'paused' ? 'paused' : 'queued';
        sqlite
          .prepare(
            `UPDATE research_jobs
             SET status = ?, stage = ?, progress_pct = 0, attempts = 0, priority = ?, next_retry_at = NULL, last_error = '', updated_at = ?
             WHERE id = ?`
          )
          .run(initialStatus, resetStage, resetPriority, now, existing.id);
        if (lead.research_status !== 'pending' || lead.research_error) {
          sqlite
            .prepare("UPDATE leads SET research_status = 'pending', research_error = '', updated_at = ? WHERE organization_id = ? AND id = ?")
            .run(now, organizationId, lead.id);
        }
        return {
          job: {
            ...existing,
            status: initialStatus,
            stage: resetStage,
            progress_pct: 0,
            attempts: 0,
            priority: resetPriority,
            next_retry_at: null,
            last_error: '',
            updated_at: now,
          },
          created: false,
          reason: 'reset_to_waiting',
        };
      }
      if (priority > existing.priority && existing.status !== 'processing') {
        sqlite
          .prepare('UPDATE research_jobs SET priority = ?, updated_at = ? WHERE id = ?')
          .run(priority, now, existing.id);
        return { job: { ...existing, priority, updated_at: now }, created: false, reason: 'priority_updated' };
      }
      return { job: existing, created: false, reason: 'duplicate_active' };
    }

    const job: ResearchJob = {
      id: newId(),
      organization_id: organizationId,
      lead_id: lead.id,
      research_version: version,
      priority,
      status: initialStatus,
      stage: initialStatus === 'paused' ? 'paused' : 'queued',
      progress_pct: 0,
      attempts: 0,
      max_attempts: maxAttempts,
      worker_id: null,
      lease_expires_at: null,
      created_at: now,
      started_at: null,
      completed_at: null,
      last_attempt_at: null,
      next_retry_at: null,
      last_error: '',
      duration_ms: null,
      provider_used: '',
      model_used: '',
      provider_attempted: '',
      model_attempted: '',
      key_id_used: '',
      key_name_used: '',
      crawl_endpoint_used: '',
      crawl_status: '',
      crawl_error: '',
      context_budget_override: null,
      cached_crawl_json: '',
      updated_at: now,
    };

    try {
      sqlite
        .prepare(
          `INSERT INTO research_jobs (
            id, organization_id, lead_id, research_version, priority, status, stage, progress_pct, attempts, max_attempts,
            worker_id, lease_expires_at, created_at, started_at, completed_at, last_attempt_at, next_retry_at,
            last_error, duration_ms, provider_used, model_used, provider_attempted, model_attempted,
            key_id_used, key_name_used, crawl_endpoint_used, crawl_status, crawl_error,
            context_budget_override, cached_crawl_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, NULL, ?, NULL, NULL, NULL, NULL, '', NULL, '', '', '', '', '', '', '', '', '', NULL, '', ?)`
        )
        .run(
          job.id,
          job.organization_id,
          job.lead_id,
          job.research_version,
          job.priority,
          job.status,
          job.stage || 'queued',
          job.max_attempts,
          job.created_at,
          job.updated_at
        );
      if (lead.research_status !== 'pending') {
        sqlite
          .prepare("UPDATE leads SET research_status = 'pending', research_error = '', updated_at = ? WHERE organization_id = ? AND id = ?")
          .run(now, organizationId, lead.id);
      }
      return { job, created: true };
    } catch {
      return { job: null, created: false, reason: 'duplicate_active' };
    }
  },

  async bulkEnqueueResearchJobs(
    organizationId: string,
    leadIds: string[],
    options: { priority?: number; force?: boolean } = {}
  ): Promise<{ enqueued: number; skipped: number }> {
    let enqueued = 0;
    let skipped = 0;
    for (const leadId of leadIds) {
      const res = await this.enqueueResearchJob(organizationId, {
        leadId,
        priority: options.priority ?? 50,
        force: options.force ?? false,
      });
      if (res.created) enqueued++;
      else skipped++;
    }
    return { enqueued, skipped };
  },

  async claimNextResearchJob(
    workerId: string,
    leaseMs = 120_000,
    organizationId?: string
  ): Promise<ResearchJob | null> {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const leaseUntil = new Date(nowMs + leaseMs).toISOString();

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      let query = client
        .from('research_jobs')
        .select('*')
        .in('status', ['waiting', 'retrying'])
        .or(`next_retry_at.is.null,next_retry_at.lte.${now}`);
      if (organizationId) query = query.eq('organization_id', organizationId);
      const { data } = await query
        .order('priority', { ascending: false })
        .order('created_at', { ascending: true })
        .limit(40);
      const candidates = ((data || []) as Array<Record<string, unknown>>).map(mapResearchJobRow);
      for (const cand of candidates) {
        if (cand.next_retry_at && cand.next_retry_at > now) continue;
        const settings = await this.getSettings(cand.organization_id);
        if (settings.research_worker_paused) continue;
        setLiveJobDiag(cand.id, cand.lead_id, {
          stage: 'crawling',
          progress_pct: 10,
          last_attempt_at: now,
        });
        const { data: claimed } = await runSupabaseMutationWithColFallback(
          'research_jobs',
          {
            status: 'processing',
            stage: 'crawling',
            progress_pct: 10,
            worker_id: workerId,
            lease_expires_at: leaseUntil,
            started_at: cand.started_at || now,
            last_attempt_at: now,
            updated_at: now,
          },
          (san) =>
            client
              .from('research_jobs')
              .update(san)
              .eq('id', cand.id)
              .in('status', ['waiting', 'retrying'])
              .select('*')
        );
        if (Array.isArray(claimed) && claimed.length > 0) {
          const mapped = mapResearchJobRow(claimed[0] as Record<string, unknown>);
          await client
            .from('leads')
            .update({ research_status: 'researching', updated_at: now })
            .eq('organization_id', mapped.organization_id)
            .eq('id', mapped.lead_id);
          return mapped;
        }
      }
      return null;
    }

    const orgFilter = organizationId ? 'AND rj.organization_id = ?' : '';
    const args: unknown[] = [now];
    if (organizationId) args.push(organizationId);
    const candidates = sqlite
      .prepare(
        `SELECT rj.*
         FROM research_jobs rj
         LEFT JOIN application_settings s ON s.organization_id = rj.organization_id
         WHERE rj.status IN ('waiting', 'retrying')
           AND (rj.next_retry_at IS NULL OR rj.next_retry_at <= ?)
           AND COALESCE(s.research_worker_paused, 0) = 0
           ${orgFilter}
         ORDER BY rj.priority DESC, rj.created_at ASC
         LIMIT 5`
      )
      .all(...args) as Array<Record<string, unknown>>;

    for (const row of candidates) {
      const cand = mapResearchJobRow(row);
      const info = sqlite
        .prepare(
          `UPDATE research_jobs
           SET status = 'processing',
               stage = 'crawling',
               progress_pct = 10,
               worker_id = ?,
               lease_expires_at = ?,
               started_at = COALESCE(started_at, ?),
               last_attempt_at = ?,
               updated_at = ?
           WHERE id = ? AND status IN ('waiting', 'retrying')`
        )
        .run(workerId, leaseUntil, now, now, now, cand.id);
      if (info.changes > 0) {
        sqlite
          .prepare("UPDATE leads SET research_status = 'researching', updated_at = ? WHERE organization_id = ? AND id = ?")
          .run(now, cand.organization_id, cand.lead_id);
        const updated = sqlite.prepare('SELECT * FROM research_jobs WHERE id = ?').get(cand.id) as Record<string, unknown>;
        return mapResearchJobRow(updated);
      }
    }
    return null;
  },

  async renewResearchJobLease(jobId: string, workerId: string, leaseMs = 120_000): Promise<boolean> {
    const now = nowIso();
    const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('research_jobs')
        .update({ lease_expires_at: leaseUntil, updated_at: now })
        .eq('id', jobId)
        .eq('worker_id', workerId)
        .eq('status', 'processing')
        .select('id');
      return Array.isArray(data) && data.length > 0;
    }
    const info = sqlite
      .prepare(
        `UPDATE research_jobs SET lease_expires_at = ?, updated_at = ?
         WHERE id = ? AND worker_id = ? AND status = 'processing'`
      )
      .run(leaseUntil, now, jobId, workerId);
    return info.changes > 0;
  },

  async updateResearchJobProgress(
    jobId: string,
    patch: {
      leadId?: string;
      stage?: string;
      progressPct?: number;
      providerAttempted?: string;
      modelAttempted?: string;
      keyIdUsed?: string;
      keyNameUsed?: string;
      crawlEndpointUsed?: string;
      crawlStatus?: string;
      crawlError?: string;
      cachedCrawlJson?: string;
      contextBudgetOverride?: number | null;
    }
  ): Promise<void> {
    const now = nowIso();
    const updates: Record<string, unknown> = { updated_at: now };
    const diagPatch: Partial<LiveJobDiag> = {};
    if (patch.stage !== undefined) {
      updates.stage = patch.stage;
      diagPatch.stage = patch.stage;
    }
    if (patch.progressPct !== undefined) {
      const pct = Math.max(0, Math.min(100, Math.round(patch.progressPct)));
      updates.progress_pct = pct;
      diagPatch.progress_pct = pct;
    }
    if (patch.providerAttempted !== undefined) {
      updates.provider_attempted = patch.providerAttempted;
      diagPatch.provider_attempted = patch.providerAttempted;
    }
    if (patch.modelAttempted !== undefined) {
      updates.model_attempted = patch.modelAttempted;
      diagPatch.model_attempted = patch.modelAttempted;
    }
    if (patch.keyIdUsed !== undefined) {
      updates.key_id_used = patch.keyIdUsed;
      diagPatch.key_id_used = patch.keyIdUsed;
    }
    if (patch.keyNameUsed !== undefined) {
      updates.key_name_used = patch.keyNameUsed;
      diagPatch.key_name_used = patch.keyNameUsed;
    }
    if (patch.crawlEndpointUsed !== undefined) {
      updates.crawl_endpoint_used = patch.crawlEndpointUsed;
      diagPatch.crawl_endpoint_used = patch.crawlEndpointUsed;
    }
    if (patch.crawlStatus !== undefined) {
      updates.crawl_status = patch.crawlStatus;
      diagPatch.crawl_status = patch.crawlStatus;
    }
    if (patch.crawlError !== undefined) {
      updates.crawl_error = patch.crawlError.slice(0, 400);
      diagPatch.crawl_error = patch.crawlError.slice(0, 400);
    }
    if (patch.cachedCrawlJson !== undefined) {
      updates.cached_crawl_json = patch.cachedCrawlJson;
      diagPatch.cached_crawl_json = patch.cachedCrawlJson;
    }
    if (patch.contextBudgetOverride !== undefined) {
      updates.context_budget_override = patch.contextBudgetOverride;
      diagPatch.context_budget_override = patch.contextBudgetOverride;
    }

    setLiveJobDiag(jobId, patch.leadId, diagPatch);

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      await runSupabaseMutationWithColFallback('research_jobs', updates, (san) =>
        client.from('research_jobs').update(san).eq('id', jobId).select('id').maybeSingle()
      );
      return;
    }
    const keys = Object.keys(updates);
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    sqlite.prepare(`UPDATE research_jobs SET ${setSql} WHERE id = ?`).run(...keys.map((k) => updates[k]), jobId);
  },

  async completeResearchJob(
    jobId: string,
    meta: {
      leadId?: string;
      durationMs?: number;
      providerUsed?: string;
      modelUsed?: string;
      keyIdUsed?: string;
      keyNameUsed?: string;
      crawlEndpointUsed?: string;
      crawlStatus?: string;
      isPartial?: boolean;
    } = {}
  ): Promise<void> {
    const now = nowIso();
    const finalStage = meta.isPartial ? 'completed_partial' : 'completed';
    setLiveJobDiag(jobId, meta.leadId, {
      stage: finalStage,
      progress_pct: 100,
      provider_attempted: meta.providerUsed ?? '',
      model_attempted: meta.modelUsed ?? '',
      key_id_used: meta.keyIdUsed ?? '',
      key_name_used: meta.keyNameUsed ?? '',
      crawl_endpoint_used: meta.crawlEndpointUsed ?? '',
      crawl_status: meta.crawlStatus ?? '',
      crawl_error: '',
      cached_crawl_json: '',
    });

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      await runSupabaseMutationWithColFallback(
        'research_jobs',
        {
          status: 'completed',
          stage: finalStage,
          progress_pct: 100,
          worker_id: null,
          lease_expires_at: null,
          completed_at: now,
          last_error: '',
          duration_ms: meta.durationMs ?? null,
          provider_used: meta.providerUsed ?? '',
          model_used: meta.modelUsed ?? '',
          provider_attempted: meta.providerUsed ?? '',
          model_attempted: meta.modelUsed ?? '',
          ...(meta.keyIdUsed ? { key_id_used: meta.keyIdUsed } : {}),
          ...(meta.keyNameUsed ? { key_name_used: meta.keyNameUsed } : {}),
          ...(meta.crawlEndpointUsed ? { crawl_endpoint_used: meta.crawlEndpointUsed } : {}),
          ...(meta.crawlStatus ? { crawl_status: meta.crawlStatus } : {}),
          crawl_error: '',
          cached_crawl_json: '',
          updated_at: now,
        },
        (san) => client.from('research_jobs').update(san).eq('id', jobId).select('id').maybeSingle()
      );
      return;
    }
    sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'completed', stage = ?, progress_pct = 100, worker_id = NULL, lease_expires_at = NULL, completed_at = ?,
             last_error = '', duration_ms = ?, provider_used = ?, model_used = ?,
             provider_attempted = CASE WHEN ? <> '' THEN ? ELSE provider_attempted END,
             model_attempted = CASE WHEN ? <> '' THEN ? ELSE model_attempted END,
             key_id_used = CASE WHEN ? <> '' THEN ? ELSE key_id_used END,
             key_name_used = CASE WHEN ? <> '' THEN ? ELSE key_name_used END,
             crawl_endpoint_used = CASE WHEN ? <> '' THEN ? ELSE crawl_endpoint_used END,
             crawl_status = CASE WHEN ? <> '' THEN ? ELSE crawl_status END,
             crawl_error = '',
             cached_crawl_json = '', updated_at = ?
         WHERE id = ?`
      )
      .run(
        finalStage,
        now,
        meta.durationMs ?? null,
        meta.providerUsed ?? '',
        meta.modelUsed ?? '',
        meta.providerUsed ?? '',
        meta.providerUsed ?? '',
        meta.modelUsed ?? '',
        meta.modelUsed ?? '',
        meta.keyIdUsed ?? '',
        meta.keyIdUsed ?? '',
        meta.keyNameUsed ?? '',
        meta.keyNameUsed ?? '',
        meta.crawlEndpointUsed ?? '',
        meta.crawlEndpointUsed ?? '',
        meta.crawlStatus ?? '',
        meta.crawlStatus ?? '',
        now,
        jobId
      );
  },

  async rescheduleResearchJob(
    jobId: string,
    input: {
      nextRetryAt: string;
      error: string;
      incrementAttempt?: boolean;
      providerUsed?: string;
      modelUsed?: string;
      providerAttempted?: string;
      modelAttempted?: string;
      keyIdUsed?: string;
      keyNameUsed?: string;
      crawlEndpointUsed?: string;
      crawlStatus?: string;
      crawlError?: string;
      stage?: string;
      progressPct?: number;
      contextBudgetOverride?: number | null;
    }
  ): Promise<{ finalStatus: ResearchJobStatus; attempts: number }> {
    const now = nowIso();
    const shouldIncrement = input.incrementAttempt !== false;

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const { data: row } = await client.from('research_jobs').select('*').eq('id', jobId).maybeSingle();
      if (!row) return { finalStatus: 'failed', attempts: 0 };
      const job = mapResearchJobRow(row as Record<string, unknown>);
      const nextAttempts = shouldIncrement ? job.attempts + 1 : job.attempts;
      const exhausted = nextAttempts >= job.max_attempts;
      const finalStatus: ResearchJobStatus = exhausted ? 'failed' : 'retrying';
      const nextStage = exhausted ? 'failed' : input.stage || 'retry_scheduled';
      const nextPct = exhausted ? 0 : input.progressPct ?? job.progress_pct ?? 20;
      const provAttempted = input.providerAttempted ?? input.providerUsed ?? job.provider_attempted ?? '';
      const modAttempted = input.modelAttempted ?? input.modelUsed ?? job.model_attempted ?? '';

      setLiveJobDiag(jobId, job.lead_id, {
        stage: nextStage,
        progress_pct: nextPct,
        last_attempt_at: now,
        provider_attempted: provAttempted,
        model_attempted: modAttempted,
        key_id_used: input.keyIdUsed ?? job.key_id_used ?? '',
        key_name_used: input.keyNameUsed ?? job.key_name_used ?? '',
        crawl_endpoint_used: input.crawlEndpointUsed ?? job.crawl_endpoint_used ?? '',
        crawl_status: input.crawlStatus ?? job.crawl_status ?? '',
        crawl_error: input.crawlError ?? job.crawl_error ?? '',
        context_budget_override:
          input.contextBudgetOverride !== undefined ? input.contextBudgetOverride : job.context_budget_override ?? null,
      });

      await runSupabaseMutationWithColFallback(
        'research_jobs',
        {
          status: finalStatus,
          stage: nextStage,
          progress_pct: nextPct,
          attempts: nextAttempts,
          worker_id: null,
          lease_expires_at: null,
          last_attempt_at: now,
          next_retry_at: exhausted ? null : input.nextRetryAt,
          last_error: input.error.slice(0, 600),
          provider_used: input.providerUsed ?? job.provider_used,
          model_used: input.modelUsed ?? job.model_used,
          provider_attempted: provAttempted,
          model_attempted: modAttempted,
          key_id_used: input.keyIdUsed ?? job.key_id_used ?? '',
          key_name_used: input.keyNameUsed ?? job.key_name_used ?? '',
          crawl_endpoint_used: input.crawlEndpointUsed ?? job.crawl_endpoint_used ?? '',
          crawl_status: input.crawlStatus ?? job.crawl_status ?? '',
          crawl_error: (input.crawlError ?? job.crawl_error ?? '').slice(0, 400),
          context_budget_override:
            input.contextBudgetOverride !== undefined ? input.contextBudgetOverride : job.context_budget_override ?? null,
          updated_at: now,
        },
        (san) => client.from('research_jobs').update(san).eq('id', jobId).select('id').maybeSingle()
      );
      return { finalStatus, attempts: nextAttempts };
    }

    const row = sqlite.prepare('SELECT * FROM research_jobs WHERE id = ?').get(jobId) as Record<string, unknown> | undefined;
    if (!row) return { finalStatus: 'failed', attempts: 0 };
    const job = mapResearchJobRow(row);
    const nextAttempts = shouldIncrement ? job.attempts + 1 : job.attempts;
    const exhausted = nextAttempts >= job.max_attempts;
    const finalStatus: ResearchJobStatus = exhausted ? 'failed' : 'retrying';
    sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = ?, stage = ?, progress_pct = ?, attempts = ?, worker_id = NULL, lease_expires_at = NULL,
             last_attempt_at = ?, next_retry_at = ?, last_error = ?, provider_used = ?, model_used = ?,
             provider_attempted = ?, model_attempted = ?,
             key_id_used = ?, key_name_used = ?, crawl_endpoint_used = ?, crawl_status = ?, crawl_error = ?,
             context_budget_override = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        finalStatus,
        exhausted ? 'failed' : input.stage || 'retry_scheduled',
        exhausted ? 0 : input.progressPct ?? job.progress_pct ?? 20,
        nextAttempts,
        now,
        exhausted ? null : input.nextRetryAt,
        input.error.slice(0, 600),
        input.providerUsed ?? job.provider_used,
        input.modelUsed ?? job.model_used,
        input.providerAttempted ?? input.providerUsed ?? job.provider_attempted ?? '',
        input.modelAttempted ?? input.modelUsed ?? job.model_attempted ?? '',
        input.keyIdUsed ?? job.key_id_used ?? '',
        input.keyNameUsed ?? job.key_name_used ?? '',
        input.crawlEndpointUsed ?? job.crawl_endpoint_used ?? '',
        input.crawlStatus ?? job.crawl_status ?? '',
        (input.crawlError ?? job.crawl_error ?? '').slice(0, 400),
        input.contextBudgetOverride !== undefined ? input.contextBudgetOverride : job.context_budget_override ?? null,
        now,
        jobId
      );
    return { finalStatus, attempts: nextAttempts };
  },

  async failResearchJob(
    jobId: string,
    error: string,
    meta: {
      leadId?: string;
      providerAttempted?: string;
      modelAttempted?: string;
      keyIdUsed?: string;
      keyNameUsed?: string;
      crawlEndpointUsed?: string;
      crawlStatus?: string;
      crawlError?: string;
    } = {}
  ): Promise<void> {
    const now = nowIso();
    setLiveJobDiag(jobId, meta.leadId, {
      stage: 'failed',
      progress_pct: 0,
      last_attempt_at: now,
      ...(meta.providerAttempted ? { provider_attempted: meta.providerAttempted } : {}),
      ...(meta.modelAttempted ? { model_attempted: meta.modelAttempted } : {}),
      ...(meta.keyIdUsed ? { key_id_used: meta.keyIdUsed } : {}),
      ...(meta.keyNameUsed ? { key_name_used: meta.keyNameUsed } : {}),
      ...(meta.crawlEndpointUsed ? { crawl_endpoint_used: meta.crawlEndpointUsed } : {}),
      ...(meta.crawlStatus ? { crawl_status: meta.crawlStatus } : {}),
      ...(meta.crawlError ? { crawl_error: meta.crawlError } : {}),
    });

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      await runSupabaseMutationWithColFallback(
        'research_jobs',
        {
          status: 'failed',
          stage: 'failed',
          progress_pct: 0,
          worker_id: null,
          lease_expires_at: null,
          last_attempt_at: now,
          last_error: error.slice(0, 600),
          ...(meta.providerAttempted ? { provider_attempted: meta.providerAttempted } : {}),
          ...(meta.modelAttempted ? { model_attempted: meta.modelAttempted } : {}),
          ...(meta.keyIdUsed ? { key_id_used: meta.keyIdUsed } : {}),
          ...(meta.keyNameUsed ? { key_name_used: meta.keyNameUsed } : {}),
          ...(meta.crawlEndpointUsed ? { crawl_endpoint_used: meta.crawlEndpointUsed } : {}),
          ...(meta.crawlStatus ? { crawl_status: meta.crawlStatus } : {}),
          ...(meta.crawlError ? { crawl_error: meta.crawlError.slice(0, 400) } : {}),
          updated_at: now,
        },
        (san) => client.from('research_jobs').update(san).eq('id', jobId).select('id').maybeSingle()
      );
      return;
    }
    sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'failed', stage = 'failed', progress_pct = 0, worker_id = NULL, lease_expires_at = NULL, last_attempt_at = ?,
             last_error = ?,
             provider_attempted = CASE WHEN ? <> '' THEN ? ELSE provider_attempted END,
             model_attempted = CASE WHEN ? <> '' THEN ? ELSE model_attempted END,
             key_id_used = CASE WHEN ? <> '' THEN ? ELSE key_id_used END,
             key_name_used = CASE WHEN ? <> '' THEN ? ELSE key_name_used END,
             crawl_endpoint_used = CASE WHEN ? <> '' THEN ? ELSE crawl_endpoint_used END,
             crawl_status = CASE WHEN ? <> '' THEN ? ELSE crawl_status END,
             crawl_error = CASE WHEN ? <> '' THEN ? ELSE crawl_error END,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        now,
        error.slice(0, 600),
        meta.providerAttempted ?? '',
        meta.providerAttempted ?? '',
        meta.modelAttempted ?? '',
        meta.modelAttempted ?? '',
        meta.keyIdUsed ?? '',
        meta.keyIdUsed ?? '',
        meta.keyNameUsed ?? '',
        meta.keyNameUsed ?? '',
        meta.crawlEndpointUsed ?? '',
        meta.crawlEndpointUsed ?? '',
        meta.crawlStatus ?? '',
        meta.crawlStatus ?? '',
        (meta.crawlError ?? '').slice(0, 400),
        (meta.crawlError ?? '').slice(0, 400),
        now,
        jobId
      );
  },

  async getCrawlCache(urlKey: string): Promise<CrawlCacheEntry | null> {
    const now = nowIso();
    const memHit = inMemoryCrawlCache.get(urlKey);
    if (memHit && memHit.expires_at > now) {
      return memHit;
    } else if (memHit) {
      inMemoryCrawlCache.delete(urlKey);
    }

    if (supabaseClient && activeDriver === 'supabase') {
      if (supabaseCrawlCacheAvailable !== false) {
        try {
          const { data, error } = await supabaseClient
            .from('crawl_cache')
            .select('*')
            .eq('url_key', urlKey)
            .gt('expires_at', now)
            .maybeSingle();
          if (error) {
            if (/crawl_cache|schema cache|does not exist/i.test(error.message || '')) {
              supabaseCrawlCacheAvailable = false;
            }
          } else {
            supabaseCrawlCacheAvailable = true;
            if (data) {
              const entry: CrawlCacheEntry = {
                url_key: String(data.url_key),
                canonical_url: String(data.canonical_url || ''),
                source_urls: parseJson<string[]>(data.source_urls, []),
                raw_markdown: String(data.raw_markdown || ''),
                fetched_at: String(data.fetched_at),
                expires_at: String(data.expires_at),
              };
              inMemoryCrawlCache.set(urlKey, entry);
              return entry;
            }
          }
        } catch {
          // Fall through cleanly to in-memory cache
        }
      }
      return null;
    }

    const row = sqlite
      .prepare('SELECT * FROM crawl_cache WHERE url_key = ? AND expires_at > ?')
      .get(urlKey, now) as Record<string, unknown> | undefined;
    if (!row) return null;
    const entry: CrawlCacheEntry = {
      url_key: String(row.url_key),
      canonical_url: String(row.canonical_url || ''),
      source_urls: parseJson<string[]>(row.source_urls, []),
      raw_markdown: String(row.raw_markdown || ''),
      fetched_at: String(row.fetched_at),
      expires_at: String(row.expires_at),
    };
    inMemoryCrawlCache.set(urlKey, entry);
    return entry;
  },

  async setCrawlCache(input: {
    urlKey: string;
    canonicalUrl: string;
    sourceUrls: string[];
    rawMarkdown: string;
    ttlMs?: number;
  }): Promise<void> {
    const fetchedAt = nowIso();
    const ttlMs = Math.max(60_000, input.ttlMs ?? 6 * 60 * 60 * 1000);
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const entry: CrawlCacheEntry = {
      url_key: input.urlKey,
      canonical_url: input.canonicalUrl,
      source_urls: input.sourceUrls,
      raw_markdown: input.rawMarkdown,
      fetched_at: fetchedAt,
      expires_at: expiresAt,
    };
    inMemoryCrawlCache.set(input.urlKey, entry);
    if (inMemoryCrawlCache.size > 500) {
      const oldestKey = inMemoryCrawlCache.keys().next().value;
      if (oldestKey) inMemoryCrawlCache.delete(oldestKey);
    }

    if (supabaseClient && activeDriver === 'supabase') {
      if (supabaseCrawlCacheAvailable !== false) {
        try {
          const { error } = await supabaseClient.from('crawl_cache').upsert({
            url_key: input.urlKey,
            canonical_url: input.canonicalUrl,
            source_urls: input.sourceUrls,
            raw_markdown: input.rawMarkdown,
            fetched_at: fetchedAt,
            expires_at: expiresAt,
          });
          if (error) {
            if (/crawl_cache|schema cache|does not exist/i.test(error.message || '')) {
              supabaseCrawlCacheAvailable = false;
            }
          } else {
            supabaseCrawlCacheAvailable = true;
          }
        } catch {
          // Keep in-memory crawl cache entry active
        }
      }
      return;
    }

    sqlite
      .prepare(
        `INSERT INTO crawl_cache (url_key, canonical_url, source_urls, raw_markdown, fetched_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(url_key) DO UPDATE SET
           canonical_url = excluded.canonical_url,
           source_urls = excluded.source_urls,
           raw_markdown = excluded.raw_markdown,
           fetched_at = excluded.fetched_at,
           expires_at = excluded.expires_at`
      )
      .run(
        input.urlKey,
        input.canonicalUrl,
        JSON.stringify(input.sourceUrls),
        input.rawMarkdown,
        fetchedAt,
        expiresAt
      );
  },

  async getRecentApiErrorCounts(organizationId: string): Promise<{ apiErrorsToday: number; rateLimitsToday: number }> {
    const todayPrefix = nowIso().slice(0, 10);
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('gemini_usage_logs')
        .select('status')
        .eq('organization_id', organizationId)
        .gte('created_at', `${todayPrefix}T00:00:00.000Z`);
      const rows = (data || []) as Array<{ status?: string }>;
      return {
        apiErrorsToday: rows.filter((r) => r.status !== 'success').length,
        rateLimitsToday: rows.filter((r) => r.status === 'rate_limited').length,
      };
    }
    const row = sqlite
      .prepare(
        `SELECT
          SUM(CASE WHEN status <> 'success' THEN 1 ELSE 0 END) AS err_cnt,
          SUM(CASE WHEN status = 'rate_limited' THEN 1 ELSE 0 END) AS rl_cnt
         FROM gemini_usage_logs
         WHERE organization_id = ? AND created_at >= ?`
      )
      .get(organizationId, `${todayPrefix}T00:00:00`) as { err_cnt?: number; rl_cnt?: number } | undefined;
    return {
      apiErrorsToday: Number(row?.err_cnt || 0),
      rateLimitsToday: Number(row?.rl_cnt || 0),
    };
  },

  async recoverStaleResearchJobs(forceAllProcessing = false): Promise<number> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('research_jobs')
        .update({
          status: 'waiting',
          worker_id: null,
          lease_expires_at: null,
          next_retry_at: null,
          updated_at: now,
        })
        .eq('status', 'processing');
      if (!forceAllProcessing) {
        query = query.or(`lease_expires_at.is.null,lease_expires_at.lte.${now}`);
      }
      const { data } = await query.select('id, lead_id, organization_id');
      const rows = (data || []) as Array<{ id: string; lead_id: string; organization_id: string }>;
      for (const r of rows) {
        await supabaseClient
          .from('leads')
          .update({ research_status: 'pending', updated_at: now })
          .eq('id', r.lead_id)
          .eq('research_status', 'researching');
      }

      // Also heal any orphan leads stuck in research_status='researching' with no active processing job
      let orphanFixedCount = 0;
      try {
        const { data: researchingLeads } = await supabaseClient
          .from('leads')
          .select('id, organization_id')
          .eq('research_status', 'researching');
        const stuckLeads = (researchingLeads || []) as Array<{ id: string; organization_id: string }>;
        if (stuckLeads.length > 0) {
          const { data: activeProcessingJobs } = await supabaseClient
            .from('research_jobs')
            .select('lead_id')
            .eq('status', 'processing');
          const activeLeadIds = new Set(
            ((activeProcessingJobs || []) as Array<{ lead_id: string }>).map((j) => String(j.lead_id))
          );
          const orphanIds = stuckLeads
            .map((l) => String(l.id))
            .filter((id) => !activeLeadIds.has(id));
          for (let i = 0; i < orphanIds.length; i += 100) {
            const chunk = orphanIds.slice(i, i + 100);
            const { data: healed } = await supabaseClient
              .from('leads')
              .update({ research_status: 'pending', updated_at: now })
              .in('id', chunk)
              .eq('research_status', 'researching')
              .select('id');
            orphanFixedCount += Array.isArray(healed) ? healed.length : chunk.length;
          }
        }
      } catch {
        // Non-fatal orphan check
      }

      return rows.length + orphanFixedCount;
    }

    // First heal any true orphan leads stuck in 'researching' with no active 'processing' job
    const orphanInfo = sqlite
      .prepare(
        `UPDATE leads
         SET research_status = 'pending', updated_at = ?
         WHERE research_status = 'researching'
           AND id NOT IN (SELECT lead_id FROM research_jobs WHERE status = 'processing')`
      )
      .run(now);

    const where = forceAllProcessing
      ? "status = 'processing'"
      : "status = 'processing' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)";
    const args = forceAllProcessing ? [now] : [now, now];
    const info = sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'waiting', worker_id = NULL, lease_expires_at = NULL, next_retry_at = NULL, updated_at = ?
         WHERE ${where}`
      )
      .run(...args);

    // Also reset leads whose stale processing job was just recovered back to waiting
    sqlite
      .prepare(
        `UPDATE leads
         SET research_status = 'pending', updated_at = ?
         WHERE research_status = 'researching'
           AND id NOT IN (SELECT lead_id FROM research_jobs WHERE status = 'processing')`
      )
      .run(now);

    return info.changes + orphanInfo.changes;
  },

  async pauseResearchQueue(organizationId: string): Promise<number> {
    const now = nowIso();
    await this.upsertSettings(organizationId, { research_worker_paused: true });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('research_jobs')
        .update({ status: 'paused', updated_at: now })
        .eq('organization_id', organizationId)
        .in('status', ['waiting', 'retrying'])
        .select('id');
      return Array.isArray(data) ? data.length : 0;
    }
    const info = sqlite
      .prepare(
        `UPDATE research_jobs SET status = 'paused', updated_at = ?
         WHERE organization_id = ? AND status IN ('waiting', 'retrying')`
      )
      .run(now, organizationId);
    return info.changes;
  },

  async resumeResearchQueue(organizationId: string): Promise<number> {
    const now = nowIso();
    await this.upsertSettings(organizationId, { research_worker_paused: false });
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('research_jobs')
        .update({ status: 'waiting', next_retry_at: null, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('status', 'paused')
        .select('id');
      return Array.isArray(data) ? data.length : 0;
    }
    const info = sqlite
      .prepare(
        `UPDATE research_jobs SET status = 'waiting', next_retry_at = NULL, updated_at = ?
         WHERE organization_id = ? AND status = 'paused'`
      )
      .run(now, organizationId);
    return info.changes;
  },

  async retryFailedResearchJobs(organizationId: string, leadIds?: string[]): Promise<number> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('research_jobs')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('status', 'failed');
      if (leadIds && leadIds.length > 0) query = query.in('lead_id', leadIds);
      const { data } = await query;
      const failedJobs = ((data || []) as Array<Record<string, unknown>>).map(mapResearchJobRow);
      let count = 0;
      for (const fj of failedJobs) {
        await supabaseClient
          .from('research_jobs')
          .update({
            status: 'waiting',
            attempts: 0,
            priority: Math.max(30, fj.priority),
            next_retry_at: null,
            last_error: '',
            updated_at: now,
          })
          .eq('id', fj.id);
        await this.updateLead(organizationId, fj.lead_id, { research_status: 'pending', research_error: '' });
        count++;
      }
      return count;
    }

    const rows =
      leadIds && leadIds.length > 0
        ? (sqlite
            .prepare(
              `SELECT * FROM research_jobs WHERE organization_id = ? AND status = 'failed' AND lead_id IN (${leadIds.map(() => '?').join(',')})`
            )
            .all(organizationId, ...leadIds) as Array<Record<string, unknown>>)
        : (sqlite
            .prepare("SELECT * FROM research_jobs WHERE organization_id = ? AND status = 'failed'")
            .all(organizationId) as Array<Record<string, unknown>>);

    let count = 0;
    for (const r of rows) {
      const job = mapResearchJobRow(r);
      const activeExists = sqlite
        .prepare(
          `SELECT id FROM research_jobs
           WHERE organization_id = ? AND lead_id = ? AND research_version = ?
             AND status IN ('waiting', 'processing', 'retrying', 'paused') LIMIT 1`
        )
        .get(organizationId, job.lead_id, job.research_version);
      if (activeExists) continue;
      sqlite
        .prepare(
          `UPDATE research_jobs
           SET status = 'waiting', attempts = 0, priority = MAX(30, priority), next_retry_at = NULL, last_error = '', updated_at = ?
           WHERE id = ?`
        )
        .run(now, job.id);
      sqlite
        .prepare("UPDATE leads SET research_status = 'pending', research_error = '', updated_at = ? WHERE organization_id = ? AND id = ?")
        .run(now, organizationId, job.lead_id);
      count++;
    }
    return count;
  },

  async clearEligibleFailedResearchJobs(organizationId: string): Promise<number> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('research_jobs')
        .delete()
        .eq('organization_id', organizationId)
        .eq('status', 'failed')
        .select('id');
      return Array.isArray(data) ? data.length : 0;
    }
    const info = sqlite
      .prepare("DELETE FROM research_jobs WHERE organization_id = ? AND status = 'failed'")
      .run(organizationId);
    return info.changes;
  },

  async prioritizeResearchLeads(
    organizationId: string,
    leadIds: string[],
    priority = 100
  ): Promise<{ prioritized: number; enqueued: number }> {
    let prioritized = 0;
    let enqueued = 0;
    const now = nowIso();
    const settings = await this.getSettings(organizationId);
    const isWorkerPaused = Boolean(settings.research_worker_paused);

    for (const leadId of leadIds) {
      const lead = await this.getLead(organizationId, leadId);
      if (!lead || !lead.website?.trim()) continue;
      if (!supabaseClient || activeDriver === 'sqlite') {
        const active = sqlite
          .prepare(
            `SELECT * FROM research_jobs WHERE organization_id = ? AND lead_id = ?
             AND status IN ('waiting', 'retrying', 'paused') LIMIT 1`
          )
          .get(organizationId, leadId) as Record<string, unknown> | undefined;
        if (active) {
          const nextStatus = isWorkerPaused ? 'paused' : 'waiting';
          sqlite
            .prepare("UPDATE research_jobs SET priority = ?, next_retry_at = NULL, status = ?, updated_at = ? WHERE id = ?")
            .run(priority, nextStatus, now, String(active.id));
          if (lead.research_status !== 'pending') {
            sqlite
              .prepare("UPDATE leads SET research_status = 'pending', research_error = '', updated_at = ? WHERE organization_id = ? AND id = ?")
              .run(now, organizationId, leadId);
          }
          prioritized++;
          continue;
        }
      }
      const res = await this.enqueueResearchJob(organizationId, {
        leadId,
        priority,
        force: lead.research_status === 'failed' || lead.research_status === 'completed' || lead.research_status === 'pending',
      });
      if (res.created) enqueued++;
      else if (res.reason === 'priority_updated' || res.reason === 'reset_to_waiting') prioritized++;
    }
    return { prioritized, enqueued };
  },

  async runResearchBackfill(organizationId: string, limit = 500): Promise<{ enqueued: number; eligibleFound: number }> {
    const settings = await this.getSettings(organizationId);
    if (settings.research_auto_backfill === false) {
      return { enqueued: 0, eligibleFound: 0 };
    }

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const pageSize = 1000;
      let from = 0;
      let eligibleFound = 0;
      let enqueued = 0;
      const maxPages = 500;

      for (let p = 0; p < maxPages && enqueued < limit; p++) {
        const to = from + pageSize - 1;
        const { data: batchRows, error } = await client
          .from('leads')
          .select('id, website, research_status, research_version')
          .eq('organization_id', organizationId)
          .in('research_status', ['pending', 'failed'])
          .neq('website', '')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to);
        if (error) throw new Error(error.message);
        const list = (batchRows || []) as Array<{
          id: string;
          website: string;
          research_status: string;
          research_version?: number;
        }>;
        if (list.length === 0) break;

        // Track active jobs separately from failed jobs: a 'pending' lead must be picked up even if a past 'failed' job exists at that version
        const activeJobs = new Set<string>();
        const failedJobs = new Set<string>();
        for (let i = 0; i < list.length; i += 100) {
          const chunkIds = list.slice(i, i + 100).map((l) => l.id);
          const { data: existingJobs } = await client
            .from('research_jobs')
            .select('lead_id, research_version, status')
            .eq('organization_id', organizationId)
            .in('lead_id', chunkIds)
            .in('status', ['waiting', 'processing', 'retrying', 'paused', 'failed']);
          for (const ej of (existingJobs || []) as Array<{ lead_id: string; research_version?: number; status?: string }>) {
            const key = `${ej.lead_id}:${Number(ej.research_version ?? 1)}`;
            if (ej.status === 'failed') failedJobs.add(key);
            else activeJobs.add(key);
          }
        }

        for (const l of list) {
          if (enqueued >= limit) break;
          if (!l.website?.trim()) continue;
          const ver = Number(l.research_version ?? 1);
          const key = `${l.id}:${ver}`;
          if (activeJobs.has(key)) continue;
          if (l.research_status === 'failed' && failedJobs.has(key)) continue;
          eligibleFound++;
          const r = await this.enqueueResearchJob(organizationId, {
            leadId: l.id,
            priority: l.research_status === 'failed' ? 30 : 10,
            researchVersion: ver,
          });
          if (r.created) enqueued++;
        }

        if (list.length < pageSize) break;
        from += pageSize;
      }

      return { enqueued, eligibleFound };
    }

    const candidates = sqlite
      .prepare(
        `SELECT l.id, l.research_status, COALESCE(l.research_version, 1) AS research_version
         FROM leads l
         LEFT JOIN lead_research lr ON lr.lead_id = l.id
         WHERE l.organization_id = ?
           AND TRIM(l.website) <> ''
           AND (
             l.research_status IN ('pending', 'failed')
             OR (l.research_status <> 'completed' AND l.research_status <> 'skipped' AND lr.id IS NULL)
           )
           AND NOT EXISTS (
             SELECT 1 FROM research_jobs rj
             WHERE rj.organization_id = l.organization_id
               AND rj.lead_id = l.id
               AND rj.research_version = COALESCE(l.research_version, 1)
               AND (
                 rj.status IN ('waiting', 'processing', 'retrying', 'paused')
                 OR (rj.status = 'failed' AND l.research_status = 'failed')
               )
           )
         ORDER BY l.created_at DESC
         LIMIT ?`
      )
      .all(organizationId, limit) as Array<{ id: string; research_status: string; research_version: number }>;

    let enqueued = 0;
    for (const c of candidates) {
      const res = await this.enqueueResearchJob(organizationId, {
        leadId: c.id,
        priority: c.research_status === 'failed' ? 30 : 10,
        researchVersion: c.research_version || 1,
      });
      if (res.created) enqueued++;
    }
    return { enqueued, eligibleFound: candidates.length };
  },

  async getResearchQueueSnapshot(organizationId: string): Promise<{
    waiting: number;
    processing: number;
    completed: number;
    retrying: number;
    failed: number;
    paused: number;
    partial: number;
    avgConfidenceScore: number;
    avgDurationMs: number;
    completedLast5Min: number;
    recentJobs: Array<ResearchJob & { lead_email?: string; company_name?: string; website?: string }>;
  }> {
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const countJobStatus = async (status: ResearchJobStatus) => {
        const { count, error } = await client
          .from('research_jobs')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('status', status);
        if (error) throw new Error(error.message);
        return Number(count ?? 0);
      };

      const [waiting, processing, completed, retrying, failed, paused, partialRes, confRes, recent5mRes, durRes, activeJobsRes, recentFallbackRes] =
        await Promise.all([
          countJobStatus('waiting'),
          countJobStatus('processing'),
          countJobStatus('completed'),
          countJobStatus('retrying'),
          countJobStatus('failed'),
          countJobStatus('paused'),
          client
            .from('lead_research')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('is_partial', true),
          client
            .from('lead_research')
            .select('confidence_score')
            .eq('organization_id', organizationId)
            .order('updated_at', { ascending: false })
            .limit(500),
          client
            .from('research_jobs')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('status', 'completed')
            .gte('completed_at', fiveMinAgo),
          client
            .from('research_jobs')
            .select('duration_ms')
            .eq('organization_id', organizationId)
            .eq('status', 'completed')
            .not('duration_ms', 'is', null)
            .order('completed_at', { ascending: false })
            .limit(200),
          client
            .from('research_jobs')
            .select('*')
            .eq('organization_id', organizationId)
            .in('status', ['processing', 'retrying', 'waiting', 'paused', 'failed'])
            .order('priority', { ascending: false })
            .order('updated_at', { ascending: false })
            .limit(25),
          client
            .from('research_jobs')
            .select('*')
            .eq('organization_id', organizationId)
            .order('updated_at', { ascending: false })
            .limit(25),
        ]);

      const completedDurations = ((durRes.data || []) as Array<{ duration_ms?: number | null }>)
        .map((r) => Number(r.duration_ms || 0))
        .filter((d) => d > 0);
      const avgDurationMs =
        completedDurations.length > 0
          ? Math.round(completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length)
          : 0;
      const confScores = ((confRes.data || []) as Array<{ confidence_score?: number | null }>)
        .map((r) => Number(r.confidence_score ?? -1))
        .filter((s) => s >= 0);
      const avgConfidenceScore =
        confScores.length > 0 ? Math.round(confScores.reduce((a, b) => a + b, 0) / confScores.length) : 0;
      const completedLast5Min = Number(recent5mRes.count ?? 0);

      const seenIds = new Set<string>();
      const combinedJobs: ResearchJob[] = [];
      for (const row of [
        ...((activeJobsRes.data || []) as Array<Record<string, unknown>>),
        ...((recentFallbackRes.data || []) as Array<Record<string, unknown>>),
      ]) {
        const mapped = mapResearchJobRow(row);
        if (!seenIds.has(mapped.id)) {
          seenIds.add(mapped.id);
          combinedJobs.push(mapped);
        }
        if (combinedJobs.length >= 25) break;
      }

      const leadIds = Array.from(new Set(combinedJobs.map((j) => j.lead_id)));
      const leads = await this.listLeadsByIds(organizationId, leadIds);
      const leadMap = new Map(leads.map((l) => [l.id, l]));
      return {
        waiting,
        processing,
        completed,
        retrying,
        failed,
        paused,
        partial: Number(partialRes.count ?? 0),
        avgConfidenceScore,
        avgDurationMs,
        completedLast5Min,
        recentJobs: combinedJobs.map((j) => {
          const l = leadMap.get(j.lead_id);
          return {
            ...j,
            lead_email: l?.email,
            company_name: l?.company_name,
            website: l?.website,
          };
        }),
      };
    }

    const countsRow = sqlite
      .prepare(
        `SELECT
          SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END) AS waiting_cnt,
          SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing_cnt,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_cnt,
          SUM(CASE WHEN status = 'retrying' THEN 1 ELSE 0 END) AS retrying_cnt,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
          SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused_cnt,
          AVG(CASE WHEN status = 'completed' AND duration_ms IS NOT NULL THEN duration_ms END) AS avg_dur,
          SUM(CASE WHEN status = 'completed' AND completed_at >= ? THEN 1 ELSE 0 END) AS completed_5m
         FROM research_jobs
         WHERE organization_id = ?`
      )
      .get(fiveMinAgo, organizationId) as Record<string, number | null>;

    const partialRow = sqlite
      .prepare('SELECT COUNT(*) AS cnt, AVG(confidence_score) AS avg_conf FROM lead_research WHERE organization_id = ?')
      .get(organizationId) as { cnt?: number; avg_conf?: number | null } | undefined;
    const partialOnlyRow = sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM lead_research WHERE organization_id = ? AND COALESCE(is_partial, 0) = 1')
      .get(organizationId) as { cnt?: number } | undefined;

    const recentRows = sqlite
      .prepare(
        `SELECT rj.*, l.email AS lead_email, l.company_name AS company_name, l.website AS website
         FROM research_jobs rj
         LEFT JOIN leads l ON l.id = rj.lead_id
         WHERE rj.organization_id = ?
         ORDER BY
           CASE rj.status WHEN 'processing' THEN 0 WHEN 'retrying' THEN 1 WHEN 'waiting' THEN 2 WHEN 'paused' THEN 3 WHEN 'failed' THEN 4 ELSE 5 END,
           rj.priority DESC,
           rj.updated_at DESC
         LIMIT 25`
      )
      .all(organizationId) as Array<Record<string, unknown>>;

    return {
      waiting: Number(countsRow?.waiting_cnt || 0),
      processing: Number(countsRow?.processing_cnt || 0),
      completed: Number(countsRow?.completed_cnt || 0),
      retrying: Number(countsRow?.retrying_cnt || 0),
      failed: Number(countsRow?.failed_cnt || 0),
      paused: Number(countsRow?.paused_cnt || 0),
      partial: Number(partialOnlyRow?.cnt || 0),
      avgConfidenceScore: Math.round(Number(partialRow?.avg_conf || 0)),
      avgDurationMs: Math.round(Number(countsRow?.avg_dur || 0)),
      completedLast5Min: Number(countsRow?.completed_5m || 0),
      recentJobs: recentRows.map((r) => ({
        ...mapResearchJobRow(r),
        lead_email: r.lead_email ? String(r.lead_email) : undefined,
        company_name: r.company_name ? String(r.company_name) : undefined,
        website: r.website ? String(r.website) : undefined,
      })),
    };
  },

  // ===== Activity Logs & Notifications =====
  async logActivity(input: Omit<ActivityLog, 'id' | 'created_at'>): Promise<ActivityLog> {
    const rec: ActivityLog = {
      id: newId(),
      ...input,
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('activity_logs').insert(rec);
    } else {
      sqlite
        .prepare(
          'INSERT INTO activity_logs (id, organization_id, actor_id, entity_type, entity_id, action, summary, level, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          rec.id,
          rec.organization_id,
          rec.actor_id,
          rec.entity_type,
          rec.entity_id,
          rec.action,
          rec.summary,
          rec.level,
          rec.created_at
        );
    }
    return rec;
  },

  async listActivityLogs(organizationId: string, limit = 50): Promise<ActivityLog[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('activity_logs')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []) as ActivityLog[];
    }
    return sqlite
      .prepare('SELECT * FROM activity_logs WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as ActivityLog[];
  },

  async createNotification(input: Omit<NotificationRecord, 'id' | 'created_at'>): Promise<NotificationRecord> {
    const rec: NotificationRecord = {
      id: newId(),
      ...input,
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('notifications').insert(rec);
    } else {
      sqlite
        .prepare(
          'INSERT INTO notifications (id, organization_id, type, title, message, is_read, sent_to_discord, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          rec.id,
          rec.organization_id,
          rec.type,
          rec.title,
          rec.message,
          rec.is_read ? 1 : 0,
          rec.sent_to_discord ? 1 : 0,
          rec.created_at
        );
    }
    return rec;
  },

  async listNotifications(organizationId: string, limit = 30): Promise<NotificationRecord[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('notifications')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []) as NotificationRecord[];
    }
    const rows = sqlite
      .prepare('SELECT * FROM notifications WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...(r as unknown as NotificationRecord),
      is_read: Boolean(r.is_read),
      sent_to_discord: Boolean(r.sent_to_discord),
    }));
  },

  // ===== Auto-Learning Insights & A/B Variant Performance =====
  async listLearningInsights(organizationId: string, activeOnly = false): Promise<LearningInsight[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('learning_insights')
        .select('*')
        .eq('organization_id', organizationId);
      if (activeOnly) query = query.eq('is_active', true);
      const { data } = await query.order('created_at', { ascending: false });
      return (data || []).map((r) => ({
        ...(r as LearningInsight),
        is_active: Boolean(r.is_active),
      }));
    }
    const rows = (activeOnly
      ? sqlite
          .prepare('SELECT * FROM learning_insights WHERE organization_id = ? AND is_active = 1 ORDER BY created_at DESC')
          .all(organizationId)
      : sqlite
          .prepare('SELECT * FROM learning_insights WHERE organization_id = ? ORDER BY created_at DESC')
          .all(organizationId)) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...(r as unknown as LearningInsight),
      is_active: Boolean(r.is_active),
    }));
  },

  async createLearningInsight(
    organizationId: string,
    input: Omit<LearningInsight, 'id' | 'organization_id' | 'created_at' | 'updated_at'>
  ): Promise<LearningInsight> {
    const now = nowIso();
    const rec: LearningInsight = {
      id: newId(),
      organization_id: organizationId,
      ...input,
      created_at: now,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('learning_insights').insert(rec);
      return rec;
    }
    sqlite
      .prepare(
        `INSERT INTO learning_insights (id, organization_id, insight_type, framework_code, title, rule_text, evidence_summary, confidence, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.insight_type,
        rec.framework_code,
        rec.title,
        rec.rule_text,
        rec.evidence_summary,
        rec.confidence,
        rec.is_active ? 1 : 0,
        rec.created_at,
        rec.updated_at
      );
    return rec;
  },

  async updateLearningInsight(
    organizationId: string,
    id: string,
    patch: Partial<Pick<LearningInsight, 'title' | 'rule_text' | 'is_active' | 'confidence'>>
  ): Promise<LearningInsight | null> {
    const now = nowIso();
    const cleanPatch: Record<string, unknown> = { updated_at: now };
    const rawPatch = patch as Record<string, unknown>;
    if (typeof rawPatch.title === 'string') cleanPatch.title = rawPatch.title;
    if (typeof rawPatch.rule_text === 'string') cleanPatch.rule_text = rawPatch.rule_text;
    if (rawPatch.is_active !== undefined) cleanPatch.is_active = Boolean(rawPatch.is_active);
    if (rawPatch.confidence !== undefined && Number.isFinite(Number(rawPatch.confidence))) {
      cleanPatch.confidence = Math.max(0, Math.min(100, Number(rawPatch.confidence)));
    }
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('learning_insights')
        .update(cleanPatch)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select('*')
        .maybeSingle();
      return data ? ({ ...data, is_active: Boolean(data.is_active) } as LearningInsight) : null;
    }
    const existing = sqlite
      .prepare('SELECT * FROM learning_insights WHERE organization_id = ? AND id = ?')
      .get(organizationId, id) as Record<string, unknown> | undefined;
    if (!existing) return null;
    const next: LearningInsight = {
      ...(existing as unknown as LearningInsight),
      ...(cleanPatch as Partial<LearningInsight>),
      is_active: cleanPatch.is_active !== undefined ? Boolean(cleanPatch.is_active) : Boolean(existing.is_active),
      updated_at: now,
    };
    sqlite
      .prepare(
        'UPDATE learning_insights SET title=?, rule_text=?, is_active=?, confidence=?, updated_at=? WHERE organization_id=? AND id=?'
      )
      .run(next.title, next.rule_text, next.is_active ? 1 : 0, next.confidence, now, organizationId, id);
    return next;
  },

  async deleteLearningInsight(organizationId: string, id: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('learning_insights')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', id);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM learning_insights WHERE organization_id = ? AND id = ?')
      .run(organizationId, id);
    return info.changes > 0;
  },

  async getVariantPerformance(
    organizationId: string,
    preloaded?: {
      scheduled?: Array<{ id: string; lead_id: string; status: string; variant_code: VariantCode }>;
      events?: EmailEvent[];
      conversations?: Conversation[];
    }
  ): Promise<VariantPerformance[]> {
    const MIN_SAMPLE_SIZE = 30;
    const [scheduled, events, conversations] = await Promise.all([
      preloaded?.scheduled ? Promise.resolve(preloaded.scheduled) : this.listScheduledEmails(organizationId),
      preloaded?.events ? Promise.resolve(preloaded.events) : this.listEmailEvents(organizationId, 3000),
      preloaded?.conversations ? Promise.resolve(preloaded.conversations) : this.listConversations(organizationId),
    ]);

    const variantLabels: Record<VariantCode, string> = {
      A: 'Direct Outcome / Bottleneck Audit',
      B: 'Value First / Direct Observation',
      C: 'Operational Opportunity / Pattern Interrupt',
    };

    const scheduledMap = new Map(scheduled.map((s) => [s.id, s]));
    const leadLatestVariant = new Map<string, VariantCode>();
    for (const s of scheduled) {
      if (s.status === 'sent') {
        leadLatestVariant.set(s.lead_id, normalizeVariantCode(s.variant_code, 1));
      }
    }

    const stats: Record<
      VariantCode,
      {
        sent: number;
        sentLeads: Set<string>;
        opens: Set<string>;
        totalOpens: number;
        clicks: Set<string>;
        totalClicks: number;
        replies: Set<string>;
        positive: Set<string>;
        negative: Set<string>;
        meetings: Set<string>;
        bounces: Set<string>;
      }
    > = {
      A: { sent: 0, sentLeads: new Set(), opens: new Set(), totalOpens: 0, clicks: new Set(), totalClicks: 0, replies: new Set(), positive: new Set(), negative: new Set(), meetings: new Set(), bounces: new Set() },
      B: { sent: 0, sentLeads: new Set(), opens: new Set(), totalOpens: 0, clicks: new Set(), totalClicks: 0, replies: new Set(), positive: new Set(), negative: new Set(), meetings: new Set(), bounces: new Set() },
      C: { sent: 0, sentLeads: new Set(), opens: new Set(), totalOpens: 0, clicks: new Set(), totalClicks: 0, replies: new Set(), positive: new Set(), negative: new Set(), meetings: new Set(), bounces: new Set() },
    };

    for (const s of scheduled) {
      if (s.status === 'sent') {
        const v = normalizeVariantCode(s.variant_code, 1);
        stats[v].sent += 1;
        if (s.lead_id) stats[v].sentLeads.add(s.lead_id);
      }
    }

    for (const ev of events) {
      const sched = ev.scheduled_email_id ? scheduledMap.get(ev.scheduled_email_id) : undefined;
      const metaCode = ev.metadata && typeof ev.metadata.variant_code === 'string' ? ev.metadata.variant_code : undefined;
      const v = normalizeVariantCode(
        sched?.variant_code || metaCode || (ev.lead_id ? leadLatestVariant.get(ev.lead_id) : undefined),
        1
      );
      const key = ev.scheduled_email_id || ev.lead_id || ev.id;
      if (ev.event_type === 'opened') {
        stats[v].opens.add(key);
        stats[v].totalOpens += 1;
      }
      if (ev.event_type === 'clicked') {
        stats[v].clicks.add(key);
        stats[v].totalClicks += 1;
      }
      if (ev.event_type === 'bounced' && ev.lead_id) stats[v].bounces.add(ev.lead_id);
      if (ev.event_type === 'replied' && !ev.is_automated && ev.lead_id) stats[v].replies.add(ev.lead_id);
      if (ev.event_type === 'meeting_booked') {
        const convRef = typeof ev.metadata?.conversation_id === 'string' ? ev.metadata.conversation_id : '';
        stats[v].meetings.add(convRef || ev.lead_id || ev.id);
      }
    }

    for (const c of conversations) {
      if (['Bounce', 'Out of office'].includes(c.classification)) continue;
      if (!c.lead_id) continue;
      const schedMatch = c.scheduled_email_id ? scheduledMap.get(c.scheduled_email_id) : undefined;
      const v = schedMatch ? normalizeVariantCode(schedMatch.variant_code, 1) : leadLatestVariant.get(c.lead_id);
      if (!v) continue;
      stats[v].replies.add(c.lead_id);
      if (['Interested', 'Positive', 'Meeting request'].includes(c.classification)) {
        stats[v].positive.add(c.lead_id);
      } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(c.classification)) {
        stats[v].negative.add(c.lead_id);
      }
      if (c.meeting_booked) {
        stats[v].meetings.add(c.id);
      }
    }

    return (['A', 'B', 'C'] as VariantCode[]).map((code) => {
      const st = stats[code];
      const deliveredEmails = Math.max(0, st.sent - st.bounces.size);
      const nonBouncedRecipients = Array.from(st.sentLeads).filter((lid) => !st.bounces.has(lid)).length;
      const recipientDenom = nonBouncedRecipients > 0 ? nonBouncedRecipients : deliveredEmails;
      const replyRate = recipientDenom > 0 ? Number(((st.replies.size / recipientDenom) * 100).toFixed(1)) : 0;
      const positiveRate = recipientDenom > 0 ? Number(((st.positive.size / recipientDenom) * 100).toFixed(1)) : 0;
      const meetingRate = recipientDenom > 0 ? Number(((st.meetings.size / recipientDenom) * 100).toFixed(1)) : 0;
      const bounceRate = st.sent > 0 ? Number(((st.bounces.size / st.sent) * 100).toFixed(1)) : 0;
      const ctr = deliveredEmails > 0 ? Number(((st.clicks.size / deliveredEmails) * 100).toFixed(1)) : 0;
      return {
        variant_code: code,
        framework_name: variantLabels[code],
        sent: st.sent,
        delivered: deliveredEmails,
        opens: st.opens.size,
        unique_opens: st.opens.size,
        clicks: st.totalClicks,
        unique_clicks: st.clicks.size,
        ctr,
        replies: st.replies.size,
        positive_replies: st.positive.size,
        negative_replies: st.negative.size,
        meetings_booked: st.meetings.size,
        bounces: st.bounces.size,
        reply_rate: replyRate,
        positive_rate: positiveRate,
        meeting_rate: meetingRate,
        bounce_rate: bounceRate,
        is_statistically_significant: recipientDenom >= MIN_SAMPLE_SIZE,
        min_sample_size: MIN_SAMPLE_SIZE,
      };
    });
  },

  async applyGlideOfferKnowledge(organizationId: string): Promise<{ added: number; updated: number; preservedCustom: number }> {
    const existing = await this.listKnowledge(organizationId);
    const byTitle = new Map(existing.map((e) => [e.title.trim().toLowerCase(), e]));
    let added = 0;
    let updated = 0;
    let preservedCustom = 0;

    for (const tmpl of DEFAULT_KNOWLEDGE_ENTRIES) {
      const match = byTitle.get(tmpl.title.trim().toLowerCase());
      if (!match) {
        await this.createKnowledgeEntry({
          organization_id: organizationId,
          title: tmpl.title,
          category: tmpl.category,
          content: tmpl.content,
          status: 'pending',
          chunk_count: 0,
        });
        added += 1;
      } else if (match.content.trim() === tmpl.content.trim()) {
        continue;
      } else if (LEGACY_DEFAULT_KNOWLEDGE_SNIPPETS.some((snip) => match.content.includes(snip))) {
        await this.updateKnowledgeEntry(organizationId, match.id, {
          category: tmpl.category,
          content: tmpl.content,
          status: 'pending',
        });
        updated += 1;
      } else {
        preservedCustom += 1;
      }
    }
    const defaultTitleSet = new Set(DEFAULT_KNOWLEDGE_ENTRIES.map((t) => t.title.trim().toLowerCase()));
    for (const entry of existing) {
      if (!defaultTitleSet.has(entry.title.trim().toLowerCase())) {
        preservedCustom += 1;
      }
    }
    return { added, updated, preservedCustom };
  },

  // ===== Universal AI API Key Management, Rate Limits & Usage Telemetry =====
  async listGeminiKeys(organizationId: string): Promise<GeminiApiKey[]> {
    const mapRow = (r: Record<string, unknown>): GeminiApiKey => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      name: String(r.name),
      provider: ((r.provider as AIProvider) || 'gemini'),
      base_url: String(r.base_url || ''),
      default_model: String(r.default_model || ''),
      key_enc: String(r.key_enc),
      key_fingerprint: String(r.key_fingerprint),
      key_hint: String(r.key_hint),
      google_cloud_project: String(r.google_cloud_project || ''),
      is_enabled: Boolean(r.is_enabled),
      status: (r.status as GeminiKeyStatus) || 'untested',
      supported_models: parseJson<string[]>(r.supported_models, []),
      last_error: String(r.last_error || ''),
      last_tested_at: r.last_tested_at ? String(r.last_tested_at) : null,
      request_count: Number(r.request_count || 0),
      success_count: Number(r.success_count || 0),
      error_count: Number(r.error_count || 0),
      rate_limit_count: Number(r.rate_limit_count || 0),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    });

    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('gemini_api_keys')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: true });
      return (data || []).map((r) => mapRow(r as Record<string, unknown>));
    }

    const rows = sqlite
      .prepare('SELECT * FROM gemini_api_keys WHERE organization_id = ? ORDER BY created_at ASC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map(mapRow);
  },

  async getGeminiKey(organizationId: string, id: string): Promise<GeminiApiKey | null> {
    const all = await this.listGeminiKeys(organizationId);
    return all.find((k) => k.id === id) || null;
  },

  async createGeminiKey(
    organizationId: string,
    input: {
      name: string;
      provider?: AIProvider;
      base_url?: string;
      default_model?: string;
      key_enc: string;
      key_fingerprint: string;
      key_hint: string;
      google_cloud_project?: string;
      is_enabled?: boolean;
    }
  ): Promise<GeminiApiKey> {
    const now = nowIso();
    const existing = await this.listGeminiKeys(organizationId);
    const nextProvider: AIProvider = input.provider || 'gemini';
    const nextBaseUrl = (input.base_url || '').trim().replace(/\/+$/, '');
    if (existing.some((k) => k.key_fingerprint === input.key_fingerprint && k.provider === nextProvider && k.base_url === nextBaseUrl)) {
      throw new Error('This API key is already registered for that provider in this workspace.');
    }

    const rec: GeminiApiKey = {
      id: newId(),
      organization_id: organizationId,
      name: input.name.trim(),
      provider: nextProvider,
      base_url: nextBaseUrl,
      default_model: (input.default_model || '').trim(),
      key_enc: input.key_enc,
      key_fingerprint: input.key_fingerprint,
      key_hint: input.key_hint,
      google_cloud_project: (input.google_cloud_project || '').trim(),
      is_enabled: input.is_enabled !== false,
      status: input.is_enabled === false ? 'disabled' : 'untested',
      supported_models: [],
      last_error: '',
      last_tested_at: null,
      request_count: 0,
      success_count: 0,
      error_count: 0,
      rate_limit_count: 0,
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('gemini_api_keys').insert(rec);
      if (error) throw new Error(error.message);
      return rec;
    }

    sqlite
      .prepare(
        `INSERT INTO gemini_api_keys
         (id, organization_id, name, provider, base_url, default_model, key_enc, key_fingerprint, key_hint, google_cloud_project, is_enabled, status, supported_models, last_error, last_tested_at, request_count, success_count, error_count, rate_limit_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)`
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.name,
        rec.provider,
        rec.base_url,
        rec.default_model,
        rec.key_enc,
        rec.key_fingerprint,
        rec.key_hint,
        rec.google_cloud_project,
        rec.is_enabled ? 1 : 0,
        rec.status,
        JSON.stringify(rec.supported_models),
        rec.last_error,
        rec.last_tested_at,
        rec.created_at,
        rec.updated_at
      );
    return rec;
  },

  async updateGeminiKey(
    organizationId: string,
    id: string,
    patch: Partial<
      Pick<
        GeminiApiKey,
        | 'name'
        | 'provider'
        | 'base_url'
        | 'default_model'
        | 'key_enc'
        | 'key_fingerprint'
        | 'key_hint'
        | 'google_cloud_project'
        | 'is_enabled'
        | 'status'
        | 'supported_models'
        | 'last_error'
        | 'last_tested_at'
      >
    >
  ): Promise<GeminiApiKey | null> {
    const existing = await this.getGeminiKey(organizationId, id);
    if (!existing) return null;
    const now = nowIso();
    const next: GeminiApiKey = {
      ...existing,
      ...patch,
      base_url: patch.base_url !== undefined ? patch.base_url.trim().replace(/\/+$/, '') : existing.base_url,
      default_model: patch.default_model !== undefined ? patch.default_model.trim() : existing.default_model,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('gemini_api_keys')
        .update({
          name: next.name,
          provider: next.provider,
          base_url: next.base_url,
          default_model: next.default_model,
          key_enc: next.key_enc,
          key_fingerprint: next.key_fingerprint,
          key_hint: next.key_hint,
          google_cloud_project: next.google_cloud_project,
          is_enabled: next.is_enabled,
          status: next.status,
          supported_models: next.supported_models,
          last_error: next.last_error,
          last_tested_at: next.last_tested_at,
          updated_at: now,
        })
        .eq('organization_id', organizationId)
        .eq('id', id);
      if (error) throw new Error(error.message);
      return next;
    }

    sqlite
      .prepare(
        `UPDATE gemini_api_keys
         SET name=?, provider=?, base_url=?, default_model=?, key_enc=?, key_fingerprint=?, key_hint=?, google_cloud_project=?, is_enabled=?, status=?, supported_models=?, last_error=?, last_tested_at=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        next.name,
        next.provider,
        next.base_url,
        next.default_model,
        next.key_enc,
        next.key_fingerprint,
        next.key_hint,
        next.google_cloud_project,
        next.is_enabled ? 1 : 0,
        next.status,
        JSON.stringify(next.supported_models),
        next.last_error,
        next.last_tested_at,
        now,
        organizationId,
        id
      );
    return next;
  },

  async deleteGeminiKey(organizationId: string, id: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('gemini_api_keys')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', id);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM gemini_api_keys WHERE organization_id = ? AND id = ?')
      .run(organizationId, id);
    return info.changes > 0;
  },

  async incrementGeminiKeyStats(
    organizationId: string,
    id: string,
    outcome: 'success' | 'rate_limited' | 'unavailable' | 'error',
    errorMsg = ''
  ): Promise<void> {
    const existing = await this.getGeminiKey(organizationId, id);
    if (!existing) return;
    const now = nowIso();
    const reqCount = existing.request_count + 1;
    const succCount = existing.success_count + (outcome === 'success' ? 1 : 0);
    const errCount = existing.error_count + (outcome !== 'success' ? 1 : 0);
    const rlCount = existing.rate_limit_count + (outcome === 'rate_limited' ? 1 : 0);
    // NEVER permanently disable an API key on temporary rate-limit or transient unavailability errors
    const nextStatus: GeminiKeyStatus = !existing.is_enabled
      ? 'disabled'
      : outcome === 'success'
      ? 'active'
      : outcome === 'rate_limited'
      ? 'rate_limited'
      : outcome === 'unavailable'
      ? existing.status === 'untested'
        ? 'active'
        : existing.status
      : 'error';
    const nextErr = outcome === 'success' ? '' : errorMsg.slice(0, 500);

    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('gemini_api_keys')
        .update({
          request_count: reqCount,
          success_count: succCount,
          error_count: errCount,
          rate_limit_count: rlCount,
          status: nextStatus,
          last_error: nextErr,
          updated_at: now,
        })
        .eq('organization_id', organizationId)
        .eq('id', id);
      return;
    }

    sqlite
      .prepare(
        `UPDATE gemini_api_keys
         SET request_count=?, success_count=?, error_count=?, rate_limit_count=?, status=?, last_error=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(reqCount, succCount, errCount, rlCount, nextStatus, nextErr, now, organizationId, id);
  },

  async listRateLimits(organizationId: string): Promise<GeminiRateLimit[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('gemini_rate_limits')
        .select('*')
        .eq('organization_id', organizationId);
      return (data || []) as GeminiRateLimit[];
    }
    return sqlite
      .prepare('SELECT * FROM gemini_rate_limits WHERE organization_id = ?')
      .all(organizationId) as GeminiRateLimit[];
  },

  async upsertRateLimit(input: {
    organization_id: string;
    project_scope: string;
    model: string;
    cooldown_until: string | null;
    consecutive_errors: number;
    last_status_code: number | null;
    last_error: string;
  }): Promise<void> {
    const id = `${input.organization_id}:${input.project_scope}:${input.model}`;
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('gemini_rate_limits').upsert({
        id,
        organization_id: input.organization_id,
        project_scope: input.project_scope,
        model: input.model,
        cooldown_until: input.cooldown_until,
        consecutive_errors: input.consecutive_errors,
        last_status_code: input.last_status_code,
        last_error: input.last_error.slice(0, 500),
        updated_at: now,
      });
      return;
    }
    sqlite
      .prepare(
        `INSERT INTO gemini_rate_limits (id, organization_id, project_scope, model, cooldown_until, consecutive_errors, last_status_code, last_error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           cooldown_until = excluded.cooldown_until,
           consecutive_errors = excluded.consecutive_errors,
           last_status_code = excluded.last_status_code,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        input.organization_id,
        input.project_scope,
        input.model,
        input.cooldown_until,
        input.consecutive_errors,
        input.last_status_code,
        input.last_error.slice(0, 500),
        now
      );
  },

  async clearRateLimit(organizationId: string, projectScope: string, model: string): Promise<void> {
    const id = `${organizationId}:${projectScope}:${model}`;
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('gemini_rate_limits').delete().eq('id', id);
      return;
    }
    sqlite.prepare('DELETE FROM gemini_rate_limits WHERE id = ?').run(id);
  },

  async logGeminiUsage(
    input: Omit<GeminiUsageLog, 'id' | 'created_at' | 'provider'> & { provider?: AIProvider }
  ): Promise<GeminiUsageLog> {
    const rec: GeminiUsageLog = {
      id: newId(),
      ...input,
      provider: input.provider || 'gemini',
      error_message: (input.error_message || '').slice(0, 500),
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('gemini_usage_logs').insert(rec);
      return rec;
    }
    sqlite
      .prepare(
        `INSERT INTO gemini_usage_logs
         (id, organization_id, key_id, key_name, provider, google_cloud_project, agent_slug, model, operation, status, http_status, latency_ms, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.key_id,
        rec.key_name,
        rec.provider,
        rec.google_cloud_project,
        rec.agent_slug,
        rec.model,
        rec.operation,
        rec.status,
        rec.http_status,
        rec.latency_ms,
        rec.error_message,
        rec.created_at
      );
    return rec;
  },

  async listGeminiUsageLogs(
    organizationId: string,
    sinceIso?: string,
    limit = 2000
  ): Promise<GeminiUsageLog[]> {
    const normalize = (rows: Array<Record<string, unknown>>): GeminiUsageLog[] =>
      rows.map((r) => ({
        ...(r as unknown as GeminiUsageLog),
        provider: ((r.provider as AIProvider) || 'gemini'),
      }));

    if (supabaseClient && activeDriver === 'supabase') {
      let query = supabaseClient
        .from('gemini_usage_logs')
        .select('*')
        .eq('organization_id', organizationId);
      if (sinceIso) query = query.gte('created_at', sinceIso);
      const { data } = await query.order('created_at', { ascending: false }).limit(limit);
      return normalize((data || []) as Array<Record<string, unknown>>);
    }
    if (sinceIso) {
      const rows = sqlite
        .prepare(
          'SELECT * FROM gemini_usage_logs WHERE organization_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?'
        )
        .all(organizationId, sinceIso, limit) as Array<Record<string, unknown>>;
      return normalize(rows);
    }
    const rows = sqlite
      .prepare('SELECT * FROM gemini_usage_logs WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as Array<Record<string, unknown>>;
    return normalize(rows);
  },

  // ===== Lead Lists (Many-to-Many Organizational Collections) =====

  async listLeadLists(organizationId: string): Promise<LeadListWithStats[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      const useSupa = await canUseSupabaseLeadLists(client);
      const listsRaw = useSupa
        ? (
            (
              await client
                .from('lead_lists')
                .select('*')
                .eq('organization_id', organizationId)
                .order('created_at', { ascending: false })
            ).data || []
          )
        : (sqlite
            .prepare('SELECT * FROM shadow_lead_lists WHERE organization_id = ? ORDER BY created_at DESC')
            .all(organizationId) as Array<Record<string, unknown>>);

      if (listsRaw.length === 0) return [];

      const [memberRows, leadStatusRows, campaignLeadRows] = await Promise.all([
        useSupa
          ? fetchAllSupabaseRows<{ list_id: string; lead_id: string }>((from, to) =>
              client
                .from('lead_list_members')
                .select('list_id, lead_id')
                .eq('organization_id', organizationId)
                .order('id', { ascending: true })
                .range(from, to)
            )
          : Promise.resolve(
              sqlite
                .prepare('SELECT list_id, lead_id FROM shadow_lead_list_members WHERE organization_id = ?')
                .all(organizationId) as Array<{ list_id: string; lead_id: string }>
            ),
        fetchAllSupabaseRows<{ id: string; research_status?: string }>((from, to) =>
          client
            .from('leads')
            .select('id, research_status')
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .range(from, to)
        ),
        fetchAllSupabaseRows<{ lead_id: string }>((from, to) =>
          client
            .from('campaign_leads')
            .select('lead_id')
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .range(from, to)
        ),
      ]);

      const leadStatusMap = new Map<string, string>();
      for (const lr of leadStatusRows) {
        leadStatusMap.set(String(lr.id), String(lr.research_status || 'pending'));
      }
      const enrolledLeadSet = new Set<string>(campaignLeadRows.map((c) => String(c.lead_id)));

      const statsByList = new Map<
        string,
        { total: number; researched: number; pending: number; failed: number; enrolled: number }
      >();
      for (const m of memberRows) {
        const lid = String(m.list_id);
        const leadId = String(m.lead_id);
        const rs = leadStatusMap.get(leadId);
        if (!rs) continue; // Lead was deleted
        const bucket = statsByList.get(lid) || { total: 0, researched: 0, pending: 0, failed: 0, enrolled: 0 };
        bucket.total++;
        if (rs === 'completed') bucket.researched++;
        else if (rs === 'failed') bucket.failed++;
        else if (rs === 'pending' || rs === 'researching') bucket.pending++;
        if (enrolledLeadSet.has(leadId)) bucket.enrolled++;
        statsByList.set(lid, bucket);
      }

      return listsRaw.map((r) => {
        const id = String(r.id);
        const st = statsByList.get(id) || { total: 0, researched: 0, pending: 0, failed: 0, enrolled: 0 };
        return {
          id,
          organization_id: String(r.organization_id),
          name: String(r.name || ''),
          description: String(r.description || ''),
          created_at: String(r.created_at),
          updated_at: String(r.updated_at),
          total_leads: st.total,
          researched_leads: st.researched,
          pending_research_leads: st.pending,
          failed_leads: st.failed,
          campaign_enrolled_count: st.enrolled,
        };
      });
    }

    const rows = sqlite
      .prepare(
        `SELECT ll.*,
          COUNT(DISTINCT l.id) AS total_leads,
          SUM(CASE WHEN l.research_status = 'completed' THEN 1 ELSE 0 END) AS researched_leads,
          SUM(CASE WHEN l.research_status IN ('pending', 'researching') THEN 1 ELSE 0 END) AS pending_research_leads,
          SUM(CASE WHEN l.research_status = 'failed' THEN 1 ELSE 0 END) AS failed_leads,
          SUM(CASE WHEN l.id IS NOT NULL AND EXISTS (SELECT 1 FROM campaign_leads cl WHERE cl.organization_id = ll.organization_id AND cl.lead_id = l.id) THEN 1 ELSE 0 END) AS campaign_enrolled_count
         FROM lead_lists ll
         LEFT JOIN lead_list_members llm ON llm.list_id = ll.id AND llm.organization_id = ll.organization_id
         LEFT JOIN leads l ON l.id = llm.lead_id AND l.organization_id = ll.organization_id
         WHERE ll.organization_id = ?
         GROUP BY ll.id
         ORDER BY ll.created_at DESC, ll.id ASC`
      )
      .all(organizationId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      name: String(r.name || ''),
      description: String(r.description || ''),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      total_leads: Number(r.total_leads || 0),
      researched_leads: Number(r.researched_leads || 0),
      pending_research_leads: Number(r.pending_research_leads || 0),
      failed_leads: Number(r.failed_leads || 0),
      campaign_enrolled_count: Number(r.campaign_enrolled_count || 0),
    }));
  },

  async getLeadList(organizationId: string, listId: string): Promise<LeadListWithStats | null> {
    const all = await this.listLeadLists(organizationId);
    return all.find((l) => l.id === listId) || null;
  },

  async createLeadList(
    organizationId: string,
    input: { name: string; description?: string }
  ): Promise<LeadList> {
    const name = input.name.trim();
    if (!name) throw new Error('List name is required.');
    const now = nowIso();
    const rec: LeadList = {
      id: newId(),
      organization_id: organizationId,
      name,
      description: (input.description || '').trim(),
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      if (await canUseSupabaseLeadLists(client)) {
        const { error } = await client.from('lead_lists').insert(rec);
        if (error) throw new Error(error.message);
        return rec;
      }
      sqlite
        .prepare(
          'INSERT INTO shadow_lead_lists (id, organization_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(rec.id, rec.organization_id, rec.name, rec.description, rec.created_at, rec.updated_at);
      return rec;
    }

    sqlite
      .prepare(
        'INSERT INTO lead_lists (id, organization_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(rec.id, rec.organization_id, rec.name, rec.description, rec.created_at, rec.updated_at);
    return rec;
  },

  async updateLeadList(
    organizationId: string,
    listId: string,
    patch: { name?: string; description?: string }
  ): Promise<LeadList | null> {
    const now = nowIso();
    const existing = await this.getLeadList(organizationId, listId);
    if (!existing) return null;
    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (!nextName) throw new Error('List name cannot be empty.');
    const nextDesc = patch.description !== undefined ? patch.description.trim() : existing.description;

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      if (await canUseSupabaseLeadLists(client)) {
        const { data, error } = await client
          .from('lead_lists')
          .update({ name: nextName, description: nextDesc, updated_at: now })
          .eq('organization_id', organizationId)
          .eq('id', listId)
          .select('*')
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) return null;
        return {
          id: String(data.id),
          organization_id: String(data.organization_id),
          name: String(data.name || ''),
          description: String(data.description || ''),
          created_at: String(data.created_at),
          updated_at: String(data.updated_at),
        };
      }
      sqlite
        .prepare(
          'UPDATE shadow_lead_lists SET name = ?, description = ?, updated_at = ? WHERE organization_id = ? AND id = ?'
        )
        .run(nextName, nextDesc, now, organizationId, listId);
      return {
        id: existing.id,
        organization_id: existing.organization_id,
        name: nextName,
        description: nextDesc,
        created_at: existing.created_at,
        updated_at: now,
      };
    }

    sqlite
      .prepare('UPDATE lead_lists SET name = ?, description = ?, updated_at = ? WHERE organization_id = ? AND id = ?')
      .run(nextName, nextDesc, now, organizationId, listId);
    return {
      id: existing.id,
      organization_id: existing.organization_id,
      name: nextName,
      description: nextDesc,
      created_at: existing.created_at,
      updated_at: now,
    };
  },

  async deleteLeadList(organizationId: string, listId: string): Promise<boolean> {
    // Deletes only the list and its membership rows; NEVER deletes leads!
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      if (await canUseSupabaseLeadLists(client)) {
        await client.from('lead_list_members').delete().eq('organization_id', organizationId).eq('list_id', listId);
        const { data, error } = await client
          .from('lead_lists')
          .delete()
          .eq('organization_id', organizationId)
          .eq('id', listId)
          .select('id');
        if (error) throw new Error(error.message);
        return Array.isArray(data) && data.length > 0;
      }
      sqlite.prepare('DELETE FROM shadow_lead_list_members WHERE organization_id = ? AND list_id = ?').run(organizationId, listId);
      const info = sqlite.prepare('DELETE FROM shadow_lead_lists WHERE organization_id = ? AND id = ?').run(organizationId, listId);
      return info.changes > 0;
    }

    const tx = sqlite.transaction(() => {
      sqlite.prepare('DELETE FROM lead_list_members WHERE organization_id = ? AND list_id = ?').run(organizationId, listId);
      return sqlite.prepare('DELETE FROM lead_lists WHERE organization_id = ? AND id = ?').run(organizationId, listId);
    });
    const info = tx();
    return info.changes > 0;
  },

  async listLeadListMemberIds(organizationId: string, listId: string): Promise<string[]> {
    const memberSet = await fetchLeadListMemberIdSet(organizationId, listId);
    return Array.from(memberSet);
  },

  async listListsForLead(
    organizationId: string,
    leadId: string
  ): Promise<Array<{ id: string; name: string; description: string; added_at: string }>> {
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      const useSupa = await canUseSupabaseLeadLists(client);
      if (useSupa) {
        const [{ data: mems }, { data: lists }] = await Promise.all([
          client
            .from('lead_list_members')
            .select('list_id, created_at')
            .eq('organization_id', organizationId)
            .eq('lead_id', leadId),
          client.from('lead_lists').select('id, name, description').eq('organization_id', organizationId),
        ]);
        const listMap = new Map<string, { name: string; description: string }>();
        for (const l of (lists || []) as Array<Record<string, unknown>>) {
          listMap.set(String(l.id), { name: String(l.name || ''), description: String(l.description || '') });
        }
        return ((mems || []) as Array<Record<string, unknown>>)
          .map((m) => {
            const info = listMap.get(String(m.list_id));
            if (!info) return null;
            return {
              id: String(m.list_id),
              name: info.name,
              description: info.description,
              added_at: String(m.created_at),
            };
          })
          .filter((x): x is { id: string; name: string; description: string; added_at: string } => Boolean(x));
      }
      const rows = sqlite
        .prepare(
          `SELECT sll.id, sll.name, sll.description, sllm.created_at AS added_at
           FROM shadow_lead_list_members sllm
           JOIN shadow_lead_lists sll ON sll.id = sllm.list_id
           WHERE sllm.organization_id = ? AND sllm.lead_id = ?
           ORDER BY sllm.created_at DESC`
        )
        .all(organizationId, leadId) as Array<{ id: string; name: string; description: string; added_at: string }>;
      return rows;
    }

    const rows = sqlite
      .prepare(
        `SELECT ll.id, ll.name, ll.description, llm.created_at AS added_at
         FROM lead_list_members llm
         JOIN lead_lists ll ON ll.id = llm.list_id
         WHERE llm.organization_id = ? AND llm.lead_id = ?
         ORDER BY llm.created_at DESC`
      )
      .all(organizationId, leadId) as Array<{ id: string; name: string; description: string; added_at: string }>;
    return rows;
  },

  async addLeadsToList(
    organizationId: string,
    listId: string,
    rawLeadIds: string[],
    onProgress?: (info: { processed: number; total: number; added: number; skipped: number }) => void
  ): Promise<{ added: number; skipped: number; totalTargeted: number }> {
    const cleanIds = Array.from(new Set(rawLeadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return { added: 0, skipped: 0, totalTargeted: 0 };

    const existingList = await this.getLeadList(organizationId, listId);
    if (!existingList) {
      throw new Error('Lead list not found.');
    }

    const now = nowIso();
    let added = 0;
    let skipped = 0;

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      const useSupa = await canUseSupabaseLeadLists(client);

      // Verify valid lead IDs owned by this organization and check existing membership
      const existingMemberSet = await fetchLeadListMemberIdSet(organizationId, listId);
      const validIds: string[] = [];
      for (let i = 0; i < cleanIds.length; i += 200) {
        const chunk = cleanIds.slice(i, i + 200);
        const { data, error } = await client
          .from('leads')
          .select('id')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        for (const r of (data || []) as Array<{ id: string }>) {
          validIds.push(String(r.id));
        }
      }

      const toInsertIds: string[] = [];
      for (const id of validIds) {
        if (existingMemberSet.has(id)) {
          skipped++;
        } else {
          existingMemberSet.add(id);
          toInsertIds.push(id);
        }
      }
      skipped += Math.max(0, cleanIds.length - validIds.length);

      if (useSupa) {
        for (let i = 0; i < toInsertIds.length; i += 500) {
          const chunk = toInsertIds.slice(i, i + 500);
          const payload: LeadListMember[] = chunk.map((leadId) => ({
            id: newId(),
            organization_id: organizationId,
            list_id: listId,
            lead_id: leadId,
            created_at: now,
          }));
          const { error } = await client
            .from('lead_list_members')
            .upsert(payload, { onConflict: 'list_id,lead_id', ignoreDuplicates: true });
          if (error) throw new Error(error.message);
          added += chunk.length;
          onProgress?.({ processed: Math.min(cleanIds.length, i + chunk.length + skipped), total: cleanIds.length, added, skipped });
        }
        await client.from('lead_lists').update({ updated_at: now }).eq('id', listId).eq('organization_id', organizationId);
      } else {
        const insertStmt = sqlite.prepare(
          `INSERT OR IGNORE INTO shadow_lead_list_members (id, organization_id, list_id, lead_id, created_at)
           VALUES (?, ?, ?, ?, ?)`
        );
        const tx = sqlite.transaction((batch: string[]) => {
          let batchAdded = 0;
          for (const leadId of batch) {
            const info = insertStmt.run(newId(), organizationId, listId, leadId, now);
            batchAdded += info.changes;
          }
          return batchAdded;
        });
        for (let i = 0; i < toInsertIds.length; i += 500) {
          const chunk = toInsertIds.slice(i, i + 500);
          added += tx(chunk);
          onProgress?.({ processed: Math.min(cleanIds.length, i + chunk.length + skipped), total: cleanIds.length, added, skipped });
        }
        sqlite.prepare('UPDATE shadow_lead_lists SET updated_at = ? WHERE organization_id = ? AND id = ?').run(now, organizationId, listId);
      }

      return { added, skipped, totalTargeted: cleanIds.length };
    }

    // Pure SQLite fast chunked transaction
    const existingOrgLeads = new Set<string>();
    for (let i = 0; i < cleanIds.length; i += 400) {
      const chunk = cleanIds.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const found = sqlite
        .prepare(`SELECT id FROM leads WHERE organization_id = ? AND id IN (${placeholders})`)
        .all(organizationId, ...chunk) as Array<{ id: string }>;
      for (const f of found) existingOrgLeads.add(String(f.id));
    }
    const validIds = cleanIds.filter((id) => existingOrgLeads.has(id));
    skipped += cleanIds.length - validIds.length;

    const insertStmt = sqlite.prepare(
      `INSERT OR IGNORE INTO lead_list_members (id, organization_id, list_id, lead_id, created_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    const tx = sqlite.transaction((chunk: string[]) => {
      let chunkAdded = 0;
      for (const leadId of chunk) {
        const info = insertStmt.run(newId(), organizationId, listId, leadId, now);
        chunkAdded += info.changes;
      }
      return chunkAdded;
    });

    for (let i = 0; i < validIds.length; i += 500) {
      const chunk = validIds.slice(i, i + 500);
      const chunkAdded = tx(chunk);
      added += chunkAdded;
      skipped += chunk.length - chunkAdded;
      onProgress?.({ processed: Math.min(cleanIds.length, i + chunk.length), total: cleanIds.length, added, skipped });
    }
    sqlite.prepare('UPDATE lead_lists SET updated_at = ? WHERE organization_id = ? AND id = ?').run(now, organizationId, listId);

    return { added, skipped, totalTargeted: cleanIds.length };
  },

  async removeLeadsFromList(organizationId: string, listId: string, rawLeadIds: string[]): Promise<number> {
    const cleanIds = Array.from(new Set(rawLeadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return 0;

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient;
      let removed = 0;
      if (await canUseSupabaseLeadLists(client)) {
        for (let i = 0; i < cleanIds.length; i += 100) {
          const chunk = cleanIds.slice(i, i + 100);
          const { data, error } = await client
            .from('lead_list_members')
            .delete()
            .eq('organization_id', organizationId)
            .eq('list_id', listId)
            .in('lead_id', chunk)
            .select('id');
          if (error) throw new Error(error.message);
          removed += Array.isArray(data) ? data.length : chunk.length;
        }
        return removed;
      }
      for (let i = 0; i < cleanIds.length; i += 400) {
        const chunk = cleanIds.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        const info = sqlite
          .prepare(
            `DELETE FROM shadow_lead_list_members WHERE organization_id = ? AND list_id = ? AND lead_id IN (${placeholders})`
          )
          .run(organizationId, listId, ...chunk);
        removed += info.changes;
      }
      return removed;
    }

    let removed = 0;
    const tx = sqlite.transaction((ids: string[]) => {
      for (let i = 0; i < ids.length; i += 400) {
        const chunk = ids.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        const info = sqlite
          .prepare(`DELETE FROM lead_list_members WHERE organization_id = ? AND list_id = ? AND lead_id IN (${placeholders})`)
          .run(organizationId, listId, ...chunk);
        removed += info.changes;
      }
    });
    tx(cleanIds);
    return removed;
  },
};
