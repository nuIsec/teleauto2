import { and, eq, isNull } from 'drizzle-orm';
import { loadConfig, type EncryptionKeyEntry } from '../../config/env.ts';
import {
  generateId,
  getAffectedRows,
  type DatabaseConnection,
} from '../../database/index.ts';
import { telegramMtprotoChallenges } from '../../database/schema.ts';
import {
  TelegramAccountRepository,
  type AdminTelegramAccountRow,
  type SafeTelegramAccountSummary,
  type TelegramAccountStatus,
  type TelegramConnectionStatus,
} from '../../repositories/telegramAccountRepository.ts';
import { decryptSecretWithMeta, encryptSecret } from '../../utils/crypto.ts';
import { redactSensitiveText } from '../../utils/errors.ts';
import { logAudit, logSecurityEvent } from '../securityService.ts';

export type {
  AdminTelegramAccountRow,
  SafeTelegramAccountSummary,
  TelegramAccountStatus,
  TelegramConnectionStatus,
};

export class MtprotoSessionError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(redactSensitiveText(message));
    this.statusCode = statusCode;
  }
}

function getKeyring(override?: {
  encryptionKey?: string;
  encryptionKeyId?: string;
  previousKeys?: Array<string | EncryptionKeyEntry>;
}) {
  const cfg = loadConfig();
  if (override?.encryptionKey) {
    return {
      key: override.encryptionKey,
      keyId: override.encryptionKeyId,
      previousKeys: override.previousKeys ?? cfg.encryptionPreviousKeys,
      usingServerConfig: false,
    };
  }
  return {
    key: cfg.encryptionKey,
    keyId: cfg.encryptionKeyId,
    previousKeys: override?.previousKeys ?? cfg.encryptionPreviousKeys,
    usingServerConfig: true,
  };
}

export async function listUserTelegramAccounts(
  conn: DatabaseConnection,
  userId: string,
): Promise<SafeTelegramAccountSummary[]> {
  return new TelegramAccountRepository(conn).listByUser(userId);
}

export async function findActiveUserTelegramAccount(
  conn: DatabaseConnection,
  userId: string,
): Promise<SafeTelegramAccountSummary | null> {
  return new TelegramAccountRepository(conn).findActiveByUser(userId);
}

export async function listAdminTelegramAccounts(
  conn: DatabaseConnection,
): Promise<AdminTelegramAccountRow[]> {
  return new TelegramAccountRepository(conn).listAllForAdmin();
}

export async function saveEncryptedTelegramAccount(
  conn: DatabaseConnection,
  params: {
    userId: string;
    rawSessionString: string;
    telegramUserId?: string | null;
    telegramUsername?: string | null;
    telegramFirstName?: string | null;
    encryptionKey?: string;
    encryptionKeyId?: string;
    ipAddress?: string;
  },
): Promise<SafeTelegramAccountSummary> {
  if (!params.rawSessionString.trim()) {
    throw new MtprotoSessionError('Cannot persist an empty Telegram session.', 400);
  }

  const keyring = getKeyring({
    encryptionKey: params.encryptionKey,
    encryptionKeyId: params.encryptionKeyId,
  });
  const encryptedSession = encryptSecret(
    params.rawSessionString,
    keyring.key,
    keyring.keyId,
  );
  const repo = new TelegramAccountRepository(conn);
  const saved = await repo.createReplacingActive({
    userId: params.userId,
    encryptedSession,
    telegramUserId: params.telegramUserId ?? null,
    telegramUsername: null,
    telegramFirstName: null,
  });

  if (!saved) {
    throw new MtprotoSessionError('Failed to persist Telegram account record.', 500);
  }

  await logAudit(conn, {
    actorUserId: params.userId,
    action: 'mtproto_account_linked',
    resourceType: 'telegram_account',
    resourceId: saved.id,
    ipAddress: params.ipAddress,
    details: {
      telegramUserId: params.telegramUserId ?? null,
    },
  });

  return saved;
}

