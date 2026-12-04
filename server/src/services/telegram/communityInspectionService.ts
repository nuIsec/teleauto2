import type { DatabaseConnection } from '../../database/index.ts';
import {
  TelegramBotClient,
  type CommunityLookupData,
} from '../../integrations/telegram/botApiClient.ts';
import {
  getMtprotoManager,
  type MtprotoClientManager,
} from '../../integrations/telegram/mtprotoClient.ts';
import {
  classifyCommunityVisibility,
  resolveTelegramCommunityTarget,
  type CommunityAccessStatus,
  type CommunityEntityType,
  type ParticipantVisibilityStatus,
} from '../../integrations/telegram/telegramEntityResolver.ts';
import { TelegramServiceError } from '../../integrations/telegram/telegramErrors.ts';
import { CommunityRepository } from '../../repositories/communityRepository.ts';
import {
  ParticipantRepository,
  type CommunityParticipantCounts,
} from '../../repositories/participantRepository.ts';
import { TelegramAccountRepository } from '../../repositories/telegramAccountRepository.ts';
import { logAudit } from '../securityService.ts';
import { normalizeParticipantBatch } from './participantNormalizationService.ts';

export interface InspectedCommunityResponse {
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
  accessStatus: CommunityAccessStatus;
  participantVisibility: ParticipantVisibilityStatus;
  dataSource: 'bot_api' | 'mtproto' | 'combined';
  restrictions: string[];
  inspectedAt: string;
  administrators: Array<{
    id: string;
    username: string | null;
    firstName: string;
    status: string;
  }> | null;
  counts: CommunityParticipantCounts;
}

export class CommunityInspectionService {
  private readonly conn: DatabaseConnection;
  private readonly botClient: TelegramBotClient;
  private readonly mtprotoManager: MtprotoClientManager;

  constructor(
    conn: DatabaseConnection,
    deps?: {
      botClient?: TelegramBotClient;
      mtprotoManager?: MtprotoClientManager;
    },
  ) {
    this.conn = conn;
    this.botClient = deps?.botClient ?? new TelegramBotClient(conn);
    this.mtprotoManager = deps?.mtprotoManager ?? getMtprotoManager(conn);
  }

  async inspectCommunity(params: {
    userId: string;
    targetInput: string;
    includeAdmins?: boolean;
    useMtproto?: boolean;
    ipAddress?: string;
  }): Promise<InspectedCommunityResponse> {
    const target = resolveTelegramCommunityTarget(params.targetInput);
    const accountRepo = new TelegramAccountRepository(this.conn);
    const activeAccount = await accountRepo.findActiveByUser(params.userId);
    const tryMtproto = Boolean(activeAccount) && params.useMtproto !== false;

    let botData: CommunityLookupData | null = null;
    let botError: TelegramServiceError | null = null;

    try {
      botData = await this.botClient.inspectPublicCommunity(
        target.normalizedUsername,
        {
          userId: params.userId,
          includeAdmins: params.includeAdmins,
        },
      );
    } catch (err) {
      botError =
        err instanceof TelegramServiceError
          ? err
          : new TelegramServiceError(
              'Unable to inspect community via Telegram Bot API.',
              502,
            );
      // Propagate immediate input/entity errors unless MTProto fallback should handle unconfigured Bot API
      if (botError.code !== 'BOT_API_NOT_CONFIGURED' && !tryMtproto) {
        throw botError;
      }
    }

    let mtprotoData: Awaited<
      ReturnType<MtprotoClientManager['inspectCommunityWithAccount']>
    > | null = null;
    let mtprotoErrorCode: string | null = null;

    if (tryMtproto && activeAccount) {
      try {
        mtprotoData = await this.mtprotoManager.inspectCommunityWithAccount({
          userId: params.userId,
          accountId: activeAccount.id,
          target: target.normalizedUsername,
        });
      } catch (err) {
        mtprotoErrorCode =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code || '')
            : 'MTPROTO_INSPECT_ERROR';
        if (!botData) {
          throw err;
        }
      }
    }

    if (!botData && !mtprotoData) {
      if (botError) throw botError;
      throw new TelegramServiceError(
        'Telegram Bot API and MTProto account are both unavailable to inspect this community.',
        503,
        undefined,
        'NO_TELEGRAM_CLIENT',
      );
    }

    const entityType: CommunityEntityType =
      botData?.type ?? mtprotoData?.type ?? 'channel';

