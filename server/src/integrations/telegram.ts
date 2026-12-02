import { eq } from 'drizzle-orm';
import { loadConfig } from '../config/env.ts';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import { platformSettings, telegramApiLogs } from '../database/schema.ts';
import { decryptSecret } from '../utils/crypto.ts';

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
  id: number;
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
    id: number;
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
  id: number;
  is_bot: boolean;
  first_name: string;
  username: string;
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
  administrators: Array<{
    id: string;
    username: string | null;
    firstName: string;
    status: string;
  }> | null;
}

export class TelegramServiceError extends Error {
  statusCode: number;
  retryAfterSeconds?: number;

  constructor(message: string, statusCode = 400, retryAfterSeconds?: number) {
    super(message);
    this.statusCode = statusCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function resolveTelegramCredentials(conn: DatabaseConnection): {
  botToken: string;
  webhookSecret: string;
} {
  const cfg = loadConfig();
  if (cfg.telegramBotToken) {
    return {
      botToken: cfg.telegramBotToken,
      webhookSecret: cfg.telegramWebhookSecret,
    };
  }
  const settings = conn.db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.id, 'default'))
    .get();

  const botToken = settings?.telegramBotTokenEnc
    ? decryptSecret(settings.telegramBotTokenEnc, cfg.encryptionKey)
    : '';
  const webhookSecret =
    cfg.telegramWebhookSecret ||
    (settings?.telegramWebhookSecretEnc
      ? decryptSecret(settings.telegramWebhookSecretEnc, cfg.encryptionKey)
      : '');

  return { botToken, webhookSecret };
}

export class TelegramBotClient {
  private readonly conn: DatabaseConnection;
  private readonly fetchImpl: FetchLike;
  private readonly tokenOverride?: string;

  constructor(
    conn: DatabaseConnection,
    options?: { fetchImpl?: FetchLike; botToken?: string },
  ) {
    this.conn = conn;
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.tokenOverride = options?.botToken;
  }

  private getToken(): string {
    if (this.tokenOverride) return this.tokenOverride;
    const { botToken } = resolveTelegramCredentials(this.conn);
    if (!botToken) {
      throw new TelegramServiceError(
        'Telegram Bot API is not configured. Add TELEGRAM_BOT_TOKEN in your environment or Platform Settings.',
        503,
      );
    }
    return botToken;
  }

  private async callMethod<T>(
    method: string,
    payload: Record<string, unknown> = {},
    context: { userId?: string | null; chatRef?: string | null } = {},
  ): Promise<T> {
    const token = this.getToken();
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const started = Date.now();
    let httpStatus = 0;

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      httpStatus = response.status;
      const body = (await response.json()) as TelegramApiResponse<T>;
      const durationMs = Date.now() - started;

      this.conn.db
        .insert(telegramApiLogs)
        .values({
          id: generateId('tlog'),
          userId: context.userId ?? null,
          method,
          chatRef: context.chatRef ?? null,
          ok: Boolean(body.ok),
          httpStatus,
          errorDescription: body.ok ? null : body.description || 'Unknown error',
          durationMs,
          createdAt: Date.now(),
        })
        .run();

      if (!body.ok || body.result === undefined) {
        const retryAfter = body.parameters?.retry_after;
        throw new TelegramServiceError(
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
      const message = err instanceof Error ? err.message : 'Network error calling Telegram API';
      this.conn.db
        .insert(telegramApiLogs)
        .values({
          id: generateId('tlog'),
          userId: context.userId ?? null,
          method,
          chatRef: context.chatRef ?? null,
          ok: false,
          httpStatus,
          errorDescription: message,
          durationMs: Date.now() - started,
          createdAt: Date.now(),
        })
        .run();
      throw new TelegramServiceError(message, 502);
    }
  }

  async getMe(userId?: string): Promise<TelegramBotMe> {
    return this.callMethod<TelegramBotMe>('getMe', {}, { userId });
  }

  async inspectPublicCommunity(
    username: string,
    options: { userId?: string; includeAdmins?: boolean } = {},
  ): Promise<CommunityLookupData> {
    const chat = await this.callMethod<TelegramChatResult>(
      'getChat',
      { chat_id: username },
      { userId: options.userId, chatRef: username },
    );

    if (chat.type === 'private') {
      throw new TelegramServiceError(
        'Only public channels, supergroups, or groups can be inspected.',
        400,
      );
    }

    let memberCount: number | null = null;
    try {
      memberCount = await this.callMethod<number>(
        'getChatMemberCount',
        { chat_id: chat.id },
        { userId: options.userId, chatRef: username },
      );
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
        { chat_id: chat.id, user_id: botMe.id },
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
          { chat_id: chat.id },
          { userId: options.userId, chatRef: username },
        );
        administrators = admins.map((a) => ({
          id: String(a.user.id),
          username: a.user.username ? `@${a.user.username}` : null,
          firstName: a.user.first_name,
          status: a.status,
        }));
      } catch {
        administrators = null;
      }
    }

    return {
      telegramChatId: String(chat.id),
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
    const payload: Record<string, unknown> = {
      chat_id: params.chatId,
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
      { userId: params.userId, chatRef: params.chatId },
    );
  }

  async approveJoinRequest(
    chatId: string,
    telegramUserId: number,
    userId?: string,
  ): Promise<boolean> {
    return this.callMethod<boolean>(
      'approveChatJoinRequest',
      { chat_id: chatId, user_id: telegramUserId },
      { userId, chatRef: chatId },
    );
  }

  async declineJoinRequest(
    chatId: string,
    telegramUserId: number,
    userId?: string,
  ): Promise<boolean> {
    return this.callMethod<boolean>(
      'declineChatJoinRequest',
      { chat_id: chatId, user_id: telegramUserId },
      { userId, chatRef: chatId },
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
    const token = this.getToken();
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

    const res = await this.fetchImpl(downloadUrl.toString());
    if (!res.ok) {
      throw new TelegramServiceError('Unable to retrieve Telegram profile media', 502);
    }
    const arrayBuffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    return { buffer: Buffer.from(arrayBuffer), contentType };
  }
}
