export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
}

export interface SubscriptionSummary {
  subscriptionId: string;
  planId: string;
  planSlug: string;
  planName: string;
  tagline: string;
  priceMonthlyCents: number;
  currency: string;
  status: string;
  paymentStatus: string;
  startDate: number;
  expiresAt: number;
  remainingDays: number;
  isExpired: boolean;
  isActive: boolean;
  features: string[];
  limits: {
    maxImportedIdsPerMonth: number;
    maxCampaignsPerMonth: number;
    maxCampaignSize: number;
    maxChannelLookupsPerDay: number;
  };
}

export interface UserUsage {
  importedIdsThisMonth: number;
  campaignsThisMonth: number;
  channelLookupsToday: number;
}

export interface TelegramAccountSummary {
  id: string;
  userId: string;
  accountStatus: 'active' | 'revoked' | 'expired' | 'disconnected';
  connectionStatus:
    | 'connected'
    | 'disconnected'
    | 'rate_limited'
    | 'revoked'
    | 'expired'
    | 'error';
  telegramUserId: string | null;
  lastConnectedAt: number | null;
  lastValidationAt: number | null;
  lastError: string | null;
  revokedAt: number | null;
  revokedReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CommunityParticipantCounts {
  availableAdminRecords: number;
  availableParticipantRecords: number;
  totalUniqueRetrievedRecords: number;
  exportableRecords: number;
}

export interface CommunityInfo {
  id: string;
  telegramChatId: string;
  username: string;
  title: string;
  type: 'channel' | 'supergroup' | 'group';
  description: string | null;
  memberCount: number | null;
  photoFileId: string | null;
  photoUrl: string | null;
  botIsAdmin: boolean;
  canInviteUsers: boolean;
  accessStatus?: 'accessible' | 'limited' | 'restricted' | 'inaccessible' | 'unsupported';
  participantVisibility?:
    | 'visible'
    | 'admins_only'
    | 'hidden'
    | 'restricted'
    | 'public_participants'
    | 'hidden_by_community'
    | 'unavailable_for_channels'
    | 'unknown';
  dataSource?: 'bot_api' | 'mtproto' | 'combined';
  restrictions?: string[];
  inspectedAt?: string;
  counts?: CommunityParticipantCounts;
  administrators?: Array<{
    id: string;
    status: string;
  }> | null;
  accountValidation?: {
    telegramAccountId: string;
    validated: boolean;
    canAddMembers: boolean;
    role: string;
    reason: string | null;
  } | null;
}

export interface DirectCampaignRecord {
  id: string;
  communityId: string;
  communityTitle: string;
  communityUsername: string;
  telegramAccountId: string;
  accountStatus: string;
  connectionStatus: string;
  name: string;
  delaySeconds: number;
  maxSize: number;
  status: string;
  totalValidIds: number;
  processedCount: number;
  addedCount: number;
  alreadyMemberCount: number;
  skippedPrivacyCount: number;
  notEligibleCount: number;
  rateLimitedCount: number;
  failedCount: number;
  lastError: string | null;
  floodWaitUntil: number | null;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ParticipantRecordItem {
  id: string;
  telegramUserId: string;
  role: 'creator' | 'administrator' | 'member';
  retrievalSource: 'bot_api' | 'mtproto';
  isExportable: boolean;
  retrievedAt: string;
}

export interface RetrievalJobStatusDto {
  jobId: string;
  communityId: string;
  mode: 'admins' | 'participants';
  status:
    | 'queued'
    | 'running'
    | 'completed'
    | 'partial'
    | 'restricted'
    | 'failed'
    | 'cancelled';
  reportedMemberCount: number | null;
  recordsReturned: number;
  uniqueRecordsProcessed: number;
  duplicateRecords: number;
  invalidRecords: number;
  exportableRecords: number;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  lastError: string | null;
  completionReason: string | null;
  floodWaitUntil: string | null;
}

export interface ExportLogItem {
  id: string;
  communityId: string | null;
  jobId: string | null;
  exportType: string;
  selectedCount: number;
  exportedCount: number;
  duplicateCount: number;
  invalidCount: number;
  status: string;
  createdAt: number;
}

export interface ImportedFileSummary {
  id: string;
  originalFilename: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  status: string;
  createdAt: number;
}

export interface ImportRowPreview {
  id?: string;
  rowNumber: number;
  rawValue: string;
  normalizedId: string | null;
  isValid: boolean;
  isDuplicate: boolean;
  validationError: string | null;
}

export interface CampaignRecord {
  id: string;
  communityId: string;
  fileId: string;
  name: string;
  messageTemplate: string;
  delaySeconds: number;
  maxSize: number;
  createsJoinRequest: boolean;
  status: string;
  totalEligible: number;
  processedCount: number;
  invitationsGenerated: number;
  linksDelivered: number;
  joinRequestsReceived: number;
  approvedRequests: number;
  declinedRequests: number;
  failedOperations: number;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
  communityTitle?: string;
  communityUsername?: string;
  fileName?: string;
}

export interface JoinRequestItem {
  id: string;
  campaignId: string | null;
  communityId: string;
  telegramUserId: string;
  inviteLink: string | null;
  status: 'pending' | 'approved' | 'declined';
  requestedAt: number;
  communityTitle?: string;
  communityUsername?: string;
}
