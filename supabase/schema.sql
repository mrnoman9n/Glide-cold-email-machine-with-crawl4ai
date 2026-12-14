-- GLIDE AI — Production PostgreSQL + pgvector Schema for Supabase
-- Run this script in your Supabase SQL Editor to provision all relational tables,
-- indexes, vector similarity RPC, and Row Level Security policies.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Organizations (Multi-tenant root)
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin', 'member')),
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Persistent Sessions
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Leads
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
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
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  research_version INTEGER NOT NULL DEFAULT 1,
  research_error TEXT NOT NULL DEFAULT '',
  last_researched_at TIMESTAMPTZ,
  research_status TEXT NOT NULL DEFAULT 'pending' CHECK (research_status IN ('pending', 'researching', 'completed', 'failed', 'skipped')),
  outreach_status TEXT NOT NULL DEFAULT 'new' CHECK (outreach_status IN ('new', 'queued', 'in_sequence', 'replied', 'interested', 'bounced', 'unsubscribed', 'suppressed', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, email)
);

-- 4b. Lead Lists & Junction Membership (Many-to-Many without duplicating leads)
CREATE TABLE IF NOT EXISTS lead_lists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lead_list_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  list_id UUID NOT NULL REFERENCES lead_lists(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (list_id, lead_id)
);

-- 5. Lead Research Reports
CREATE TABLE IF NOT EXISTS lead_research (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  company_overview TEXT NOT NULL DEFAULT '',
  main_services JSONB NOT NULL DEFAULT '[]'::jsonb,
  target_audience TEXT NOT NULL DEFAULT '',
  business_positioning TEXT NOT NULL DEFAULT '',
  website_observations JSONB NOT NULL DEFAULT '[]'::jsonb,
  operational_challenges JSONB NOT NULL DEFAULT '[]'::jsonb,
  bottleneck_hypotheses JSONB NOT NULL DEFAULT '[]'::jsonb,
  opportunities JSONB NOT NULL DEFAULT '[]'::jsonb,
  personalization_angles JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_framework TEXT NOT NULL DEFAULT 'A',
  recommended_reason TEXT NOT NULL DEFAULT '',
  verified_facts JSONB NOT NULL DEFAULT '[]'::jsonb,
  unknown_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence_score INTEGER NOT NULL DEFAULT 0 CHECK (confidence_score >= 0 AND confidence_score <= 100),
  source_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_markdown TEXT NOT NULL DEFAULT '',
  is_partial BOOLEAN NOT NULL DEFAULT FALSE,
  research_depth TEXT NOT NULL DEFAULT 'standard',
  business_profile JSONB,
  supporting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  contradictions JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence_breakdown JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Mailboxes (SpaceMail SMTP/IMAP with AES-256-GCM encrypted credentials)
CREATE TABLE IF NOT EXISTS mailboxes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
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
  last_reset_date DATE NOT NULL DEFAULT CURRENT_DATE,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  health_status TEXT NOT NULL DEFAULT 'unverified' CHECK (health_status IN ('healthy', 'unverified', 'error', 'disabled')),
  last_checked_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, email)
);

-- 7. Campaigns
CREATE TABLE IF NOT EXISTS campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'completed', 'stopped')),
  target_audience TEXT NOT NULL DEFAULT '',
  selected_services JSONB NOT NULL DEFAULT '[]'::jsonb,
  daily_limit INTEGER NOT NULL DEFAULT 50,
  sending_days JSONB NOT NULL DEFAULT '["Mon","Tue","Wed","Thu","Fri"]'::jsonb,
  start_time TEXT NOT NULL DEFAULT '08:30',
  end_time TEXT NOT NULL DEFAULT '17:00',
  timezone TEXT NOT NULL DEFAULT 'America/New_York',
  mailbox_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  track_opens BOOLEAN NOT NULL DEFAULT FALSE,
  auto_reply_policy TEXT NOT NULL DEFAULT 'manual_approval' CHECK (auto_reply_policy IN ('manual_approval', 'notify_only')),
  ab_testing_mode TEXT NOT NULL DEFAULT 'auto_ai_decide' CHECK (ab_testing_mode IN ('auto_ai_decide', 'ab_split_rotate')),
  autonomous_approval BOOLEAN NOT NULL DEFAULT TRUE,
  min_quality_score INTEGER NOT NULL DEFAULT 75,
  max_regeneration_attempts INTEGER NOT NULL DEFAULT 2,
  variation_count INTEGER NOT NULL DEFAULT 3 CHECK (variation_count IN (2, 3)),
  auto_send BOOLEAN NOT NULL DEFAULT TRUE,
  priority INTEGER NOT NULL DEFAULT 5,
  ab_testing_guidelines TEXT NOT NULL DEFAULT '',
  offer_strategy JSONB NOT NULL DEFAULT '{}'::jsonb,
  campaign_mode TEXT NOT NULL DEFAULT 'standard',
  archived_at TIMESTAMPTZ,
  archived_by UUID,
  status_before_archive TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additive idempotent column migrations for existing Supabase databases
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS ab_testing_mode TEXT NOT NULL DEFAULT 'auto_ai_decide';
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS autonomous_approval BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS min_quality_score INTEGER NOT NULL DEFAULT 75;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS max_regeneration_attempts INTEGER NOT NULL DEFAULT 2;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS variation_count INTEGER NOT NULL DEFAULT 3;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS auto_send BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 5;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS ab_testing_guidelines TEXT NOT NULL DEFAULT '';
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS offer_strategy JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS campaign_mode TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS archived_by UUID;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS status_before_archive TEXT;