export async function getAuthorizedDecryptedSession(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId: string;
    encryptionKey?: string;
    encryptionKeyId?: string;
    previousKeys?: Array<string | EncryptionKeyEntry>;
  },
): Promise<{
  account: SafeTelegramAccountSummary;
  sessionString: string;
}> {
  const repo = new TelegramAccountRepository(conn);
  const row = await repo.findRawOwnedAccount(params.accountId, params.userId);

  if (!row) {
    throw new MtprotoSessionError(
      'Telegram account not found or access denied.',
      404,
    );
  }

  if (row.accountStatus === 'revoked') {
    throw new MtprotoSessionError(
      'This Telegram session has been revoked. Please reconnect explicitly.',
      403,
    );
  }
  if (row.accountStatus === 'expired') {
    throw new MtprotoSessionError(
      'This Telegram session has expired. Please authorize again.',
      403,
    );
  }
  if (row.accountStatus !== 'active' || !row.encryptedSession) {
    throw new MtprotoSessionError(
      'Telegram account is disconnected.',
      403,
    );
  }

  const keyring = getKeyring({
    encryptionKey: params.encryptionKey,
    encryptionKeyId: params.encryptionKeyId,
    previousKeys: params.previousKeys,
  });

  let decrypted;
  try {
    decrypted = decryptSecretWithMeta(row.encryptedSession, keyring.key, {
      primaryKeyId: keyring.keyId,
      previousKeys: keyring.previousKeys,
    });
  } catch {
    await repo.updateConnectionValidation({
      accountId: row.id,
      userId: params.userId,
      connectionStatus: 'error',
      lastError: 'Session decryption failed under current encryption key.',
    });
    throw new MtprotoSessionError(
      'Stored Telegram session could not be decrypted with the current server encryption key.',
      500,
    );
  }

  const sessionString = decrypted.plaintext;
  if (!sessionString) {
    await repo.updateConnectionValidation({
      accountId: row.id,
      userId: params.userId,
      connectionStatus: 'error',
      lastError: 'Stored Telegram session payload is invalid.',
    });
    throw new MtprotoSessionError(
      'Stored Telegram session payload is invalid.',
      500,
    );
  }

  // Upgrade legacy v1 payloads or rotated previous-key ciphertexts onto the active key
  if (decrypted.needsReencryption) {
    try {
      const upgraded = encryptSecret(sessionString, keyring.key, keyring.keyId);
      await repo.updateEncryptedSession({
        accountId: row.id,
        userId: params.userId,
        encryptedSession: upgraded,
      });
    } catch {
      // Non-fatal: active decrypted session can still proceed safely
    }
  }

  const [safeSummary] = (await repo.listByUser(params.userId)).filter(
    (a) => a.id === row.id,
  );

  return {
    account: safeSummary!,
    sessionString,
  };
}

export async function updateAccountLastConnected(
  conn: DatabaseConnection,
  accountId: string,
  userId: string,
  profile?: {
    telegramUserId?: string | null;
    telegramUsername?: string | null;
    telegramFirstName?: string | null;
  },
): Promise<SafeTelegramAccountSummary | null> {
  return new TelegramAccountRepository(conn).updateConnectionValidation({
    accountId,
    userId,
    connectionStatus: 'connected',
    lastError: null,
    profile: profile?.telegramUserId !== undefined
      ? { telegramUserId: profile.telegramUserId }
      : undefined,
  });
}

export async function recordAccountConnectionError(
  conn: DatabaseConnection,
  accountId: string,
  userId: string,
  errorMessage: string,
): Promise<void> {
  await new TelegramAccountRepository(conn).updateConnectionValidation({
    accountId,
    userId,
    connectionStatus: 'error',
    lastError: redactSensitiveText(errorMessage),
  });
}

export async function updateAccountRateLimited(
  conn: DatabaseConnection,
  accountId: string,
  userId: string,
  errorMessage: string,
): Promise<void> {
  await new TelegramAccountRepository(conn).updateConnectionValidation({
    accountId,
    userId,
    connectionStatus: 'rate_limited',
    lastError: redactSensitiveText(errorMessage),
  });
}

export async function revokeTelegramAccountSession(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId?: string;
    actorUserId: string;
    reason: string;
    status?: 'revoked' | 'expired';
    ipAddress?: string;
  },
): Promise<boolean> {
  const targetStatus = params.status ?? 'revoked';
  const safeReason = redactSensitiveText(params.reason);
  const existing = await new TelegramAccountRepository(conn).revokeAccount({
    accountId: params.accountId,
    userId: params.userId,
    status: targetStatus,
    reason: safeReason,
  });

  if (!existing) {
    return false;
  }

  await logAudit(conn, {
    actorUserId: params.actorUserId,
    action: `mtproto_session_${targetStatus}`,
    resourceType: 'telegram_account',
    resourceId: existing.id,
    ipAddress: params.ipAddress,
    details: {
      targetUserId: existing.userId,
      reason: safeReason,
    },
  });

  await logSecurityEvent(conn, {
    eventType: `mtproto_session_${targetStatus}`,
    severity: targetStatus === 'revoked' ? 'warning' : 'info',
    ipAddress: params.ipAddress,
    userId: existing.userId,
    details: { accountId: existing.id, reason: safeReason },
  });

  return true;
}

export async function deleteAndScrubTelegramAccount(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId: string;
    ipAddress?: string;
  },
): Promise<boolean> {
  const existing = await new TelegramAccountRepository(conn).deleteAndScrub({
    accountId: params.accountId,
    userId: params.userId,
  });

  if (!existing) {
    return false;
  }

  await logAudit(conn, {
    actorUserId: params.userId,
    action: 'mtproto_account_disconnected',
    resourceType: 'telegram_account',
    resourceId: existing.id,
    ipAddress: params.ipAddress,
  });

  return true;
}

