CREATE TABLE IF NOT EXISTS `__migrations` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `applied_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `users` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `avatar_url` VARCHAR(512),
  `role` VARCHAR(32) NOT NULL DEFAULT 'user',
  `status` VARCHAR(32) NOT NULL DEFAULT 'active',
  `last_login_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);
CREATE INDEX `users_role_idx` ON `users` (`role`);
CREATE INDEX `users_status_idx` ON `users` (`status`);

CREATE TABLE IF NOT EXISTS `oauth_accounts` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(64) NOT NULL,
  `provider_account_id` VARCHAR(191) NOT NULL,
  `access_token_enc` TEXT,
  `refresh_token_enc` TEXT,
  `expires_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `oauth_provider_account_unique` ON `oauth_accounts` (`provider`, `provider_account_id`);
CREATE INDEX `oauth_user_idx` ON `oauth_accounts` (`user_id`);

CREATE TABLE IF NOT EXISTS `sessions` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `token_hash` VARCHAR(191) NOT NULL,
  `ip_address` VARCHAR(128),
  `user_agent` VARCHAR(512),
  `expires_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);
CREATE INDEX `sessions_expires_idx` ON `sessions` (`expires_at`);

CREATE TABLE IF NOT EXISTS `admin_magic_tokens` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `token_hash` VARCHAR(191) NOT NULL,
  `ip_address` VARCHAR(128) NOT NULL,
  `used_at` BIGINT,
  `expires_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `admin_magic_tokens_hash_unique` ON `admin_magic_tokens` (`token_hash`);
CREATE INDEX `admin_magic_tokens_expires_idx` ON `admin_magic_tokens` (`expires_at`);

CREATE TABLE IF NOT EXISTS `admin_settings` (
  `id` VARCHAR(64) PRIMARY KEY NOT NULL,
  `admin_email` VARCHAR(191) NOT NULL DEFAULT '',
  `max_failed_attempts_before_block` INT NOT NULL DEFAULT 4,
  `magic_link_ttl_minutes` INT NOT NULL DEFAULT 10,
  `session_ttl_days` INT NOT NULL DEFAULT 7,
  `updated_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `subscription_plans` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `slug` VARCHAR(64) NOT NULL,
  `name` VARCHAR(128) NOT NULL,
  `tagline` VARCHAR(255) NOT NULL,
  `price_monthly_cents` INT NOT NULL DEFAULT 0,
  `currency` VARCHAR(16) NOT NULL DEFAULT 'USD',
  `max_imported_ids_per_month` INT NOT NULL DEFAULT 500,
  `max_campaigns_per_month` INT NOT NULL DEFAULT 2,
  `max_campaign_size` INT NOT NULL DEFAULT 100,
  `max_channel_lookups_per_day` INT NOT NULL DEFAULT 10,
  `features_json` TEXT NOT NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `subscription_plans_slug_unique` ON `subscription_plans` (`slug`);
CREATE INDEX `subscription_plans_active_idx` ON `subscription_plans` (`is_active`);

CREATE TABLE IF NOT EXISTS `subscriptions` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `plan_id` VARCHAR(191) NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'active',
  `payment_status` VARCHAR(32) NOT NULL DEFAULT 'free',
  `start_date` BIGINT NOT NULL,
  `expires_at` BIGINT NOT NULL,
  `custom_limits_json` TEXT,
  `assigned_by_admin_id` VARCHAR(191),
  `notes` TEXT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`plan_id`) REFERENCES `subscription_plans`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `subscriptions_user_idx` ON `subscriptions` (`user_id`);
CREATE INDEX `subscriptions_plan_idx` ON `subscriptions` (`plan_id`);
CREATE INDEX `subscriptions_status_expires_idx` ON `subscriptions` (`status`, `expires_at`);

CREATE TABLE IF NOT EXISTS `payments` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `subscription_id` VARCHAR(191),
  `provider` VARCHAR(64) NOT NULL,
  `external_payment_id` VARCHAR(191),
  `amount_cents` INT NOT NULL,
  `currency` VARCHAR(16) NOT NULL DEFAULT 'USD',
  `status` VARCHAR(32) NOT NULL,
  `metadata_json` TEXT,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `payments_user_idx` ON `payments` (`user_id`);
CREATE INDEX `payments_status_idx` ON `payments` (`status`);

