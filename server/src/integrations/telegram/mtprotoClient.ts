import { Api, Logger, TelegramClient, sessions } from 'telegram';
import bigInt from 'big-integer';
import {
  isValidTelegramApiHash,
  loadConfig,
  parseTelegramApiId,
} from '../../config/env.ts';
import type { DatabaseConnection } from '../../database/index.ts';
import {
  consumeMtprotoAuthChallenge,
  createMtprotoAuthChallenge,
  deleteAndScrubTelegramAccount,
  getAuthorizedDecryptedSession,
  MtprotoSessionError,
  recordAccountConnectionError,
  revokeTelegramAccountSession,
  saveEncryptedTelegramAccount,
  updateAccountLastConnected,
  updateAccountRateLimited,
  type SafeTelegramAccountSummary,
} from '../../services/telegram/telegramSessionService.ts';
import { logAudit } from '../../services/securityService.ts';
import {
  bigIntLikeToString,
  normalizeTelegramUserId,
  toBotApiChannelChatId,
} from '../../utils/telegramId.ts';
import {
  classifyTelegramDirectAddError,
  mapTelegramMtprotoError,
  MtprotoServiceError,
  type DirectAddOutcome,
} from './telegramErrors.ts';

export { MtprotoServiceError, mapTelegramMtprotoError, type DirectAddOutcome };

export interface MtprotoCredentials {
  apiId: number;
  apiHash: string;
  timeoutMs: number;
}

export interface MtprotoProfileInfo {
  telegramUserId: string;
}

export interface MtprotoParticipantRawRecord {
  id: string;
  role: 'creator' | 'administrator' | 'member';
}

export interface MtprotoAccountPermission {
  canAddMembers: boolean;
  role: 'creator' | 'administrator' | 'member' | 'non_member' | 'unknown';
  reason: string | null;
}

export interface DirectAddMemberResult {
  userId: string;
  outcome: DirectAddOutcome;
  code: string;
  message: string;
  retryAfterSeconds?: number;
  pauseCampaign?: boolean;
  fatalForCampaign?: boolean;
}

export interface MtprotoCommunityInspection {
  telegramChatId: string;
  username: string;
  title: string;
  type: 'channel' | 'supergroup' | 'group';
  description: string | null;
  memberCount: number | null;
  adminsCount: number | null;
  canViewParticipants: boolean | null;
  participantsHidden: boolean | null;
  administrators: MtprotoParticipantRawRecord[] | null;
  accountPermission?: MtprotoAccountPermission;
}

export interface MtprotoParticipantsPageResult {
  participants: MtprotoParticipantRawRecord[];
  reportedTotal: number | null;
  nextOffset: number;
  hasMore: boolean;
}

export interface MtprotoClientLike {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  destroy(): Promise<void>;
  checkAuthorization(): Promise<boolean>;
  sendCode(
    apiCredentials: { apiId: number; apiHash: string },
    phoneNumber: string,
    forceSMS?: boolean,
  ): Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }>;
  signIn(
    phoneNumber: string,
    phoneCodeHash: string,
    phoneCode: string,
  ): Promise<MtprotoProfileInfo>;
  getSelfProfile(): Promise<MtprotoProfileInfo>;
  logOut(): Promise<void>;
  exportSessionString(): string;
  inspectCommunity?(target: string): Promise<MtprotoCommunityInspection>;
  fetchParticipantsPage?(params: {
    target: string;
    filter: 'recent' | 'admins';
    offset: number;
    limit: number;
  }): Promise<MtprotoParticipantsPageResult>;
  addMemberToCommunity?(params: {
    target: string;
    telegramUserId: string;
  }): Promise<DirectAddMemberResult>;
}

export type MtprotoClientFactory = (params: {
  sessionString: string;
  apiId: number;
  apiHash: string;
  timeoutMs: number;
}) => MtprotoClientLike;

