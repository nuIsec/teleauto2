import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    role: text('role').notNull().default('user'), // 'user' | 'admin'
    status: text('status').notNull().default('active'), // 'active' | 'suspended'
    lastLoginAt: integer('last_login_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique').on(table.email),
    index('users_role_idx').on(table.role),
    index('users_status_idx').on(table.status),
  ],
);

export const oauthAccounts = sqliteTable(
  'oauth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    accessTokenEnc: text('access_token_enc'),
    refreshTokenEnc: text('refresh_token_enc'),
    expiresAt: integer('expires_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('oauth_provider_account_unique').on(
      table.provider,
      table.providerAccountId,
    ),
    index('oauth_user_idx').on(table.userId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export const adminMagicTokens = sqliteTable(
  'admin_magic_tokens',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    ipAddress: text('ip_address').notNull(),
    usedAt: integer('used_at'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('admin_magic_tokens_hash_unique').on(table.tokenHash),
    index('admin_magic_tokens_expires_idx').on(table.expiresAt),
  ],
);

export const adminSettings = sqliteTable('admin_settings', {
  id: text('id').primaryKey(),
  adminEmail: text('admin_email').notNull().default(''),
  maxFailedAttemptsBeforeBlock: integer('max_failed_attempts_before_block')
    .notNull()
    .default(4),
  magicLinkTtlMinutes: integer('magic_link_ttl_minutes').notNull().default(10),
  sessionTtlDays: integer('session_ttl_days').notNull().default(7),
  updatedAt: integer('updated_at').notNull(),
});

export const subscriptionPlans = sqliteTable(
  'subscription_plans',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    tagline: text('tagline').notNull(),
    priceMonthlyCents: integer('price_monthly_cents').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    maxImportedIdsPerMonth: integer('max_imported_ids_per_month')
      .notNull()
      .default(500),
    maxCampaignsPerMonth: integer('max_campaigns_per_month')
      .notNull()
      .default(2),
    maxCampaignSize: integer('max_campaign_size').notNull().default(100),
    maxChannelLookupsPerDay: integer('max_channel_lookups_per_day')
      .notNull()
      .default(10),
    featuresJson: text('features_json').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('subscription_plans_slug_unique').on(table.slug),
    index('subscription_plans_active_idx').on(table.isActive),
  ],
);

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planId: text('plan_id')
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('active'), // 'active' | 'expired' | 'suspended' | 'canceled'
    paymentStatus: text('payment_status').notNull().default('free'), // 'free' | 'paid' | 'manual' | 'pending' | 'past_due'
    startDate: integer('start_date').notNull(),
    expiresAt: integer('expires_at').notNull(),
    customLimitsJson: text('custom_limits_json'),
    assignedByAdminId: text('assigned_by_admin_id'),
    notes: text('notes'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('subscriptions_user_idx').on(table.userId),
    index('subscriptions_plan_idx').on(table.planId),
    index('subscriptions_status_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    provider: text('provider').notNull(),
    externalPaymentId: text('external_payment_id'),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    status: text('status').notNull(),
    metadataJson: text('metadata_json'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('payments_user_idx').on(table.userId),
    index('payments_status_idx').on(table.status),
  ],
);

export const telegramCommunities = sqliteTable(
  'telegram_communities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    telegramChatId: text('telegram_chat_id').notNull(),
    username: text('username').notNull(),
    title: text('title').notNull(),
    type: text('type').notNull(), // 'channel' | 'supergroup' | 'group'
    description: text('description'),
    memberCount: integer('member_count'),
    photoFileId: text('photo_file_id'),
    botIsAdmin: integer('bot_is_admin', { mode: 'boolean' })
      .notNull()
      .default(false),
    canInviteUsers: integer('can_invite_users', { mode: 'boolean' })
      .notNull()
      .default(false),
    rawMetaJson: text('raw_meta_json'),
    lastSyncedAt: integer('last_synced_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('telegram_communities_user_idx').on(table.userId),
    index('telegram_communities_username_idx').on(table.username),
    index('telegram_communities_chat_id_idx').on(table.telegramChatId),
  ],
);

export const importedFiles = sqliteTable(
  'imported_files',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    originalFilename: text('original_filename').notNull(),
    totalRows: integer('total_rows').notNull().default(0),
    validRows: integer('valid_rows').notNull().default(0),
    invalidRows: integer('invalid_rows').notNull().default(0),
    duplicateRows: integer('duplicate_rows').notNull().default(0),
    status: text('status').notNull().default('ready'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('imported_files_user_idx').on(table.userId),
    index('imported_files_created_idx').on(table.createdAt),
  ],
);

export const importRecords = sqliteTable(
  'import_records',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => importedFiles.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rowNumber: integer('row_number').notNull(),
    rawValue: text('raw_value').notNull(),
    normalizedId: text('normalized_id'),
    isValid: integer('is_valid', { mode: 'boolean' }).notNull().default(false),
    isDuplicate: integer('is_duplicate', { mode: 'boolean' })
      .notNull()
      .default(false),
    validationError: text('validation_error'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('import_records_file_idx').on(table.fileId),
    index('import_records_file_valid_idx').on(
      table.fileId,
      table.isValid,
      table.isDuplicate,
    ),
    index('import_records_user_idx').on(table.userId),
  ],
);

export const invitationCampaigns = sqliteTable(
  'invitation_campaigns',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: text('community_id')
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'restrict' }),
    fileId: text('file_id')
      .notNull()
      .references(() => importedFiles.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    messageTemplate: text('message_template').notNull(),
    delaySeconds: integer('delay_seconds').notNull().default(2),
    maxSize: integer('max_size').notNull().default(100),
    createsJoinRequest: integer('creates_join_request', { mode: 'boolean' })
      .notNull()
      .default(true),
    status: text('status').notNull().default('draft'), // 'draft' | 'running' | 'paused' | 'completed' | 'canceled' | 'failed'
    totalEligible: integer('total_eligible').notNull().default(0),
    processedCount: integer('processed_count').notNull().default(0),
    invitationsGenerated: integer('invitations_generated').notNull().default(0),
    linksDelivered: integer('links_delivered').notNull().default(0),
    joinRequestsReceived: integer('join_requests_received')
      .notNull()
      .default(0),
    approvedRequests: integer('approved_requests').notNull().default(0),
    declinedRequests: integer('declined_requests').notNull().default(0),
    failedOperations: integer('failed_operations').notNull().default(0),
    lastError: text('last_error'),
    nextProcessAt: integer('next_process_at'),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('campaigns_user_idx').on(table.userId),
    index('campaigns_status_next_idx').on(table.status, table.nextProcessAt),
    index('campaigns_community_idx').on(table.communityId),
  ],
);

