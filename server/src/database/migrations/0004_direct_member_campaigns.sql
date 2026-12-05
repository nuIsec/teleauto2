CREATE TABLE IF NOT EXISTS `direct_member_campaigns` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `community_id` VARCHAR(191) NOT NULL,
  `telegram_account_id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `delay_seconds` INT NOT NULL DEFAULT 3,
  `max_size` INT NOT NULL DEFAULT 100,
  `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
  `total_valid_ids` INT NOT NULL DEFAULT 0,
  `processed_count` INT NOT NULL DEFAULT 0,
  `added_count` INT NOT NULL DEFAULT 0,
  `already_member_count` INT NOT NULL DEFAULT 0,
  `skipped_privacy_count` INT NOT NULL DEFAULT 0,
  `not_eligible_count` INT NOT NULL DEFAULT 0,
  `rate_limited_count` INT NOT NULL DEFAULT 0,
  `failed_count` INT NOT NULL DEFAULT 0,
  `last_error` TEXT,
  `flood_wait_until` BIGINT,
  `next_process_at` BIGINT,
  `started_at` BIGINT,
  `completed_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`community_id`) REFERENCES `telegram_communities`(`id`) ON DELETE RESTRICT,
  FOREIGN KEY (`telegram_account_id`) REFERENCES `telegram_accounts`(`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `direct_member_campaigns_user_idx` ON `direct_member_campaigns` (`user_id`);
CREATE INDEX `direct_member_campaigns_status_next_idx` ON `direct_member_campaigns` (`status`, `next_process_at`);
CREATE INDEX `direct_member_campaigns_account_status_idx` ON `direct_member_campaigns` (`telegram_account_id`, `status`);
CREATE INDEX `direct_member_campaigns_community_idx` ON `direct_member_campaigns` (`community_id`);

CREATE TABLE IF NOT EXISTS `direct_member_targets` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `campaign_id` VARCHAR(191) NOT NULL,
  `position` INT NOT NULL,
  `telegram_user_id` VARCHAR(64) NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `error_code` VARCHAR(128),
  `error_message` TEXT,
  `processed_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`campaign_id`) REFERENCES `direct_member_campaigns`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE UNIQUE INDEX `direct_member_targets_campaign_uid_unique` ON `direct_member_targets` (`campaign_id`, `telegram_user_id`);
CREATE INDEX `direct_member_targets_campaign_status_pos_idx` ON `direct_member_targets` (`campaign_id`, `status`, `position`);
