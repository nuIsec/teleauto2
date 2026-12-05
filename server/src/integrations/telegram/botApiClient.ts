import { eq } from 'drizzle-orm';
import { loadConfig } from '../../config/env.ts';
import { generateId, type DatabaseConnection } from '../../database/index.ts';
import { platformSettings, telegramApiLogs } from '../../database/schema.ts';
import { decryptSecret } from '../../utils/crypto.ts';
import { redactSensitiveText } from '../../utils/errors.ts';
import {
  normalizeTelegramChatId,
  normalizeTelegramUserId,
  parseJsonPreservingLargeIds,
} from '../../utils/telegramId.ts';
import {
  mapBotApiError,
  TelegramServiceError,
} from './telegramErrors.ts';
import { resolveTelegramCommunityTarget } from './telegramEntityResolver.ts';

export type FetchLike = typeof fetch;

export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: {
    retry_after?: number;
  };
}

export interface TelegramChatResult {
  id: number | string;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  description?: string;
  photo?: {
    small_file_id: string;
    big_file_id: string;
  };
}

export interface TelegramChatMember {
  status: string;
  user: {
    id: number | string;
    is_bot: boolean;
    first_name: string;
    last_name?: string;
    username?: string;
  };
  can_invite_users?: boolean;
}

export interface TelegramInviteLinkResult {
  invite_link: string;
  name?: string;
  creates_join_request?: boolean;
  expire_date?: number;
  member_limit?: number;
}

export interface TelegramBotMe {
  id: number | string;
  is_bot: boolean;
  first_name: string;
  username: string;
}

export interface CommunityAdministratorRecord {
  id: string;
  status: string;
}

export interface CommunityLookupData {
  telegramChatId: string;
  username: string;
  title: string;
  type: 'channel' | 'supergroup' | 'group';
  description: string | null;
  memberCount: number | null;
  photoFileId: string | null;
  botIsAdmin: boolean;
  canInviteUsers: boolean;
  administrators: CommunityAdministratorRecord[] | null;
}

export async function resolveTelegramCredentials(
  conn: DatabaseConnection,
): Promise<{
  botToken: string;
  webhookSecret: string;
}> {
  const cfg = loadConfig();
  if (cfg.telegramBotToken) {
    return {
      botToken: cfg.telegramBotToken,
      webhookSecret: cfg.telegramWebhookSecret,
    };
  }
  const [settings] = await conn.db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.id, 'default'))
    .limit(1);

  const decryptOptions = {
    primaryKeyId: cfg.encryptionKeyId,
    previousKeys: cfg.encryptionPreviousKeys,
  };

  let botToken = '';
  if (settings?.telegramBotTokenEnc) {
    try {
      botToken = decryptSecret(
        settings.telegramBotTokenEnc,
        cfg.encryptionKey,
        decryptOptions,
      );
    } catch {
      throw new TelegramServiceError(
        'Stored Telegram Bot API token could not be decrypted with the active server encryption key.',
        500,
        undefined,
        'BOT_TOKEN_DECRYPTION_FAILED',
      );
    }
  }

  let webhookSecret = cfg.telegramWebhookSecret;
  if (!webhookSecret && settings?.telegramWebhookSecretEnc) {
    try {
      webhookSecret = decryptSecret(
        settings.telegramWebhookSecretEnc,
        cfg.encryptionKey,
        decryptOptions,
      );
    } catch {
      webhookSecret = '';
    }
  }

  return { botToken, webhookSecret };
}

export class TelegramBotClient {
  private readonly conn: DatabaseConnection;
  private readonly fetchImpl: FetchLike;
  private readonly tokenOverride?: string;
  private readonly requestTimeoutMs: number;

  constructor(
    conn: DatabaseConnection,
    options?: {
      fetchImpl?: FetchLike;
      botToken?: string;
      requestTimeoutMs?: number;
    },
  ) {
    this.conn = conn;
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.tokenOverride = options?.botToken;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? 12000;
  }

  private async getToken(): Promise<string> {
    if (this.tokenOverride) return this.tokenOverride;
    const { botToken } = await resolveTelegramCredentials(this.conn);
    if (!botToken) {
      throw new TelegramServiceError(
        'Telegram Bot API is not configured. Add TELEGRAM_BOT_TOKEN in your environment or Platform Settings.',
        503,
        undefined,
        'BOT_API_NOT_CONFIGURED',
      );
    }
    return botToken;
  }

