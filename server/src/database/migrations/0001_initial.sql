CREATE TABLE IF NOT EXISTS "__migrations" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "applied_at" INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS "users" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "avatar_url" TEXT,
  "role" TEXT NOT NULL DEFAULT 'user',
  "status" TEXT NOT NULL DEFAULT 'active',
  "last_login_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_unique" ON "users" ("email");
CREATE INDEX IF NOT EXISTS "users_role_idx" ON "users" ("role");
CREATE INDEX IF NOT EXISTS "users_status_idx" ON "users" ("status");

CREATE TABLE IF NOT EXISTS "oauth_accounts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "provider" TEXT NOT NULL,
  "provider_account_id" TEXT NOT NULL,
  "access_token_enc" TEXT,
  "refresh_token_enc" TEXT,
  "expires_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "oauth_provider_account_unique" ON "oauth_accounts" ("provider", "provider_account_id");
CREATE INDEX IF NOT EXISTS "oauth_user_idx" ON "oauth_accounts" ("user_id");

CREATE TABLE IF NOT EXISTS "sessions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" TEXT NOT NULL,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "sessions_token_hash_unique" ON "sessions" ("token_hash");
CREATE INDEX IF NOT EXISTS "sessions_user_idx" ON "sessions" ("user_id");
CREATE INDEX IF NOT EXISTS "sessions_expires_idx" ON "sessions" ("expires_at");

CREATE TABLE IF NOT EXISTS "admin_magic_tokens" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "email" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "ip_address" TEXT NOT NULL,
  "used_at" INTEGER,
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "admin_magic_tokens_hash_unique" ON "admin_magic_tokens" ("token_hash");
CREATE INDEX IF NOT EXISTS "admin_magic_tokens_expires_idx" ON "admin_magic_tokens" ("expires_at");

CREATE TABLE IF NOT EXISTS "admin_settings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "admin_email" TEXT NOT NULL DEFAULT '',
  "max_failed_attempts_before_block" INTEGER NOT NULL DEFAULT 4,
  "magic_link_ttl_minutes" INTEGER NOT NULL DEFAULT 10,
  "session_ttl_days" INTEGER NOT NULL DEFAULT 7,
  "updated_at" INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS "subscription_plans" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "tagline" TEXT NOT NULL,
  "price_monthly_cents" INTEGER NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "max_imported_ids_per_month" INTEGER NOT NULL DEFAULT 500,
  "max_campaigns_per_month" INTEGER NOT NULL DEFAULT 2,
  "max_campaign_size" INTEGER NOT NULL DEFAULT 100,
  "max_channel_lookups_per_day" INTEGER NOT NULL DEFAULT 10,
  "features_json" TEXT NOT NULL,
  "is_active" INTEGER NOT NULL DEFAULT 1,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "subscription_plans_slug_unique" ON "subscription_plans" ("slug");
CREATE INDEX IF NOT EXISTS "subscription_plans_active_idx" ON "subscription_plans" ("is_active");

CREATE TABLE IF NOT EXISTS "subscriptions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "plan_id" TEXT NOT NULL REFERENCES "subscription_plans"("id") ON DELETE RESTRICT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "payment_status" TEXT NOT NULL DEFAULT 'free',
  "start_date" INTEGER NOT NULL,
  "expires_at" INTEGER NOT NULL,
  "custom_limits_json" TEXT,
  "assigned_by_admin_id" TEXT,
  "notes" TEXT,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "subscriptions_user_idx" ON "subscriptions" ("user_id");
CREATE INDEX IF NOT EXISTS "subscriptions_plan_idx" ON "subscriptions" ("plan_id");
CREATE INDEX IF NOT EXISTS "subscriptions_status_expires_idx" ON "subscriptions" ("status", "expires_at");

CREATE TABLE IF NOT EXISTS "payments" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "subscription_id" TEXT REFERENCES "subscriptions"("id") ON DELETE SET NULL,
  "provider" TEXT NOT NULL,
  "external_payment_id" TEXT,
  "amount_cents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "status" TEXT NOT NULL,
  "metadata_json" TEXT,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "payments_user_idx" ON "payments" ("user_id");
CREATE INDEX IF NOT EXISTS "payments_status_idx" ON "payments" ("status");