-- 8. Email Sequences (4 steps per campaign)
CREATE TABLE IF NOT EXISTS email_sequences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL CHECK (step_number >= 1 AND step_number <= 4),
  delay_days INTEGER NOT NULL DEFAULT 0,
  subject_guidance TEXT NOT NULL DEFAULT '',
  angle_guidance TEXT NOT NULL DEFAULT '',
  UNIQUE (campaign_id, step_number)
);

-- 9. Campaign Leads
CREATE TABLE IF NOT EXISTS campaign_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  current_step INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'waiting_eligibility', 'copy_generating', 'scheduled', 'in_sequence', 'replied', 'completed', 'bounced', 'unsubscribed', 'suppressed', 'paused', 'needs_attention')),
  assigned_mailbox_id UUID REFERENCES mailboxes(id) ON DELETE SET NULL,
  next_send_at TIMESTAMPTZ,
  last_sent_at TIMESTAMPTZ,
  attention_reason TEXT NOT NULL DEFAULT '',
  regeneration_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, lead_id)
);

-- 10. Email Variations (AI-generated A/B/C variations + QC scoring per step)
CREATE TABLE IF NOT EXISTS email_variations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_lead_id UUID NOT NULL REFERENCES campaign_leads(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL CHECK (step_number >= 1 AND step_number <= 4),
  variation_index INTEGER NOT NULL CHECK (variation_index >= 1 AND variation_index <= 3),
  variant_code TEXT NOT NULL DEFAULT 'A' CHECK (variant_code IN ('A', 'B', 'C')),
  angle_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  score INTEGER NOT NULL DEFAULT 0,
  evaluation_notes TEXT NOT NULL DEFAULT '',
  evaluation_breakdown JSONB,
  selection_reason TEXT NOT NULL DEFAULT '',
  is_selected BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_lead_id, step_number, variation_index)
);

-- 11. Scheduled Emails (Queue-backed with idempotency + A/B variant attribution)
CREATE TABLE IF NOT EXISTS scheduled_emails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  campaign_lead_id UUID NOT NULL REFERENCES campaign_leads(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  mailbox_id UUID REFERENCES mailboxes(id) ON DELETE SET NULL,
  step_number INTEGER NOT NULL,
  variant_code TEXT NOT NULL DEFAULT 'A',
  framework_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  scheduled_for_utc TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'cancelled')),
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('approved', 'pending_review', 'rejected')),
  approved_by TEXT CHECK (approved_by IN ('ai_autonomous', 'manual')),
  approved_at TIMESTAMPTZ,
  quality_score INTEGER NOT NULL DEFAULT 0,
  selection_reason TEXT NOT NULL DEFAULT '',
  sent_snapshot JSONB,
  idempotency_key TEXT NOT NULL UNIQUE,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. Email Events
