import { eq } from 'drizzle-orm';
import type { DatabaseConnection } from '../../database/index.ts';
import { directMemberCampaigns } from '../../database/schema.ts';
import { CommunityRepository } from '../../repositories/communityRepository.ts';
import {
  DirectCampaignError,
  DirectCampaignRepository,
  type DirectCampaignDto,
  type DirectTargetDto,
} from '../../repositories/directCampaignRepository.ts';
import { TelegramAccountRepository } from '../../repositories/telegramAccountRepository.ts';
import { logAudit } from '../securityService.ts';
import {
  checkSubscriptionAllowance,
  getUserSubscriptionSummary,
} from '../subscriptionService.ts';
import { normalizeTelegramUserId } from '../../utils/telegramId.ts';

export { DirectCampaignError };

export class DirectMemberService {
  private readonly conn: DatabaseConnection;
  private readonly repo: DirectCampaignRepository;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
    this.repo = new DirectCampaignRepository(conn);
  }

  async listCampaigns(userId: string): Promise<DirectCampaignDto[]> {
    return this.repo.listByUser(userId);
  }

  async getOwnedCampaignDetails(
    campaignId: string,
    userId: string,
  ): Promise<{ campaign: DirectCampaignDto; targets: DirectTargetDto[] }> {
    const campaign = await this.repo.findOwnedDtoById(campaignId, userId);
    if (!campaign) {
      throw new DirectCampaignError('Campaign not found.', 404, 'CAMPAIGN_NOT_FOUND');
    }
    const targets = await this.repo.listTargets(campaign.id, 100);
    return { campaign, targets };
  }

  async createCampaign(params: {
    userId: string;
    communityId: string;
    telegramAccountId: string;
    name: string;
    delaySeconds: number;
    maxSize: number;
    userIds: string[];
    consentConfirmed: boolean;
    ipAddress?: string;
  }): Promise<DirectCampaignDto> {
    if (!params.consentConfirmed) {
      throw new DirectCampaignError(
        'Explicit administrator confirmation of user consent is required.',
        400,
        'CONSENT_REQUIRED',
      );
    }

    const dedupedValidIds: string[] = [];
    const seen = new Set<string>();
    for (const raw of params.userIds) {
      if (typeof raw !== 'string') continue;
      const normalized = normalizeTelegramUserId(raw);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      dedupedValidIds.push(normalized);
    }

    if (dedupedValidIds.length === 0) {
      throw new DirectCampaignError(
        'Provide at least one valid numeric Telegram user ID.',
        400,
        'NO_VALID_IDS',
      );
    }

    const communityRepo = new CommunityRepository(this.conn);
    const community = await communityRepo.findOwnedById(
      params.communityId,
      params.userId,
    );
    if (!community) {
      throw new DirectCampaignError(
        'Destination community not found.',
        404,
        'COMMUNITY_NOT_FOUND',
      );
    }

    const accountRepo = new TelegramAccountRepository(this.conn);
    const account = await accountRepo.findRawOwnedAccount(
      params.telegramAccountId,
      params.userId,
    );
    if (!account) {
      throw new DirectCampaignError(
        'Selected Telegram account not found.',
        404,
        'ACCOUNT_NOT_FOUND',
      );
    }
    if (account.accountStatus !== 'active') {
      throw new DirectCampaignError(
        `Selected Telegram account is ${account.accountStatus}. Connect an active account before running direct addition.`,
        403,
        'ACCOUNT_INACTIVE',
      );
    }

    if (!community.canInviteUsers) {
      throw new DirectCampaignError(
        'Selected Telegram account does not have verified Add Members permission for this destination.',
        403,
        'PERMISSION_DENIED',
      );
    }

    if (community.rawMetaJson) {
      try {
        const meta = JSON.parse(community.rawMetaJson) as {
          mtproto?: {
            telegramAccountId?: string | null;
            accountPermission?: { canAddMembers?: boolean } | null;
          } | null;
        };
        if (
          meta?.mtproto?.telegramAccountId &&
          meta.mtproto.telegramAccountId !== account.id
        ) {
          throw new DirectCampaignError(
            'Validate destination permissions with the selected Telegram account first.',
            403,
            'DESTINATION_ACCOUNT_MISMATCH',
          );
        }
        if (
          meta?.mtproto?.accountPermission &&
          meta.mtproto.accountPermission.canAddMembers === false
        ) {
          throw new DirectCampaignError(
            'Selected Telegram account does not have verified Add Members permission for this destination.',
            403,
            'PERMISSION_DENIED',
          );
        }
      } catch (err) {
        if (err instanceof DirectCampaignError) {
          throw err;
        }
      }
    }

    const effectiveSize = Math.min(
      Math.max(1, params.maxSize),
      dedupedValidIds.length,
    );
    const quota = await checkSubscriptionAllowance(
      this.conn,
      params.userId,
      'create_campaign',
      effectiveSize,
    );
    if (!quota.allowed) {
      throw new DirectCampaignError(
        quota.reason || 'Subscription quota exceeded.',
        403,
        'QUOTA_EXCEEDED',
      );
    }

    return this.repo.createWithTargets({
      userId: params.userId,
      communityId: community.id,
      telegramAccountId: account.id,
      name: params.name.trim(),
      delaySeconds: Math.max(2, params.delaySeconds),
      maxSize: effectiveSize,
      validUserIds: dedupedValidIds,
      ipAddress: params.ipAddress,
    });
  }

  async controlCampaign(params: {
    campaignId: string;
    userId: string;
    action: 'start' | 'pause' | 'resume' | 'cancel';
    ipAddress?: string;
  }): Promise<DirectCampaignDto> {
    const campaign = await this.repo.findRawOwnedById(
      params.campaignId,
      params.userId,
    );
    if (!campaign) {
      throw new DirectCampaignError('Campaign not found.', 404, 'CAMPAIGN_NOT_FOUND');
    }

    const now = Date.now();
    let nextStatus = campaign.status;
    let nextProcessAt = campaign.nextProcessAt;
    let startedAt = campaign.startedAt;
    let completedAt = campaign.completedAt;

    if (params.action === 'start' || params.action === 'resume') {
      const sub = await getUserSubscriptionSummary(this.conn, params.userId);
      if (!sub || !sub.isActive) {
        throw new DirectCampaignError(
          'An active subscription is required to run direct addition campaigns.',
          403,
          'SUBSCRIPTION_REQUIRED',
        );
      }
      if (campaign.status === 'completed' || campaign.status === 'canceled') {
        throw new DirectCampaignError(
          `Cannot ${params.action} a ${campaign.status} campaign.`,
          409,
          'INVALID_STATE',
        );
      }

      const accountRepo = new TelegramAccountRepository(this.conn);
      const account = await accountRepo.findRawOwnedAccount(
        campaign.telegramAccountId,
        params.userId,
      );
      if (!account || account.accountStatus !== 'active') {
        throw new DirectCampaignError(
          'Selected Telegram account is no longer active.',
          403,
          'ACCOUNT_INACTIVE',
        );
      }

      const conflict = await this.repo.findActiveCampaignForAccount(
        campaign.telegramAccountId,
        campaign.id,
      );
      if (conflict) {
        throw new DirectCampaignError(
          'Another direct addition campaign is already active for this Telegram account.',
          409,
          'ACCOUNT_BUSY',
          true,
        );
      }

      const inFloodWait =
        typeof campaign.floodWaitUntil === 'number' && campaign.floodWaitUntil > now;
      nextStatus = inFloodWait ? 'rate_limited' : 'running';
      nextProcessAt = inFloodWait ? campaign.floodWaitUntil! : now;
      startedAt = startedAt || now;
    } else if (params.action === 'pause') {
      if (campaign.status !== 'running' && campaign.status !== 'rate_limited') {
        throw new DirectCampaignError(
          'Only running or rate-limited campaigns can be paused.',
          409,
          'INVALID_STATE',
        );
      }
      nextStatus = 'paused';
      nextProcessAt = null;
    } else if (params.action === 'cancel') {
      if (campaign.status === 'completed' || campaign.status === 'canceled') {
        throw new DirectCampaignError(
          `Campaign is already ${campaign.status}.`,
          409,
          'INVALID_STATE',
        );
      }
      nextStatus = 'canceled';
      nextProcessAt = null;
      completedAt = now;
    }

    await this.conn.db
      .update(directMemberCampaigns)
      .set({
        status: nextStatus,
        nextProcessAt,
        startedAt,
        completedAt,
        updatedAt: now,
      })
      .where(eq(directMemberCampaigns.id, campaign.id));

    await logAudit(this.conn, {
      actorUserId: params.userId,
      action: `direct_campaign_${params.action}`,
      resourceType: 'direct_member_campaign',
      resourceId: campaign.id,
      ipAddress: params.ipAddress,
    });

    const updated = await this.repo.findOwnedDtoById(campaign.id, params.userId);
    if (!updated) {
      throw new DirectCampaignError('Campaign not found after update.', 404);
    }
    return updated;
  }
}
