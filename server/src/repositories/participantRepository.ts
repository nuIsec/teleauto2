import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { generateId, type DatabaseConnection } from '../database/index.ts';
import { participantRecords } from '../database/schema.ts';

export type ParticipantRole = 'creator' | 'administrator' | 'member';
export type ParticipantRetrievalSource = 'bot_api' | 'mtproto';

export interface UpsertParticipantInput {
  telegramUserId: string;
  username: string | null;
  firstName: string | null;
  role: ParticipantRole;
  retrievalSource: ParticipantRetrievalSource;
  isExportable?: boolean;
}

export interface CommunityParticipantCounts {
  availableAdminRecords: number;
  availableParticipantRecords: number;
  totalUniqueRetrievedRecords: number;
  exportableRecords: number;
}

export class ParticipantRepository {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async upsertParticipantsBatch(params: {
    userId: string;
    communityId: string;
    jobId?: string | null;
    records: UpsertParticipantInput[];
  }): Promise<{ insertedCount: number; updatedCount: number }> {
    if (params.records.length === 0) {
      return { insertedCount: 0, updatedCount: 0 };
    }

    const now = Date.now();
    const incomingIds = Array.from(
      new Set(params.records.map((r) => r.telegramUserId)),
    );

    const existingRows = await this.conn.db
      .select({
        id: participantRecords.id,
        telegramUserId: participantRecords.telegramUserId,
        role: participantRecords.role,
      })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, params.userId),
          eq(participantRecords.communityId, params.communityId),
          inArray(participantRecords.telegramUserId, incomingIds),
        ),
      );

    const existingMap = new Map(
      existingRows.map((row) => [row.telegramUserId, row]),
    );

    let insertedCount = 0;
    let updatedCount = 0;

    await this.conn.db.transaction(async (tx) => {
      const toInsert: Array<typeof participantRecords.$inferInsert> = [];

      for (const rec of params.records) {
        const existing = existingMap.get(rec.telegramUserId);
        if (existing) {
          // Preserve elevated admin/creator role if already recorded unless updated by newer admin list
          const nextRole =
            existing.role === 'creator'
              ? 'creator'
              : rec.role === 'administrator' || rec.role === 'creator'
                ? rec.role
                : existing.role === 'administrator'
                  ? 'administrator'
                  : rec.role;

          await tx
            .update(participantRecords)
            .set({
              username: rec.username,
              firstName: rec.firstName,
              role: nextRole,
              retrievalSource: rec.retrievalSource,
              jobId: params.jobId ?? undefined,
              isExportable: rec.isExportable ?? true,
              retrievedAt: now,
              updatedAt: now,
            })
            .where(eq(participantRecords.id, existing.id));
          updatedCount += 1;
        } else {
          toInsert.push({
            id: generateId('prt'),
            userId: params.userId,
            communityId: params.communityId,
            jobId: params.jobId ?? null,
            telegramUserId: rec.telegramUserId,
            username: rec.username,
            firstName: rec.firstName,
            role: rec.role,
            retrievalSource: rec.retrievalSource,
            isExportable: rec.isExportable ?? true,
            retrievedAt: now,
            createdAt: now,
            updatedAt: now,
          });
          insertedCount += 1;
        }
      }

      const chunkSize = 200;
      for (let i = 0; i < toInsert.length; i += chunkSize) {
        await tx.insert(participantRecords).values(toInsert.slice(i, i + chunkSize));
      }
    });

    return { insertedCount, updatedCount };
  }

  async getCountsForCommunity(
    userId: string,
    communityId: string,
  ): Promise<CommunityParticipantCounts> {
    const [totalRow] = await this.conn.db
      .select({ count: sql<number>`count(*)` })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, userId),
          eq(participantRecords.communityId, communityId),
        ),
      );

    const [adminRow] = await this.conn.db
      .select({ count: sql<number>`count(*)` })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, userId),
          eq(participantRecords.communityId, communityId),
          or(
            eq(participantRecords.role, 'creator'),
            eq(participantRecords.role, 'administrator'),
          ),
        ),
      );

    const [memberRow] = await this.conn.db
      .select({ count: sql<number>`count(*)` })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, userId),
          eq(participantRecords.communityId, communityId),
          eq(participantRecords.role, 'member'),
        ),
      );

    const [exportableRow] = await this.conn.db
      .select({ count: sql<number>`count(*)` })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, userId),
          eq(participantRecords.communityId, communityId),
          eq(participantRecords.isExportable, true),
        ),
      );

    return {
      availableAdminRecords: Number(adminRow?.count ?? 0),
      availableParticipantRecords: Number(memberRow?.count ?? 0),
      totalUniqueRetrievedRecords: Number(totalRow?.count ?? 0),
      exportableRecords: Number(exportableRow?.count ?? 0),
    };
  }

  async listExistingIdsForCommunity(
    userId: string,
    communityId: string,
  ): Promise<Set<string>> {
    const rows = await this.conn.db
      .select({ telegramUserId: participantRecords.telegramUserId })
      .from(participantRecords)
      .where(
        and(
          eq(participantRecords.userId, userId),
          eq(participantRecords.communityId, communityId),
        ),
      );
    return new Set(rows.map((r) => r.telegramUserId));
  }

  async listByCommunity(params: {
    userId: string;
    communityId: string;
    roleFilter?: 'all' | 'admins' | 'members';
    page?: number;
    pageSize?: number;
  }): Promise<{
    rows: Array<typeof participantRecords.$inferSelect>;
    total: number;
  }> {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 50));
    const offset = (page - 1) * pageSize;

    const baseWhere = and(
      eq(participantRecords.userId, params.userId),
      eq(participantRecords.communityId, params.communityId),
    );

    const whereClause =
      params.roleFilter === 'admins'
        ? and(
            baseWhere,
            or(
              eq(participantRecords.role, 'creator'),
              eq(participantRecords.role, 'administrator'),
            ),
          )
        : params.roleFilter === 'members'
          ? and(baseWhere, eq(participantRecords.role, 'member'))
          : baseWhere;

    const [countRow] = await this.conn.db
      .select({ count: sql<number>`count(*)` })
      .from(participantRecords)
      .where(whereClause);

    const rows = await this.conn.db
      .select()
      .from(participantRecords)
      .where(whereClause)
      .orderBy(asc(participantRecords.createdAt), asc(participantRecords.id))
      .limit(pageSize)
      .offset(offset);

    return {
      rows,
      total: Number(countRow?.count ?? 0),
    };
  }

  async listAllForExport(params: {
    userId: string;
    communityId: string;
    roleFilter?: 'all' | 'admins' | 'members';
    limit?: number;
  }): Promise<Array<typeof participantRecords.$inferSelect>> {
    const baseWhere = and(
      eq(participantRecords.userId, params.userId),
      eq(participantRecords.communityId, params.communityId),
      eq(participantRecords.isExportable, true),
    );

    const whereClause =
      params.roleFilter === 'admins'
        ? and(
            baseWhere,
            or(
              eq(participantRecords.role, 'creator'),
              eq(participantRecords.role, 'administrator'),
            ),
          )
        : params.roleFilter === 'members'
          ? and(baseWhere, eq(participantRecords.role, 'member'))
          : baseWhere;

    const maxRows =
      params.limit && Number.isFinite(params.limit) && params.limit > 0
        ? Math.min(Math.floor(params.limit), 100000)
        : 100000;

    return this.conn.db
      .select()
      .from(participantRecords)
      .where(whereClause)
      .orderBy(asc(participantRecords.createdAt), asc(participantRecords.id))
      .limit(maxRows);
  }
}
