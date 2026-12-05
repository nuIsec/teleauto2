import {
  mysqlTable,
  varchar,
  text,
  longtext,
  int,
  bigint,
  boolean,
  index,
  uniqueIndex,
} from 'drizzle-orm/mysql-core';

export const users = mysqlTable(
  'users',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    email: varchar('email', { length: 191 }).notNull(),
    name: varchar('name', { length: 255 }).notNull(),
    avatarUrl: varchar('avatar_url', { length: 512 }),
    role: varchar('role', { length: 32 }).notNull().default('user'),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    lastLoginAt: bigint('last_login_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('users_email_unique').on(table.email),
    index('users_role_idx').on(table.role),
    index('users_status_idx').on(table.status),
  ],
);

export const oauthAccounts = mysqlTable(
  'oauth_accounts',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 64 }).notNull(),
    providerAccountId: varchar('provider_account_id', { length: 191 }).notNull(),
    accessTokenEnc: text('access_token_enc'),
    refreshTokenEnc: text('refresh_token_enc'),
    expiresAt: bigint('expires_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('oauth_provider_account_unique').on(
      table.provider,
      table.providerAccountId,
    ),
    index('oauth_user_idx').on(table.userId),
  ],
);

export const sessions = mysqlTable(
  'sessions',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 191 }).notNull(),
    ipAddress: varchar('ip_address', { length: 128 }),
    userAgent: varchar('user_agent', { length: 512 }),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export const adminMagicTokens = mysqlTable(
  'admin_magic_tokens',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    email: varchar('email', { length: 191 }).notNull(),
    tokenHash: varchar('token_hash', { length: 191 }).notNull(),
    ipAddress: varchar('ip_address', { length: 128 }).notNull(),
    usedAt: bigint('used_at', { mode: 'number' }),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('admin_magic_tokens_hash_unique').on(table.tokenHash),
    index('admin_magic_tokens_expires_idx').on(table.expiresAt),
  ],
);

export const adminSettings = mysqlTable('admin_settings', {
  id: varchar('id', { length: 64 }).primaryKey(),
  adminEmail: varchar('admin_email', { length: 191 }).notNull().default(''),
  maxFailedAttemptsBeforeBlock: int('max_failed_attempts_before_block')
    .notNull()
    .default(4),
  magicLinkTtlMinutes: int('magic_link_ttl_minutes').notNull().default(10),
  sessionTtlDays: int('session_ttl_days').notNull().default(7),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const subscriptionPlans = mysqlTable(
  'subscription_plans',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    slug: varchar('slug', { length: 64 }).notNull(),
    name: varchar('name', { length: 128 }).notNull(),
    tagline: varchar('tagline', { length: 255 }).notNull(),
    priceMonthlyCents: int('price_monthly_cents').notNull().default(0),
    currency: varchar('currency', { length: 16 }).notNull().default('USD'),
    maxImportedIdsPerMonth: int('max_imported_ids_per_month')
      .notNull()
      .default(500),
    maxCampaignsPerMonth: int('max_campaigns_per_month').notNull().default(2),
    maxCampaignSize: int('max_campaign_size').notNull().default(100),
    maxChannelLookupsPerDay: int('max_channel_lookups_per_day')
      .notNull()
      .default(10),
    featuresJson: text('features_json').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: int('sort_order').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('subscription_plans_slug_unique').on(table.slug),
    index('subscription_plans_active_idx').on(table.isActive),
  ],
);

export const subscriptions = mysqlTable(
  'subscriptions',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planId: varchar('plan_id', { length: 191 })
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: 'restrict' }),
    status: varchar('status', { length: 32 }).notNull().default('active'),
    paymentStatus: varchar('payment_status', { length: 32 })
      .notNull()
      .default('free'),
    startDate: bigint('start_date', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    customLimitsJson: text('custom_limits_json'),
    assignedByAdminId: varchar('assigned_by_admin_id', { length: 191 }),
    notes: text('notes'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('subscriptions_user_idx').on(table.userId),
    index('subscriptions_plan_idx').on(table.planId),
    index('subscriptions_status_expires_idx').on(table.status, table.expiresAt),
  ],
);

export const payments = mysqlTable(
  'payments',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subscriptionId: varchar('subscription_id', { length: 191 }).references(
      () => subscriptions.id,
      { onDelete: 'set null' },
    ),
    provider: varchar('provider', { length: 64 }).notNull(),
    externalPaymentId: varchar('external_payment_id', { length: 191 }),
    amountCents: int('amount_cents').notNull(),
    currency: varchar('currency', { length: 16 }).notNull().default('USD'),
    status: varchar('status', { length: 32 }).notNull(),
    metadataJson: text('metadata_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('payments_user_idx').on(table.userId),
    index('payments_status_idx').on(table.status),
  ],
);