export const invitationEvents = sqliteTable(
  'invitation_events',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => invitationCampaigns.id, { onDelete: 'cascade' }),
    targetIdentifier: text('target_identifier').notNull(),
    inviteLink: text('invite_link'),
    status: text('status').notNull(), // 'link_created' | 'delivered' | 'failed'
    errorMessage: text('error_message'),
    processedAt: integer('processed_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('invitation_events_campaign_target_unique').on(
      table.campaignId,
      table.targetIdentifier,
    ),
    index('invitation_events_campaign_idx').on(table.campaignId),
  ],
);

export const joinRequests = sqliteTable(
  'join_requests',
  {
    id: text('id').primaryKey(),
    campaignId: text('campaign_id').references(() => invitationCampaigns.id, {
      onDelete: 'set null',
    }),
    communityId: text('community_id')
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'cascade' }),
    telegramUserId: text('telegram_user_id').notNull(),
    username: text('username'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    inviteLink: text('invite_link'),
    status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'declined'
    reviewedByUserId: text('reviewed_by_user_id'),
    reviewedAt: integer('reviewed_at'),
    requestedAt: integer('requested_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('join_requests_community_status_idx').on(
      table.communityId,
      table.status,
    ),
    index('join_requests_campaign_idx').on(table.campaignId),
  ],
);

export const blockedIps = sqliteTable(
  'blocked_ips',
  {
    id: text('id').primaryKey(),
    ipAddress: text('ip_address').notNull(),
    reason: text('reason').notNull(),
    failedAttempts: integer('failed_attempts').notNull().default(4),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    blockedAt: integer('blocked_at').notNull(),
    unblockedAt: integer('unblocked_at'),
    unblockedByAdminId: text('unblocked_by_admin_id'),
  },
  (table) => [
    uniqueIndex('blocked_ips_address_unique').on(table.ipAddress),
    index('blocked_ips_active_idx').on(table.isActive),
  ],
);