CREATE TABLE IF NOT EXISTS "telegram_communities" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "telegram_chat_id" TEXT NOT NULL,
  "username" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "description" TEXT,
  "member_count" INTEGER,
  "photo_file_id" TEXT,
  "bot_is_admin" INTEGER NOT NULL DEFAULT 0,
  "can_invite_users" INTEGER NOT NULL DEFAULT 0,
  "raw_meta_json" TEXT,
  "last_synced_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "telegram_communities_user_idx" ON "telegram_communities" ("user_id");
CREATE INDEX IF NOT EXISTS "telegram_communities_username_idx" ON "telegram_communities" ("username");
CREATE INDEX IF NOT EXISTS "telegram_communities_chat_id_idx" ON "telegram_communities" ("telegram_chat_id");

CREATE TABLE IF NOT EXISTS "imported_files" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "original_filename" TEXT NOT NULL,
  "total_rows" INTEGER NOT NULL DEFAULT 0,
  "valid_rows" INTEGER NOT NULL DEFAULT 0,
  "invalid_rows" INTEGER NOT NULL DEFAULT 0,
  "duplicate_rows" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'ready',
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "imported_files_user_idx" ON "imported_files" ("user_id");
CREATE INDEX IF NOT EXISTS "imported_files_created_idx" ON "imported_files" ("created_at");

CREATE TABLE IF NOT EXISTS "import_records" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "file_id" TEXT NOT NULL REFERENCES "imported_files"("id") ON DELETE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "row_number" INTEGER NOT NULL,
  "raw_value" TEXT NOT NULL,
  "normalized_id" TEXT,
  "is_valid" INTEGER NOT NULL DEFAULT 0,
  "is_duplicate" INTEGER NOT NULL DEFAULT 0,
  "validation_error" TEXT,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "import_records_file_idx" ON "import_records" ("file_id");
CREATE INDEX IF NOT EXISTS "import_records_file_valid_idx" ON "import_records" ("file_id", "is_valid", "is_duplicate");
CREATE INDEX IF NOT EXISTS "import_records_user_idx" ON "import_records" ("user_id");

CREATE TABLE IF NOT EXISTS "invitation_campaigns" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "community_id" TEXT NOT NULL REFERENCES "telegram_communities"("id") ON DELETE RESTRICT,
  "file_id" TEXT NOT NULL REFERENCES "imported_files"("id") ON DELETE RESTRICT,
  "name" TEXT NOT NULL,
  "message_template" TEXT NOT NULL,
  "delay_seconds" INTEGER NOT NULL DEFAULT 2,
  "max_size" INTEGER NOT NULL DEFAULT 100,
  "creates_join_request" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "total_eligible" INTEGER NOT NULL DEFAULT 0,
  "processed_count" INTEGER NOT NULL DEFAULT 0,
  "invitations_generated" INTEGER NOT NULL DEFAULT 0,
  "links_delivered" INTEGER NOT NULL DEFAULT 0,
  "join_requests_received" INTEGER NOT NULL DEFAULT 0,
  "approved_requests" INTEGER NOT NULL DEFAULT 0,
  "declined_requests" INTEGER NOT NULL DEFAULT 0,
  "failed_operations" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_process_at" INTEGER,
  "started_at" INTEGER,
  "completed_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "campaigns_user_idx" ON "invitation_campaigns" ("user_id");
CREATE INDEX IF NOT EXISTS "campaigns_status_next_idx" ON "invitation_campaigns" ("status", "next_process_at");
CREATE INDEX IF NOT EXISTS "campaigns_community_idx" ON "invitation_campaigns" ("community_id");

CREATE TABLE IF NOT EXISTS "invitation_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL REFERENCES "invitation_campaigns"("id") ON DELETE CASCADE,
  "target_identifier" TEXT NOT NULL,
  "invite_link" TEXT,
  "status" TEXT NOT NULL,
  "error_message" TEXT,
  "processed_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "invitation_events_campaign_target_unique" ON "invitation_events" ("campaign_id", "target_identifier");
CREATE INDEX IF NOT EXISTS "invitation_events_campaign_idx" ON "invitation_events" ("campaign_id");