export function validateMtprotoCredentials(input?: {
  apiIdRaw?: string | number | null;
  apiHash?: string | null;
  timeoutMs?: number;
}): MtprotoCredentials {
  const cfg = loadConfig();
  const rawId =
    input?.apiIdRaw !== undefined
      ? String(input.apiIdRaw ?? '').trim()
      : cfg.telegramApiIdRaw;
  const rawHash =
    input?.apiHash !== undefined
      ? String(input.apiHash ?? '').trim()
      : cfg.telegramApiHash;

  if (!rawId || !rawHash) {
    throw new MtprotoServiceError(
      'Telegram MTProto API is not configured. Set TELEGRAM_API_ID and TELEGRAM_API_HASH in your server environment.',
      503,
      'MTPROTO_NOT_CONFIGURED',
    );
  }

  const apiId = parseTelegramApiId(rawId);
  if (apiId === null || !isValidTelegramApiHash(rawHash)) {
    throw new MtprotoServiceError(
      'Telegram MTProto credentials in environment are invalid. Verify TELEGRAM_API_ID and TELEGRAM_API_HASH.',
      500,
      'MTPROTO_INVALID_CREDENTIALS',
    );
  }

  const timeoutMs = input?.timeoutMs ?? cfg.telegramMtprotoTimeoutMs;
  return {
    apiId,
    apiHash: rawHash,
    timeoutMs: Math.max(1000, Math.min(timeoutMs, 60000)),
  };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new MtprotoServiceError(
              'Telegram MTProto operation timed out.',
              504,
              'MTPROTO_TIMEOUT',
              undefined,
              true,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class SilentMtprotoLogger extends Logger {
  override log(): void {
    // Intentionally silent so MTProto auth keys/sessions never enter logs
  }
}

function extractProfile(user: unknown): MtprotoProfileInfo {
  const u = (user ?? {}) as {
    id?: { toString(): string } | number | string | bigint;
  };
  return {
    telegramUserId: bigIntLikeToString(u.id) ?? '',
  };
}

function mapGramJsParticipantRole(
  p: unknown,
): 'creator' | 'administrator' | 'member' {
  if (
    p instanceof Api.ChannelParticipantCreator ||
    p instanceof Api.ChatParticipantCreator
  ) {
    return 'creator';
  }
  if (
    p instanceof Api.ChannelParticipantAdmin ||
    p instanceof Api.ChatParticipantAdmin
  ) {
    return 'administrator';
  }
  return 'member';
}

function extractGramJsParticipantUserId(p: unknown): string | null {
  if (!p || typeof p !== 'object') return null;
  const record = p as {
    userId?: unknown;
    peer?: { userId?: unknown };
  };
  if (record.userId !== undefined) {
    return normalizeTelegramUserId(bigIntLikeToString(record.userId));
  }
  if (record.peer && record.peer.userId !== undefined) {
    return normalizeTelegramUserId(bigIntLikeToString(record.peer.userId));
  }
  return null;
}

// Intentionally only extracts numeric IDs and member roles; personal profile metadata is never stored.

export function defaultMtprotoClientFactory(params: {
  sessionString: string;
  apiId: number;
  apiHash: string;
  timeoutMs: number;
}): MtprotoClientLike {
  const session = new sessions.StringSession(params.sessionString);
  const client = new TelegramClient(session, params.apiId, params.apiHash, {
    connectionRetries: 2,
    retryDelay: 1000,
    autoReconnect: false,
    timeout: Math.max(1, Math.ceil(params.timeoutMs / 1000)),
    baseLogger: new SilentMtprotoLogger(),
  });

  const resolveEntityTarget = async (target: string) => {
    const clean = target.trim().replace(/^@/, '');
    return client.getEntity(clean);
  };

  return {
    async connect() {
      await client.connect();
    },
    async disconnect() {
      await client.disconnect();
    },
    async destroy() {
      await client.destroy();
    },
    async checkAuthorization() {
      return client.checkAuthorization();
    },
    async sendCode(apiCredentials, phoneNumber) {
      const res = await client.sendCode(apiCredentials, phoneNumber);
      return {
        phoneCodeHash: res.phoneCodeHash,
        isCodeViaApp: Boolean(res.isCodeViaApp),
      };
    },
    async signIn(phoneNumber, phoneCodeHash, phoneCode) {
      const result = await client.invoke(
        new Api.auth.SignIn({
          phoneNumber,
          phoneCodeHash,
          phoneCode,
        }),
      );
      if ('user' in result) {
        return extractProfile(result.user);
      }
      const me = await client.getMe();
      return extractProfile(me);
    },
    async getSelfProfile() {
      const me = await client.getMe();
      return extractProfile(me);
    },
    async logOut() {
      await client.invoke(new Api.auth.LogOut());
    },
    exportSessionString() {
      const saved = client.session.save();
      return typeof saved === 'string' ? saved : '';
    },
    async inspectCommunity(target: string): Promise<MtprotoCommunityInspection> {
      const entity = await resolveEntityTarget(target);
      if (entity instanceof Api.Channel) {
        const fullRes = await client.invoke(
          new Api.channels.GetFullChannel({ channel: entity }),
        );
        const fullChat = fullRes.fullChat;
        const isChannelFull = fullChat instanceof Api.ChannelFull;
        const canViewParticipants = isChannelFull
          ? (fullChat.canViewParticipants ?? null)
          : null;
        const participantsHidden = isChannelFull
          ? (fullChat.participantsHidden ?? null)
          : null;

        let admins: MtprotoParticipantRawRecord[] | null = null;
        try {
          const adminRes = await client.invoke(
            new Api.channels.GetParticipants({
              channel: entity,
              filter: new Api.ChannelParticipantsAdmins(),
              offset: 0,
              limit: 100,
              hash: bigInt(0),
            }),
          );
          if (adminRes instanceof Api.channels.ChannelParticipants) {
            admins = [];
            for (const p of adminRes.participants) {
              const uid = extractGramJsParticipantUserId(p);
              if (!uid) continue;
              admins.push({
                id: uid,
                role: mapGramJsParticipantRole(p),
              });
            }
          }
        } catch {
          admins = null;
        }

        let accountPermission: MtprotoAccountPermission;
        if (entity.creator) {
          accountPermission = {
            canAddMembers: true,
            role: 'creator',
            reason: null,
          };
        } else if (entity.left) {
          accountPermission = {
            canAddMembers: false,
            role: 'non_member',
            reason: 'Selected Telegram account is not a member of this community.',
          };
        } else {
          try {
            const selfPartRes = await client.invoke(
              new Api.channels.GetParticipant({
                channel: entity,
                participant: new Api.InputPeerSelf(),
              }),
            );
            const p = selfPartRes.participant;
            if (p instanceof Api.ChannelParticipantCreator) {
              accountPermission = {
                canAddMembers: true,
                role: 'creator',
                reason: null,
              };
            } else if (p instanceof Api.ChannelParticipantAdmin) {
              const allowed = Boolean(p.adminRights?.inviteUsers);
              accountPermission = {
                canAddMembers: allowed,
                role: 'administrator',
                reason: allowed
                  ? null
                  : 'Administrator role on this account lacks Add Members (inviteUsers) permission.',
              };
            } else if (p instanceof Api.ChannelParticipantBanned) {
              accountPermission = {
                canAddMembers: false,
                role: 'member',
                reason: 'Selected Telegram account is restricted in this community.',
              };
            } else if (!entity.megagroup) {
              accountPermission = {
                canAddMembers: false,
                role: 'member',
                reason:
                  'Broadcast channels require administrator rights with Add Members permission.',
              };
            } else if (entity.defaultBannedRights?.inviteUsers) {
              accountPermission = {
                canAddMembers: false,
                role: 'member',
                reason:
                  'Community settings restrict direct member addition to administrators.',
              };
            } else {
              accountPermission = {
                canAddMembers: true,
                role: 'member',
                reason: null,
              };
            }
          } catch (permErr) {
            const msg =
              permErr instanceof Error ? permErr.message.toUpperCase() : '';
            if (msg.includes('USER_NOT_PARTICIPANT')) {
              accountPermission = {
                canAddMembers: false,
                role: 'non_member',
                reason:
                  'Selected Telegram account must be a member or administrator of this community.',
              };
            } else if (entity.adminRights?.inviteUsers) {
              accountPermission = {
                canAddMembers: true,
                role: 'administrator',
                reason: null,
              };
            } else if (entity.megagroup && !entity.defaultBannedRights?.inviteUsers) {
              accountPermission = {
                canAddMembers: true,
                role: 'member',
                reason: null,
              };
            } else {
              accountPermission = {
                canAddMembers: false,
                role: 'unknown',
                reason:
                  'Could not verify Add Members permissions for the selected account.',
              };
            }
          }
        }

        const botChatId = toBotApiChannelChatId(entity.id) || `-${String(entity.id)}`;
        return {
          telegramChatId: botChatId,
          username: entity.username ? `@${entity.username}` : target,
          title: entity.title || target,
          type: entity.megagroup ? 'supergroup' : 'channel',
          description: isChannelFull && fullChat.about ? fullChat.about : null,
          memberCount: isChannelFull ? (fullChat.participantsCount ?? null) : null,
          adminsCount: isChannelFull ? (fullChat.adminsCount ?? null) : null,
          canViewParticipants,
          participantsHidden,
          administrators: admins,
          accountPermission,
        };
      }

      if (entity instanceof Api.Chat) {
        const fullRes = await client.invoke(
          new Api.messages.GetFullChat({ chatId: entity.id }),
        );
        const fullChat = fullRes.fullChat;
        const admins: MtprotoParticipantRawRecord[] = [];
        let memberCount: number | null = entity.participantsCount ?? null;

        if (
          fullChat instanceof Api.ChatFull &&
          fullChat.participants instanceof Api.ChatParticipants
        ) {
          memberCount = fullChat.participants.participants.length;
          for (const p of fullChat.participants.participants) {
            const role = mapGramJsParticipantRole(p);
            if (role !== 'creator' && role !== 'administrator') continue;
            const uid = extractGramJsParticipantUserId(p);
            if (!uid) continue;
            admins.push({
              id: uid,
              role,
            });
          }
        }

        let accountPermission: MtprotoAccountPermission;
        if (entity.deactivated) {
          accountPermission = {
            canAddMembers: false,
            role: 'unknown',
            reason: 'This Telegram group has been deactivated.',
          };
        } else if (entity.left) {
          accountPermission = {
            canAddMembers: false,
            role: 'non_member',
            reason: 'Selected Telegram account is not a member of this group.',
          };
        } else if (entity.creator) {
          accountPermission = {
            canAddMembers: true,
            role: 'creator',
            reason: null,
          };
        } else if (entity.adminRights) {
          const allowed = entity.adminRights.inviteUsers !== false;
          accountPermission = {
            canAddMembers: allowed,
            role: 'administrator',
            reason: allowed
              ? null
              : 'Administrator role on this account lacks Add Members permission.',
          };
        } else {
          const restricted = Boolean(entity.defaultBannedRights?.inviteUsers);
          accountPermission = {
            canAddMembers: !restricted,
            role: 'member',
            reason: restricted
              ? 'Group settings restrict member addition to administrators.'
              : null,
          };
        }

        return {
          telegramChatId: `-${bigIntLikeToString(entity.id) || String(entity.id)}`,
          username: target,
          title: entity.title || target,
          type: 'group',
          description:
            fullChat instanceof Api.ChatFull && fullChat.about
              ? fullChat.about
              : null,
          memberCount,
          adminsCount: admins.length > 0 ? admins.length : null,
          canViewParticipants: true,
          participantsHidden: false,
          administrators: admins.length > 0 ? admins : null,
          accountPermission,
        };
      }

      throw new MtprotoServiceError(
        'Resolved Telegram entity is not a channel, supergroup, or group.',
        400,
        'UNSUPPORTED_ENTITY',
      );
    },
    async fetchParticipantsPage({ target, filter, offset, limit }) {
      const entity = await resolveEntityTarget(target);
      const safeLimit = Math.min(Math.max(1, limit), 200);
      const safeOffset = Math.max(0, offset);

      if (entity instanceof Api.Channel) {
        const tlFilter =
          filter === 'admins'
            ? new Api.ChannelParticipantsAdmins()
            : new Api.ChannelParticipantsRecent();

        const res = await client.invoke(
          new Api.channels.GetParticipants({
            channel: entity,
            filter: tlFilter,
            offset: safeOffset,
            limit: safeLimit,
            hash: bigInt(0),
          }),
        );

        if (!(res instanceof Api.channels.ChannelParticipants)) {
          return {
            participants: [],
            reportedTotal: null,
            nextOffset: safeOffset,
            hasMore: false,
          };
        }

        const list: MtprotoParticipantRawRecord[] = [];
        for (const p of res.participants) {
          const uid = extractGramJsParticipantUserId(p);
          if (!uid) continue;
          list.push({
            id: uid,
            role: mapGramJsParticipantRole(p),
          });
        }

        const nextOffset = safeOffset + res.participants.length;
        const hasMore =
          res.participants.length > 0 &&
          res.participants.length >= safeLimit &&
          (res.count === 0 || nextOffset < res.count);

        return {
          participants: list,
          reportedTotal: typeof res.count === 'number' ? res.count : null,
          nextOffset,
          hasMore,
        };
      }

      if (entity instanceof Api.Chat) {
        if (safeOffset > 0) {
          return {
            participants: [],
            reportedTotal: null,
            nextOffset: safeOffset,
            hasMore: false,
          };
        }

        const fullRes = await client.invoke(
          new Api.messages.GetFullChat({ chatId: entity.id }),
        );
        const fullChat = fullRes.fullChat;
        const list: MtprotoParticipantRawRecord[] = [];

        if (
          fullChat instanceof Api.ChatFull &&
          fullChat.participants instanceof Api.ChatParticipants
        ) {
          for (const p of fullChat.participants.participants) {
            const role = mapGramJsParticipantRole(p);
            if (filter === 'admins' && role === 'member') continue;
            const uid = extractGramJsParticipantUserId(p);
            if (!uid) continue;
            list.push({
              id: uid,
              role,
            });
          }
        }

        return {
          participants: list,
          reportedTotal: list.length,
          nextOffset: list.length,
          hasMore: false,
        };
      }

      throw new MtprotoServiceError(
        'Participant retrieval is not supported for this Telegram entity type.',
        400,
        'UNSUPPORTED_ENTITY',
      );
    },
    async addMemberToCommunity({ target, telegramUserId }) {
      const safeUserId = normalizeTelegramUserId(telegramUserId);
      if (!safeUserId) {
        return {
          userId: String(telegramUserId),
          outcome: 'not_eligible',
          code: 'USER_ID_INVALID',
          message: 'Invalid numeric Telegram user ID.',
        };
      }

      try {
        const entity = await resolveEntityTarget(target);
        let userInputEntity: Api.TypeEntityLike;
        try {
          userInputEntity = await client.getInputEntity(bigInt(safeUserId));
        } catch (resolveErr) {
          const classified = classifyTelegramDirectAddError(resolveErr);
          return {
            userId: safeUserId,
            outcome: classified.outcome,
            code: classified.code,
            message: classified.message,
            retryAfterSeconds: classified.retryAfterSeconds,
            pauseCampaign: classified.pauseCampaign,
            fatalForCampaign: classified.fatalForCampaign,
          };
        }

        let result: Api.messages.TypeInvitedUsers;
        if (entity instanceof Api.Channel) {
          result = await client.invoke(
            new Api.channels.InviteToChannel({
              channel: entity,
              users: [userInputEntity],
            }),
          );
        } else if (entity instanceof Api.Chat) {
          result = await client.invoke(
            new Api.messages.AddChatUser({
              chatId: entity.id,
              userId: userInputEntity,
              fwdLimit: 0,
            }),
          );
        } else {
          return {
            userId: safeUserId,
            outcome: 'failed',
            code: 'UNSUPPORTED_ENTITY',
            message: 'Destination is not a supported Telegram group or channel.',
            fatalForCampaign: true,
          };
        }

        if (
          result instanceof Api.messages.InvitedUsers &&
          Array.isArray(result.missingInvitees) &&
          result.missingInvitees.length > 0
        ) {
          const missed = result.missingInvitees.find(
            (m) => bigIntLikeToString(m.userId) === safeUserId,
          );
          if (missed) {
            if (missed.premiumWouldAllowInvite || missed.premiumRequiredForPm) {
              return {
                userId: safeUserId,
                outcome: 'skipped_privacy',
                code: 'USER_PRIVACY_RESTRICTED',
                message:
                  'Skipped due to Telegram user privacy or invitation restrictions.',
              };
            }
            return {
              userId: safeUserId,
              outcome: 'not_eligible',
              code: 'INVITE_MISSING_INVITEE',
              message: 'User is not eligible for direct addition by Telegram.',
            };
          }
        }

        return {
          userId: safeUserId,
          outcome: 'added',
          code: 'ADDED',
          message: 'Member directly added via Telegram.',
        };
      } catch (err) {
        const classified = classifyTelegramDirectAddError(err);
        return {
          userId: safeUserId,
          outcome: classified.outcome,
          code: classified.code,
          message: classified.message,
          retryAfterSeconds: classified.retryAfterSeconds,
          pauseCampaign: classified.pauseCampaign,
          fatalForCampaign: classified.fatalForCampaign,
        };
      }
    },
  };
}

export class MtprotoClientManager {
  private readonly conn: DatabaseConnection;
  private readonly clientFactory: MtprotoClientFactory;
  private readonly credentialsOverride?: {
    apiIdRaw?: string;
    apiHash?: string;
    timeoutMs?: number;
  };
  private readonly activeClients = new Map<string, MtprotoClientLike>();
  private readonly pendingInits = new Map<string, Promise<MtprotoClientLike>>();
  private readonly accountOperationLocks = new Map<string, Promise<void>>();

  constructor(
    conn: DatabaseConnection,
    options?: {
      clientFactory?: MtprotoClientFactory;
      credentialsOverride?: {
        apiIdRaw?: string;
        apiHash?: string;
        timeoutMs?: number;
      };
    },
  ) {
    this.conn = conn;
    this.clientFactory = options?.clientFactory ?? defaultMtprotoClientFactory;
    this.credentialsOverride = options?.credentialsOverride;
  }

  getCredentials(): MtprotoCredentials {
    return validateMtprotoCredentials(this.credentialsOverride);
  }

  private cacheKey(userId: string, accountId: string): string {
    return `${userId}:${accountId}`;
  }

  getActiveClientCount(): number {
    return this.activeClients.size;
  }

  private async safeCloseClient(client: MtprotoClientLike): Promise<void> {
    try {
      await client.disconnect();
    } catch {
      // ignore disconnect errors during cleanup
    }
    try {
      await client.destroy();
    } catch {
      // ignore destroy errors during cleanup
    }
  }

  async evictClient(userId: string, accountId: string): Promise<void> {
    const key = this.cacheKey(userId, accountId);
    const existing = this.activeClients.get(key);
    this.activeClients.delete(key);
    if (existing) {
      await this.safeCloseClient(existing);
    }
  }

  async shutdownAll(): Promise<void> {
    const entries = Array.from(this.activeClients.entries());
    this.activeClients.clear();
    this.pendingInits.clear();
    await Promise.all(entries.map(([, client]) => this.safeCloseClient(client)));
  }

  async getClientForAccount(params: {
    userId: string;
    accountId: string;
  }): Promise<MtprotoClientLike> {
    const creds = this.getCredentials();
    const key = this.cacheKey(params.userId, params.accountId);

    const existing = this.activeClients.get(key);
    if (existing) {
      return existing;
    }

    const inflight = this.pendingInits.get(key);
    if (inflight) {
      return inflight;
    }

    const initPromise = (async () => {
      const { sessionString } = await getAuthorizedDecryptedSession(this.conn, {
        userId: params.userId,
        accountId: params.accountId,
      });

      const client = this.clientFactory({
        sessionString,
        apiId: creds.apiId,
        apiHash: creds.apiHash,
        timeoutMs: creds.timeoutMs,
      });

      try {
        await withTimeout(client.connect(), creds.timeoutMs);
        const authorized = await withTimeout(
          client.checkAuthorization(),
          creds.timeoutMs,
        );
        if (!authorized) {
          await revokeTelegramAccountSession(this.conn, {
            accountId: params.accountId,
            userId: params.userId,
            actorUserId: params.userId,
            reason: 'MTProto authorization check failed',
            status: 'expired',
          });
          throw new MtprotoServiceError(
            'Stored Telegram MTProto session is expired or unauthorized.',
            401,
            'SESSION_EXPIRED',
          );
        }

        await updateAccountLastConnected(this.conn, params.accountId, params.userId);
        this.activeClients.set(key, client);
        return client;
      } catch (err) {
        await this.safeCloseClient(client);
        const mapped = mapTelegramMtprotoError(err);
        if (mapped.code === 'MTPROTO_SESSION_ERROR' || err instanceof MtprotoSessionError) {
          throw mapped;
        }
        if (mapped.code === 'SESSION_REVOKED') {
          await revokeTelegramAccountSession(this.conn, {
            accountId: params.accountId,
            userId: params.userId,
            actorUserId: params.userId,
            reason: 'Telegram reported revoked or unregistered auth key',
            status: 'revoked',
          });
        } else if (mapped.code !== 'SESSION_EXPIRED') {
          await recordAccountConnectionError(
            this.conn,
            params.accountId,
            params.userId,
            mapped.message,
          );
        }
        throw mapped;
      } finally {
        this.pendingInits.delete(key);
      }
    })();

    this.pendingInits.set(key, initPromise);
    return initPromise;
  }

  async inspectCommunityWithAccount(params: {
    userId: string;
    accountId: string;
    target: string;
  }): Promise<MtprotoCommunityInspection> {
    const creds = this.getCredentials();
    const client = await this.getClientForAccount({
      userId: params.userId,
      accountId: params.accountId,
    });
    if (!client.inspectCommunity) {
      throw new MtprotoServiceError(
        'Community inspection is unavailable for this MTProto client.',
        501,
        'UNSUPPORTED_OPERATION',
      );
    }
    try {
      return await withTimeout(client.inspectCommunity(params.target), creds.timeoutMs);
    } catch (err) {
      const mapped = mapTelegramMtprotoError(err);
      if (mapped.code === 'SESSION_REVOKED') {
        await this.evictClient(params.userId, params.accountId);
        await revokeTelegramAccountSession(this.conn, {
          accountId: params.accountId,
          userId: params.userId,
          actorUserId: params.userId,
          reason: 'Session revoked during community inspection',
          status: 'revoked',
        });
      }
      throw mapped;
    }
  }

  async fetchParticipantsPageWithAccount(params: {
    userId: string;
    accountId: string;
    target: string;
    filter: 'recent' | 'admins';
    offset: number;
    limit: number;
  }): Promise<MtprotoParticipantsPageResult> {
    const creds = this.getCredentials();
    const client = await this.getClientForAccount({
      userId: params.userId,
      accountId: params.accountId,
    });
    if (!client.fetchParticipantsPage) {
      throw new MtprotoServiceError(
        'Participant retrieval is unavailable for this MTProto client.',
        501,
        'UNSUPPORTED_OPERATION',
      );
    }
    try {
      return await withTimeout(
        client.fetchParticipantsPage({
          target: params.target,
          filter: params.filter,
          offset: params.offset,
          limit: params.limit,
        }),
        creds.timeoutMs,
      );
    } catch (err) {
      const mapped = mapTelegramMtprotoError(err);
      if (mapped.code === 'SESSION_REVOKED') {
        await this.evictClient(params.userId, params.accountId);
        await revokeTelegramAccountSession(this.conn, {
          accountId: params.accountId,
          userId: params.userId,
          actorUserId: params.userId,
          reason: 'Session revoked during participant retrieval',
          status: 'revoked',
        });
      }
      throw mapped;
    }
  }

  private async withAccountLock<T>(
    accountId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.accountOperationLocks.get(accountId) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const currentGate = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const chained = previous.then(() => currentGate, () => currentGate);
    this.accountOperationLocks.set(accountId, chained);

    await previous.catch(() => {
      // ignore previous failure so lock never wedges
    });

    try {
      return await operation();
    } finally {
      releaseCurrent();
      if (this.accountOperationLocks.get(accountId) === chained) {
        this.accountOperationLocks.delete(accountId);
      }
    }
  }

  async addMemberToCommunityWithAccount(params: {
    userId: string;
    accountId: string;
    target: string;
    telegramUserId: string;
  }): Promise<DirectAddMemberResult> {
    return this.withAccountLock(params.accountId, async () => {
      const creds = this.getCredentials();
      try {
        const client = await this.getClientForAccount({
          userId: params.userId,
          accountId: params.accountId,
        });
        if (!client.addMemberToCommunity) {
          throw new MtprotoServiceError(
            'Direct member addition is unavailable for this MTProto client.',
            501,
            'UNSUPPORTED_OPERATION',
          );
        }

        const res = await withTimeout(
          client.addMemberToCommunity({
            target: params.target,
            telegramUserId: params.telegramUserId,
          }),
          creds.timeoutMs,
        );

        if (res.code === 'SESSION_REVOKED') {
          await this.evictClient(params.userId, params.accountId);
          await revokeTelegramAccountSession(this.conn, {
            accountId: params.accountId,
            userId: params.userId,
            actorUserId: params.userId,
            reason: 'Session revoked during direct member addition',
            status: 'revoked',
          });
        } else if (res.outcome === 'rate_limited') {
          await updateAccountRateLimited(
            this.conn,
            params.accountId,
            params.userId,
            res.message,
          );
        } else if (res.outcome !== 'failed' && !res.fatalForCampaign) {
          await updateAccountLastConnected(this.conn, params.accountId, params.userId);
        }

        return res;
      } catch (err) {
        const classified = classifyTelegramDirectAddError(err);
        if (classified.sessionRevoked) {
          await this.evictClient(params.userId, params.accountId);
          await revokeTelegramAccountSession(this.conn, {
            accountId: params.accountId,
            userId: params.userId,
            actorUserId: params.userId,
            reason: 'Session revoked during direct member addition',
            status: 'revoked',
          });
        } else if (classified.outcome === 'rate_limited') {
          await updateAccountRateLimited(
            this.conn,
            params.accountId,
            params.userId,
            classified.message,
          );
        }
        return {
          userId: params.telegramUserId,
          outcome: classified.outcome,
          code: classified.code,
          message: classified.message,
          retryAfterSeconds: classified.retryAfterSeconds,
          pauseCampaign: classified.pauseCampaign,
          fatalForCampaign: classified.fatalForCampaign,
        };
      }
    });
  }

  async startPhoneAuthorization(params: {
    userId: string;
    phoneNumber: string;
    explicitAuthorization: boolean;
    ipAddress?: string;
  }): Promise<{
    challengeId: string;
    expiresAt: number;
    isCodeViaApp: boolean;
  }> {
    if (!params.explicitAuthorization) {
      throw new MtprotoServiceError(
        'Explicit user authorization is required before initiating Telegram authentication.',
        400,
        'AUTHORIZATION_REQUIRED',
      );
    }

    const creds = this.getCredentials();
    const client = this.clientFactory({
      sessionString: '',
      apiId: creds.apiId,
      apiHash: creds.apiHash,
      timeoutMs: creds.timeoutMs,
    });

    try {
      await withTimeout(client.connect(), creds.timeoutMs);
      const sent = await withTimeout(
        client.sendCode(
          { apiId: creds.apiId, apiHash: creds.apiHash },
          params.phoneNumber,
        ),
        creds.timeoutMs,
      );

      const tempSessionString = client.exportSessionString();
      const { challengeId, expiresAt } = await createMtprotoAuthChallenge(this.conn, {
        userId: params.userId,
        tempSessionString,
        phoneNumber: params.phoneNumber,
        phoneCodeHash: sent.phoneCodeHash,
        isCodeViaApp: sent.isCodeViaApp,
      });

      await logAudit(this.conn, {
        actorUserId: params.userId,
        action: 'mtproto_auth_challenge_started',
        resourceType: 'telegram_account',
        ipAddress: params.ipAddress,
        details: { isCodeViaApp: sent.isCodeViaApp },
      });

      return {
        challengeId,
        expiresAt,
        isCodeViaApp: sent.isCodeViaApp,
      };
    } catch (err) {
      throw mapTelegramMtprotoError(err);
    } finally {
      await this.safeCloseClient(client);
    }
  }

  async completePhoneAuthorization(params: {
    userId: string;
    challengeId: string;
    code: string;
    confirmAccountLink: boolean;
    ipAddress?: string;
  }): Promise<SafeTelegramAccountSummary> {
    if (!params.confirmAccountLink) {
      throw new MtprotoServiceError(
        'Explicit user confirmation is required before linking a Telegram account.',
        400,
        'CONFIRMATION_REQUIRED',
      );
    }

    const creds = this.getCredentials();
    const challenge = await consumeMtprotoAuthChallenge(this.conn, {
      challengeId: params.challengeId,
      userId: params.userId,
    });

    const client = this.clientFactory({
      sessionString: challenge.tempSessionString,
      apiId: creds.apiId,
      apiHash: creds.apiHash,
      timeoutMs: creds.timeoutMs,
    });

    try {
      await withTimeout(client.connect(), creds.timeoutMs);
      const profile = await withTimeout(
        client.signIn(challenge.phoneNumber, challenge.phoneCodeHash, params.code),
        creds.timeoutMs,
      );

      const savedSession = client.exportSessionString();
      if (!savedSession) {
        throw new MtprotoServiceError(
          'Telegram did not return an exportable MTProto session string.',
          502,
          'EMPTY_SESSION',
        );
      }

      return await saveEncryptedTelegramAccount(this.conn, {
        userId: params.userId,
        rawSessionString: savedSession,
        telegramUserId: profile.telegramUserId || null,
        ipAddress: params.ipAddress,
      });
    } catch (err) {
      throw mapTelegramMtprotoError(err);
    } finally {
      await this.safeCloseClient(client);
    }
  }

  async verifyAccountConnection(params: {
    userId: string;
    accountId: string;
    ipAddress?: string;
  }): Promise<SafeTelegramAccountSummary> {
    const creds = this.getCredentials();
    const client = await this.getClientForAccount({
      userId: params.userId,
      accountId: params.accountId,
    });

    try {
      const profile = await withTimeout(client.getSelfProfile(), creds.timeoutMs);
      const updated = await updateAccountLastConnected(
        this.conn,
        params.accountId,
        params.userId,
        profile,
      );
      if (!updated) {
        throw new MtprotoServiceError('Telegram account record not found.', 404);
      }

      await logAudit(this.conn, {
        actorUserId: params.userId,
        action: 'mtproto_connection_verified',
        resourceType: 'telegram_account',
        resourceId: params.accountId,
        ipAddress: params.ipAddress,
      });

      return updated;
    } catch (err) {
      const mapped = mapTelegramMtprotoError(err);
      if (mapped.code === 'SESSION_REVOKED') {
        await this.evictClient(params.userId, params.accountId);
        await revokeTelegramAccountSession(this.conn, {
          accountId: params.accountId,
          userId: params.userId,
          actorUserId: params.userId,
          reason: 'Session revoked remotely on Telegram',
          status: 'revoked',
          ipAddress: params.ipAddress,
        });
      } else {
        await recordAccountConnectionError(
          this.conn,
          params.accountId,
          params.userId,
          mapped.message,
        );
      }
      throw mapped;
    }
  }

  async revokeAccount(params: {
    accountId: string;
    userId?: string;
    actorUserId: string;
    reason: string;
    ipAddress?: string;
  }): Promise<boolean> {
    if (params.userId) {
      await this.evictClient(params.userId, params.accountId);
    } else {
      for (const [k, client] of Array.from(this.activeClients.entries())) {
        if (k.endsWith(`:${params.accountId}`)) {
          this.activeClients.delete(k);
          await this.safeCloseClient(client);
        }
      }
    }

    return await revokeTelegramAccountSession(this.conn, {
      accountId: params.accountId,
      userId: params.userId,
      actorUserId: params.actorUserId,
      reason: params.reason,
      status: 'revoked',
      ipAddress: params.ipAddress,
    });
  }

  async disconnectAccount(params: {
    userId: string;
    accountId: string;
    ipAddress?: string;
  }): Promise<boolean> {
    const key = this.cacheKey(params.userId, params.accountId);
    const active = this.activeClients.get(key);
    this.activeClients.delete(key);

    if (active) {
      try {
        await withTimeout(active.logOut(), 4000);
      } catch {
        // Proceed with local session purge even if remote logOut fails
      }
      await this.safeCloseClient(active);
    } else {
      try {
        const creds = this.getCredentials();
        const { sessionString } = await getAuthorizedDecryptedSession(this.conn, {
          userId: params.userId,
          accountId: params.accountId,
        });
        const temp = this.clientFactory({
          sessionString,
          apiId: creds.apiId,
          apiHash: creds.apiHash,
          timeoutMs: Math.min(creds.timeoutMs, 4000),
        });
        try {
          await withTimeout(temp.connect(), 3000);
          await withTimeout(temp.logOut(), 3000);
        } catch {
          // ignore network errors when scrubbing local session
        } finally {
          await this.safeCloseClient(temp);
        }
      } catch {
        // Already revoked/expired or MTProto env unconfigured; still purge DB record cleanly
      }
    }

    return await deleteAndScrubTelegramAccount(this.conn, {
      accountId: params.accountId,
      userId: params.userId,
      ipAddress: params.ipAddress,
    });
  }
}

let sharedMtprotoManager: MtprotoClientManager | null = null;

export function getMtprotoManager(conn: DatabaseConnection): MtprotoClientManager {
  if (!sharedMtprotoManager) {
    sharedMtprotoManager = new MtprotoClientManager(conn);
  }
  return sharedMtprotoManager;
}