CREATE TABLE IF NOT EXISTS email_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scheduled_email_id UUID REFERENCES scheduled_emails(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  mailbox_id UUID REFERENCES mailboxes(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('accepted', 'sent', 'delivered', 'opened', 'clicked', 'replied', 'auto_replied', 'bounced', 'soft_bounced', 'complained', 'unsubscribed', 'failed', 'meeting_booked')),
  email_step INTEGER,
  is_unique BOOLEAN NOT NULL DEFAULT FALSE,
  is_automated BOOLEAN NOT NULL DEFAULT FALSE,
  idempotency_key TEXT,
  occurred_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12b. Tracked Links (server-side validated click destinations)
CREATE TABLE IF NOT EXISTS tracked_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scheduled_email_id UUID NOT NULL REFERENCES scheduled_emails(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  destination_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. Conversations (Unified Inbox threads)
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id UUID REFERENCES leads(id) ON DELETE SET NULL,
  campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
  mailbox_id UUID REFERENCES mailboxes(id) ON DELETE SET NULL,
  scheduled_email_id UUID REFERENCES scheduled_emails(id) ON DELETE SET NULL,
  prospect_email TEXT NOT NULL,
  prospect_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  classification TEXT NOT NULL DEFAULT 'Other' CHECK (classification IN ('Interested', 'Positive', 'Meeting request', 'Question', 'Not interested', 'Objection', 'Out of office', 'Unsubscribe', 'Bounce', 'Other')),
  classification_confidence INTEGER NOT NULL DEFAULT 0,
  classification_reason TEXT NOT NULL DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  meeting_booked BOOLEAN NOT NULL DEFAULT FALSE,
  meeting_booked_at TIMESTAMPTZ,
  meeting_notes TEXT NOT NULL DEFAULT '',
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. Messages
CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL UNIQUE,
  in_reply_to TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. Suppression Records (CAN-SPAM, UK GDPR, PECR compliance)
CREATE TABLE IF NOT EXISTS suppression_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'campaign')),
  campaign_id UUID REFERENCES campaigns(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('unsubscribe', 'bounce', 'do_not_contact', 'manual')),
  source TEXT NOT NULL DEFAULT 'system',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. Knowledge Base
CREATE TABLE IF NOT EXISTS knowledge_base (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'services',
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'indexed' CHECK (status IN ('pending', 'indexed', 'error')),
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 17. Knowledge Embeddings (pgvector 768 dims)
CREATE TABLE IF NOT EXISTS knowledge_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  knowledge_id UUID NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  chunk_text TEXT NOT NULL,
  embedding VECTOR(768),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 18. AI Agents
CREATE TABLE IF NOT EXISTS ai_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug TEXT NOT NULL CHECK (slug IN ('research', 'copywriter', 'quality_control', 'reply_classifier', 'optimizer')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, slug)
);

-- 19. Agent Configurations
CREATE TABLE IF NOT EXISTS agent_configurations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL UNIQUE REFERENCES ai_agents(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'auto',
  model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  fallback_provider TEXT NOT NULL DEFAULT 'auto',
  fallback_model TEXT NOT NULL DEFAULT 'gemini-3.1-flash-lite',
  key_pool_mode TEXT NOT NULL DEFAULT 'all_eligible' CHECK (key_pool_mode IN ('all_eligible', 'specific_keys')),
  assigned_key_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_retries INTEGER NOT NULL DEFAULT 2,
  retry_backoff_ms INTEGER NOT NULL DEFAULT 1200,
  last_model_check_status TEXT NOT NULL DEFAULT 'unverified',
  last_model_checked_at TIMESTAMPTZ,
  system_instructions TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.4,
  thinking_level TEXT NOT NULL DEFAULT 'LOW',
  active_version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 20. Prompt Versions (Audit & rollback history)
CREATE TABLE IF NOT EXISTS prompt_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  model TEXT NOT NULL,
  system_instructions TEXT NOT NULL,
  temperature REAL NOT NULL DEFAULT 0.4,
  change_note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (agent_id, version_number)
);

-- 21. Background Jobs (Persistent queue)
CREATE TABLE IF NOT EXISTS background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. Activity Logs & Audit Trail
CREATE TABLE IF NOT EXISTS activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning', 'error')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23. Notifications & Application Settings
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  sent_to_discord BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS application_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  crawl4ai_base_url TEXT NOT NULL DEFAULT '',
  crawl4ai_fallback_url TEXT NOT NULL DEFAULT '',
  crawl4ai_token_enc TEXT NOT NULL DEFAULT '',
  discord_webhook_enc TEXT NOT NULL DEFAULT '',
  default_timezone TEXT NOT NULL DEFAULT 'America/New_York',
  default_daily_limit INTEGER NOT NULL DEFAULT 40,
  sending_window_start TEXT NOT NULL DEFAULT '08:30',
  sending_window_end TEXT NOT NULL DEFAULT '17:00',
  research_worker_paused BOOLEAN NOT NULL DEFAULT FALSE,
  research_auto_backfill BOOLEAN NOT NULL DEFAULT TRUE,
  research_concurrency INTEGER NOT NULL DEFAULT 1,
  research_max_completion_tokens INTEGER NOT NULL DEFAULT 800,
  research_input_token_budget INTEGER NOT NULL DEFAULT 2800,
  research_request_delay_ms INTEGER NOT NULL DEFAULT 4000,
  research_tpm_limit INTEGER NOT NULL DEFAULT 8000,
  research_otpm_limit INTEGER NOT NULL DEFAULT 2000,
  research_depth TEXT NOT NULL DEFAULT 'standard',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23b. Persistent Lead Research Queue
