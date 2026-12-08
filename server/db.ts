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
  ApplicationSettings,
  BackgroundJob,
  Campaign,
  CampaignLead,
  CampaignMetrics,
  ConfidenceBreakdown,
  Conversation,
  CrawlCacheEntry,
  EmailEvent,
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
  LeadResearch,
  LearningInsight,
  Mailbox,
  Message,
  NotificationRecord,
  Organization,
  PaginatedLeadsQuery,
  PaginatedLeadsResult,
  PromptVersion,
  ResearchBusinessProfile,
  ResearchDepth,
  ResearchJob,
  ResearchJobStatus,
  ScheduledEmail,
  SentEmailSnapshot,
  SuppressionRecord,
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
  metadata TEXT NOT NULL DEFAULT '{}',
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
ensureColumn('research_jobs', 'context_budget_override', 'context_budget_override INTEGER');
ensureColumn('research_jobs', 'cached_crawl_json', "cached_crawl_json TEXT NOT NULL DEFAULT ''");

sqlite.exec(`
CREATE INDEX IF NOT EXISTS idx_leads_org_created ON leads (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_org_status ON leads (organization_id, research_status, outreach_status);
CREATE INDEX IF NOT EXISTS idx_research_jobs_claim ON research_jobs (organization_id, status, priority DESC, next_retry_at, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_jobs_active_dedupe ON research_jobs (organization_id, lead_id, research_version) WHERE status IN ('waiting', 'processing', 'retrying', 'paused');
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
  else if (statusFilter === 'processing') next = next.eq('research_status', 'researching');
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
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    first_name: String(r.first_name || ''),
    last_name: String(r.last_name || ''),
    email: String(r.email),
    company_name: String(r.company_name || ''),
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
    research_stage: r.research_stage ? String(r.research_stage) : null,
    research_progress_pct: r.research_progress_pct !== undefined && r.research_progress_pct !== null ? Number(r.research_progress_pct) : null,
    research_attempts: r.research_attempts !== undefined && r.research_attempts !== null ? Number(r.research_attempts) : null,
    research_max_attempts: r.research_max_attempts !== undefined && r.research_max_attempts !== null ? Number(r.research_max_attempts) : null,
    research_last_attempt_at: r.research_last_attempt_at ? String(r.research_last_attempt_at) : null,
    research_provider_attempted: r.research_provider_attempted ? String(r.research_provider_attempted) : null,
    research_model_attempted: r.research_model_attempted ? String(r.research_model_attempted) : null,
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
    crawl4ai_token_enc: String(row.crawl4ai_token_enc ?? ''),
    discord_webhook_enc: String(row.discord_webhook_enc ?? ''),
    default_timezone: String(row.default_timezone || 'America/New_York'),
    default_daily_limit: Number(row.default_daily_limit ?? 40),
    sending_window_start: String(row.sending_window_start || '08:30'),
    sending_window_end: String(row.sending_window_end || '17:00'),
    research_worker_paused: Boolean(row.research_worker_paused),
    research_auto_backfill: row.research_auto_backfill === undefined ? true : Boolean(row.research_auto_backfill),
    research_concurrency: Math.max(1, Math.min(5, Number(row.research_concurrency ?? 1))),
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
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    lead_id: String(r.lead_id),
    research_version: Number(r.research_version ?? 1),
    priority: Number(r.priority ?? 50),
    status: (r.status as ResearchJobStatus) || 'waiting',
    stage: String(r.stage || 'queued'),
    progress_pct: Number(r.progress_pct ?? 0),
    attempts: Number(r.attempts ?? 0),
    max_attempts: Number(r.max_attempts ?? 7),
    worker_id: r.worker_id ? String(r.worker_id) : null,
    lease_expires_at: r.lease_expires_at ? String(r.lease_expires_at) : null,
    created_at: String(r.created_at),
    started_at: r.started_at ? String(r.started_at) : null,
    completed_at: r.completed_at ? String(r.completed_at) : null,
    last_attempt_at: r.last_attempt_at ? String(r.last_attempt_at) : null,
    next_retry_at: r.next_retry_at ? String(r.next_retry_at) : null,
    last_error: String(r.last_error || ''),
    duration_ms: r.duration_ms !== undefined && r.duration_ms !== null ? Number(r.duration_ms) : null,
    provider_used: String(r.provider_used || ''),
    model_used: String(r.model_used || ''),
    provider_attempted: String(r.provider_attempted || ''),
    model_attempted: String(r.model_attempted || ''),
    context_budget_override:
      r.context_budget_override !== undefined && r.context_budget_override !== null
        ? Number(r.context_budget_override)
        : null,
    cached_crawl_json: String(r.cached_crawl_json || ''),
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

function mapCampaignRow(r: Record<string, unknown>): Campaign {
  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    name: String(r.name),
    status: (r.status as Campaign['status']) || 'draft',
    target_audience: String(r.target_audience || ''),
    selected_services: parseJson<string[]>(r.selected_services, []),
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
      const { data: existing } = await supabaseClient
        .from('application_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (!existing) {
        const record: ApplicationSettings = {
          id: newId(),
          organization_id: organizationId,
          crawl4ai_base_url: patch.crawl4ai_base_url ?? '',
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
        await supabaseClient.from('application_settings').insert(record);
        return record;
      }
      const { data: updated } = await supabaseClient
        .from('application_settings')
        .update({ ...patch, updated_at: now })
        .eq('organization_id', organizationId)
        .select('*')
        .single();
      return mapSettingsRow((updated || {}) as Record<string, unknown>);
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
            id, organization_id, crawl4ai_base_url, crawl4ai_token_enc, discord_webhook_enc,
            default_timezone, default_daily_limit, sending_window_start, sending_window_end,
            research_worker_paused, research_auto_backfill, research_concurrency,
            research_max_completion_tokens, research_input_token_budget, research_request_delay_ms,
            research_tpm_limit, research_otpm_limit, research_depth, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.organization_id,
          record.crawl4ai_base_url,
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
      if (error) throw new Error(error.message);
    } else {
      sqlite
        .prepare(
          `INSERT INTO leads (
            id, organization_id, first_name, last_name, email, company_name, website,
            industry, location, country, timezone, phone, custom_notes, tags,
            research_version, research_error, last_researched_at, research_status, outreach_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          lead.id,
          lead.organization_id,
          lead.first_name,
          lead.last_name,
          lead.email,
          lead.company_name,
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
    const cleanPatch: Record<string, unknown> = { ...patch, updated_at: now };
    delete cleanPatch.id;
    delete cleanPatch.organization_id;
    delete cleanPatch.created_at;
    delete cleanPatch.research_job_status;
    delete cleanPatch.research_priority;
    delete cleanPatch.research_stage;
    delete cleanPatch.research_progress_pct;
    delete cleanPatch.research_attempts;
    delete cleanPatch.research_max_attempts;
    delete cleanPatch.research_last_attempt_at;
    delete cleanPatch.research_provider_attempted;
    delete cleanPatch.research_model_attempted;
    if (typeof cleanPatch.email === 'string') {
      cleanPatch.email = cleanPatch.email.trim().toLowerCase();
    }
    if (Array.isArray(cleanPatch.tags)) {
      cleanPatch.tags = Array.from(new Set(cleanPatch.tags.map((t) => String(t).trim()).filter(Boolean)));
    }

    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('leads')
        .update(cleanPatch)
        .eq('organization_id', organizationId)
        .eq('id', leadId)
        .select('*')
        .maybeSingle();
      return data ? mapLeadRow(data as Record<string, unknown>) : null;
    }

    const existing = await this.getLead(organizationId, leadId);
    if (!existing) return null;
    const merged = { ...existing, ...cleanPatch } as Lead;
    sqlite
      .prepare(
        `UPDATE leads SET
          first_name=?, last_name=?, email=?, company_name=?, website=?, industry=?,
          location=?, country=?, timezone=?, phone=?, custom_notes=?, tags=?,
          research_version=?, research_error=?, last_researched_at=?, research_status=?, outreach_status=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.first_name,
        merged.last_name,
        merged.email,
        merged.company_name,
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
          rows: ((data || []) as Array<Record<string, unknown>>),
          totalCount: Number(count ?? 0),
        };
      };

      const initial = await fetchSupabasePage(requestedPage);
      const total = initial.totalCount;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, totalPages);
      const pageRows = page !== requestedPage && total > 0 ? (await fetchSupabasePage(page)).rows : initial.rows;

      let leads = pageRows.map(mapLeadRow);
      if (leads.length > 0) {
        const pageIds = leads.map((l) => l.id);
        const jobMap = new Map<
          string,
          {
            status: ResearchJobStatus;
            priority: number;
            stage: string | null;
            progress_pct: number | null;
            attempts: number | null;
            max_attempts: number | null;
            last_attempt_at: string | null;
            provider_attempted: string | null;
            model_attempted: string | null;
          }
        >();
        for (let i = 0; i < pageIds.length; i += 100) {
          const chunk = pageIds.slice(i, i + 100);
          const { data: jobRows } = await client
            .from('research_jobs')
            .select(
              'lead_id, status, priority, stage, progress_pct, attempts, max_attempts, last_attempt_at, provider_attempted, model_attempted, provider_used, model_used, created_at'
            )
            .eq('organization_id', organizationId)
            .in('lead_id', chunk)
            .order('created_at', { ascending: false });
          for (const jr of (jobRows || []) as Array<Record<string, unknown>>) {
            const lid = String(jr.lead_id);
            if (!jobMap.has(lid)) {
              jobMap.set(lid, {
                status: jr.status as ResearchJobStatus,
                priority: Number(jr.priority ?? 50),
                stage: jr.stage ? String(jr.stage) : null,
                progress_pct: jr.progress_pct !== undefined && jr.progress_pct !== null ? Number(jr.progress_pct) : null,
                attempts: jr.attempts !== undefined && jr.attempts !== null ? Number(jr.attempts) : null,
                max_attempts: jr.max_attempts !== undefined && jr.max_attempts !== null ? Number(jr.max_attempts) : null,
                last_attempt_at: jr.last_attempt_at ? String(jr.last_attempt_at) : null,
                provider_attempted: String(jr.provider_used || jr.provider_attempted || '') || null,
                model_attempted: String(jr.model_used || jr.model_attempted || '') || null,
              });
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
                research_stage: j.stage,
                research_progress_pct: j.progress_pct,
                research_attempts: j.attempts,
                research_max_attempts: j.max_attempts,
                research_last_attempt_at: j.last_attempt_at,
                research_provider_attempted: j.provider_attempted,
                research_model_attempted: j.model_attempted,
              }
            : l;
        });
      }

      const tagRows = await fetchAllSupabaseRows<{ tags?: unknown }>((from, to) =>
        client
          .from('leads')
          .select('tags')
          .eq('organization_id', organizationId)
          .order('id', { ascending: true })
          .range(from, to)
      );
      const tagSet = new Set<string>();
      for (const row of tagRows) {
        const arr = Array.isArray(row.tags) ? row.tags : parseJson<string[]>(row.tags, []);
        for (const t of arr) {
          const clean = String(t).trim();
          if (clean) tagSet.add(clean);
        }
      }

      const getStatusCount = async (filterKey: string) => {
        let countQ = client.from('leads').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
        if (filterKey === 'researched') countQ = countQ.eq('research_status', 'completed');
        else if (filterKey === 'pending_research') countQ = countQ.eq('research_status', 'pending');
        else if (filterKey === 'processing') countQ = countQ.eq('research_status', 'researching');
        else if (filterKey === 'failed') countQ = countQ.eq('research_status', 'failed');
        else if (filterKey === 'interested') countQ = countQ.in('outreach_status', ['interested', 'replied']);
        const { count: c, error } = await countQ;
        if (error) throw new Error(error.message);
        return Number(c ?? 0);
      };

      const [allCount, researchedCount, pendingCount, processingCount, failedCount, interestedCount] = await Promise.all([
        getStatusCount('all'),
        getStatusCount('researched'),
        getStatusCount('pending_research'),
        getStatusCount('processing'),
        getStatusCount('failed'),
        getStatusCount('interested'),
      ]);

      return {
        leads,
        total,
        page,
        pageSize,
        totalPages,
        counts: {
          all: allCount,
          researched: researchedCount,
          pending_research: pendingCount,
          processing: processingCount,
          failed: failedCount,
          interested: interestedCount,
        },
        availableTags: Array.from(tagSet).sort(),
      };
    }

    const whereClauses: string[] = ['l.organization_id = ?'];
    const params: unknown[] = [organizationId];

    if (statusFilter === 'researched') {
      whereClauses.push("l.research_status = 'completed'");
    } else if (statusFilter === 'pending_research') {
      whereClauses.push("l.research_status = 'pending'");
    } else if (statusFilter === 'processing') {
      whereClauses.push("l.research_status = 'researching'");
    } else if (statusFilter === 'failed') {
      whereClauses.push("l.research_status = 'failed'");
    } else if (statusFilter === 'interested') {
      whereClauses.push("l.outreach_status IN ('interested', 'replied')");
    }

    if (tag) {
      whereClauses.push('l.tags LIKE ?');
      params.push(`%"${tag.replace(/[%_\\"]/g, '')}"%`);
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
          (SELECT rj.status FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_job_status,
          (SELECT rj.priority FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_priority,
          (SELECT rj.stage FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_stage,
          (SELECT rj.progress_pct FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_progress_pct,
          (SELECT rj.attempts FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_attempts,
          (SELECT rj.max_attempts FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_max_attempts,
          (SELECT rj.last_attempt_at FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_last_attempt_at,
          (SELECT COALESCE(NULLIF(rj.provider_used, ''), rj.provider_attempted) FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_provider_attempted,
          (SELECT COALESCE(NULLIF(rj.model_used, ''), rj.model_attempted) FROM research_jobs rj WHERE rj.lead_id = l.id ORDER BY rj.created_at DESC LIMIT 1) AS research_model_attempted
         FROM leads l
         WHERE ${whereSql}
         ORDER BY l.${sortBy} ${sortDir}
         LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const countsRow = sqlite
      .prepare(
        `SELECT
          COUNT(*) AS all_cnt,
          SUM(CASE WHEN research_status = 'completed' THEN 1 ELSE 0 END) AS researched_cnt,
          SUM(CASE WHEN research_status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
          SUM(CASE WHEN research_status = 'researching' THEN 1 ELSE 0 END) AS processing_cnt,
          SUM(CASE WHEN research_status = 'failed' THEN 1 ELSE 0 END) AS failed_cnt,
          SUM(CASE WHEN outreach_status IN ('interested', 'replied') THEN 1 ELSE 0 END) AS interested_cnt
         FROM leads WHERE organization_id = ?`
      )
      .get(organizationId) as Record<string, number | null>;

    const tagRows = sqlite
      .prepare("SELECT DISTINCT tags FROM leads WHERE organization_id = ? AND tags <> '[]'")
      .all(organizationId) as Array<{ tags: string }>;
    const tagSet = new Set<string>();
    for (const tr of tagRows) {
      for (const t of parseJson<string[]>(tr.tags, [])) {
        if (t && t.trim()) tagSet.add(t.trim());
      }
    }

    return {
      leads: rows.map(mapLeadRow),
      total,
      page,
      pageSize,
      totalPages,
      counts: {
        all: Number(countsRow?.all_cnt || 0),
        researched: Number(countsRow?.researched_cnt || 0),
        pending_research: Number(countsRow?.pending_cnt || 0),
        processing: Number(countsRow?.processing_cnt || 0),
        failed: Number(countsRow?.failed_cnt || 0),
        interested: Number(countsRow?.interested_cnt || 0),
      },
      availableTags: Array.from(tagSet).sort(),
    };
  },

  async listMatchingLeadIds(organizationId: string, query: PaginatedLeadsQuery = {}): Promise<string[]> {
    const search = (query.search || '').trim().toLowerCase();
    const statusFilter = (query.statusFilter || 'all').trim();
    const tag = (query.tag || '').trim();

    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<{ id: string }>((from, to) => {
        let q = client.from('leads').select('id').eq('organization_id', organizationId);
        q = applySupabaseLeadFilters(q, { search, statusFilter, tag });
        return q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(from, to);
      });
      return rows.map((r) => String(r.id));
    }

    const whereClauses: string[] = ['organization_id = ?'];
    const params: unknown[] = [organizationId];
    if (statusFilter === 'researched') whereClauses.push("research_status = 'completed'");
    else if (statusFilter === 'pending_research') whereClauses.push("research_status = 'pending'");
    else if (statusFilter === 'processing') whereClauses.push("research_status = 'researching'");
    else if (statusFilter === 'failed') whereClauses.push("research_status = 'failed'");
    else if (statusFilter === 'interested') whereClauses.push("outreach_status IN ('interested', 'replied')");

    if (tag) {
      whereClauses.push('tags LIKE ?');
      params.push(`%"${tag.replace(/[%_\\"]/g, '')}"%`);
    }
    if (search) {
      const like = `%${search}%`;
      whereClauses.push(
        '(LOWER(first_name) LIKE ? OR LOWER(last_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(company_name) LIKE ? OR LOWER(industry) LIKE ? OR LOWER(location) LIKE ? OR LOWER(website) LIKE ? OR LOWER(tags) LIKE ?)'
      );
      params.push(like, like, like, like, like, like, like, like);
    }

    const rows = sqlite
      .prepare(`SELECT id FROM leads WHERE ${whereClauses.join(' AND ')} ORDER BY created_at DESC`)
      .all(...params) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  },

  async listLeadsByIds(organizationId: string, leadIds: string[]): Promise<Lead[]> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return [];
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const results: Lead[] = [];
      for (let i = 0; i < cleanIds.length; i += 100) {
        const chunk = cleanIds.slice(i, i + 100);
        const { data, error } = await client
          .from('leads')
          .select('*')
          .eq('organization_id', organizationId)
          .in('id', chunk);
        if (error) throw new Error(error.message);
        results.push(...((data || []) as Array<Record<string, unknown>>).map(mapLeadRow));
      }
      return results;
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

  async bulkDeleteLeads(organizationId: string, leadIds: string[]): Promise<number> {
    const cleanIds = Array.from(new Set(leadIds.map(String).filter(Boolean)));
    if (cleanIds.length === 0) return 0;
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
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
        ]);
        for (const d of deps) {
          if (d.error) throw new Error(d.error.message);
        }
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
      created_at: createdAt,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('lead_research').upsert(full, { onConflict: 'lead_id' });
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
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    const merged: Mailbox = { ...existing, ...patch, updated_at: now };

    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('mailboxes')
        .update({ ...patch, updated_at: now })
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
      const { error } = await supabaseClient
        .from('mailboxes')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', mailboxId);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM mailboxes WHERE organization_id = ? AND id = ?')
      .run(organizationId, mailboxId);
    return info.changes > 0;
  },

  // ===== Campaigns & Sequences =====
  async listCampaigns(organizationId: string): Promise<Campaign[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('campaigns')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false });
      return (data || []).map((r) => mapCampaignRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare('SELECT * FROM campaigns WHERE organization_id = ? ORDER BY created_at DESC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map(mapCampaignRow);
  },

  async getCampaign(organizationId: string, campaignId: string): Promise<Campaign | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('campaigns')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', campaignId)
        .maybeSingle();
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
      target_audience: input.target_audience || 'Local HVAC, Plumbing, Roofing, and Electrical owners',
      selected_services: input.selected_services || ['AI Receptionist', '24/7 AI Call Handling', 'Automated Appointment Booking'],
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
      created_at: now,
      updated_at: now,
    };

    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient.from('campaigns').insert(camp);
      if (error) throw new Error(error.message);
    } else {
      sqlite
        .prepare(
          `INSERT INTO campaigns (id, organization_id, name, status, target_audience, selected_services, daily_limit, sending_days, start_time, end_time, timezone, mailbox_ids, track_opens, auto_reply_policy, ab_testing_mode, autonomous_approval, min_quality_score, max_regeneration_attempts, variation_count, auto_send, priority, ab_testing_guidelines, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          camp.id,
          camp.organization_id,
          camp.name,
          camp.status,
          camp.target_audience,
          JSON.stringify(camp.selected_services),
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
          camp.created_at,
          camp.updated_at
        );
    }

    const defaultSteps = sequences && sequences.length > 0
      ? sequences
      : [
          { step_number: 1, delay_days: 0, subject_guidance: 'Company/question-about-company or short lowercase open loop (30-50 chars, zero fake Re:)', angle_guidance: 'Understand business -> genuine operational/website problem -> why it matters -> natural help + quick text example or live test call number (no video, no AI jargon).' },
          { step_number: 2, delay_days: 3, subject_guidance: 'Re: previous subject', angle_guidance: 'Brief thread follow-up offering a live test call number or missed-call text-back example.' },
          { step_number: 3, delay_days: 5, subject_guidance: 'Re: previous subject', angle_guidance: 'Practical scenario: after-hours overflow capture during peak service season.' },
          { step_number: 4, delay_days: 7, subject_guidance: 'closing the loop', angle_guidance: 'Polite final check-in leaving the door open.' },
        ];
    await this.upsertCampaignSequences(organizationId, camp.id, defaultSteps);
    return camp;
  },

  async updateCampaign(organizationId: string, campaignId: string, patch: Partial<Campaign>): Promise<Campaign | null> {
    const existing = await this.getCampaign(organizationId, campaignId);
    if (!existing) return null;
    const now = nowIso();
    const merged: Campaign = {
      ...existing,
      ...patch,
      variation_count:
        patch.variation_count !== undefined
          ? Number(patch.variation_count) === 2
            ? 2
            : 3
          : existing.variation_count,
      min_quality_score:
        patch.min_quality_score !== undefined
          ? Math.max(1, Math.min(100, Number(patch.min_quality_score)))
          : existing.min_quality_score,
      max_regeneration_attempts:
        patch.max_regeneration_attempts !== undefined
          ? Math.max(0, Math.min(5, Number(patch.max_regeneration_attempts)))
          : existing.max_regeneration_attempts,
      priority:
        patch.priority !== undefined
          ? Math.max(1, Math.min(10, Number(patch.priority)))
          : existing.priority,
      updated_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      const { data, error } = await supabaseClient
        .from('campaigns')
        .update({ ...patch, variation_count: merged.variation_count, min_quality_score: merged.min_quality_score, max_regeneration_attempts: merged.max_regeneration_attempts, priority: merged.priority, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('id', campaignId)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return mapCampaignRow(data as Record<string, unknown>);
    }
    sqlite
      .prepare(
        `UPDATE campaigns SET name=?, status=?, target_audience=?, selected_services=?, daily_limit=?, sending_days=?, start_time=?, end_time=?, timezone=?, mailbox_ids=?, track_opens=?, auto_reply_policy=?, ab_testing_mode=?, autonomous_approval=?, min_quality_score=?, max_regeneration_attempts=?, variation_count=?, auto_send=?, priority=?, ab_testing_guidelines=?, updated_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.name,
        merged.status,
        merged.target_audience,
        JSON.stringify(merged.selected_services),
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
        merged.updated_at,
        organizationId,
        campaignId
      );
    return merged;
  },

  async deleteCampaign(organizationId: string, campaignId: string): Promise<boolean> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { error } = await supabaseClient
        .from('campaigns')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', campaignId);
      return !error;
    }
    const info = sqlite
      .prepare('DELETE FROM campaigns WHERE organization_id = ? AND id = ?')
      .run(organizationId, campaignId);
    return info.changes > 0;
  },

  async listCampaignSequences(organizationId: string, campaignId: string): Promise<EmailSequenceStep[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_sequences')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_id', campaignId)
        .order('step_number', { ascending: true });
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

  async markLeadCampaignsStatusByLead(organizationId: string, leadId: string, status: CampaignLead['status']): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('campaign_leads')
        .update({ status, updated_at: now })
        .eq('organization_id', organizationId)
        .eq('lead_id', leadId)
        .in('status', ['queued', 'waiting_eligibility', 'copy_generating', 'scheduled', 'in_sequence']);
      return;
    }
    sqlite
      .prepare(
        `UPDATE campaign_leads SET status=?, updated_at=?
         WHERE organization_id=? AND lead_id=? AND status IN ('queued','waiting_eligibility','copy_generating','scheduled','in_sequence')`
      )
      .run(status, now, organizationId, leadId);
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
        is_selected: v.is_selected,
        created_at: now,
      };
      if (supabaseClient && activeDriver === 'supabase') {
        await supabaseClient
          .from('email_variations')
          .upsert(rec, { onConflict: 'campaign_lead_id,step_number,variation_index' });
      } else {
        sqlite
          .prepare(
            `INSERT INTO email_variations (id, organization_id, campaign_lead_id, step_number, variation_index, variant_code, angle_name, subject, body, score, evaluation_notes, evaluation_breakdown, selection_reason, is_selected, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(campaign_lead_id, step_number, variation_index) DO UPDATE SET
               variant_code = excluded.variant_code,
               angle_name = excluded.angle_name,
               subject = excluded.subject,
               body = excluded.body,
               score = excluded.score,
               evaluation_notes = excluded.evaluation_notes,
               evaluation_breakdown = excluded.evaluation_breakdown,
               selection_reason = excluded.selection_reason,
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
            rec.is_selected ? 1 : 0,
            rec.created_at
          );
      }
    }
    return this.listEmailVariations(organizationId, campaignLeadId);
  },

  async listEmailVariations(organizationId: string, campaignLeadId: string): Promise<EmailVariation[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_variations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('campaign_lead_id', campaignLeadId)
        .order('step_number', { ascending: true })
        .order('variation_index', { ascending: true });
      return (data || []).map((r) => mapVariationRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare(
        'SELECT * FROM email_variations WHERE organization_id = ? AND campaign_lead_id = ? ORDER BY step_number ASC, variation_index ASC'
      )
      .all(organizationId, campaignLeadId) as Array<Record<string, unknown>>;
    return rows.map(mapVariationRow);
  },

  async selectVariation(organizationId: string, variationId: string, customSubject?: string, customBody?: string): Promise<EmailVariation | null> {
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
        .eq('campaign_lead_id', target.campaign_lead_id)
        .eq('step_number', target.step_number);
      const { data: updated } = await supabaseClient
        .from('email_variations')
        .update({
          is_selected: true,
          subject: customSubject ?? target.subject,
          body: customBody ?? target.body,
        })
        .eq('id', variationId)
        .select('*')
        .single();
      return updated ? mapVariationRow(updated as Record<string, unknown>) : null;
    }

    const target = sqlite
      .prepare('SELECT * FROM email_variations WHERE organization_id = ? AND id = ?')
      .get(organizationId, variationId) as Record<string, unknown> | undefined;
    if (!target) return null;
    sqlite
      .prepare('UPDATE email_variations SET is_selected = 0 WHERE campaign_lead_id = ? AND step_number = ?')
      .run(target.campaign_lead_id, target.step_number);
    sqlite
      .prepare('UPDATE email_variations SET is_selected = 1, subject = ?, body = ? WHERE id = ?')
      .run(customSubject ?? target.subject, customBody ?? target.body, variationId);
    const updated = sqlite.prepare('SELECT * FROM email_variations WHERE id = ?').get(variationId) as Record<string, unknown>;
    return mapVariationRow(updated);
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
        .select('id')
        .eq('idempotency_key', rec.idempotency_key)
        .maybeSingle();
      if (existing) return null;
      const { error } = await supabaseClient.from('scheduled_emails').insert(rec);
      if (error) return null;
      return rec;
    }
    const existing = sqlite
      .prepare('SELECT id FROM scheduled_emails WHERE idempotency_key = ?')
      .get(rec.idempotency_key);
    if (existing) return null;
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

  async listDueScheduledEmails(nowUtc: string): Promise<ScheduledEmail[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('scheduled_emails')
        .select('*')
        .eq('status', 'pending')
        .eq('approval_status', 'approved')
        .lte('scheduled_for_utc', nowUtc)
        .order('scheduled_for_utc', { ascending: true })
        .limit(50);
      return (data || []).map((r) => mapScheduledEmailRow(r as Record<string, unknown>));
    }
    const rows = sqlite
      .prepare(
        `SELECT se.* FROM scheduled_emails se
         LEFT JOIN campaigns c ON c.id = se.campaign_id
         WHERE se.status = 'pending'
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

  async listEmailsWithContext(
    organizationId: string,
    filters?: { campaignId?: string; status?: string; approvalStatus?: string; leadId?: string }
  ): Promise<EmailHistoryItem[]> {
    const [scheduled, campaigns, mailboxes] = await Promise.all([
      this.listScheduledEmails(organizationId, filters?.campaignId),
      this.listCampaigns(organizationId),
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

  async getLeadDetail(organizationId: string, leadId: string): Promise<LeadDetailResponse | null> {
    const lead = await this.getLead(organizationId, leadId);
    if (!lead) return null;
    const [research, campaignLeads, campaigns, scheduledEmails, allActivity, conversations] = await Promise.all([
      this.getLeadResearch(organizationId, leadId),
      this.listCampaignLeadsByLead(organizationId, leadId),
      this.listCampaigns(organizationId),
      this.listEmailsWithContext(organizationId, { leadId }),
      this.listActivityLogs(organizationId, 300),
      this.listConversations(organizationId),
    ]);
    const campMap = new Map(campaigns.map((c) => [c.id, c]));
    const variationsNested = await Promise.all(
      campaignLeads.map((cl) => this.listEmailVariations(organizationId, cl.id))
    );
    const variations = variationsNested.flat();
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

    return {
      lead,
      research,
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
      conversations: conversationsWithMessages,
    };
  },

  async listActivityLogsForCampaign(organizationId: string, campaignId: string, limit = 80): Promise<ActivityLog[]> {
    const [campaignLeads, scheduled, logs] = await Promise.all([
      this.listCampaignLeads(organizationId, campaignId),
      this.listScheduledEmails(organizationId, campaignId),
      this.listActivityLogs(organizationId, 400),
    ]);
    const entityIds = new Set<string>([campaignId]);
    for (const cl of campaignLeads) {
      entityIds.add(cl.id);
      entityIds.add(cl.lead_id);
    }
    for (const se of scheduled) {
      entityIds.add(se.id);
    }
    return logs.filter((l) => entityIds.has(l.entity_id)).slice(0, limit);
  },

  async getCampaignDashboardMetrics(organizationId: string, campaignId: string, nowDate: Date = new Date()): Promise<CampaignMetrics | null> {
    const campaign = await this.getCampaign(organizationId, campaignId);
    if (!campaign) return null;
    const [campaignLeads, scheduled, mailboxes, conversations] = await Promise.all([
      this.listCampaignLeads(organizationId, campaignId),
      this.listScheduledEmails(organizationId, campaignId),
      this.listMailboxes(organizationId),
      this.listConversations(organizationId),
    ]);
    const neededLeadIds = Array.from(new Set(campaignLeads.map((cl) => cl.lead_id).filter(Boolean)));
    const campaignLeadRows = await this.listLeadsByIds(organizationId, neededLeadIds);
    const leadMap = new Map(campaignLeadRows.map((l) => [l.id, l]));
    const variationsNested = await Promise.all(
      campaignLeads.map((cl) => this.listEmailVariations(organizationId, cl.id))
    );
    const variations = variationsNested.flat();

    let researchCompleted = 0;
    let researchPending = 0;
    let waitingEligibility = 0;
    let needsAttention = 0;
    for (const cl of campaignLeads) {
      const lead = leadMap.get(cl.lead_id);
      if (lead?.research_status === 'completed') researchCompleted += 1;
      else if (lead && (lead.research_status === 'pending' || lead.research_status === 'researching')) researchPending += 1;
      if (cl.status === 'waiting_eligibility' || cl.status === 'queued') waitingEligibility += 1;
      if (cl.status === 'needs_attention') needsAttention += 1;
    }

    const todayUtc = nowDate.toISOString().slice(0, 10);
    const tomorrowStartIso = `${todayUtc}T23:59:59.999Z`;

    const aiApproved = scheduled.filter((s) => s.approval_status === 'approved').length;
    const pendingManualReview = scheduled.filter((s) => s.status === 'pending' && s.approval_status === 'pending_review').length;
    const scheduledForSending = scheduled.filter((s) => s.status === 'pending' && s.approval_status === 'approved').length;
    const sentToday = scheduled.filter((s) => s.status === 'sent' && s.sent_at && s.sent_at.slice(0, 10) === todayUtc).length;
    const queuedForTomorrow = scheduled.filter(
      (s) => s.status === 'pending' && s.scheduled_for_utc > tomorrowStartIso
    ).length;
    const failedEmails = scheduled.filter((s) => s.status === 'failed').length;

    const assignedMailboxes = mailboxes.filter(
      (m) => m.is_enabled && m.health_status !== 'error' && m.health_status !== 'disabled' && (campaign.mailbox_ids.length === 0 || campaign.mailbox_ids.includes(m.id))
    );
    const mailboxRemainingSum = assignedMailboxes.reduce((sum, m) => {
      const sentForDate = m.last_reset_date === todayUtc ? m.sent_today : 0;
      return sum + Math.max(0, m.daily_limit - sentForDate);
    }, 0);
    const campaignRemaining = Math.max(0, campaign.daily_limit - sentToday);
    const remainingDailyCapacity = assignedMailboxes.length > 0 ? Math.min(campaignRemaining, mailboxRemainingSum) : 0;

    const campConvs = conversations.filter(
      (c) => c.campaign_id === campaignId && !['Bounce', 'Out of office'].includes(c.classification)
    );
    const interestedProspects = campConvs.filter((c) =>
      ['Interested', 'Positive', 'Meeting request'].includes(c.classification)
    ).length;

    return {
      total_leads: campaignLeads.length,
      research_completed: researchCompleted,
      research_pending: researchPending,
      waiting_for_eligibility: waitingEligibility,
      needs_attention: needsAttention,
      emails_generated: variations.length,
      ai_approved: aiApproved,
      pending_manual_review: pendingManualReview,
      scheduled_for_sending: scheduledForSending,
      sent_today: sentToday,
      remaining_daily_capacity: remainingDailyCapacity,
      queued_for_tomorrow: queuedForTomorrow,
      failed_emails: failedEmails,
      replies: campConvs.length,
      interested_prospects: interestedProspects,
    };
  },

  async recordEmailEvent(input: Omit<EmailEvent, 'id' | 'created_at'>): Promise<EmailEvent> {
    const rec: EmailEvent = {
      id: newId(),
      ...input,
      created_at: nowIso(),
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('email_events').insert(rec);
      return rec;
    }
    sqlite
      .prepare(
        'INSERT INTO email_events (id, organization_id, scheduled_email_id, campaign_id, lead_id, mailbox_id, event_type, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        rec.id,
        rec.organization_id,
        rec.scheduled_email_id,
        rec.campaign_id,
        rec.lead_id,
        rec.mailbox_id,
        rec.event_type,
        JSON.stringify(rec.metadata || {}),
        rec.created_at
      );
    return rec;
  },

  async listEmailEvents(organizationId: string, limit = 500): Promise<EmailEvent[]> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('email_events')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(limit);
      return (data || []) as EmailEvent[];
    }
    const rows = sqlite
      .prepare('SELECT * FROM email_events WHERE organization_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(organizationId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      scheduled_email_id: r.scheduled_email_id ? String(r.scheduled_email_id) : null,
      campaign_id: r.campaign_id ? String(r.campaign_id) : null,
      lead_id: r.lead_id ? String(r.lead_id) : null,
      mailbox_id: r.mailbox_id ? String(r.mailbox_id) : null,
      event_type: r.event_type as EmailEvent['event_type'],
      metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
      created_at: String(r.created_at),
    }));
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
    if (supabaseClient && activeDriver === 'supabase') {
      const client = supabaseClient!;
      const rows = await fetchAllSupabaseRows<Conversation>((from, to) =>
        client
          .from('conversations')
          .select('*')
          .eq('organization_id', organizationId)
          .order('last_message_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to)
      );
      return rows.map((r) => ({
        ...r,
        is_read: Boolean(r.is_read),
        is_archived: Boolean(r.is_archived),
      }));
    }
    const rows = sqlite
      .prepare('SELECT * FROM conversations WHERE organization_id = ? ORDER BY last_message_at DESC')
      .all(organizationId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      ...(r as unknown as Conversation),
      is_read: Boolean(r.is_read),
      is_archived: Boolean(r.is_archived),
    }));
  },

  async getConversation(organizationId: string, id: string): Promise<Conversation | null> {
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('conversations')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('id', id)
        .maybeSingle();
      return data ? ({ ...data, is_read: Boolean(data.is_read), is_archived: Boolean(data.is_archived) } as Conversation) : null;
    }
    const row = sqlite
      .prepare('SELECT * FROM conversations WHERE organization_id = ? AND id = ?')
      .get(organizationId, id) as Record<string, unknown> | undefined;
    return row ? ({ ...(row as unknown as Conversation), is_read: Boolean(row.is_read), is_archived: Boolean(row.is_archived) }) : null;
  },

  async findOrCreateConversation(
    organizationId: string,
    input: {
      prospect_email: string;
      prospect_name?: string;
      lead_id?: string | null;
      campaign_id?: string | null;
      mailbox_id?: string | null;
      subject: string;
    }
  ): Promise<Conversation> {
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
      if (existing) return existing as Conversation;
    } else {
      const existing = sqlite
        .prepare('SELECT * FROM conversations WHERE organization_id = ? AND prospect_email = ? ORDER BY last_message_at DESC LIMIT 1')
        .get(organizationId, norm) as Record<string, unknown> | undefined;
      if (existing) {
        return { ...(existing as unknown as Conversation), is_read: Boolean(existing.is_read), is_archived: Boolean(existing.is_archived) };
      }
    }

    const now = nowIso();
    const conv: Conversation = {
      id: newId(),
      organization_id: organizationId,
      lead_id: input.lead_id ?? null,
      campaign_id: input.campaign_id ?? null,
      mailbox_id: input.mailbox_id ?? null,
      prospect_email: norm,
      prospect_name: input.prospect_name || norm,
      subject: input.subject || '(No Subject)',
      classification: 'Other',
      classification_confidence: 0,
      classification_reason: '',
      is_read: false,
      is_archived: false,
      last_message_at: now,
      created_at: now,
    };
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('conversations').insert(conv);
    } else {
      sqlite
        .prepare(
          `INSERT INTO conversations (id, organization_id, lead_id, campaign_id, mailbox_id, prospect_email, prospect_name, subject, classification, classification_confidence, classification_reason, is_read, is_archived, last_message_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 0, ?, ?)`
        )
        .run(
          conv.id,
          conv.organization_id,
          conv.lead_id,
          conv.campaign_id,
          conv.mailbox_id,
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
    const merged = { ...existing, ...patch };
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('conversations')
        .update(patch)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select('*')
        .single();
      return data as Conversation;
    }
    sqlite
      .prepare(
        `UPDATE conversations SET lead_id=?, campaign_id=?, mailbox_id=?, classification=?, classification_confidence=?, classification_reason=?, is_read=?, is_archived=?, last_message_at=?
         WHERE organization_id=? AND id=?`
      )
      .run(
        merged.lead_id,
        merged.campaign_id,
        merged.mailbox_id,
        merged.classification,
        merged.classification_confidence,
        merged.classification_reason,
        merged.is_read ? 1 : 0,
        merged.is_archived ? 1 : 0,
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
    if (supabaseClient && activeDriver === 'supabase') {
      const { data: existing } = await supabaseClient
        .from('messages')
        .select('*')
        .eq('message_id', input.message_id)
        .maybeSingle();
      if (existing) return { message: existing as Message, duplicate: true };
      const msg: Message = { id: newId(), ...input };
      const { error } = await supabaseClient.from('messages').insert(msg);
      if (error) return { message: msg, duplicate: true };
      return { message: msg, duplicate: false };
    }

    const existing = sqlite.prepare('SELECT * FROM messages WHERE message_id = ?').get(input.message_id) as Message | undefined;
    if (existing) return { message: existing, duplicate: true };
    const msg: Message = { id: newId(), ...input };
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
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('knowledge_base')
        .update({ ...patch, updated_at: now })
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
    const m = { ...existing, ...patch, updated_at: now };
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
      const { data: activeRows } = await supabaseClient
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
          const { data: resetRow } = await supabaseClient
            .from('research_jobs')
            .update({
              status: initialStatus,
              stage: initialStatus === 'paused' ? 'paused' : 'queued',
              progress_pct: 0,
              attempts: 0,
              priority: resetPriority,
              next_retry_at: null,
              last_error: '',
              updated_at: now,
            })
            .eq('id', existing.id)
            .select('*')
            .single();
          if (lead.research_status !== 'pending' || lead.research_error) {
            await this.updateLead(organizationId, lead.id, { research_status: 'pending', research_error: '' });
          }
          return {
            job: resetRow ? mapResearchJobRow(resetRow as Record<string, unknown>) : existing,
            created: false,
            reason: 'reset_to_waiting',
          };
        }
        if (priority > existing.priority && existing.status !== 'processing') {
          const { data: upgraded } = await supabaseClient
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
        context_budget_override: null,
        cached_crawl_json: '',
        updated_at: now,
      };
      const { error } = await supabaseClient.from('research_jobs').insert(job);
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
            last_error, duration_ms, provider_used, model_used, provider_attempted, model_attempted, context_budget_override, cached_crawl_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, NULL, NULL, ?, NULL, NULL, NULL, NULL, '', NULL, '', '', '', '', NULL, '', ?)`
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
      let query = supabaseClient
        .from('research_jobs')
        .select('*')
        .in('status', ['waiting', 'retrying']);
      if (organizationId) query = query.eq('organization_id', organizationId);
      const { data } = await query
        .order('priority', { ascending: false })
        .order('created_at', { ascending: true })
        .limit(20);
      const candidates = ((data || []) as Array<Record<string, unknown>>).map(mapResearchJobRow);
      for (const cand of candidates) {
        if (cand.next_retry_at && cand.next_retry_at > now) continue;
        const settings = await this.getSettings(cand.organization_id);
        if (settings.research_worker_paused) continue;
        const { data: claimed } = await supabaseClient
          .from('research_jobs')
          .update({
            status: 'processing',
            stage: 'crawling',
            progress_pct: 10,
            worker_id: workerId,
            lease_expires_at: leaseUntil,
            started_at: cand.started_at || now,
            last_attempt_at: now,
            updated_at: now,
          })
          .eq('id', cand.id)
          .in('status', ['waiting', 'retrying'])
          .select('*');
        if (Array.isArray(claimed) && claimed.length > 0) {
          const mapped = mapResearchJobRow(claimed[0] as Record<string, unknown>);
          await supabaseClient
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
      stage?: string;
      progressPct?: number;
      providerAttempted?: string;
      modelAttempted?: string;
      cachedCrawlJson?: string;
      contextBudgetOverride?: number | null;
    }
  ): Promise<void> {
    const now = nowIso();
    const updates: Record<string, unknown> = { updated_at: now };
    if (patch.stage !== undefined) updates.stage = patch.stage;
    if (patch.progressPct !== undefined) updates.progress_pct = Math.max(0, Math.min(100, Math.round(patch.progressPct)));
    if (patch.providerAttempted !== undefined) updates.provider_attempted = patch.providerAttempted;
    if (patch.modelAttempted !== undefined) updates.model_attempted = patch.modelAttempted;
    if (patch.cachedCrawlJson !== undefined) updates.cached_crawl_json = patch.cachedCrawlJson;
    if (patch.contextBudgetOverride !== undefined) updates.context_budget_override = patch.contextBudgetOverride;

    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('research_jobs').update(updates).eq('id', jobId);
      return;
    }
    const keys = Object.keys(updates);
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    sqlite.prepare(`UPDATE research_jobs SET ${setSql} WHERE id = ?`).run(...keys.map((k) => updates[k]), jobId);
  },

  async completeResearchJob(
    jobId: string,
    meta: { durationMs?: number; providerUsed?: string; modelUsed?: string; isPartial?: boolean } = {}
  ): Promise<void> {
    const now = nowIso();
    const finalStage = meta.isPartial ? 'completed_partial' : 'completed';
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('research_jobs')
        .update({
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
          cached_crawl_json: '',
          updated_at: now,
        })
        .eq('id', jobId);
      return;
    }
    sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'completed', stage = ?, progress_pct = 100, worker_id = NULL, lease_expires_at = NULL, completed_at = ?,
             last_error = '', duration_ms = ?, provider_used = ?, model_used = ?,
             provider_attempted = CASE WHEN ? <> '' THEN ? ELSE provider_attempted END,
             model_attempted = CASE WHEN ? <> '' THEN ? ELSE model_attempted END,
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
      stage?: string;
      progressPct?: number;
      contextBudgetOverride?: number | null;
    }
  ): Promise<{ finalStatus: ResearchJobStatus; attempts: number }> {
    const now = nowIso();
    const shouldIncrement = input.incrementAttempt !== false;

    if (supabaseClient && activeDriver === 'supabase') {
      const { data: row } = await supabaseClient.from('research_jobs').select('*').eq('id', jobId).maybeSingle();
      if (!row) return { finalStatus: 'failed', attempts: 0 };
      const job = mapResearchJobRow(row as Record<string, unknown>);
      const nextAttempts = shouldIncrement ? job.attempts + 1 : job.attempts;
      const exhausted = nextAttempts >= job.max_attempts;
      const finalStatus: ResearchJobStatus = exhausted ? 'failed' : 'retrying';
      await supabaseClient
        .from('research_jobs')
        .update({
          status: finalStatus,
          stage: exhausted ? 'failed' : input.stage || 'retry_scheduled',
          progress_pct: exhausted ? 0 : input.progressPct ?? job.progress_pct ?? 20,
          attempts: nextAttempts,
          worker_id: null,
          lease_expires_at: null,
          last_attempt_at: now,
          next_retry_at: exhausted ? null : input.nextRetryAt,
          last_error: input.error.slice(0, 600),
          provider_used: input.providerUsed ?? job.provider_used,
          model_used: input.modelUsed ?? job.model_used,
          provider_attempted: input.providerAttempted ?? input.providerUsed ?? job.provider_attempted ?? '',
          model_attempted: input.modelAttempted ?? input.modelUsed ?? job.model_attempted ?? '',
          context_budget_override:
            input.contextBudgetOverride !== undefined ? input.contextBudgetOverride : job.context_budget_override ?? null,
          updated_at: now,
        })
        .eq('id', jobId);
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
             provider_attempted = ?, model_attempted = ?, context_budget_override = ?, updated_at = ?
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
        input.contextBudgetOverride !== undefined ? input.contextBudgetOverride : job.context_budget_override ?? null,
        now,
        jobId
      );
    return { finalStatus, attempts: nextAttempts };
  },

  async failResearchJob(jobId: string, error: string, meta: { providerAttempted?: string; modelAttempted?: string } = {}): Promise<void> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient
        .from('research_jobs')
        .update({
          status: 'failed',
          stage: 'failed',
          progress_pct: 0,
          worker_id: null,
          lease_expires_at: null,
          last_attempt_at: now,
          last_error: error.slice(0, 600),
          ...(meta.providerAttempted ? { provider_attempted: meta.providerAttempted } : {}),
          ...(meta.modelAttempted ? { model_attempted: meta.modelAttempted } : {}),
          updated_at: now,
        })
        .eq('id', jobId);
      return;
    }
    sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'failed', stage = 'failed', progress_pct = 0, worker_id = NULL, lease_expires_at = NULL, last_attempt_at = ?,
             last_error = ?,
             provider_attempted = CASE WHEN ? <> '' THEN ? ELSE provider_attempted END,
             model_attempted = CASE WHEN ? <> '' THEN ? ELSE model_attempted END,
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
        now,
        jobId
      );
  },

  async getCrawlCache(urlKey: string): Promise<CrawlCacheEntry | null> {
    const now = nowIso();
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('crawl_cache')
        .select('*')
        .eq('url_key', urlKey)
        .gt('expires_at', now)
        .maybeSingle();
      if (!data) return null;
      return {
        url_key: String(data.url_key),
        canonical_url: String(data.canonical_url || ''),
        source_urls: parseJson<string[]>(data.source_urls, []),
        raw_markdown: String(data.raw_markdown || ''),
        fetched_at: String(data.fetched_at),
        expires_at: String(data.expires_at),
      };
    }
    const row = sqlite
      .prepare('SELECT * FROM crawl_cache WHERE url_key = ? AND expires_at > ?')
      .get(urlKey, now) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      url_key: String(row.url_key),
      canonical_url: String(row.canonical_url || ''),
      source_urls: parseJson<string[]>(row.source_urls, []),
      raw_markdown: String(row.raw_markdown || ''),
      fetched_at: String(row.fetched_at),
      expires_at: String(row.expires_at),
    };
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
    if (supabaseClient && activeDriver === 'supabase') {
      await supabaseClient.from('crawl_cache').upsert({
        url_key: input.urlKey,
        canonical_url: input.canonicalUrl,
        source_urls: input.sourceUrls,
        raw_markdown: input.rawMarkdown,
        fetched_at: fetchedAt,
        expires_at: expiresAt,
      });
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
      return rows.length;
    }

    const where = forceAllProcessing
      ? "status = 'processing'"
      : "status = 'processing' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)";
    const args = forceAllProcessing ? [now, now] : [now, now, now];
    const info = sqlite
      .prepare(
        `UPDATE research_jobs
         SET status = 'waiting', worker_id = NULL, lease_expires_at = NULL, next_retry_at = NULL, updated_at = ?
         WHERE ${where}`
      )
      .run(...args.slice(0, forceAllProcessing ? 1 : 2));

    // Also recover leads stuck in 'researching' with no active processing job
    sqlite
      .prepare(
        `UPDATE leads
         SET research_status = 'pending', updated_at = ?
         WHERE research_status = 'researching'
           AND id NOT IN (SELECT lead_id FROM research_jobs WHERE status = 'processing')`
      )
      .run(now);

    return info.changes;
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
    if (supabaseClient && activeDriver === 'supabase') {
      const { data } = await supabaseClient
        .from('learning_insights')
        .update({ ...patch, updated_at: now })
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
      ...patch,
      is_active: patch.is_active !== undefined ? Boolean(patch.is_active) : Boolean(existing.is_active),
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

  async getVariantPerformance(organizationId: string): Promise<VariantPerformance[]> {
    const MIN_SAMPLE_SIZE = 30;
    const [scheduled, events, conversations] = await Promise.all([
      this.listScheduledEmails(organizationId),
      this.listEmailEvents(organizationId, 3000),
      this.listConversations(organizationId),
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
      { sent: number; opens: Set<string>; replies: Set<string>; positive: Set<string>; negative: Set<string>; bounces: Set<string> }
    > = {
      A: { sent: 0, opens: new Set(), replies: new Set(), positive: new Set(), negative: new Set(), bounces: new Set() },
      B: { sent: 0, opens: new Set(), replies: new Set(), positive: new Set(), negative: new Set(), bounces: new Set() },
      C: { sent: 0, opens: new Set(), replies: new Set(), positive: new Set(), negative: new Set(), bounces: new Set() },
    };

    for (const s of scheduled) {
      if (s.status === 'sent') {
        const v = normalizeVariantCode(s.variant_code, 1);
        stats[v].sent += 1;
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
      if (ev.event_type === 'opened') stats[v].opens.add(key);
      if (ev.event_type === 'bounced' && ev.lead_id) stats[v].bounces.add(ev.lead_id);
      if (ev.event_type === 'replied' && ev.lead_id) stats[v].replies.add(ev.lead_id);
    }

    for (const c of conversations) {
      if (['Bounce', 'Out of office'].includes(c.classification)) continue;
      if (!c.lead_id) continue;
      const v = leadLatestVariant.get(c.lead_id);
      if (!v) continue;
      stats[v].replies.add(c.lead_id);
      if (['Interested', 'Positive', 'Meeting request'].includes(c.classification)) {
        stats[v].positive.add(c.lead_id);
      } else if (['Not interested', 'Objection', 'Unsubscribe'].includes(c.classification)) {
        stats[v].negative.add(c.lead_id);
      }
    }

    return (['A', 'B', 'C'] as VariantCode[]).map((code) => {
      const st = stats[code];
      const delivered = Math.max(0, st.sent - st.bounces.size);
      const replyRate = delivered > 0 ? Number(((st.replies.size / delivered) * 100).toFixed(1)) : 0;
      const positiveRate = delivered > 0 ? Number(((st.positive.size / delivered) * 100).toFixed(1)) : 0;
      const bounceRate = st.sent > 0 ? Number(((st.bounces.size / st.sent) * 100).toFixed(1)) : 0;
      return {
        variant_code: code,
        framework_name: variantLabels[code],
        sent: st.sent,
        delivered,
        opens: st.opens.size,
        replies: st.replies.size,
        positive_replies: st.positive.size,
        negative_replies: st.negative.size,
        bounces: st.bounces.size,
        reply_rate: replyRate,
        positive_rate: positiveRate,
        bounce_rate: bounceRate,
        is_statistically_significant: delivered >= MIN_SAMPLE_SIZE,
        min_sample_size: MIN_SAMPLE_SIZE,
      };
    });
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
};