CREATE TABLE IF NOT EXISTS "join_requests" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT REFERENCES "invitation_campaigns"("id") ON DELETE SET NULL,
  "community_id" TEXT NOT NULL REFERENCES "telegram_communities"("id") ON DELETE CASCADE,
  "telegram_user_id" TEXT NOT NULL,
  "username" TEXT,
  "first_name" TEXT,
  "last_name" TEXT,
  "invite_link" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "reviewed_by_user_id" TEXT,
  "reviewed_at" INTEGER,
  "requested_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "join_requests_community_status_idx" ON "join_requests" ("community_id", "status");
CREATE INDEX IF NOT EXISTS "join_requests_campaign_idx" ON "join_requests" ("campaign_id");

CREATE TABLE IF NOT EXISTS "blocked_ips" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ip_address" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "failed_attempts" INTEGER NOT NULL DEFAULT 4,
  "is_active" INTEGER NOT NULL DEFAULT 1,
  "blocked_at" INTEGER NOT NULL,
  "unblocked_at" INTEGER,
  "unblocked_by_admin_id" TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS "blocked_ips_address_unique" ON "blocked_ips" ("ip_address");
CREATE INDEX IF NOT EXISTS "blocked_ips_active_idx" ON "blocked_ips" ("is_active");

CREATE TABLE IF NOT EXISTS "login_attempts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "email" TEXT NOT NULL,
  "ip_address" TEXT NOT NULL,
  "attempt_type" TEXT NOT NULL,
  "success" INTEGER NOT NULL DEFAULT 0,
  "failure_reason" TEXT,
  "user_agent" TEXT,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "login_attempts_ip_created_idx" ON "login_attempts" ("ip_address", "created_at");
CREATE INDEX IF NOT EXISTS "login_attempts_type_idx" ON "login_attempts" ("attempt_type");

CREATE TABLE IF NOT EXISTS "security_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "event_type" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'info',
  "ip_address" TEXT,
  "user_id" TEXT,
  "details_json" TEXT,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "security_events_created_idx" ON "security_events" ("created_at");
CREATE INDEX IF NOT EXISTS "security_events_severity_idx" ON "security_events" ("severity");

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "actor_user_id" TEXT,
  "action" TEXT NOT NULL,
  "resource_type" TEXT NOT NULL,
  "resource_id" TEXT,
  "ip_address" TEXT,
  "details_json" TEXT,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "audit_logs_actor_idx" ON "audit_logs" ("actor_user_id");
CREATE INDEX IF NOT EXISTS "audit_logs_created_idx" ON "audit_logs" ("created_at");

CREATE TABLE IF NOT EXISTS "platform_settings" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "platform_name" TEXT NOT NULL DEFAULT 'TeleBridge',
  "logo_url" TEXT NOT NULL DEFAULT '',
  "favicon_url" TEXT NOT NULL DEFAULT '',
  "hero_headline" TEXT NOT NULL DEFAULT 'Structured Telegram community operations without guesswork',
  "hero_subheadline" TEXT NOT NULL DEFAULT 'Inspect public channels via the official Bot API, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
  "maintenance_mode" INTEGER NOT NULL DEFAULT 0,
  "allow_registrations" INTEGER NOT NULL DEFAULT 1,
  "telegram_bot_token_enc" TEXT,
  "telegram_webhook_secret_enc" TEXT,
  "smtp_host" TEXT,
  "smtp_port" INTEGER,
  "smtp_user" TEXT,
  "smtp_pass_enc" TEXT,
  "smtp_from" TEXT,
  "updated_at" INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS "support_tickets" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "subject" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "message" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "admin_reply" TEXT,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "support_tickets_user_idx" ON "support_tickets" ("user_id");
CREATE INDEX IF NOT EXISTS "support_tickets_status_idx" ON "support_tickets" ("status");

CREATE TABLE IF NOT EXISTS "telegram_api_logs" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT,
  "method" TEXT NOT NULL,
  "chat_ref" TEXT,
  "ok" INTEGER NOT NULL,
  "http_status" INTEGER,
  "error_description" TEXT,
  "duration_ms" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS "telegram_api_logs_user_idx" ON "telegram_api_logs" ("user_id");
CREATE INDEX IF NOT EXISTS "telegram_api_logs_created_idx" ON "telegram_api_logs" ("created_at");
