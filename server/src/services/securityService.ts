import { and, desc, eq, gt } from 'drizzle-orm';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import {
  adminSettings,
  auditLogs,
  blockedIps,
  loginAttempts,
  securityEvents,
} from '../database/schema.ts';
import { normalizeIp } from '../utils/crypto.ts';

export async function isIpBlocked(
  conn: DatabaseConnection,
  rawIp: string,
): Promise<boolean> {
  const ip = normalizeIp(rawIp);
  const existing = conn.db
    .select()
    .from(blockedIps)
    .where(and(eq(blockedIps.ipAddress, ip), eq(blockedIps.isActive, true)))
    .get();
  return Boolean(existing);
}

export function recordLoginAttempt(
  conn: DatabaseConnection,
  params: {
    email: string;
    ipAddress: string;
    attemptType: 'admin_magic_request' | 'admin_magic_verify' | 'google_oauth';
    success: boolean;
    failureReason?: string | null;
    userAgent?: string | null;
  },
): void {
  const now = Date.now();
  conn.db
    .insert(loginAttempts)
    .values({
      id: generateId('la'),
      email: params.email.slice(0, 255),
      ipAddress: normalizeIp(params.ipAddress),
      attemptType: params.attemptType,
      success: params.success,
      failureReason: params.failureReason ?? null,
      userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
      createdAt: now,
    })
    .run();
}

export function logSecurityEvent(
  conn: DatabaseConnection,
  params: {
    eventType: string;
    severity: 'info' | 'warning' | 'critical';
    ipAddress?: string | null;
    userId?: string | null;
    details?: Record<string, unknown>;
  },
): void {
  conn.db
    .insert(securityEvents)
    .values({
      id: generateId('sec'),
      eventType: params.eventType,
      severity: params.severity,
      ipAddress: params.ipAddress ? normalizeIp(params.ipAddress) : null,
      userId: params.userId ?? null,
      detailsJson: params.details ? JSON.stringify(params.details) : null,
      createdAt: Date.now(),
    })
    .run();
}

export function logAudit(
  conn: DatabaseConnection,
  params: {
    actorUserId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string | null;
    ipAddress?: string | null;
    details?: Record<string, unknown>;
  },
): void {
  conn.db
    .insert(auditLogs)
    .values({
      id: generateId('aud'),
      actorUserId: params.actorUserId ?? null,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      ipAddress: params.ipAddress ? normalizeIp(params.ipAddress) : null,
      detailsJson: params.details ? JSON.stringify(params.details) : null,
      createdAt: Date.now(),
    })
    .run();
}

export function handleInvalidAdminAttempt(
  conn: DatabaseConnection,
  params: {
    ipAddress: string;
    email: string;
    attemptType: 'admin_magic_request' | 'admin_magic_verify';
    failureReason: string;
    userAgent?: string | null;
  },
): { blockedNow: boolean; consecutiveFailures: number } {
  const ip = normalizeIp(params.ipAddress);
  const now = Date.now();

  const settings = conn.db
    .select()
    .from(adminSettings)
    .where(eq(adminSettings.id, 'default'))
    .get();
  const threshold = settings?.maxFailedAttemptsBeforeBlock ?? 4;

  const result = conn.sqlite.transaction(() => {
    conn.db
      .insert(loginAttempts)
      .values({
        id: generateId('la'),
        email: params.email.slice(0, 255),
        ipAddress: ip,
        attemptType: params.attemptType,
        success: false,
        failureReason: params.failureReason,
        userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
        createdAt: now,
      })
      .run();

    const blockRecord = conn.db
      .select()
      .from(blockedIps)
      .where(eq(blockedIps.ipAddress, ip))
      .get();

    const lastUnblockedAt = blockRecord?.unblockedAt ?? 0;

    const recentAttempts = conn.db
      .select()
      .from(loginAttempts)
      .where(
        and(
          eq(loginAttempts.ipAddress, ip),
          gt(loginAttempts.createdAt, lastUnblockedAt),
        ),
      )
      .orderBy(desc(loginAttempts.createdAt))
      .all()
      .filter(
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
        conn.db
          .update(blockedIps)
          .set({
            isActive: true,
            failedAttempts: consecutiveFailures,
            reason: `Exceeded ${threshold} consecutive invalid administrator authentication attempts`,
            blockedAt: now,
          })
          .where(eq(blockedIps.id, blockRecord.id))
          .run();
      } else {
        conn.db
          .insert(blockedIps)
          .values({
            id: generateId('blk'),
            ipAddress: ip,
            reason: `Exceeded ${threshold} consecutive invalid administrator authentication attempts`,
            failedAttempts: consecutiveFailures,
            isActive: true,
            blockedAt: now,
          })
          .run();
      }

      logSecurityEvent(conn, {
        eventType: 'admin_ip_blocked',
        severity: 'critical',
        ipAddress: ip,
        details: {
          consecutiveFailures,
          reason: params.failureReason,
        },
      });
    } else {
      logSecurityEvent(conn, {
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
  })();

  return result;
}

export function unblockIpAddress(
  conn: DatabaseConnection,
  blockId: string,
  adminUserId: string,
  actorIp: string,
): boolean {
  const now = Date.now();
  const existing = conn.db
    .select()
    .from(blockedIps)
    .where(eq(blockedIps.id, blockId))
    .get();
  if (!existing) return false;

  conn.sqlite.transaction(() => {
    conn.db
      .update(blockedIps)
      .set({
        isActive: false,
        unblockedAt: now,
        unblockedByAdminId: adminUserId,
      })
      .where(eq(blockedIps.id, blockId))
      .run();

    logAudit(conn, {
      actorUserId: adminUserId,
      action: 'unblock_ip',
      resourceType: 'blocked_ip',
      resourceId: blockId,
      ipAddress: actorIp,
      details: { unblockedIpAddress: existing.ipAddress },
    });

    logSecurityEvent(conn, {
      eventType: 'admin_ip_unblocked',
      severity: 'info',
      ipAddress: existing.ipAddress,
      userId: adminUserId,
      details: { unblockedBy: adminUserId },
    });
  })();

  return true;
}