export const loginAttempts = sqliteTable(
  'login_attempts',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    ipAddress: text('ip_address').notNull(),
    attemptType: text('attempt_type').notNull(), // 'admin_magic_request' | 'admin_magic_verify' | 'google_oauth'
    success: integer('success', { mode: 'boolean' }).notNull().default(false),
    failureReason: text('failure_reason'),
    userAgent: text('user_agent'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('login_attempts_ip_created_idx').on(table.ipAddress, table.createdAt),
    index('login_attempts_type_idx').on(table.attemptType),
  ],
);

export const securityEvents = sqliteTable(
  'security_events',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    severity: text('severity').notNull().default('info'), // 'info' | 'warning' | 'critical'
    ipAddress: text('ip_address'),
    userId: text('user_id'),
    detailsJson: text('details_json'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('security_events_created_idx').on(table.createdAt),
    index('security_events_severity_idx').on(table.severity),
  ],
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    actorUserId: text('actor_user_id'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    ipAddress: text('ip_address'),
    detailsJson: text('details_json'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUserId),
    index('audit_logs_created_idx').on(table.createdAt),
  ],
);

export const platformSettings = sqliteTable('platform_settings', {
  id: text('id').primaryKey(),
  platformName: text('platform_name').notNull().default('TeleBridge'),
  logoUrl: text('logo_url').notNull().default(''),
  faviconUrl: text('favicon_url').notNull().default(''),
  heroHeadline: text('hero_headline')
    .notNull()
    .default('Structured Telegram community operations without guesswork'),
  heroSubheadline: text('hero_subheadline')
    .notNull()
    .default(
      'Inspect public channels via the official Bot API, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
    ),
  maintenanceMode: integer('maintenance_mode', { mode: 'boolean' })
    .notNull()
    .default(false),
  allowRegistrations: integer('allow_registrations', { mode: 'boolean' })
    .notNull()
    .default(true),
  telegramBotTokenEnc: text('telegram_bot_token_enc'),
  telegramWebhookSecretEnc: text('telegram_webhook_secret_enc'),
  smtpHost: text('smtp_host'),
  smtpPort: integer('smtp_port'),
  smtpUser: text('smtp_user'),
  smtpPassEnc: text('smtp_pass_enc'),
  smtpFrom: text('smtp_from'),
  updatedAt: integer('updated_at').notNull(),
});

export const supportTickets = sqliteTable(
  'support_tickets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull(),
    category: text('category').notNull(),
    priority: text('priority').notNull().default('normal'),
    message: text('message').notNull(),
    status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'resolved'
    adminReply: text('admin_reply'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('support_tickets_user_idx').on(table.userId),
    index('support_tickets_status_idx').on(table.status),
  ],
);

export const telegramApiLogs = sqliteTable(
  'telegram_api_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id'),
    method: text('method').notNull(),
    chatRef: text('chat_ref'),
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    httpStatus: integer('http_status'),
    errorDescription: text('error_description'),
    durationMs: integer('duration_ms').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('telegram_api_logs_user_idx').on(table.userId),
    index('telegram_api_logs_created_idx').on(table.createdAt),
  ],
);

export const telegramAccounts = sqliteTable(
  'telegram_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    encryptedSession: text('encrypted_session').notNull(),
    accountStatus: text('account_status').notNull().default('active'), // 'active' | 'revoked' | 'expired' | 'disconnected'
    telegramUserId: text('telegram_user_id'),
    telegramUsername: text('telegram_username'),
    telegramFirstName: text('telegram_first_name'),
    lastConnectedAt: integer('last_connected_at'),
    revokedAt: integer('revoked_at'),
    revokedReason: text('revoked_reason'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('telegram_accounts_user_idx').on(table.userId),
    index('telegram_accounts_status_idx').on(table.accountStatus),
    index('telegram_accounts_user_status_idx').on(table.userId, table.accountStatus),
  ],
);

export const telegramMtprotoChallenges = sqliteTable(
  'telegram_mtproto_challenges',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    encryptedTempSession: text('encrypted_temp_session').notNull(),
    encryptedPhoneHashPayload: text('encrypted_phone_hash_payload').notNull(),
    isCodeViaApp: integer('is_code_via_app', { mode: 'boolean' })
      .notNull()
      .default(false),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('telegram_mtproto_challenges_user_idx').on(table.userId),
    index('telegram_mtproto_challenges_expires_idx').on(table.expiresAt),
  ],
);