CREATE TABLE IF NOT EXISTS research_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  research_version INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'processing', 'completed', 'retrying', 'failed', 'paused')),
  stage TEXT NOT NULL DEFAULT 'queued',
  progress_pct INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 7,
  worker_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER,
  provider_used TEXT NOT NULL DEFAULT '',
  model_used TEXT NOT NULL DEFAULT '',
  provider_attempted TEXT NOT NULL DEFAULT '',
  model_attempted TEXT NOT NULL DEFAULT '',
  key_id_used TEXT NOT NULL DEFAULT '',
  key_name_used TEXT NOT NULL DEFAULT '',
  crawl_endpoint_used TEXT NOT NULL DEFAULT '',
  crawl_status TEXT NOT NULL DEFAULT '',
  crawl_error TEXT NOT NULL DEFAULT '',
  context_budget_override INTEGER,
  cached_crawl_json TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23c. Website Crawl Cache (reduces repeated Crawl4AI load and preserves crawls across AI retries)
CREATE TABLE IF NOT EXISTS crawl_cache (
  url_key TEXT PRIMARY KEY,
  canonical_url TEXT NOT NULL,
  source_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_markdown TEXT NOT NULL DEFAULT '',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Non-destructive column upgrades for existing Supabase deployments
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS is_partial BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS research_depth TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS business_profile JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS supporting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS contradictions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS confidence_breakdown JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS business_intelligence JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS opportunity_discovery JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS service_matches JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS service_fit_summary JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS outreach_strategy JSONB;
ALTER TABLE lead_research ADD COLUMN IF NOT EXISTS research_sufficiency JSONB;
ALTER TABLE email_variations ADD COLUMN IF NOT EXISTS chosen_strategy TEXT NOT NULL DEFAULT '';
ALTER TABLE email_events ADD COLUMN IF NOT EXISTS email_step INTEGER;
ALTER TABLE email_events ADD COLUMN IF NOT EXISTS is_unique BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE email_events ADD COLUMN IF NOT EXISTS is_automated BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE email_events ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE email_events ADD COLUMN IF NOT EXISTS occurred_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS scheduled_email_id UUID;
ALTER TABLE application_settings ADD COLUMN IF NOT EXISTS crawl4ai_fallback_url TEXT NOT NULL DEFAULT '';
ALTER TABLE application_settings ADD COLUMN IF NOT EXISTS research_depth TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS stage TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS progress_pct INTEGER NOT NULL DEFAULT 0;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS provider_attempted TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS model_attempted TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS key_id_used TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS key_name_used TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS crawl_endpoint_used TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS crawl_status TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS crawl_error TEXT NOT NULL DEFAULT '';
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS context_budget_override INTEGER;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS cached_crawl_json TEXT NOT NULL DEFAULT '';

-- 24. Auto-Learning Insights (Self-improving feedback loop from campaign results & mistakes)
CREATE TABLE IF NOT EXISTS learning_insights (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  insight_type TEXT NOT NULL CHECK (insight_type IN ('winning_pattern', 'mistake_to_avoid', 'subject_rule', 'cta_rule')),
  framework_code TEXT NOT NULL DEFAULT 'ALL',
  title TEXT NOT NULL,
  rule_text TEXT NOT NULL,
  evidence_summary TEXT NOT NULL DEFAULT '',
  confidence INTEGER NOT NULL DEFAULT 75,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 25. Universal AI API Keys (AES-256-GCM encrypted at rest)
CREATE TABLE IF NOT EXISTS gemini_api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  base_url TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  key_enc TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  google_cloud_project TEXT NOT NULL DEFAULT '',
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'active', 'rate_limited', 'error', 'disabled')),
  supported_models JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_error TEXT NOT NULL DEFAULT '',
  last_tested_at TIMESTAMPTZ,
  request_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  rate_limit_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, key_fingerprint)
);