    const mergedAdmins =
      botData?.administrators && botData.administrators.length > 0
        ? botData.administrators
        : mtprotoData?.administrators
          ? mtprotoData.administrators.map((a) => ({
              id: a.id,
              username: a.username,
              firstName: a.firstName || 'Administrator',
              status: a.role,
            }))
          : null;

    const reportedMemberCount =
      botData?.memberCount ?? mtprotoData?.memberCount ?? null;

    const visibility = classifyCommunityVisibility({
      entityType,
      botIsAdmin: botData?.botIsAdmin ?? false,
      hasAdminRecords: Boolean(mergedAdmins && mergedAdmins.length > 0),
      canViewParticipantsMtproto: mtprotoData?.canViewParticipants ?? null,
      participantsHiddenMtproto: mtprotoData?.participantsHidden ?? null,
      participantCountReported: reportedMemberCount,
      mtprotoConnected: Boolean(activeAccount),
      errorCode: mtprotoErrorCode,
    });

    const dataSource: 'bot_api' | 'mtproto' | 'combined' =
      botData && mtprotoData
        ? 'combined'
        : mtprotoData
          ? 'mtproto'
          : 'bot_api';

    const chatId = botData?.telegramChatId ?? mtprotoData!.telegramChatId;
    const username = botData?.username ?? mtprotoData!.username;
    const title = botData?.title ?? mtprotoData!.title;
    const description = botData?.description ?? mtprotoData?.description ?? null;
    const photoFileId = botData?.photoFileId ?? null;

    const communityRepo = new CommunityRepository(this.conn);
    const savedCommunity = await communityRepo.upsertCommunity({
      userId: params.userId,
      telegramChatId: chatId,
      username,
      title,
      type: entityType,
      description,
      memberCount: reportedMemberCount,
      photoFileId,
      botIsAdmin: botData?.botIsAdmin ?? false,
      canInviteUsers: botData?.canInviteUsers ?? false,
      accessStatus: visibility.accessStatus,
      participantVisibility: visibility.participantVisibility,
      dataSource,
      restrictions: visibility.restrictions,
      rawMetaJson: JSON.stringify({
        bot: botData,
        mtproto: mtprotoData
          ? {
              canViewParticipants: mtprotoData.canViewParticipants,
              participantsHidden: mtprotoData.participantsHidden,
              adminsCount: mtprotoData.adminsCount,
            }
          : null,
      }),
    });

    const participantRepo = new ParticipantRepository(this.conn);
    if (params.includeAdmins && mergedAdmins && mergedAdmins.length > 0) {
      const normalized = normalizeParticipantBatch(
        mergedAdmins.map((a) => ({
          id: a.id,
          username: a.username,
          firstName: a.firstName,
          role: a.status,
        })),
        botData?.administrators ? 'bot_api' : 'mtproto',
      );
      await participantRepo.upsertParticipantsBatch({
        userId: params.userId,
        communityId: savedCommunity.id,
        records: normalized.validRecords,
      });
    }

    const counts = await participantRepo.getCountsForCommunity(
      params.userId,
      savedCommunity.id,
    );

    await logAudit(this.conn, {
      actorUserId: params.userId,
      action: 'inspect_telegram_community',
      resourceType: 'telegram_community',
      resourceId: savedCommunity.id,
      ipAddress: params.ipAddress,
      details: {
        username,
        dataSource,
        accessStatus: visibility.accessStatus,
      },
    });

    return {
      id: savedCommunity.id,
      telegramChatId: savedCommunity.telegramChatId,
      username: savedCommunity.username,
      title: savedCommunity.title,
      type: savedCommunity.type as 'channel' | 'supergroup' | 'group',
      description: savedCommunity.description ?? null,
      memberCount: savedCommunity.memberCount ?? null,
      photoFileId: savedCommunity.photoFileId ?? null,
      photoUrl: savedCommunity.photoFileId
        ? `/api/telegram/photo/${encodeURIComponent(savedCommunity.photoFileId)}`
        : null,
      botIsAdmin: savedCommunity.botIsAdmin,
      canInviteUsers: savedCommunity.canInviteUsers,
      accessStatus: visibility.accessStatus,
      participantVisibility: visibility.participantVisibility,
      dataSource,
      restrictions: visibility.restrictions,
      inspectedAt: new Date(savedCommunity.lastSyncedAt).toISOString(),
      administrators: mergedAdmins,
      counts,
    };
  }
}
