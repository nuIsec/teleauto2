CREATE TABLE IF NOT EXISTS "telegram_accounts" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "encrypted_session" TEXT NOT NULL,
  "account_status" TEXT NOT NULL DEFAULT 'active',
  "telegram_user_id" TEXT,
  "telegram_username" TEXT,
  "telegram_first_name" TEXT,
  "last_connected_at" INTEGER,
  "revoked_at" INTEGER,
  "revoked_reason" TEXT,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "telegram_accounts_user_idx" ON "telegram_accounts" ("user_id");
CREATE INDEX IF NOT EXISTS "telegram_accounts_status_idx" ON "telegram_accounts" ("account_status");
CREATE INDEX IF NOT EXISTS "telegram_accounts_user_status_idx" ON "telegram_accounts" ("user_id", "account_status");

CREATE TABLE IF NOT EXISTS "telegram_mtproto_challenges" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "encrypted_temp_session" TEXT NOT NULL,
  "encrypted_phone_hash_payload" TEXT NOT NULL,
  "is_code_via_app" INTEGER NOT NULL DEFAULT 0,
  "expires_at" INTEGER NOT NULL,
  "consumed_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "telegram_mtproto_challenges_user_idx" ON "telegram_mtproto_challenges" ("user_id");
CREATE INDEX IF NOT EXISTS "telegram_mtproto_challenges_expires_idx" ON "telegram_mtproto_challenges" ("expires_at");
