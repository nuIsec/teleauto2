ALTER TABLE `telegram_accounts` ADD COLUMN `connection_status` VARCHAR(32) NOT NULL DEFAULT 'disconnected';
ALTER TABLE `telegram_accounts` ADD COLUMN `last_validation_at` BIGINT;
ALTER TABLE `telegram_accounts` ADD COLUMN `last_error` TEXT;

ALTER TABLE `telegram_communities` ADD COLUMN `access_status` VARCHAR(64) NOT NULL DEFAULT 'accessible';
ALTER TABLE `telegram_communities` ADD COLUMN `participant_visibility` VARCHAR(64) NOT NULL DEFAULT 'unknown';
ALTER TABLE `telegram_communities` ADD COLUMN `data_source` VARCHAR(64) NOT NULL DEFAULT 'bot_api';
ALTER TABLE `telegram_communities` ADD COLUMN `restrictions_json` TEXT;

CREATE TABLE IF NOT EXISTS `retrieval_jobs` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `community_id` VARCHAR(191) NOT NULL,
  `telegram_account_id` VARCHAR(191),
  `status` VARCHAR(32) NOT NULL DEFAULT 'queued',
  `mode` VARCHAR(32) NOT NULL DEFAULT 'participants',
  `reported_member_count` INT,
  `records_returned` INT NOT NULL DEFAULT 0,
  `unique_records_processed` INT NOT NULL DEFAULT 0,
  `duplicate_records` INT NOT NULL DEFAULT 0,
  `invalid_records` INT NOT NULL DEFAULT 0,
  `exportable_records` INT NOT NULL DEFAULT 0,
  `next_offset` INT NOT NULL DEFAULT 0,
  `cursor_token` VARCHAR(255),
  `next_run_at` BIGINT,
  `started_at` BIGINT,
  `completed_at` BIGINT,
  `error_code` VARCHAR(128),
  `completion_reason` TEXT,
  `restrictions_json` TEXT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`telegram_account_id`) REFERENCES `telegram_accounts`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `retrieval_jobs_user_community_status_idx` ON `retrieval_jobs` (`user_id`, `community_id`, `status`);
CREATE INDEX `retrieval_jobs_status_next_idx` ON `retrieval_jobs` (`status`, `next_run_at`);
CREATE INDEX `retrieval_jobs_created_idx` ON `retrieval_jobs` (`created_at`);

CREATE TABLE IF NOT EXISTS `participant_records` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `community_id` VARCHAR(191) NOT NULL,
  `job_id` VARCHAR(191),
  `telegram_user_id` VARCHAR(64) NOT NULL,
  `username` VARCHAR(191),
  `first_name` VARCHAR(191),
  `role` VARCHAR(32) NOT NULL DEFAULT 'member',
  `retrieval_source` VARCHAR(32) NOT NULL DEFAULT 'mtproto',
  `is_exportable` BOOLEAN NOT NULL DEFAULT 1,
  `retrieved_at` BIGINT NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`job_id`) REFERENCES `retrieval_jobs`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `participant_records_user_comm_uid_unique` ON `participant_records` (`user_id`, `community_id`, `telegram_user_id`);
CREATE INDEX `participant_records_user_comm_role_idx` ON `participant_records` (`user_id`, `community_id`, `role`);
CREATE INDEX `participant_records_job_idx` ON `participant_records` (`job_id`);
CREATE INDEX `participant_records_uid_idx` ON `participant_records` (`telegram_user_id`);

CREATE TABLE IF NOT EXISTS `export_logs` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `community_id` VARCHAR(191),
  `job_id` VARCHAR(191),
  `export_type` VARCHAR(64) NOT NULL,
  `selected_count` INT NOT NULL DEFAULT 0,
  `exported_count` INT NOT NULL DEFAULT 0,
  `duplicate_count` INT NOT NULL DEFAULT 0,
  `invalid_count` INT NOT NULL DEFAULT 0,
  `status` VARCHAR(32) NOT NULL DEFAULT 'completed',
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`job_id`) REFERENCES `retrieval_jobs`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `export_logs_user_created_idx` ON `export_logs` (`user_id`, `created_at`);
CREATE INDEX `export_logs_community_idx` ON `export_logs` (`community_id`);