export async function createMtprotoAuthChallenge(
  conn: DatabaseConnection,
  params: {
    userId: string;
    tempSessionString: string;
    phoneNumber: string;
    phoneCodeHash: string;
    isCodeViaApp: boolean;
    ttlMs?: number;
    encryptionKey?: string;
    encryptionKeyId?: string;
  },
): Promise<{ challengeId: string; expiresAt: number }> {
  const keyring = getKeyring({
    encryptionKey: params.encryptionKey,
    encryptionKeyId: params.encryptionKeyId,
  });
  const now = Date.now();
  const expiresAt = now + (params.ttlMs ?? 5 * 60 * 1000);
  const challengeId = generateId('mtc');

  await conn.db
    .delete(telegramMtprotoChallenges)
    .where(eq(telegramMtprotoChallenges.userId, params.userId));

  const encryptedTempSession = encryptSecret(
    params.tempSessionString,
    keyring.key,
    keyring.keyId,
  );
  const encryptedPhoneHashPayload = encryptSecret(
    JSON.stringify({
      phoneNumber: params.phoneNumber,
      phoneCodeHash: params.phoneCodeHash,
    }),
    keyring.key,
    keyring.keyId,
  );

  await conn.db.insert(telegramMtprotoChallenges).values({
    id: challengeId,
    userId: params.userId,
    encryptedTempSession,
    encryptedPhoneHashPayload,
    isCodeViaApp: params.isCodeViaApp,
    expiresAt,
    consumedAt: null,
    createdAt: now,
  });

  return { challengeId, expiresAt };
}

export async function consumeMtprotoAuthChallenge(
  conn: DatabaseConnection,
  params: {
    challengeId: string;
    userId: string;
    encryptionKey?: string;
    encryptionKeyId?: string;
    previousKeys?: Array<string | EncryptionKeyEntry>;
  },
): Promise<{
  tempSessionString: string;
  phoneNumber: string;
  phoneCodeHash: string;
}> {
  const now = Date.now();
  const [row] = await conn.db
    .select()
    .from(telegramMtprotoChallenges)
    .where(
      and(
        eq(telegramMtprotoChallenges.id, params.challengeId),
        eq(telegramMtprotoChallenges.userId, params.userId),
        isNull(telegramMtprotoChallenges.consumedAt),
      ),
    )
    .limit(1);

  if (!row) {
    throw new MtprotoSessionError(
      'Verification challenge not found, already used, or unauthorized.',
      404,
    );
  }

  if (row.expiresAt <= now) {
    await conn.db
      .delete(telegramMtprotoChallenges)
      .where(eq(telegramMtprotoChallenges.id, row.id));
    throw new MtprotoSessionError(
      'Verification challenge expired. Start authorization again.',
      410,
    );
  }

  const mark = await conn.db
    .update(telegramMtprotoChallenges)
    .set({ consumedAt: now })
    .where(
      and(
        eq(telegramMtprotoChallenges.id, row.id),
        isNull(telegramMtprotoChallenges.consumedAt),
      ),
    );

  if (getAffectedRows(mark) === 0) {
    throw new MtprotoSessionError('Verification challenge already consumed.', 409);
  }

  const keyring = getKeyring({
    encryptionKey: params.encryptionKey,
    encryptionKeyId: params.encryptionKeyId,
    previousKeys: params.previousKeys,
  });

  let tempSessionString = '';
  let parsed: { phoneNumber: string; phoneCodeHash: string };
  try {
    tempSessionString = row.encryptedTempSession
      ? decryptSecretWithMeta(row.encryptedTempSession, keyring.key, {
          primaryKeyId: keyring.keyId,
          previousKeys: keyring.previousKeys,
        }).plaintext
      : '';
    const payloadRaw = decryptSecretWithMeta(
      row.encryptedPhoneHashPayload,
      keyring.key,
      {
        primaryKeyId: keyring.keyId,
        previousKeys: keyring.previousKeys,
      },
    ).plaintext;
    parsed = JSON.parse(payloadRaw) as {
      phoneNumber: string;
      phoneCodeHash: string;
    };
  } catch {
    await conn.db
      .delete(telegramMtprotoChallenges)
      .where(eq(telegramMtprotoChallenges.id, row.id));
    throw new MtprotoSessionError(
      'Verification challenge could not be decrypted. Start authorization again.',
      500,
    );
  }

  await conn.db
    .delete(telegramMtprotoChallenges)
    .where(eq(telegramMtprotoChallenges.id, row.id));

  return {
    tempSessionString,
    phoneNumber: parsed.phoneNumber,
    phoneCodeHash: parsed.phoneCodeHash,
  };
}
