import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  generateId,
  getAffectedRows,
  type AppDb,
  type DatabaseConnection,
} from '../database/index.ts';
import {
  directMemberCampaigns,
  directMemberTargets,
  telegramAccounts,
  telegramCommunities,
} from '../database/schema.ts';
import { redactSensitiveText } from '../utils/errors.ts';
import { logAudit } from '../services/securityService.ts';

export class DirectCampaignError extends Error {
  statusCode: number;
  code: string;
  retryable: boolean;

  constructor(
    message: string,
    statusCode = 400,
    code = 'DIRECT_CAMPAIGN_ERROR',
    retryable = false,
  ) {
    super(redactSensitiveText(message));
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface DirectCampaignDto {
  id: string;
  communityId: string;
  communityTitle: string;
  communityUsername: string;
  telegramAccountId: string;
  accountStatus: string;
  connectionStatus: string;
  name: string;
  delaySeconds: number;
  maxSize: number;
  status: string;
  totalValidIds: number;
  processedCount: number;
  addedCount: number;
  alreadyMemberCount: number;
  skippedPrivacyCount: number;
  notEligibleCount: number;
  rateLimitedCount: number;
  failedCount: number;
  lastError: string | null;
  floodWaitUntil: number | null;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface DirectTargetDto {
  id: string;
  position: number;
  telegramUserId: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  processedAt: number | null;
}

export function toDirectCampaignDto(row: {
  campaign: typeof directMemberCampaigns.$inferSelect;
  communityTitle: string;
  communityUsername: string;
  accountStatus: string;
  connectionStatus: string;
}): DirectCampaignDto {
  const c = row.campaign;
  return {
    id: c.id,
    communityId: c.communityId,
    communityTitle: row.communityTitle,
    communityUsername: row.communityUsername,
    telegramAccountId: c.telegramAccountId,
    accountStatus: row.accountStatus,
    connectionStatus: row.connectionStatus,
    name: c.name,
    delaySeconds: c.delaySeconds,
    maxSize: c.maxSize,
    status: c.status,
    totalValidIds: c.totalValidIds,
    processedCount: c.processedCount,
    addedCount: c.addedCount,
    alreadyMemberCount: c.alreadyMemberCount,
    skippedPrivacyCount: c.skippedPrivacyCount,
    notEligibleCount: c.notEligibleCount,
    rateLimitedCount: c.rateLimitedCount,
    failedCount: c.failedCount,
    lastError: c.lastError ? redactSensitiveText(c.lastError) : null,
    floodWaitUntil: c.floodWaitUntil ?? null,
    startedAt: c.startedAt ?? null,
    completedAt: c.completedAt ?? null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export class DirectCampaignRepository {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async listByUser(userId: string, limit = 50): Promise<DirectCampaignDto[]> {
    const rows = await this.conn.db
      .select({
        campaign: directMemberCampaigns,
        communityTitle: telegramCommunities.title,
        communityUsername: telegramCommunities.username,
        accountStatus: telegramAccounts.accountStatus,
        connectionStatus: telegramAccounts.connectionStatus,
      })
      .from(directMemberCampaigns)
      .innerJoin(
        telegramCommunities,
        eq(directMemberCampaigns.communityId, telegramCommunities.id),
      )
      .innerJoin(
        telegramAccounts,
        eq(directMemberCampaigns.telegramAccountId, telegramAccounts.id),
      )
      .where(eq(directMemberCampaigns.userId, userId))
      .orderBy(desc(directMemberCampaigns.createdAt))
      .limit(limit);

    return rows.map(toDirectCampaignDto);
  }

  async findOwnedDtoById(
    campaignId: string,
    userId: string,
  ): Promise<DirectCampaignDto | null> {
    const [row] = await this.conn.db
      .select({
        campaign: directMemberCampaigns,
        communityTitle: telegramCommunities.title,
        communityUsername: telegramCommunities.username,
        accountStatus: telegramAccounts.accountStatus,
        connectionStatus: telegramAccounts.connectionStatus,
      })
      .from(directMemberCampaigns)
      .innerJoin(
        telegramCommunities,
        eq(directMemberCampaigns.communityId, telegramCommunities.id),
      )
      .innerJoin(
        telegramAccounts,
        eq(directMemberCampaigns.telegramAccountId, telegramAccounts.id),
      )
      .where(
        and(
          eq(directMemberCampaigns.id, campaignId),
          eq(directMemberCampaigns.userId, userId),
        ),
      )
      .limit(1);

    return row ? toDirectCampaignDto(row) : null;
  }

  async findRawOwnedById(
    campaignId: string,
    userId: string,
  ): Promise<typeof directMemberCampaigns.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(directMemberCampaigns)
      .where(
        and(
          eq(directMemberCampaigns.id, campaignId),
          eq(directMemberCampaigns.userId, userId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async findActiveCampaignForAccount(
    telegramAccountId: string,
    excludeCampaignId?: string,
  ): Promise<typeof directMemberCampaigns.$inferSelect | null> {
    const conditions = [
      eq(directMemberCampaigns.telegramAccountId, telegramAccountId),
      inArray(directMemberCampaigns.status, ['running', 'rate_limited']),
    ];
    if (excludeCampaignId) {
      conditions.push(ne(directMemberCampaigns.id, excludeCampaignId));
    }

    const [row] = await this.conn.db
      .select()
      .from(directMemberCampaigns)
      .where(and(...conditions))
      .limit(1);
    return row ?? null;
  }

  async createWithTargets(params: {
    userId: string;
    communityId: string;
    telegramAccountId: string;
    name: string;
    delaySeconds: number;
    maxSize: number;
    validUserIds: string[];
    ipAddress?: string;
  }): Promise<DirectCampaignDto> {
    const now = Date.now();
    const campaignId = generateId('dcmp');
    const effectiveMaxSize = Math.min(params.maxSize, params.validUserIds.length);

    await this.conn.db.transaction(async (tx) => {
      await tx.insert(directMemberCampaigns).values({
        id: campaignId,
        userId: params.userId,
        communityId: params.communityId,
        telegramAccountId: params.telegramAccountId,
        name: params.name,
        delaySeconds: Math.max(2, params.delaySeconds),
        maxSize: effectiveMaxSize,
        status: 'draft',
        totalValidIds: params.validUserIds.length,
        createdAt: now,
        updatedAt: now,
      });

      const chunkSize = 250;
      for (let i = 0; i < params.validUserIds.length; i += chunkSize) {
        const chunk = params.validUserIds.slice(i, i + chunkSize).map((uid, idx) => ({
          id: generateId('dtgt'),
          campaignId,
          position: i + idx + 1,
          telegramUserId: uid,
          status: 'pending',
          createdAt: now,
        }));
        await tx.insert(directMemberTargets).values(chunk);
      }

      await logAudit(tx as unknown as AppDb, {
        actorUserId: params.userId,
        action: 'create_direct_campaign',
        resourceType: 'direct_member_campaign',
        resourceId: campaignId,
        ipAddress: params.ipAddress,
        details: {
          communityId: params.communityId,
          telegramAccountId: params.telegramAccountId,
          totalValidIds: params.validUserIds.length,
          maxSize: effectiveMaxSize,
        },
      });
    });

    const created = await this.findOwnedDtoById(campaignId, params.userId);
    if (!created) {
      throw new DirectCampaignError('Failed to create campaign record.', 500);
    }
    return created;
  }

  async listTargets(campaignId: string, limit = 100): Promise<DirectTargetDto[]> {
    const rows = await this.conn.db
      .select({
        id: directMemberTargets.id,
        position: directMemberTargets.position,
        telegramUserId: directMemberTargets.telegramUserId,
        status: directMemberTargets.status,
        errorCode: directMemberTargets.errorCode,
        errorMessage: directMemberTargets.errorMessage,
        processedAt: directMemberTargets.processedAt,
      })
      .from(directMemberTargets)
      .where(eq(directMemberTargets.campaignId, campaignId))
      .orderBy(asc(directMemberTargets.position))
      .limit(limit);

    return rows.map((r) => ({
      ...r,
      errorMessage: r.errorMessage ? redactSensitiveText(r.errorMessage) : null,
    }));
  }

  async findDueCampaignIds(now: number, limit = 3): Promise<string[]> {
    const rows = await this.conn.db
      .select({ id: directMemberCampaigns.id })
      .from(directMemberCampaigns)
      .where(
        and(
          inArray(directMemberCampaigns.status, ['running', 'rate_limited']),
          lte(directMemberCampaigns.nextProcessAt, now),
        ),
      )
      .orderBy(asc(directMemberCampaigns.nextProcessAt))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  async recoverInterruptedCampaigns(now: number): Promise<number> {
    const resRunning = await this.conn.db
      .update(directMemberCampaigns)
      .set({
        nextProcessAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(directMemberCampaigns.status, 'running'),
          sql`${directMemberCampaigns.completedAt} IS NULL`,
        ),
      );
    const resRateLimited = await this.conn.db
      .update(directMemberCampaigns)
      .set({
        nextProcessAt: sql`coalesce(${directMemberCampaigns.floodWaitUntil}, ${now})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(directMemberCampaigns.status, 'rate_limited'),
          sql`${directMemberCampaigns.nextProcessAt} IS NULL`,
          sql`${directMemberCampaigns.completedAt} IS NULL`,
        ),
      );
    return getAffectedRows(resRunning) + getAffectedRows(resRateLimited);
  }
}