-- 26. Gemini Rate-Limit & Cooldown Tracker (Scoped by project_scope + model)
CREATE TABLE IF NOT EXISTS gemini_rate_limits (
  id TEXT PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  project_scope TEXT NOT NULL,
  model TEXT NOT NULL,
  cooldown_until TIMESTAMPTZ,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  last_status_code INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, project_scope, model)
);

-- 27. AI API Usage Telemetry Logs
CREATE TABLE IF NOT EXISTS gemini_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key_id TEXT,
  key_name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  google_cloud_project TEXT NOT NULL DEFAULT '',
  agent_slug TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL DEFAULT 'generateContent',
  status TEXT NOT NULL CHECK (status IN ('success', 'rate_limited', 'unavailable', 'error')),
  http_status INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for high-throughput queries
CREATE INDEX IF NOT EXISTS idx_leads_org_status ON leads (organization_id, outreach_status, research_status);
CREATE INDEX IF NOT EXISTS idx_leads_org_created ON leads (organization_id, created_at DESC);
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
CREATE INDEX IF NOT EXISTS idx_scheduled_emails_due ON scheduled_emails (status, scheduled_for_utc);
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
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_events_idempotency ON email_events (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE INDEX IF NOT EXISTS idx_tracked_links_org_sched ON tracked_links (organization_id, scheduled_email_id);
CREATE INDEX IF NOT EXISTS idx_conversations_org_last ON conversations (organization_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_org_camp ON conversations (organization_id, campaign_id);
CREATE INDEX IF NOT EXISTS idx_messages_org_conv ON messages (organization_id, conversation_id, received_at ASC);
CREATE INDEX IF NOT EXISTS idx_suppression_org_email ON suppression_records (organization_id, email);
CREATE INDEX IF NOT EXISTS idx_background_jobs_pending ON background_jobs (status, run_at);
CREATE INDEX IF NOT EXISTS idx_activity_logs_org ON activity_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_org_entity ON activity_logs (organization_id, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_insights_org ON learning_insights (organization_id, is_active);
CREATE INDEX IF NOT EXISTS idx_gemini_keys_org ON gemini_api_keys (organization_id, is_enabled);
CREATE INDEX IF NOT EXISTS idx_gemini_rate_limits_org ON gemini_rate_limits (organization_id, project_scope, model);
CREATE INDEX IF NOT EXISTS idx_gemini_usage_logs_org_created ON gemini_usage_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_lists_org ON lead_lists (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_list_members_org_list ON lead_list_members (organization_id, list_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lead_list_members_org_lead ON lead_list_members (organization_id, lead_id);

-- Vector similarity search helper for pgvector
CREATE OR REPLACE FUNCTION match_knowledge_embeddings (
  query_embedding VECTOR(768),
  match_organization_id UUID,
  match_count INT DEFAULT 5
) RETURNS TABLE (
  id UUID,
  knowledge_id UUID,
  chunk_text TEXT,
  similarity FLOAT
) LANGUAGE SQL STABLE AS $$
  SELECT
    ke.id,
    ke.knowledge_id,
    ke.chunk_text,
    1 - (ke.embedding <=> query_embedding) AS similarity
  FROM knowledge_embeddings ke
  WHERE ke.organization_id = match_organization_id
    AND ke.embedding IS NOT NULL
  ORDER BY ke.embedding <=> query_embedding
  LIMIT match_count;
$$;

-- Enable Row Level Security across all tenant tables
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_research ENABLE ROW LEVEL SECURITY;
ALTER TABLE mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_variations ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracked_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppression_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_base ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE prompt_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE application_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE research_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE crawl_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE learning_insights ENABLE ROW LEVEL SECURITY;
ALTER TABLE gemini_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE gemini_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE gemini_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_list_members ENABLE ROW LEVEL SECURITY;

-- Non-destructive additive migrations for existing Supabase deployments
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS meeting_booked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS meeting_booked_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS meeting_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE email_events DROP CONSTRAINT IF EXISTS email_events_event_type_check;
ALTER TABLE email_events ADD CONSTRAINT email_events_event_type_check CHECK (event_type IN ('accepted', 'sent', 'delivered', 'opened', 'clicked', 'replied', 'auto_replied', 'bounced', 'soft_bounced', 'complained', 'unsubscribed', 'failed', 'meeting_booked'));

