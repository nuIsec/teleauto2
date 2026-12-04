import { Api, Logger, TelegramClient, sessions } from 'telegram';
import {
  isValidTelegramApiHash,
  loadConfig,
  parseTelegramApiId,
} from '../config/env.ts';
import type { DatabaseConnection } from '../database/index.ts';
import {
  consumeMtprotoAuthChallenge,
  createMtprotoAuthChallenge,
  deleteAndScrubTelegramAccount,
  getAuthorizedDecryptedSession,
  MtprotoSessionError,
  revokeTelegramAccountSession,
  saveEncryptedTelegramAccount,
  updateAccountLastConnected,
  type SafeTelegramAccountSummary,
} from '../services/mtprotoSessionService.ts';
import { logAudit } from '../services/securityService.ts';

export class MtprotoServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'MTPROTO_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface MtprotoCredentials {
  apiId: number;
  apiHash: string;
  timeoutMs: number;
}

export interface MtprotoProfileInfo {
  telegramUserId: string;
  telegramUsername: string | null;
  telegramFirstName: string | null;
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

function extractErrorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const anyErr = err as { errorMessage?: string; message?: string; code?: string | number };
    if (typeof anyErr.errorMessage === 'string' && anyErr.errorMessage) {
      return anyErr.errorMessage;
    }
    if (typeof anyErr.message === 'string' && anyErr.message) {
      return anyErr.message;
    }
  }
  return 'UNKNOWN_MTPROTO_ERROR';
}

export function mapTelegramMtprotoError(err: unknown): MtprotoServiceError {
  if (err instanceof MtprotoServiceError) return err;
  if (err instanceof MtprotoSessionError) {
    return new MtprotoServiceError(err.message, err.statusCode, 'MTPROTO_SESSION_ERROR');
  }

  const raw = extractErrorCode(err);
  const upper = raw.toUpperCase();

  if (upper.includes('TIMEOUT') || upper.includes('ETIMEDOUT')) {
    return new MtprotoServiceError(
      'Telegram MTProto connection timed out. Please try again.',
      504,
      'MTPROTO_TIMEOUT',
    );
  }
  if (upper.includes('API_ID_INVALID') || upper.includes('API_ID_PUBLISHED_FLOOD')) {
    return new MtprotoServiceError(
      'Telegram rejected the configured MTProto API credentials.',
      502,
      'API_ID_INVALID',
    );
  }
  if (upper.includes('PHONE_NUMBER_INVALID')) {
    return new MtprotoServiceError(
      'The phone number format was rejected by Telegram. Use international format (e.g. +15551234567).',
      400,
      'PHONE_NUMBER_INVALID',
    );
  }
  if (upper.includes('PHONE_CODE_INVALID')) {
    return new MtprotoServiceError(
      'The verification code is invalid.',
      400,
      'PHONE_CODE_INVALID',
    );
  }
  if (upper.includes('PHONE_CODE_EXPIRED')) {
    return new MtprotoServiceError(
      'The verification code has expired. Start a new login request.',
      410,
      'PHONE_CODE_EXPIRED',
    );
  }
  if (upper.includes('SESSION_PASSWORD_NEEDED')) {
    return new MtprotoServiceError(
      'This Telegram account has Two-Step Verification enabled. Password prompts are disabled over web channels for account safety.',
      422,
      'SESSION_PASSWORD_NEEDED',
    );
  }
  if (
    upper.includes('AUTH_KEY_UNREGISTERED') ||
    upper.includes('SESSION_REVOKED') ||
    upper.includes('USER_DEACTIVATED')
  ) {
    return new MtprotoServiceError(
      'The stored Telegram MTProto session is no longer valid or was revoked.',
      401,
      'SESSION_REVOKED',
    );
  }
  if (upper.includes('FLOOD_WAIT')) {
    return new MtprotoServiceError(
      'Telegram rate-limited this request. Wait before retrying.',
      429,
      'FLOOD_WAIT',
    );
  }

  return new MtprotoServiceError(
    'Unable to complete Telegram MTProto operation.',
    502,
    'MTPROTO_RPC_ERROR',
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new MtprotoServiceError('Telegram MTProto operation timed out.', 504, 'MTPROTO_TIMEOUT'));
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
    id?: { toString(): string } | number | string;
    username?: string;
    firstName?: string;
  };
  return {
    telegramUserId: u.id !== undefined ? String(u.id) : '',
    telegramUsername: u.username ? `@${u.username}` : null,
    telegramFirstName: u.firstName || null,
  };
}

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

    // Prevent duplicate concurrent client initialization for the same account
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
        const authorized = await withTimeout(client.checkAuthorization(), creds.timeoutMs);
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

        this.activeClients.set(key, client);
        return client;
      } catch (err) {
        await this.safeCloseClient(client);
        const mapped = mapTelegramMtprotoError(err);
        if (mapped.code === 'SESSION_REVOKED') {
          await revokeTelegramAccountSession(this.conn, {
            accountId: params.accountId,
            userId: params.userId,
            actorUserId: params.userId,
            reason: 'Telegram reported revoked or unregistered auth key',
            status: 'revoked',
          });
        }
        throw mapped;
      } finally {
        this.pendingInits.delete(key);
      }
    })();

    this.pendingInits.set(key, initPromise);
    return initPromise;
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
        telegramUsername: profile.telegramUsername,
        telegramFirstName: profile.telegramFirstName,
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
      // Attempt best-effort remote logout only if credentials + session are valid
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
