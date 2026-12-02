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
  administrators?: Array<{
    id: string;
    username: string | null;
    firstName: string;
    status: string;
  }> | null;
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
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  inviteLink: string | null;
  status: 'pending' | 'approved' | 'declined';
  requestedAt: number;
  communityTitle?: string;
  communityUsername?: string;
}
