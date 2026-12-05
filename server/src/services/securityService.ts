import { and, desc, eq, gt } from 'drizzle-orm';
import { generateId, type AppDb, type DatabaseConnection } from '../database/index.ts';
import {
  adminSettings,
  auditLogs,
  blockedIps,
  loginAttempts,
  securityEvents,
} from '../database/schema.ts';
import { normalizeIp } from '../utils/crypto.ts';
import { redactSensitiveMeta } from '../utils/errors.ts';

type DbLike = DatabaseConnection | { db: AppDb };

function resolveDb(connOrDb: DbLike | AppDb): AppDb {
  return 'db' in connOrDb ? connOrDb.db : connOrDb;
}

export async function isIpBlocked(
  conn: DatabaseConnection,
  rawIp: string,
): Promise<boolean> {
  const ip = normalizeIp(rawIp);
  const [existing] = await conn.db
    .select()
    .from(blockedIps)
    .where(and(eq(blockedIps.ipAddress, ip), eq(blockedIps.isActive, true)))
    .limit(1);
  return Boolean(existing);
}

export async function recordLoginAttempt(
  connOrDb: DbLike | AppDb,
  params: {
    email: string;
    ipAddress: string;
    attemptType: 'admin_magic_request' | 'admin_magic_verify' | 'google_oauth';
    success: boolean;
    failureReason?: string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  const db = resolveDb(connOrDb);
  const now = Date.now();
  const safeReason =
    params.failureReason != null
      ? String(redactSensitiveMeta(params.failureReason)).slice(0, 300)
      : null;
  await db.insert(loginAttempts).values({
    id: generateId('la'),
    email: params.email.slice(0, 255),
    ipAddress: normalizeIp(params.ipAddress),
    attemptType: params.attemptType,
    success: params.success,
    failureReason: safeReason,
    userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
    createdAt: now,
  });
}

export async function logSecurityEvent(
  connOrDb: DbLike | AppDb,
  params: {
    eventType: string;
    severity: 'info' | 'warning' | 'critical';
    ipAddress?: string | null;
    userId?: string | null;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  const db = resolveDb(connOrDb);
  await db.insert(securityEvents).values({
    id: generateId('sec'),
    eventType: params.eventType,
    severity: params.severity,
    ipAddress: params.ipAddress ? normalizeIp(params.ipAddress) : null,
    userId: params.userId ?? null,
    detailsJson: params.details
      ? JSON.stringify(redactSensitiveMeta(params.details))
      : null,
    createdAt: Date.now(),
  });
}

export async function logAudit(
  connOrDb: DbLike | AppDb,
  params: {
    actorUserId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    ipAddress?: string | null;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  const db = resolveDb(connOrDb);
  await db.insert(auditLogs).values({
    id: generateId('aud'),
    actorUserId: params.actorUserId ?? null,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId ?? null,
    ipAddress: params.ipAddress ? normalizeIp(params.ipAddress) : null,
    detailsJson: params.details
      ? JSON.stringify(redactSensitiveMeta(params.details))
      : null,
    createdAt: Date.now(),
  });
}

export async function handleInvalidAdminAttempt(
  conn: DatabaseConnection,
  params: {
    ipAddress: string;
    email: string;
    attemptType: 'admin_magic_request' | 'admin_magic_verify';
    failureReason: string;
    userAgent?: string | null;
  },
): Promise<{ blockedNow: boolean; consecutiveFailures: number }> {
  const ip = normalizeIp(params.ipAddress);
  const now = Date.now();

  const [settings] = await conn.db
    .select()
    .from(adminSettings)
    .where(eq(adminSettings.id, 'default'))
    .limit(1);
  const threshold = settings?.maxFailedAttemptsBeforeBlock ?? 4;

  const result = await conn.db.transaction(async (tx) => {
    await tx.insert(loginAttempts).values({
      id: generateId('la'),
      email: params.email.slice(0, 255),
      ipAddress: ip,
      attemptType: params.attemptType,
      success: false,
      failureReason: params.failureReason,
      userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
      createdAt: now,
    });

    const [blockRecord] = await tx
      .select()
      .from(blockedIps)
      .where(eq(blockedIps.ipAddress, ip))
      .limit(1);

    const lastUnblockedAt = blockRecord?.unblockedAt ?? 0;

    const recentRaw = await tx
      .select()
      .from(loginAttempts)
      .where(
        and(
          eq(loginAttempts.ipAddress, ip),
          gt(loginAttempts.createdAt, lastUnblockedAt),
        ),
      )
      .orderBy(desc(loginAttempts.createdAt));

    const recentAttempts = recentRaw.filter(
      (a) =>
        a.attemptType === 'admin_magic_request' ||
        a.attemptType === 'admin_magic_verify',
    );

    let consecutiveFailures = 0;
    for (const attempt of recentAttempts) {
      if (attempt.success) break;
      consecutiveFailures += 1;
    }

    let blockedNow = false;
    if (consecutiveFailures >= threshold) {
      blockedNow = true;
      if (blockRecord) {
        await tx
          .update(blockedIps)
          .set({
            isActive: true,
            failedAttempts: consecutiveFailures,
            reason: `Exceeded ${threshold} consecutive invalid administrator authentication attempts`,
            blockedAt: now,
          })
          .where(eq(blockedIps.id, blockRecord.id));
      } else {
        await tx.insert(blockedIps).values({
          id: generateId('blk'),
          ipAddress: ip,
          reason: `Exceeded ${threshold} consecutive invalid administrator authentication attempts`,
          failedAttempts: consecutiveFailures,
          isActive: true,
          blockedAt: now,
        });
      }

      await logSecurityEvent(tx as unknown as AppDb, {
        eventType: 'admin_ip_blocked',
        severity: 'critical',
        ipAddress: ip,
        details: {
          consecutiveFailures,
          reason: params.failureReason,
        },
      });
    } else {
      await logSecurityEvent(tx as unknown as AppDb, {
        eventType: 'admin_auth_failed',
        severity: 'warning',
        ipAddress: ip,
        details: {
          attemptType: params.attemptType,
          consecutiveFailures,
        },
      });
    }

    return { blockedNow, consecutiveFailures };
  });

  return result;
}

export async function unblockIpAddress(
  conn: DatabaseConnection,
  blockId: string,
  adminUserId: string,
  actorIp: string,
): Promise<boolean> {
  const now = Date.now();
  const [existing] = await conn.db
    .select()
    .from(blockedIps)
    .where(eq(blockedIps.id, blockId))
    .limit(1);
  if (!existing) return false;

  await conn.db.transaction(async (tx) => {
    await tx
      .update(blockedIps)
      .set({
        isActive: false,
        unblockedAt: now,
        unblockedByAdminId: adminUserId,
      })
      .where(eq(blockedIps.id, blockId));

    await logAudit(tx as unknown as AppDb, {
      actorUserId: adminUserId,
      action: 'unblock_ip',
      resourceType: 'blocked_ip',
      resourceId: blockId,
      ipAddress: actorIp,
      details: { unblockedIpAddress: existing.ipAddress },
    });

    await logSecurityEvent(tx as unknown as AppDb, {
      eventType: 'admin_ip_unblocked',
      severity: 'info',
      ipAddress: existing.ipAddress,
      userId: adminUserId,
      details: { unblockedBy: adminUserId },
    });
  });

  return true;
}