export const telegramCommunities = mysqlTable(
  'telegram_communities',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    telegramChatId: varchar('telegram_chat_id', { length: 64 }).notNull(),
    username: varchar('username', { length: 191 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    type: varchar('type', { length: 32 }).notNull(),
    description: text('description'),
    memberCount: int('member_count'),
    photoFileId: varchar('photo_file_id', { length: 255 }),
    botIsAdmin: boolean('bot_is_admin').notNull().default(false),
    canInviteUsers: boolean('can_invite_users').notNull().default(false),
    accessStatus: varchar('access_status', { length: 64 })
      .notNull()
      .default('accessible'),
    participantVisibility: varchar('participant_visibility', { length: 64 })
      .notNull()
      .default('unknown'),
    dataSource: varchar('data_source', { length: 64 })
      .notNull()
      .default('bot_api'),
    restrictionsJson: text('restrictions_json'),
    rawMetaJson: longtext('raw_meta_json'),
    lastSyncedAt: bigint('last_synced_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('telegram_communities_user_idx').on(table.userId),
    index('telegram_communities_username_idx').on(table.username),
    index('telegram_communities_chat_id_idx').on(table.telegramChatId),
  ],
);

export const importedFiles = mysqlTable(
  'imported_files',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    originalFilename: varchar('original_filename', { length: 255 }).notNull(),
    totalRows: int('total_rows').notNull().default(0),
    validRows: int('valid_rows').notNull().default(0),
    invalidRows: int('invalid_rows').notNull().default(0),
    duplicateRows: int('duplicate_rows').notNull().default(0),
    status: varchar('status', { length: 32 }).notNull().default('ready'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('imported_files_user_idx').on(table.userId),
    index('imported_files_created_idx').on(table.createdAt),
  ],
);

export const importRecords = mysqlTable(
  'import_records',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    fileId: varchar('file_id', { length: 191 })
      .notNull()
      .references(() => importedFiles.id, { onDelete: 'cascade' }),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rowNumber: int('row_number').notNull(),
    rawValue: varchar('raw_value', { length: 255 }).notNull(),
    normalizedId: varchar('normalized_id', { length: 64 }),
    isValid: boolean('is_valid').notNull().default(false),
    isDuplicate: boolean('is_duplicate').notNull().default(false),
    validationError: varchar('validation_error', { length: 255 }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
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

export const invitationCampaigns = mysqlTable(
  'invitation_campaigns',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: varchar('community_id', { length: 191 })
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'restrict' }),
    fileId: varchar('file_id', { length: 191 })
      .notNull()
      .references(() => importedFiles.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 191 }).notNull(),
    messageTemplate: text('message_template').notNull(),
    delaySeconds: int('delay_seconds').notNull().default(2),
    maxSize: int('max_size').notNull().default(100),
    createsJoinRequest: boolean('creates_join_request').notNull().default(true),
    status: varchar('status', { length: 32 }).notNull().default('draft'),
    totalEligible: int('total_eligible').notNull().default(0),
    processedCount: int('processed_count').notNull().default(0),
    invitationsGenerated: int('invitations_generated').notNull().default(0),
    linksDelivered: int('links_delivered').notNull().default(0),
    joinRequestsReceived: int('join_requests_received').notNull().default(0),
    approvedRequests: int('approved_requests').notNull().default(0),
    declinedRequests: int('declined_requests').notNull().default(0),
    failedOperations: int('failed_operations').notNull().default(0),
    lastError: text('last_error'),
    nextProcessAt: bigint('next_process_at', { mode: 'number' }),
    startedAt: bigint('started_at', { mode: 'number' }),
    completedAt: bigint('completed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('campaigns_user_idx').on(table.userId),
    index('campaigns_status_next_idx').on(table.status, table.nextProcessAt),
    index('campaigns_community_idx').on(table.communityId),
  ],
);

export const invitationEvents = mysqlTable(
  'invitation_events',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    campaignId: varchar('campaign_id', { length: 191 })
      .notNull()
      .references(() => invitationCampaigns.id, { onDelete: 'cascade' }),
    targetIdentifier: varchar('target_identifier', { length: 128 }).notNull(),
    inviteLink: varchar('invite_link', { length: 512 }),
    status: varchar('status', { length: 32 }).notNull(),
    errorMessage: text('error_message'),
    processedAt: bigint('processed_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('invitation_events_campaign_target_unique').on(
      table.campaignId,
      table.targetIdentifier,
    ),
    index('invitation_events_campaign_idx').on(table.campaignId),
  ],
);

