import { and, desc, eq } from 'drizzle-orm';
import {
  generateId,
  getAffectedRows,
  type DatabaseConnection,
} from '../database/index.ts';
import {
  telegramAccounts,
  telegramMtprotoChallenges,
  users,
} from '../database/schema.ts';
import { redactSensitiveText } from '../utils/errors.ts';

export type TelegramAccountStatus =
  | 'active'
  | 'revoked'
  | 'expired'
  | 'disconnected';

export type TelegramConnectionStatus =
  | 'connected'
  | 'rate_limited'
  | 'revoked'
  | 'expired'
  | 'disconnected'
  | 'error'
  | 'unknown';

export interface SafeTelegramAccountSummary {
  id: string;
  userId: string;
  accountStatus: TelegramAccountStatus;
  connectionStatus: TelegramConnectionStatus;
  telegramUserId: string | null;
  lastConnectedAt: number | null;
  lastValidationAt: number | null;
  lastError: string | null;
  revokedAt: number | null;
  revokedReason: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AdminTelegramAccountRow extends SafeTelegramAccountSummary {
  userEmail: string;
  userName: string;
}

export function toSafeTelegramAccountSummary(
  row: typeof telegramAccounts.$inferSelect,
): SafeTelegramAccountSummary {
  return {
    id: row.id,
    userId: row.userId,
    accountStatus: row.accountStatus as TelegramAccountStatus,
    connectionStatus: (row.connectionStatus || 'unknown') as TelegramConnectionStatus,
    telegramUserId: row.telegramUserId,
    lastConnectedAt: row.lastConnectedAt,
    lastValidationAt: row.lastValidationAt ?? null,
    lastError: row.lastError ? redactSensitiveText(row.lastError) : null,
    revokedAt: row.revokedAt,
    revokedReason: row.revokedReason ? redactSensitiveText(row.revokedReason) : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class TelegramAccountRepository {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async listByUser(userId: string): Promise<SafeTelegramAccountSummary[]> {
    const rows = await this.conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.userId, userId))
      .orderBy(desc(telegramAccounts.updatedAt));
    return rows.map(toSafeTelegramAccountSummary);
  }

  async findActiveByUser(userId: string): Promise<SafeTelegramAccountSummary | null> {
    const [row] = await this.conn.db
      .select()
      .from(telegramAccounts)
      .where(
        and(
          eq(telegramAccounts.userId, userId),
          eq(telegramAccounts.accountStatus, 'active'),
        ),
      )
      .orderBy(desc(telegramAccounts.updatedAt))
      .limit(1);
    return row ? toSafeTelegramAccountSummary(row) : null;
  }

  async listAllForAdmin(): Promise<AdminTelegramAccountRow[]> {
    const rows = await this.conn.db
      .select({
        account: telegramAccounts,
        userEmail: users.email,
        userName: users.name,
      })
      .from(telegramAccounts)
      .innerJoin(users, eq(telegramAccounts.userId, users.id))
      .orderBy(desc(telegramAccounts.updatedAt));

    return rows.map((r) => ({
      ...toSafeTelegramAccountSummary(r.account),
      userEmail: r.userEmail,
      userName: r.userName,
    }));
  }

  async findRawOwnedAccount(
    accountId: string,
    userId: string,
  ): Promise<typeof telegramAccounts.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(telegramAccounts)
      .where(
        and(
          eq(telegramAccounts.id, accountId),
          eq(telegramAccounts.userId, userId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async createReplacingActive(params: {
    userId: string;
    encryptedSession: string;
    telegramUserId: string | null;
    telegramUsername?: string | null;
    telegramFirstName?: string | null;
  }): Promise<SafeTelegramAccountSummary | null> {
    const now = Date.now();
    const id = generateId('tga');

    await this.conn.db.transaction(async (tx) => {
      await tx
        .update(telegramAccounts)
        .set({
          accountStatus: 'revoked',
          connectionStatus: 'disconnected',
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
        );

      await tx.insert(telegramAccounts).values({
        id,
        userId: params.userId,
        encryptedSession: params.encryptedSession,
        accountStatus: 'active',
        connectionStatus: 'connected',
        telegramUserId: params.telegramUserId,
        telegramUsername: null,
        telegramFirstName: null,
        lastConnectedAt: now,
        lastValidationAt: now,
        lastError: null,
        revokedAt: null,
        revokedReason: null,
        createdAt: now,
        updatedAt: now,
      });
    });

    const [saved] = await this.conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, id))
      .limit(1);
    return saved ? toSafeTelegramAccountSummary(saved) : null;
  }

  async updateEncryptedSession(params: {
    accountId: string;
    userId: string;
    encryptedSession: string;
  }): Promise<void> {
    await this.conn.db
      .update(telegramAccounts)
      .set({
        encryptedSession: params.encryptedSession,
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(telegramAccounts.id, params.accountId),
          eq(telegramAccounts.userId, params.userId),
          eq(telegramAccounts.accountStatus, 'active'),
        ),
      );
  }

  async updateConnectionValidation(params: {
    accountId: string;
    userId: string;
    connectionStatus: TelegramConnectionStatus;
    lastError?: string | null;
    profile?: {
      telegramUserId?: string | null;
      telegramUsername?: string | null;
      telegramFirstName?: string | null;
    };
  }): Promise<SafeTelegramAccountSummary | null> {
    const now = Date.now();
    const safeError = params.lastError ? redactSensitiveText(params.lastError) : null;
    const res = await this.conn.db
      .update(telegramAccounts)
      .set({
        connectionStatus: params.connectionStatus,
        lastValidationAt: now,
        lastError: safeError,
        ...(params.connectionStatus === 'connected' ? { lastConnectedAt: now } : {}),
        ...(params.profile?.telegramUserId !== undefined
          ? { telegramUserId: params.profile.telegramUserId }
          : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(telegramAccounts.id, params.accountId),
          eq(telegramAccounts.userId, params.userId),
        ),
      );

    if (getAffectedRows(res) === 0) return null;
    const [updated] = await this.conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, params.accountId))
      .limit(1);
    return updated ? toSafeTelegramAccountSummary(updated) : null;
  }

  async revokeAccount(params: {
    accountId: string;
    userId?: string;
    status: 'revoked' | 'expired';
    reason: string;
  }): Promise<{ id: string; userId: string } | null> {
    const now = Date.now();
    const safeReason = redactSensitiveText(params.reason);
    const condition = params.userId
      ? and(
          eq(telegramAccounts.id, params.accountId),
          eq(telegramAccounts.userId, params.userId),
        )
      : eq(telegramAccounts.id, params.accountId);

    const [existing] = await this.conn.db
      .select({ id: telegramAccounts.id, userId: telegramAccounts.userId })
      .from(telegramAccounts)
      .where(condition)
      .limit(1);

    if (!existing) return null;

    await this.conn.db
      .update(telegramAccounts)
      .set({
        accountStatus: params.status,
        connectionStatus: params.status === 'expired' ? 'expired' : 'revoked',
        encryptedSession: '',
        revokedAt: now,
        revokedReason: safeReason,
        lastError: safeReason,
        lastValidationAt: now,
        updatedAt: now,
      })
      .where(eq(telegramAccounts.id, existing.id));

    return existing;
  }

  async deleteAndScrub(params: {
    accountId: string;
    userId: string;
  }): Promise<{ id: string; userId: string } | null> {
    const [existing] = await this.conn.db
      .select({ id: telegramAccounts.id, userId: telegramAccounts.userId })
      .from(telegramAccounts)
      .where(
        and(
          eq(telegramAccounts.id, params.accountId),
          eq(telegramAccounts.userId, params.userId),
        ),
      )
      .limit(1);

    if (!existing) return null;

    await this.conn.db.transaction(async (tx) => {
      await tx
        .update(telegramAccounts)
        .set({
          encryptedSession: '',
          accountStatus: 'disconnected',
          connectionStatus: 'disconnected',
          updatedAt: Date.now(),
        })
        .where(eq(telegramAccounts.id, existing.id));

      await tx
        .delete(telegramAccounts)
        .where(eq(telegramAccounts.id, existing.id));

      await tx
        .delete(telegramMtprotoChallenges)
        .where(eq(telegramMtprotoChallenges.userId, params.userId));
    });

    return existing;
  }
}
