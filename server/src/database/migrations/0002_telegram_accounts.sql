CREATE TABLE IF NOT EXISTS `telegram_accounts` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `encrypted_session` TEXT NOT NULL,
  `account_status` VARCHAR(32) NOT NULL DEFAULT 'active',
  `telegram_user_id` VARCHAR(64),
  `telegram_username` VARCHAR(191),
  `telegram_first_name` VARCHAR(191),
  `last_connected_at` BIGINT,
  `revoked_at` BIGINT,
  `revoked_reason` VARCHAR(255),
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `telegram_accounts_user_idx` ON `telegram_accounts` (`user_id`);
CREATE INDEX `telegram_accounts_status_idx` ON `telegram_accounts` (`account_status`);
CREATE INDEX `telegram_accounts_user_status_idx` ON `telegram_accounts` (`user_id`, `account_status`);

CREATE TABLE IF NOT EXISTS `telegram_mtproto_challenges` (
  `id` VARCHAR(191) PRIMARY KEY NOT NULL,
  `user_id` VARCHAR(191) NOT NULL,
  `encrypted_temp_session` TEXT NOT NULL,
  `encrypted_phone_hash_payload` TEXT NOT NULL,
  `is_code_via_app` BOOLEAN NOT NULL DEFAULT 0,
  `expires_at` BIGINT NOT NULL,
  `consumed_at` BIGINT,
  `created_at` BIGINT NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE INDEX `telegram_mtproto_challenges_user_idx` ON `telegram_mtproto_challenges` (`user_id`);
CREATE INDEX `telegram_mtproto_challenges_expires_idx` ON `telegram_mtproto_challenges` (`expires_at`);