export const joinRequests = mysqlTable(
  'join_requests',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    campaignId: varchar('campaign_id', { length: 191 }).references(
      () => invitationCampaigns.id,
      { onDelete: 'set null' },
    ),
    communityId: varchar('community_id', { length: 191 })
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'cascade' }),
    telegramUserId: varchar('telegram_user_id', { length: 64 }).notNull(),
    username: varchar('username', { length: 191 }),
    firstName: varchar('first_name', { length: 191 }),
    lastName: varchar('last_name', { length: 191 }),
    inviteLink: varchar('invite_link', { length: 512 }),
    status: varchar('status', { length: 32 }).notNull().default('pending'),
    reviewedByUserId: varchar('reviewed_by_user_id', { length: 191 }),
    reviewedAt: bigint('reviewed_at', { mode: 'number' }),
    requestedAt: bigint('requested_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('join_requests_community_status_idx').on(
      table.communityId,
      table.status,
    ),
    index('join_requests_campaign_idx').on(table.campaignId),
  ],
);

export const blockedIps = mysqlTable(
  'blocked_ips',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    ipAddress: varchar('ip_address', { length: 128 }).notNull(),
    reason: text('reason').notNull(),
    failedAttempts: int('failed_attempts').notNull().default(4),
    isActive: boolean('is_active').notNull().default(true),
    blockedAt: bigint('blocked_at', { mode: 'number' }).notNull(),
    unblockedAt: bigint('unblocked_at', { mode: 'number' }),
    unblockedByAdminId: varchar('unblocked_by_admin_id', { length: 191 }),
  },
  (table) => [
    uniqueIndex('blocked_ips_address_unique').on(table.ipAddress),
    index('blocked_ips_active_idx').on(table.isActive),
  ],
);

export const loginAttempts = mysqlTable(
  'login_attempts',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    email: varchar('email', { length: 255 }).notNull(),
    ipAddress: varchar('ip_address', { length: 128 }).notNull(),
    attemptType: varchar('attempt_type', { length: 64 }).notNull(),
    success: boolean('success').notNull().default(false),
    failureReason: varchar('failure_reason', { length: 255 }),
    userAgent: varchar('user_agent', { length: 512 }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('login_attempts_ip_created_idx').on(table.ipAddress, table.createdAt),
    index('login_attempts_type_idx').on(table.attemptType),
  ],
);

export const securityEvents = mysqlTable(
  'security_events',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    eventType: varchar('event_type', { length: 128 }).notNull(),
    severity: varchar('severity', { length: 32 }).notNull().default('info'),
    ipAddress: varchar('ip_address', { length: 128 }),
    userId: varchar('user_id', { length: 191 }),
    detailsJson: text('details_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('security_events_created_idx').on(table.createdAt),
    index('security_events_severity_idx').on(table.severity),
  ],
);

export const auditLogs = mysqlTable(
  'audit_logs',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    actorUserId: varchar('actor_user_id', { length: 191 }),
    action: varchar('action', { length: 128 }).notNull(),
    resourceType: varchar('resource_type', { length: 128 }).notNull(),
    resourceId: varchar('resource_id', { length: 191 }),
    ipAddress: varchar('ip_address', { length: 128 }),
    detailsJson: text('details_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUserId),
    index('audit_logs_created_idx').on(table.createdAt),
  ],
);