CREATE TABLE IF NOT EXISTS `telegram_communities` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `telegram_chat_id` VARCHAR(64) NOT NULL,
  `username` VARCHAR(191) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `type` VARCHAR(32) NOT NULL,
  `description` TEXT,
  `member_count` INT,
  `photo_file_id` VARCHAR(255),
  `bot_is_admin` BOOLEAN NOT NULL DEFAULT 0,
  `can_invite_users` BOOLEAN NOT NULL DEFAULT 0,
  `raw_meta_json` LONGTEXT,
  `last_synced_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `telegram_communities_user_idx` ON `telegram_communities` (`user_id`);
CREATE INDEX `telegram_communities_username_idx` ON `telegram_communities` (`username`);
CREATE INDEX `telegram_communities_chat_id_idx` ON `telegram_communities` (`telegram_chat_id`);

CREATE TABLE IF NOT EXISTS `imported_files` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `total_rows` INT NOT NULL DEFAULT 0,
  `valid_rows` INT NOT NULL DEFAULT 0,
  `invalid_rows` INT NOT NULL DEFAULT 0,
  `duplicate_rows` INT NOT NULL DEFAULT 0,
  `status` VARCHAR(32) NOT NULL DEFAULT 'ready',
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `imported_files_user_idx` ON `imported_files` (`user_id`);
CREATE INDEX `imported_files_created_idx` ON `imported_files` (`created_at`);

CREATE TABLE IF NOT EXISTS `import_records` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `file_id` VARCHAR(191) NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `row_number` INT NOT NULL,
  `raw_value` VARCHAR(255) NOT NULL,
  `normalized_id` VARCHAR(64),
  `is_valid` BOOLEAN NOT NULL DEFAULT 0,
  `is_duplicate` BOOLEAN NOT NULL DEFAULT 0,
  `validation_error` VARCHAR(255),
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`file_id`) REFERENCES `imported_files`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `import_records_file_idx` ON `import_records` (`file_id`);
CREATE INDEX `import_records_file_valid_idx` ON `import_records` (`file_id`, `is_valid`, `is_duplicate`);
CREATE INDEX `import_records_user_idx` ON `import_records` (`user_id`);

CREATE TABLE IF NOT EXISTS `invitation_campaigns` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `community_id` VARCHAR(191) NOT NULL,
  `file_id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `message_template` TEXT NOT NULL,
  `delay_seconds` INT NOT NULL DEFAULT 2,
  `max_size` INT NOT NULL DEFAULT 100,
  `creates_join_request` BOOLEAN NOT NULL DEFAULT 1,
  `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
  `total_eligible` INT NOT NULL DEFAULT 0,
  `processed_count` INT NOT NULL DEFAULT 0,
  `invitations_generated` INT NOT NULL DEFAULT 0,
  `links_delivered` INT NOT NULL DEFAULT 0,
  `join_requests_received` INT NOT NULL DEFAULT 0,
  `approved_requests` INT NOT NULL DEFAULT 0,
  `declined_requests` INT NOT NULL DEFAULT 0,
  `failed_operations` INT NOT NULL DEFAULT 0,
  `last_error` TEXT,
  `next_process_at` BIGINT,
  `started_at` BIGINT,
  `completed_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE RESTRICT,
  FOREIGN KEY (`file_id`) REFERENCES `imported_files`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `campaigns_user_idx` ON `invitation_campaigns` (`user_id`);
CREATE INDEX `campaigns_status_next_idx` ON `invitation_campaigns` (`status`, `next_process_at`);
CREATE INDEX `campaigns_community_idx` ON `invitation_campaigns` (`community_id`);

CREATE TABLE IF NOT EXISTS `invitation_events` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `campaign_id` VARCHAR(191) NOT NULL,
  `target_identifier` VARCHAR(128) NOT NULL,
  `invite_link` VARCHAR(512),
  `status` VARCHAR(32) NOT NULL,
  `error_message` TEXT,
  `processed_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`campaign_id`) REFERENCES `invitation_campaigns`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `invitation_events_campaign_target_unique` ON `invitation_events` (`campaign_id`, `target_identifier`);
CREATE INDEX `invitation_events_campaign_idx` ON `invitation_events` (`campaign_id`);

CREATE TABLE IF NOT EXISTS `join_requests` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `campaign_id` VARCHAR(191),
  `community_id` VARCHAR(191) NOT NULL,
  `telegram_user_id` VARCHAR(64) NOT NULL,
  `username` VARCHAR(191),
  `first_name` VARCHAR(191),
  `last_name` VARCHAR(191),
  `invite_link` VARCHAR(512),
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `reviewed_by_user_id` VARCHAR(191),
  `reviewed_at` BIGINT,
  `requested_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`campaign_id`) REFERENCES `invitation_campaigns`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `join_requests_community_status_idx` ON `join_requests` (`community_id`, `status`);