  private async callMethod<T>(
    method: string,
    payload: Record<string, unknown> = {},
    context: { userId?: string | null; chatRef?: string | null } = {},
  ): Promise<T> {
    const token = await this.getToken();
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const started = Date.now();
    let httpStatus = 0;

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
      httpStatus = response.status;
      const rawText = await response.text();
      const body = parseJsonPreservingLargeIds<TelegramApiResponse<T>>(rawText);
      const durationMs = Date.now() - started;

      await this.conn.db.insert(telegramApiLogs).values({
        id: generateId('tlog'),
        userId: context.userId ?? null,
        method,
        chatRef: context.chatRef ?? null,
        ok: Boolean(body.ok),
        httpStatus,
        errorDescription: body.ok
          ? null
          : redactSensitiveText(body.description || 'Unknown error'),
        durationMs,
        createdAt: Date.now(),
      });

      if (!body.ok || body.result === undefined) {
        const retryAfter = body.parameters?.retry_after;
        throw mapBotApiError(
          body.description || `Telegram API ${method} failed`,
          httpStatus >= 400 ? httpStatus : 400,
          retryAfter,
        );
      }

      return body.result;
    } catch (err) {
      if (err instanceof TelegramServiceError) {
        throw err;
      }
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      const rawMessage = isTimeout
        ? 'Telegram Bot API request timed out.'
        : err instanceof Error
          ? err.message
          : 'Network error calling Telegram API';
      const safeMessage = redactSensitiveText(rawMessage);

      await this.conn.db.insert(telegramApiLogs).values({
        id: generateId('tlog'),
        userId: context.userId ?? null,
        method,
        chatRef: context.chatRef ?? null,
        ok: false,
        httpStatus,
        errorDescription: safeMessage,
        durationMs: Date.now() - started,
        createdAt: Date.now(),
      });
      throw new TelegramServiceError(
        safeMessage,
        isTimeout ? 504 : 502,
        undefined,
        isTimeout ? 'TELEGRAM_TIMEOUT' : 'TELEGRAM_NETWORK_ERROR',
        true,
      );
    }
  }

  async getMe(userId?: string): Promise<TelegramBotMe> {
    return this.callMethod<TelegramBotMe>('getMe', {}, { userId });
  }

  async inspectPublicCommunity(
    rawUsername: string,
    options: { userId?: string; includeAdmins?: boolean } = {},
  ): Promise<CommunityLookupData> {
    const target = resolveTelegramCommunityTarget(rawUsername);
    const username = target.normalizedUsername;

    const chat = await this.callMethod<TelegramChatResult>(
      'getChat',
      { chat_id: username },
      { userId: options.userId, chatRef: username },
    );

    if (chat.type === 'private') {
      throw new TelegramServiceError(
        'Only public channels, supergroups, or groups can be inspected.',
        400,
        undefined,
        'UNSUPPORTED_ENTITY',
      );
    }

    const normalizedChatId = normalizeTelegramChatId(chat.id);
    if (!normalizedChatId) {
      throw new TelegramServiceError(
        'Telegram returned an invalid chat identifier.',
        502,
        undefined,
        'INVALID_CHAT_ID',
      );
    }

    let memberCount: number | null = null;
    try {
      const countRaw = await this.callMethod<number>(
        'getChatMemberCount',
        { chat_id: normalizedChatId },
        { userId: options.userId, chatRef: username },
      );
      memberCount = Number.isFinite(Number(countRaw)) ? Number(countRaw) : null;
    } catch {
      memberCount = null;
    }

    let administrators: CommunityLookupData['administrators'] = null;
    let botIsAdmin = false;
    let canInviteUsers = false;

    try {
      const botMe = await this.getMe(options.userId);
      const botMember = await this.callMethod<TelegramChatMember>(
        'getChatMember',
        { chat_id: normalizedChatId, user_id: String(botMe.id) },
        { userId: options.userId, chatRef: username },
      );
      botIsAdmin =
        botMember.status === 'administrator' || botMember.status === 'creator';
      canInviteUsers = Boolean(
        botMember.status === 'creator' || botMember.can_invite_users,
      );
    } catch {
      botIsAdmin = false;
      canInviteUsers = false;
    }

    if (options.includeAdmins) {
      try {
        const admins = await this.callMethod<TelegramChatMember[]>(
          'getChatAdministrators',
          { chat_id: normalizedChatId },
          { userId: options.userId, chatRef: username },
        );
        const normalizedAdmins: CommunityAdministratorRecord[] = [];
        for (const a of admins) {
          const safeId = normalizeTelegramUserId(a.user.id);
          if (!safeId) continue;
          normalizedAdmins.push({
            id: safeId,
            status: a.status,
          });
        }
        administrators = normalizedAdmins;
      } catch {
        administrators = null;
      }
    }

    return {
      telegramChatId: normalizedChatId,
      username: chat.username ? `@${chat.username}` : username,
      title: chat.title || username,
      type: chat.type,
      description: chat.description ?? null,
      memberCount,
      photoFileId: chat.photo?.big_file_id || chat.photo?.small_file_id || null,
      botIsAdmin,
      canInviteUsers,
      administrators,
    };
  }

  async createInviteLink(params: {
    chatId: string;
    name: string;
    createsJoinRequest: boolean;
    memberLimit?: number;
    expireDateUnix?: number;
    userId?: string;
  }): Promise<TelegramInviteLinkResult> {
    const safeChatId = normalizeTelegramChatId(params.chatId);
    if (!safeChatId) {
      throw new TelegramServiceError('Invalid chat identifier.', 400);
    }

    const payload: Record<string, unknown> = {
      chat_id: safeChatId,
      name: params.name.slice(0, 32),
      creates_join_request: params.createsJoinRequest,
    };
    if (!params.createsJoinRequest && params.memberLimit) {
      payload.member_limit = params.memberLimit;
    }
    if (params.expireDateUnix) {
      payload.expire_date = params.expireDateUnix;
    }
    return this.callMethod<TelegramInviteLinkResult>(
      'createChatInviteLink',
      payload,
      { userId: params.userId, chatRef: safeChatId },
    );
  }

  async approveJoinRequest(
    chatId: string,
    telegramUserId: string | number,
    userId?: string,
  ): Promise<boolean> {
    const safeChatId = normalizeTelegramChatId(chatId);
    const safeUserId = normalizeTelegramUserId(telegramUserId);
    if (!safeChatId || !safeUserId) {
      throw new TelegramServiceError('Invalid Telegram chat or user identifier.', 400);
    }
    return this.callMethod<boolean>(
      'approveChatJoinRequest',
      { chat_id: safeChatId, user_id: safeUserId },
      { userId, chatRef: safeChatId },
    );
  }

  async declineJoinRequest(
    chatId: string,
    telegramUserId: string | number,
    userId?: string,
  ): Promise<boolean> {
    const safeChatId = normalizeTelegramChatId(chatId);
    const safeUserId = normalizeTelegramUserId(telegramUserId);
    if (!safeChatId || !safeUserId) {
      throw new TelegramServiceError('Invalid Telegram chat or user identifier.', 400);
    }
    return this.callMethod<boolean>(
      'declineChatJoinRequest',
      { chat_id: safeChatId, user_id: safeUserId },
      { userId, chatRef: safeChatId },
    );
  }

  async setWebhook(
    webhookUrl: string,
    secretToken: string,
    userId?: string,
  ): Promise<boolean> {
    return this.callMethod<boolean>(
      'setWebhook',
      {
        url: webhookUrl,
        secret_token: secretToken,
        allowed_updates: ['chat_join_request', 'chat_member'],
      },
      { userId },
    );
  }

  async getFileBytes(
    fileId: string,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const token = await this.getToken();
    const fileInfo = await this.callMethod<{ file_path?: string }>('getFile', {
      file_id: fileId,
    });
    if (!fileInfo.file_path || fileInfo.file_path.includes('..')) {
      throw new TelegramServiceError('Invalid Telegram file path', 404);
    }

    const downloadUrl = new URL(
      `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`,
    );
    if (downloadUrl.hostname !== 'api.telegram.org') {
      throw new TelegramServiceError('Blocked non-Telegram file host', 400);
    }

    const res = await this.fetchImpl(downloadUrl.toString(), {
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new TelegramServiceError('Unable to retrieve Telegram profile media', 502);
    }
    const arrayBuffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    return { buffer: Buffer.from(arrayBuffer), contentType };
  }
}