export const platformSettings = mysqlTable('platform_settings', {
  id: varchar('id', { length: 64 }).primaryKey(),
  platformName: varchar('platform_name', { length: 128 })
    .notNull()
    .default('TeleBridge'),
  logoUrl: varchar('logo_url', { length: 512 }).notNull().default(''),
  faviconUrl: varchar('favicon_url', { length: 512 }).notNull().default(''),
  heroHeadline: varchar('hero_headline', { length: 255 })
    .notNull()
    .default('Structured Telegram community operations without guesswork'),
  heroSubheadline: varchar('hero_subheadline', { length: 512 })
    .notNull()
    .default(
      'Inspect public channels, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.',
    ),
  maintenanceMode: boolean('maintenance_mode').notNull().default(false),
  allowRegistrations: boolean('allow_registrations').notNull().default(true),
  telegramBotTokenEnc: text('telegram_bot_token_enc'),
  telegramWebhookSecretEnc: text('telegram_webhook_secret_enc'),
  smtpHost: varchar('smtp_host', { length: 255 }),
  smtpPort: int('smtp_port'),
  smtpUser: varchar('smtp_user', { length: 255 }),
  smtpPassEnc: text('smtp_pass_enc'),
  smtpFrom: varchar('smtp_from', { length: 255 }),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const supportTickets = mysqlTable(
  'support_tickets',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject: varchar('subject', { length: 255 }).notNull(),
    category: varchar('category', { length: 64 }).notNull(),
    priority: varchar('priority', { length: 32 }).notNull().default('normal'),
    message: text('message').notNull(),
    status: varchar('status', { length: 32 }).notNull().default('open'),
    adminReply: text('admin_reply'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('support_tickets_user_idx').on(table.userId),
    index('support_tickets_status_idx').on(table.status),
  ],
);

export const telegramApiLogs = mysqlTable(
  'telegram_api_logs',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 }),
    method: varchar('method', { length: 128 }).notNull(),
    chatRef: varchar('chat_ref', { length: 191 }),
    ok: boolean('ok').notNull(),
    httpStatus: int('http_status'),
    errorDescription: text('error_description'),
    durationMs: int('duration_ms').notNull().default(0),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('telegram_api_logs_user_idx').on(table.userId),
    index('telegram_api_logs_created_idx').on(table.createdAt),
  ],
);

export const telegramAccounts = mysqlTable(
  'telegram_accounts',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    encryptedSession: text('encrypted_session').notNull(),
    accountStatus: varchar('account_status', { length: 32 })
      .notNull()
      .default('active'),
    connectionStatus: varchar('connection_status', { length: 32 })
      .notNull()
      .default('disconnected'),
    telegramUserId: varchar('telegram_user_id', { length: 64 }),
    telegramUsername: varchar('telegram_username', { length: 191 }),
    telegramFirstName: varchar('telegram_first_name', { length: 191 }),
    lastConnectedAt: bigint('last_connected_at', { mode: 'number' }),
    lastValidationAt: bigint('last_validation_at', { mode: 'number' }),
    lastError: text('last_error'),
    revokedAt: bigint('revoked_at', { mode: 'number' }),
    revokedReason: varchar('revoked_reason', { length: 255 }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('telegram_accounts_user_idx').on(table.userId),
    index('telegram_accounts_status_idx').on(table.accountStatus),
    index('telegram_accounts_user_status_idx').on(
      table.userId,
      table.accountStatus,
    ),
  ],
);

export const telegramMtprotoChallenges = mysqlTable(
  'telegram_mtproto_challenges',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    encryptedTempSession: text('encrypted_temp_session').notNull(),
    encryptedPhoneHashPayload: text('encrypted_phone_hash_payload').notNull(),
    isCodeViaApp: boolean('is_code_via_app').notNull().default(false),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    consumedAt: bigint('consumed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('telegram_mtproto_challenges_user_idx').on(table.userId),
    index('telegram_mtproto_challenges_expires_idx').on(table.expiresAt),
  ],
);

export const retrievalJobs = mysqlTable(
  'retrieval_jobs',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: varchar('community_id', { length: 191 })
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'cascade' }),
    telegramAccountId: varchar('telegram_account_id', { length: 191 }).references(
      () => telegramAccounts.id,
      { onDelete: 'set null' },
    ),
    status: varchar('status', { length: 32 }).notNull().default('queued'),
    mode: varchar('mode', { length: 32 }).notNull().default('participants'),
    reportedMemberCount: int('reported_member_count'),
    recordsReturned: int('records_returned').notNull().default(0),
    uniqueRecordsProcessed: int('unique_records_processed').notNull().default(0),
    duplicateRecords: int('duplicate_records').notNull().default(0),
    invalidRecords: int('invalid_records').notNull().default(0),
    exportableRecords: int('exportable_records').notNull().default(0),
    nextOffset: int('next_offset').notNull().default(0),
    cursorToken: varchar('cursor_token', { length: 255 }),
    nextRunAt: bigint('next_run_at', { mode: 'number' }),
    startedAt: bigint('started_at', { mode: 'number' }),
    completedAt: bigint('completed_at', { mode: 'number' }),
    errorCode: varchar('error_code', { length: 128 }),
    completionReason: text('completion_reason'),
    restrictionsJson: text('restrictions_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('retrieval_jobs_user_community_status_idx').on(
      table.userId,
      table.communityId,
      table.status,
    ),
    index('retrieval_jobs_status_next_idx').on(table.status, table.nextRunAt),
    index('retrieval_jobs_created_idx').on(table.createdAt),
  ],
);