CREATE INDEX `join_requests_campaign_idx` ON `join_requests` (`campaign_id`);

CREATE TABLE IF NOT EXISTS `blocked_ips` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `ip_address` VARCHAR(128) NOT NULL,
  `reason` TEXT NOT NULL,
  `failed_attempts` INT NOT NULL DEFAULT 4,
  `is_active` BOOLEAN NOT NULL DEFAULT 1,
  `blocked_at` BIGINT NOT NULL,
  `unblocked_at` BIGINT,
  `unblocked_by_admin_id` VARCHAR(191)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `blocked_ips_address_unique` ON `blocked_ips` (`ip_address`);
CREATE INDEX `blocked_ips_active_idx` ON `blocked_ips` (`is_active`);

CREATE TABLE IF NOT EXISTS `login_attempts` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `email` VARCHAR(255) NOT NULL,
  `ip_address` VARCHAR(128) NOT NULL,
  `attempt_type` VARCHAR(64) NOT NULL,
  `success` BOOLEAN NOT NULL DEFAULT 0,
  `failure_reason` VARCHAR(255),
  `user_agent` VARCHAR(512),
  `created_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `login_attempts_ip_created_idx` ON `login_attempts` (`ip_address`, `created_at`);
CREATE INDEX `login_attempts_type_idx` ON `login_attempts` (`attempt_type`);

CREATE TABLE IF NOT EXISTS `security_events` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `event_type` VARCHAR(128) NOT NULL,
  `severity` VARCHAR(32) NOT NULL DEFAULT 'info',
  `ip_address` VARCHAR(128),
  `user_id` VARCHAR(191),
  `details_json` TEXT,
  `created_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `security_events_created_idx` ON `security_events` (`created_at`);
CREATE INDEX `security_events_severity_idx` ON `security_events` (`severity`);

CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `actor_user_id` VARCHAR(191),
  `action` VARCHAR(128) NOT NULL,
  `resource_type` VARCHAR(128) NOT NULL,
  `resource_id` VARCHAR(191),
  `ip_address` VARCHAR(128),
  `details_json` TEXT,
  `created_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `audit_logs_actor_idx` ON `audit_logs` (`actor_user_id`);
CREATE INDEX `audit_logs_created_idx` ON `audit_logs` (`created_at`);

CREATE TABLE IF NOT EXISTS `platform_settings` (
  `id` VARCHAR(64) PRIMARY KEY NOT NULL,
  `platform_name` VARCHAR(128) NOT NULL DEFAULT 'TeleBridge',
  `logo_url` VARCHAR(512) NOT NULL DEFAULT '',
  `favicon_url` VARCHAR(512) NOT NULL DEFAULT '',
  `hero_headline` VARCHAR(255) NOT NULL DEFAULT 'Structured Telegram community operations without guesswork',
  `hero_subheadline` VARCHAR(512) NOT NULL DEFAULT 'Inspect public channels, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
  `maintenance_mode` BOOLEAN NOT NULL DEFAULT 0,
  `allow_registrations` BOOLEAN NOT NULL DEFAULT 1,
  `telegram_bot_token_enc` TEXT,
  `telegram_webhook_secret_enc` TEXT,
  `smtp_host` VARCHAR(255),
  `smtp_port` INT,
  `smtp_user` VARCHAR(255),
  `smtp_pass_enc` TEXT,
  `smtp_from` VARCHAR(255),
  `updated_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `support_tickets` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `category` VARCHAR(64) NOT NULL,
  `priority` VARCHAR(32) NOT NULL DEFAULT 'normal',
  `message` TEXT NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'open',
  `admin_reply` TEXT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `support_tickets_user_idx` ON `support_tickets` (`user_id`);
CREATE INDEX `support_tickets_status_idx` ON `support_tickets` (`status`);

CREATE TABLE IF NOT EXISTS `telegram_api_logs` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191),
  `method` VARCHAR(128) NOT NULL,
  `chat_ref` VARCHAR(191),
  `ok` BOOLEAN NOT NULL,
  `http_status` INT,
  `error_description` TEXT,
  `duration_ms` INT NOT NULL DEFAULT 0,
  `created_at` BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `telegram_api_logs_user_idx` ON `telegram_api_logs` (`user_id`);
CREATE INDEX `telegram_api_logs_created_idx` ON `telegram_api_logs` (`created_at`);
