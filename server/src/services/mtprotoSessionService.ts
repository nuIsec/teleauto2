import { and, desc, eq, isNull } from 'drizzle-orm';
import { loadConfig } from '../config/env.ts';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import {
  telegramAccounts,
  telegramMtprotoChallenges,
  users,
} from '../database/schema.ts';
import { decryptSecret, encryptSecret } from '../utils/crypto.ts';
import { logAudit, logSecurityEvent } from './securityService.ts';

export type TelegramAccountStatus =
  | 'active'
  | 'revoked'
  | 'expired'
  | 'disconnected';

export interface SafeTelegramAccountSummary {
  id: string;
  userId: string;
  accountStatus: TelegramAccountStatus;
  telegramUserId: string | null;
  telegramUsername: string | null;
  telegramFirstName: string | null;
  lastConnectedAt: number | null;
  revokedAt: number | null;
  revokedReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminTelegramAccountRow extends SafeTelegramAccountSummary {
  userEmail: string;
  userName: string;
}

export class MtprotoSessionError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function getEncryptionKey(overrideKey?: string): string {
  return overrideKey || loadConfig().encryptionKey;
}

function toSafeAccount(
  row: typeof telegramAccounts.$inferSelect,
): SafeTelegramAccountSummary {
  return {
    id: row.id,
    userId: row.userId,
    accountStatus: row.accountStatus as TelegramAccountStatus,
    telegramUserId: row.telegramUserId,
    telegramUsername: row.telegramUsername,
    telegramFirstName: row.telegramFirstName,
    lastConnectedAt: row.lastConnectedAt,
    revokedAt: row.revokedAt,
    revokedReason: row.revokedReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listUserTelegramAccounts(
  conn: DatabaseConnection,
  userId: string,
): SafeTelegramAccountSummary[] {
  const rows = conn.db
    .select()
    .from(telegramAccounts)
    .where(eq(telegramAccounts.userId, userId))
    .orderBy(desc(telegramAccounts.updatedAt))
    .all();

  return rows.map(toSafeAccount);
}

export function listAdminTelegramAccounts(
  conn: DatabaseConnection,
): AdminTelegramAccountRow[] {
  const rows = conn.db
    .select({
      account: telegramAccounts,
      userEmail: users.email,
      userName: users.name,
    })
    .from(telegramAccounts)
    .innerJoin(users, eq(telegramAccounts.userId, users.id))
    .orderBy(desc(telegramAccounts.updatedAt))
    .all();

  return rows.map((r) => ({
    ...toSafeAccount(r.account),
    userEmail: r.userEmail,
    userName: r.userName,
  }));
}

export function saveEncryptedTelegramAccount(
  conn: DatabaseConnection,
  params: {
    userId: string;
    rawSessionString: string;
    telegramUserId?: string | null;
    telegramUsername?: string | null;
    telegramFirstName?: string | null;
    encryptionKey?: string;
    ipAddress?: string;
  },
): SafeTelegramAccountSummary {
  if (!params.rawSessionString.trim()) {
    throw new MtprotoSessionError('Cannot persist an empty Telegram session.', 400);
  }

  const key = getEncryptionKey(params.encryptionKey);
  const encryptedSession = encryptSecret(params.rawSessionString, key);
  const now = Date.now();

  // Revoke any previous active sessions for the same Telegram account or user to prevent stale duplicates
  conn.db
    .update(telegramAccounts)
    .set({
      accountStatus: 'revoked',
      encryptedSession: '',
      revokedAt: now,
      revokedReason: 'Replaced by a newer authorized session',
      updatedAt: now,
    })
    .where(
      and(
        eq(telegramAccounts.userId, params.userId),
        eq(telegramAccounts.accountStatus, 'active'),
      ),
    )
    .run();

  const id = generateId('tga');
  conn.db
    .insert(telegramAccounts)
    .values({
      id,
      userId: params.userId,
      encryptedSession,
      accountStatus: 'active',
      telegramUserId: params.telegramUserId ?? null,
      telegramUsername: params.telegramUsername ?? null,
      telegramFirstName: params.telegramFirstName ?? null,
      lastConnectedAt: now,
      revokedAt: null,
      revokedReason: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  logAudit(conn, {
    actorUserId: params.userId,
    action: 'mtproto_account_linked',
    resourceType: 'telegram_account',
    resourceId: id,
    ipAddress: params.ipAddress,
    details: {
      telegramUserId: params.telegramUserId ?? null,
      telegramUsername: params.telegramUsername ?? null,
    },
  });

  const saved = conn.db
    .select()
    .from(telegramAccounts)
    .where(eq(telegramAccounts.id, id))
    .get();
  if (!saved) {
    throw new MtprotoSessionError('Failed to persist Telegram account record.', 500);
  }
  return toSafeAccount(saved);
}

export function getAuthorizedDecryptedSession(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId: string;
    encryptionKey?: string;
  },
): {
  account: SafeTelegramAccountSummary;
  sessionString: string;
} {
  // Enforce strict userId ownership check at query level to block cross-user access
  const row = conn.db
    .select()
    .from(telegramAccounts)
    .where(
      and(
        eq(telegramAccounts.id, params.accountId),
        eq(telegramAccounts.userId, params.userId),
      ),
    )
    .get();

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

  const key = getEncryptionKey(params.encryptionKey);
  let sessionString = '';
  try {
    sessionString = decryptSecret(row.encryptedSession, key);
  } catch {
    throw new MtprotoSessionError(
      'Stored Telegram session could not be decrypted with the current server encryption key.',
      500,
    );
  }

  if (!sessionString) {
    throw new MtprotoSessionError(
      'Stored Telegram session payload is invalid.',
      500,
    );
  }

  return {
    account: toSafeAccount(row),
    sessionString,
  };
}

export function updateAccountLastConnected(
  conn: DatabaseConnection,
  accountId: string,
  userId: string,
  profile?: {
    telegramUserId?: string | null;
    telegramUsername?: string | null;
    telegramFirstName?: string | null;
  },
): SafeTelegramAccountSummary | null {
  const now = Date.now();
  const res = conn.db
    .update(telegramAccounts)
    .set({
      lastConnectedAt: now,
      updatedAt: now,
      ...(profile?.telegramUserId !== undefined
        ? { telegramUserId: profile.telegramUserId }
        : {}),
      ...(profile?.telegramUsername !== undefined
        ? { telegramUsername: profile.telegramUsername }
        : {}),
      ...(profile?.telegramFirstName !== undefined
        ? { telegramFirstName: profile.telegramFirstName }
        : {}),
    })
    .where(
      and(
        eq(telegramAccounts.id, accountId),
        eq(telegramAccounts.userId, userId),
      ),
    )
    .run();

  if (res.changes === 0) return null;
  const updated = conn.db
    .select()
    .from(telegramAccounts)
    .where(eq(telegramAccounts.id, accountId))
    .get();
  return updated ? toSafeAccount(updated) : null;
}

export function revokeTelegramAccountSession(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId?: string;
    actorUserId: string;
    reason: string;
    status?: 'revoked' | 'expired';
    ipAddress?: string;
  },
): boolean {
  const now = Date.now();
  const targetStatus = params.status ?? 'revoked';
  const condition = params.userId
    ? and(
        eq(telegramAccounts.id, params.accountId),
        eq(telegramAccounts.userId, params.userId),
      )
    : eq(telegramAccounts.id, params.accountId);

  const existing = conn.db
    .select({ id: telegramAccounts.id, userId: telegramAccounts.userId })
    .from(telegramAccounts)
    .where(condition)
    .get();

  if (!existing) {
    return false;
  }

  // Scrub encrypted session material upon revocation
  conn.db
    .update(telegramAccounts)
    .set({
      accountStatus: targetStatus,
      encryptedSession: '',
      revokedAt: now,
      revokedReason: params.reason,
      updatedAt: now,
    })
    .where(eq(telegramAccounts.id, existing.id))
    .run();

  logAudit(conn, {
    actorUserId: params.actorUserId,
    action: `mtproto_session_${targetStatus}`,
    resourceType: 'telegram_account',
    resourceId: existing.id,
    ipAddress: params.ipAddress,
    details: {
      targetUserId: existing.userId,
      reason: params.reason,
    },
  });

  logSecurityEvent(conn, {
    eventType: `mtproto_session_${targetStatus}`,
    severity: targetStatus === 'revoked' ? 'warning' : 'info',
    ipAddress: params.ipAddress,
    userId: existing.userId,
    details: { accountId: existing.id, reason: params.reason },
  });

  return true;
}

export function deleteAndScrubTelegramAccount(
  conn: DatabaseConnection,
  params: {
    accountId: string;
    userId: string;
    ipAddress?: string;
  },
): boolean {
  const existing = conn.db
    .select({ id: telegramAccounts.id, userId: telegramAccounts.userId })
    .from(telegramAccounts)
    .where(
      and(
        eq(telegramAccounts.id, params.accountId),
        eq(telegramAccounts.userId, params.userId),
      ),
    )
    .get();

  if (!existing) {
    return false;
  }

  // Overwrite session bytes before deleting row, and clear any lingering auth challenges
  conn.db
    .update(telegramAccounts)
    .set({
      encryptedSession: '',
      accountStatus: 'disconnected',
      updatedAt: Date.now(),
    })
    .where(eq(telegramAccounts.id, existing.id))
    .run();

  conn.db
    .delete(telegramAccounts)
    .where(eq(telegramAccounts.id, existing.id))
    .run();

  conn.db
    .delete(telegramMtprotoChallenges)
    .where(eq(telegramMtprotoChallenges.userId, params.userId))
    .run();

  logAudit(conn, {
    actorUserId: params.userId,
    action: 'mtproto_account_disconnected',
    resourceType: 'telegram_account',
    resourceId: existing.id,
    ipAddress: params.ipAddress,
  });

  return true;
}

export function createMtprotoAuthChallenge(
  conn: DatabaseConnection,
  params: {
    userId: string;
    tempSessionString: string;
    phoneNumber: string;
    phoneCodeHash: string;
    isCodeViaApp: boolean;
    ttlMs?: number;
    encryptionKey?: string;
  },
): { challengeId: string; expiresAt: number } {
  const key = getEncryptionKey(params.encryptionKey);
  const now = Date.now();
  const expiresAt = now + (params.ttlMs ?? 5 * 60 * 1000);
  const challengeId = generateId('mtc');

  // Purge any previous challenges belonging to this user
  conn.db
    .delete(telegramMtprotoChallenges)
    .where(eq(telegramMtprotoChallenges.userId, params.userId))
    .run();

  const encryptedTempSession = encryptSecret(params.tempSessionString, key);
  const encryptedPhoneHashPayload = encryptSecret(
    JSON.stringify({
      phoneNumber: params.phoneNumber,
      phoneCodeHash: params.phoneCodeHash,
    }),
    key,
  );

  conn.db
    .insert(telegramMtprotoChallenges)
    .values({
      id: challengeId,
      userId: params.userId,
      encryptedTempSession,
      encryptedPhoneHashPayload,
      isCodeViaApp: params.isCodeViaApp,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    })
    .run();

  return { challengeId, expiresAt };
}

export function consumeMtprotoAuthChallenge(
  conn: DatabaseConnection,
  params: {
    challengeId: string;
    userId: string;
    encryptionKey?: string;
  },
): {
  tempSessionString: string;
  phoneNumber: string;
  phoneCodeHash: string;
} {
  const now = Date.now();
  const row = conn.db
    .select()
    .from(telegramMtprotoChallenges)
    .where(
      and(
        eq(telegramMtprotoChallenges.id, params.challengeId),
        eq(telegramMtprotoChallenges.userId, params.userId),
        isNull(telegramMtprotoChallenges.consumedAt),
      ),
    )
    .get();

  if (!row) {
    throw new MtprotoSessionError(
      'Verification challenge not found, already used, or unauthorized.',
      404,
    );
  }

  if (row.expiresAt <= now) {
    conn.db
      .delete(telegramMtprotoChallenges)
      .where(eq(telegramMtprotoChallenges.id, row.id))
      .run();
    throw new MtprotoSessionError(
      'Verification challenge expired. Start authorization again.',
      410,
    );
  }

  // Mark consumed atomically so challenge cannot be replayed
  const mark = conn.db
    .update(telegramMtprotoChallenges)
    .set({ consumedAt: now })
    .where(
      and(
        eq(telegramMtprotoChallenges.id, row.id),
        isNull(telegramMtprotoChallenges.consumedAt),
      ),
    )
    .run();

  if (mark.changes === 0) {
    throw new MtprotoSessionError('Verification challenge already consumed.', 409);
  }

  const key = getEncryptionKey(params.encryptionKey);
  const tempSessionString = row.encryptedTempSession
    ? decryptSecret(row.encryptedTempSession, key)
    : '';
  const payloadRaw = decryptSecret(row.encryptedPhoneHashPayload, key);
  const parsed = JSON.parse(payloadRaw) as {
    phoneNumber: string;
    phoneCodeHash: string;
  };

  // Delete challenge record immediately after extracting into memory
  conn.db
    .delete(telegramMtprotoChallenges)
    .where(eq(telegramMtprotoChallenges.id, row.id))
    .run();

  return {
    tempSessionString,
    phoneNumber: parsed.phoneNumber,
    phoneCodeHash: parsed.phoneCodeHash,
  };
}