export const participantRecords = mysqlTable(
  'participant_records',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: varchar('community_id', { length: 191 })
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'cascade' }),
    jobId: varchar('job_id', { length: 191 }).references(
      () => retrievalJobs.id,
      { onDelete: 'set null' },
    ),
    telegramUserId: varchar('telegram_user_id', { length: 64 }).notNull(),
    username: varchar('username', { length: 191 }),
    firstName: varchar('first_name', { length: 191 }),
    role: varchar('role', { length: 32 }).notNull().default('member'),
    retrievalSource: varchar('retrieval_source', { length: 32 })
      .notNull()
      .default('mtproto'),
    isExportable: boolean('is_exportable').notNull().default(true),
    retrievedAt: bigint('retrieved_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('participant_records_user_comm_uid_unique').on(
      table.userId,
      table.communityId,
      table.telegramUserId,
    ),
    index('participant_records_user_comm_role_idx').on(
      table.userId,
      table.communityId,
      table.role,
    ),
    index('participant_records_job_idx').on(table.jobId),
    index('participant_records_uid_idx').on(table.telegramUserId),
  ],
);

export const exportLogs = mysqlTable(
  'export_logs',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: varchar('community_id', { length: 191 }).references(
      () => telegramCommunities.id,
      { onDelete: 'set null' },
    ),
    jobId: varchar('job_id', { length: 191 }).references(
      () => retrievalJobs.id,
      { onDelete: 'set null' },
    ),
    exportType: varchar('export_type', { length: 64 }).notNull(),
    selectedCount: int('selected_count').notNull().default(0),
    exportedCount: int('exported_count').notNull().default(0),
    duplicateCount: int('duplicate_count').notNull().default(0),
    invalidCount: int('invalid_count').notNull().default(0),
    status: varchar('status', { length: 32 }).notNull().default('completed'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('export_logs_user_created_idx').on(table.userId, table.createdAt),
    index('export_logs_community_idx').on(table.communityId),
  ],
);

export const directMemberCampaigns = mysqlTable(
  'direct_member_campaigns',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    userId: varchar('user_id', { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    communityId: varchar('community_id', { length: 191 })
      .notNull()
      .references(() => telegramCommunities.id, { onDelete: 'restrict' }),
    telegramAccountId: varchar('telegram_account_id', { length: 191 })
      .notNull()
      .references(() => telegramAccounts.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 191 }).notNull(),
    delaySeconds: int('delay_seconds').notNull().default(3),
    maxSize: int('max_size').notNull().default(100),
    status: varchar('status', { length: 32 }).notNull().default('draft'),
    totalValidIds: int('total_valid_ids').notNull().default(0),
    processedCount: int('processed_count').notNull().default(0),
    addedCount: int('added_count').notNull().default(0),
    alreadyMemberCount: int('already_member_count').notNull().default(0),
    skippedPrivacyCount: int('skipped_privacy_count').notNull().default(0),
    notEligibleCount: int('not_eligible_count').notNull().default(0),
    rateLimitedCount: int('rate_limited_count').notNull().default(0),
    failedCount: int('failed_count').notNull().default(0),
    lastError: text('last_error'),
    floodWaitUntil: bigint('flood_wait_until', { mode: 'number' }),
    nextProcessAt: bigint('next_process_at', { mode: 'number' }),
    startedAt: bigint('started_at', { mode: 'number' }),
    completedAt: bigint('completed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('direct_member_campaigns_user_idx').on(table.userId),
    index('direct_member_campaigns_status_next_idx').on(
      table.status,
      table.nextProcessAt,
    ),
    index('direct_member_campaigns_account_status_idx').on(
      table.telegramAccountId,
      table.status,
    ),
    index('direct_member_campaigns_community_idx').on(table.communityId),
  ],
);

export const directMemberTargets = mysqlTable(
  'direct_member_targets',
  {
    id: varchar('id', { length: 191 }).primaryKey(),
    campaignId: varchar('campaign_id', { length: 191 })
      .notNull()
      .references(() => directMemberCampaigns.id, { onDelete: 'cascade' }),
    position: int('position').notNull(),
    telegramUserId: varchar('telegram_user_id', { length: 64 }).notNull(),
    status: varchar('status', { length: 32 }).notNull().default('pending'),
    errorCode: varchar('error_code', { length: 128 }),
    errorMessage: text('error_message'),
    processedAt: bigint('processed_at', { mode: 'number' }),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('direct_member_targets_campaign_uid_unique').on(
      table.campaignId,
      table.telegramUserId,
    ),
    index('direct_member_targets_campaign_status_pos_idx').on(
      table.campaignId,
      table.status,
      table.position,
    ),
  ],
);

