import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import {
  generateId,
  getAffectedRows,
  type DatabaseConnection,
} from '../database/index.ts';
import { exportLogs, retrievalJobs } from '../database/schema.ts';

export type RetrievalJobDbStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'restricted'
  | 'failed'
  | 'cancelled';

export interface RetrievalJobStatusDto {
  jobId: string;
  communityId: string;
  mode: 'admins' | 'participants';
  status: RetrievalJobDbStatus;
  reportedMemberCount: number | null;
  recordsReturned: number;
  uniqueRecordsProcessed: number;
  duplicateRecords: number;
  invalidRecords: number;
  exportableRecords: number;
  nextOffset: number;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  lastError: string | null;
  completionReason: string | null;
  floodWaitUntil: string | null;
  restrictions: string[];
  createdAt: string;
}

export function toRetrievalJobDto(
  row: typeof retrievalJobs.$inferSelect,
): RetrievalJobStatusDto {
  let restrictions: string[] = [];
  if (row.restrictionsJson) {
    try {
      const parsed = JSON.parse(row.restrictionsJson);
      if (Array.isArray(parsed)) {
        restrictions = parsed.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      restrictions = [];
    }
  }

  return {
    jobId: row.id,
    communityId: row.communityId,
    mode: row.mode === 'admins' ? 'admins' : 'participants',
    status: row.status as RetrievalJobDbStatus,
    reportedMemberCount: row.reportedMemberCount ?? null,
    recordsReturned: row.recordsReturned,
    uniqueRecordsProcessed: row.uniqueRecordsProcessed,
    duplicateRecords: row.duplicateRecords,
    invalidRecords: row.invalidRecords,
    exportableRecords: row.exportableRecords,
    nextOffset: row.nextOffset,
    startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : null,
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null,
    errorCode: row.errorCode ?? null,
    lastError:
      row.errorCode && row.completionReason ? row.completionReason : null,
    completionReason: row.completionReason ?? null,
    floodWaitUntil:
      row.errorCode === 'FLOOD_WAIT' &&
      (row.status === 'running' || row.status === 'queued') &&
      row.nextRunAt !== null &&
      row.nextRunAt > 0
        ? new Date(row.nextRunAt).toISOString()
        : null,
    restrictions,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export class RetrievalJobRepository {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async findOwnedById(
    jobId: string,
    userId: string,
  ): Promise<typeof retrievalJobs.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(retrievalJobs)
      .where(and(eq(retrievalJobs.id, jobId), eq(retrievalJobs.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async findById(jobId: string): Promise<typeof retrievalJobs.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(retrievalJobs)
      .where(eq(retrievalJobs.id, jobId))
      .limit(1);
    return row ?? null;
  }

  async findActiveForCommunity(
    userId: string,
    communityId: string,
  ): Promise<typeof retrievalJobs.$inferSelect | null> {
    const [row] = await this.conn.db
      .select()
      .from(retrievalJobs)
      .where(
        and(
          eq(retrievalJobs.userId, userId),
          eq(retrievalJobs.communityId, communityId),
          inArray(retrievalJobs.status, ['queued', 'running']),
        ),
      )
      .orderBy(desc(retrievalJobs.createdAt))
      .limit(1);
    return row ?? null;
  }

  async listByUser(
    userId: string,
    communityId?: string,
    limit = 25,
  ): Promise<Array<typeof retrievalJobs.$inferSelect>> {
    const condition = communityId
      ? and(
          eq(retrievalJobs.userId, userId),
          eq(retrievalJobs.communityId, communityId),
        )
      : eq(retrievalJobs.userId, userId);

    return this.conn.db
      .select()
      .from(retrievalJobs)
      .where(condition)
      .orderBy(desc(retrievalJobs.createdAt))
      .limit(limit);
  }

  async listDueJobs(
    now = Date.now(),
    limit = 3,
  ): Promise<Array<typeof retrievalJobs.$inferSelect>> {
    return this.conn.db
      .select()
      .from(retrievalJobs)
      .where(
        and(
          inArray(retrievalJobs.status, ['queued', 'running']),
          lte(retrievalJobs.nextRunAt, now),
        ),
      )
      .orderBy(asc(retrievalJobs.nextRunAt), asc(retrievalJobs.createdAt))
      .limit(limit);
  }

  async createJob(params: {
    userId: string;
    communityId: string;
    telegramAccountId: string | null;
    mode: 'admins' | 'participants';
    reportedMemberCount: number | null;
  }): Promise<typeof retrievalJobs.$inferSelect> {
    const now = Date.now();
    const id = generateId('rjob');
    await this.conn.db.insert(retrievalJobs).values({
      id,
      userId: params.userId,
      communityId: params.communityId,
      telegramAccountId: params.telegramAccountId,
      status: 'queued',
      mode: params.mode,
      reportedMemberCount: params.reportedMemberCount,
      recordsReturned: 0,
      uniqueRecordsProcessed: 0,
      duplicateRecords: 0,
      invalidRecords: 0,
      exportableRecords: 0,
      nextOffset: 0,
      cursorToken: null,
      nextRunAt: now,
      startedAt: null,
      completedAt: null,
      errorCode: null,
      completionReason: null,
      restrictionsJson: null,
      createdAt: now,
      updatedAt: now,
    });

    const [created] = await this.conn.db
      .select()
      .from(retrievalJobs)
      .where(eq(retrievalJobs.id, id))
      .limit(1);
    return created!;
  }

  async saveCheckpoint(params: {
    jobId: string;
    status: RetrievalJobDbStatus;
    recordsReturned: number;
    uniqueRecordsProcessed: number;
    duplicateRecords: number;
    invalidRecords: number;
    exportableRecords: number;
    nextOffset: number;
    cursorToken?: string | null;
    nextRunAt?: number | null;
    startedAt?: number | null;
    completedAt?: number | null;
    errorCode?: string | null;
    completionReason?: string | null;
    restrictions?: string[];
  }): Promise<typeof retrievalJobs.$inferSelect | null> {
    const now = Date.now();
    await this.conn.db
      .update(retrievalJobs)
      .set({
        status: params.status,
        recordsReturned: params.recordsReturned,
        uniqueRecordsProcessed: params.uniqueRecordsProcessed,
        duplicateRecords: params.duplicateRecords,
        invalidRecords: params.invalidRecords,
        exportableRecords: params.exportableRecords,
        nextOffset: params.nextOffset,
        ...(params.cursorToken !== undefined ? { cursorToken: params.cursorToken } : {}),
        nextRunAt: params.nextRunAt ?? null,
        ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
        ...(params.completedAt !== undefined
          ? { completedAt: params.completedAt }
          : {}),
        errorCode: params.errorCode ?? null,
        completionReason: params.completionReason ?? null,
        ...(params.restrictions !== undefined
          ? { restrictionsJson: JSON.stringify(params.restrictions) }
          : {}),
        updatedAt: now,
      })
      .where(eq(retrievalJobs.id, params.jobId));

    return this.findById(params.jobId);
  }

  async cancelOwnedJob(
    jobId: string,
    userId: string,
  ): Promise<typeof retrievalJobs.$inferSelect | null> {
    const existing = await this.findOwnedById(jobId, userId);
    if (!existing) return null;

    if (!['queued', 'running'].includes(existing.status)) {
      return existing;
    }

    const now = Date.now();
    await this.conn.db
      .update(retrievalJobs)
      .set({
        status: 'cancelled',
        nextRunAt: null,
        completedAt: now,
        completionReason: 'Cancelled by account owner before completion.',
        updatedAt: now,
      })
      .where(eq(retrievalJobs.id, existing.id));

    return this.findById(existing.id);
  }

  async recoverInterruptedJobs(): Promise<number> {
    const now = Date.now();
    const runningRes = await this.conn.db
      .update(retrievalJobs)
      .set({
        status: 'partial',
        nextRunAt: null,
        errorCode: 'INTERRUPTED_BY_RESTART',
        completionReason:
          'Job was interrupted by server restart. Partial retrieved records remain safely stored; start a new retrieval job if more records are permitted.',
        updatedAt: now,
      })
      .where(eq(retrievalJobs.status, 'running'));

    const queuedRes = await this.conn.db
      .update(retrievalJobs)
      .set({
        nextRunAt: now,
        updatedAt: now,
      })
      .where(eq(retrievalJobs.status, 'queued'));

    return getAffectedRows(runningRes) + getAffectedRows(queuedRes);
  }

  async recordExportLog(params: {
    userId: string;
    communityId?: string | null;
    jobId?: string | null;
    exportType: 'community_participants' | 'ids_list' | 'imported_file';
    selectedCount: number;
    exportedCount: number;
    duplicateCount: number;
    invalidCount: number;
    status?: 'completed' | 'empty';
  }): Promise<typeof exportLogs.$inferSelect> {
    const id = generateId('exp');
    const now = Date.now();
    await this.conn.db.insert(exportLogs).values({
      id,
      userId: params.userId,
      communityId: params.communityId ?? null,
      jobId: params.jobId ?? null,
      exportType: params.exportType,
      selectedCount: params.selectedCount,
      exportedCount: params.exportedCount,
      duplicateCount: params.duplicateCount,
      invalidCount: params.invalidCount,
      status: params.status ?? 'completed',
      createdAt: now,
    });
    const [row] = await this.conn.db
      .select()
      .from(exportLogs)
      .where(eq(exportLogs.id, id))
      .limit(1);
    return row!;
  }

  async listExportHistory(
    userId: string,
    communityId?: string,
    limit = 20,
  ): Promise<Array<typeof exportLogs.$inferSelect>> {
    const condition = communityId
      ? and(
          eq(exportLogs.userId, userId),
          eq(exportLogs.communityId, communityId),
        )
      : eq(exportLogs.userId, userId);
    return this.conn.db
      .select()
      .from(exportLogs)
      .where(condition)
      .orderBy(desc(exportLogs.createdAt))
      .limit(limit);
  }
}
