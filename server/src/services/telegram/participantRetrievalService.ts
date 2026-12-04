import type { DatabaseConnection } from '../../database/index.ts';
import { TelegramBotClient } from '../../integrations/telegram/botApiClient.ts';
import {
  getMtprotoManager,
  type MtprotoClientManager,
} from '../../integrations/telegram/mtprotoClient.ts';
import {
  MtprotoServiceError,
  TelegramServiceError,
} from '../../integrations/telegram/telegramErrors.ts';
import { CommunityRepository } from '../../repositories/communityRepository.ts';
import { ParticipantRepository } from '../../repositories/participantRepository.ts';
import {
  RetrievalJobRepository,
  toRetrievalJobDto,
  type RetrievalJobDbStatus,
  type RetrievalJobStatusDto,
} from '../../repositories/retrievalJobRepository.ts';
import { TelegramAccountRepository } from '../../repositories/telegramAccountRepository.ts';
import { logStructured } from '../../utils/logger.ts';
import { normalizeParticipantBatch } from './participantNormalizationService.ts';

export class ParticipantRetrievalService {
  private readonly conn: DatabaseConnection;
  private readonly botClient: TelegramBotClient;
  private readonly mtprotoManager: MtprotoClientManager;
  private readonly pageSize: number;

  constructor(
    conn: DatabaseConnection,
    options?: {
      botClient?: TelegramBotClient;
      mtprotoManager?: MtprotoClientManager;
      pageSize?: number;
    },
  ) {
    this.conn = conn;
    this.botClient = options?.botClient ?? new TelegramBotClient(conn);
    this.mtprotoManager = options?.mtprotoManager ?? getMtprotoManager(conn);
    this.pageSize = Math.min(Math.max(10, options?.pageSize ?? 100), 200);
  }

  /**
   * Executes one batch step (up to maxPagesPerStep) of an authorized retrieval job,
   * checkpointing progress safely after every page.
   */
  async processJobStep(
    jobId: string,
    options?: { maxPagesPerStep?: number; stopOnFloodWait?: boolean },
  ): Promise<RetrievalJobStatusDto | null> {
    const jobRepo = new RetrievalJobRepository(this.conn);
    const communityRepo = new CommunityRepository(this.conn);
    const participantRepo = new ParticipantRepository(this.conn);
    const accountRepo = new TelegramAccountRepository(this.conn);

    const job = await jobRepo.findById(jobId);
    if (!job || !['queued', 'running'].includes(job.status)) {
      return job ? toRetrievalJobDto(job) : null;
    }

    const community = await communityRepo.findOwnedById(job.communityId, job.userId);
    if (!community) {
      const updated = await jobRepo.saveCheckpoint({
        jobId: job.id,
        status: 'failed',
        recordsReturned: job.recordsReturned,
        uniqueRecordsProcessed: job.uniqueRecordsProcessed,
        duplicateRecords: job.duplicateRecords,
        invalidRecords: job.invalidRecords,
        exportableRecords: job.exportableRecords,
        nextOffset: job.nextOffset,
        startedAt: job.startedAt ?? Date.now(),
        completedAt: Date.now(),
        errorCode: 'COMMUNITY_NOT_FOUND',
        completionReason: 'Target community record no longer exists.',
      });
      return updated ? toRetrievalJobDto(updated) : null;
    }

    const startedAt = job.startedAt ?? Date.now();
    let recordsReturned = job.recordsReturned;
    let uniqueRecordsProcessed = job.uniqueRecordsProcessed;
    let duplicateRecords = job.duplicateRecords;
    let invalidRecords = job.invalidRecords;
    let nextOffset = job.nextOffset;
    const seenIds = await participantRepo.listExistingIdsForCommunity(
      job.userId,
      community.id,
    );

    const markTerminal = async (params: {
      status: RetrievalJobDbStatus;
      errorCode?: string | null;
      completionReason: string;
      restrictions?: string[];
      nextRunAt?: number | null;
      completedAt?: number | null;
    }) => {
      const counts = await participantRepo.getCountsForCommunity(
        job.userId,
        community.id,
      );
      const saved = await jobRepo.saveCheckpoint({
        jobId: job.id,
        status: params.status,
        recordsReturned,
        uniqueRecordsProcessed,
        duplicateRecords,
        invalidRecords,
        exportableRecords: counts.exportableRecords,
        nextOffset,
        nextRunAt: params.nextRunAt ?? null,
        startedAt,
        completedAt:
          params.completedAt !== undefined
            ? params.completedAt
            : ['completed', 'partial', 'restricted', 'failed', 'cancelled'].includes(
                  params.status,
                )
              ? Date.now()
              : null,
        errorCode: params.errorCode ?? null,
        completionReason: params.completionReason,
        restrictions: params.restrictions,
      });
      return saved ? toRetrievalJobDto(saved) : null;
    };

    // Transition queued -> running immediately
    await jobRepo.saveCheckpoint({
      jobId: job.id,
      status: 'running',
      recordsReturned,
      uniqueRecordsProcessed,
      duplicateRecords,
      invalidRecords,
      exportableRecords: job.exportableRecords,
      nextOffset,
      nextRunAt: Date.now(),
      startedAt,
      completedAt: null,
      errorCode: null,
      completionReason: null,
    });

    const targetRef = community.username || community.telegramChatId;

    // Mode 1: Authorized admins via Bot API when no MTProto account is attached
    if (job.mode === 'admins' && !job.telegramAccountId) {
      try {
        const lookup = await this.botClient.inspectPublicCommunity(targetRef, {
          userId: job.userId,
          includeAdmins: true,
        });

        const rawAdmins = lookup.administrators ?? [];
        const normalized = normalizeParticipantBatch(
          rawAdmins.map((a) => ({
            id: a.id,
            username: a.username,
            firstName: a.firstName,
            role: a.status,
          })),
          'bot_api',
          seenIds,
        );

        recordsReturned += normalized.returnedCount;
        duplicateRecords += normalized.duplicateInBatchCount;
        invalidRecords += normalized.invalidCount;
        uniqueRecordsProcessed += normalized.uniqueInBatchCount;

        await participantRepo.upsertParticipantsBatch({
          userId: job.userId,
          communityId: community.id,
          jobId: job.id,
          records: normalized.validRecords,
        });

        if (rawAdmins.length === 0) {
          return await markTerminal({
            status: lookup.administrators === null ? 'restricted' : 'completed',
            errorCode:
              lookup.administrators === null ? 'ADMINS_UNAVAILABLE' : 'NO_ACCESSIBLE_RECORDS',
            completionReason:
              lookup.administrators === null
                ? 'Telegram Bot API could not read administrator records for this community.'
                : 'Telegram returned no accessible administrator records.',
          });
        }

        return await markTerminal({
          status: 'completed',
          completionReason: `Retrieved ${normalized.uniqueInBatchCount} new unique administrator record(s) via Bot API.`,
        });
      } catch (err) {
        const tgErr =
          err instanceof TelegramServiceError
            ? err
            : new TelegramServiceError('Bot API retrieval failed.', 502);

        if (tgErr.code === 'RATE_LIMITED' && tgErr.retryAfterSeconds && !options?.stopOnFloodWait) {
          return await markTerminal({
            status: 'running',
            errorCode: 'FLOOD_WAIT',
            completionReason: `Paused for Telegram rate limit (${tgErr.retryAfterSeconds}s).`,
            nextRunAt: Date.now() + tgErr.retryAfterSeconds * 1000,
            completedAt: null,
          });
        }

        const isRestricted = [
          'CHAT_ADMIN_REQUIRED',
          'CHANNEL_PRIVATE',
          'PARTICIPANTS_HIDDEN',
        ].includes(tgErr.code);

        return await markTerminal({
          status: isRestricted ? 'restricted' : 'failed',
          errorCode: tgErr.code,
          completionReason: tgErr.message,
        });
      }
    }

    // Mode 2: Official MTProto participant / admin retrieval using user's own active account
    if (!job.telegramAccountId) {
      return await markTerminal({
        status: 'failed',
        errorCode: 'ACCOUNT_REQUIRED',
        completionReason:
          'Link an authorized Telegram account before retrieving community participant lists.',
      });
    }

    const ownedAccount = await accountRepo.findRawOwnedAccount(
      job.telegramAccountId,
      job.userId,
    );
    if (!ownedAccount || ownedAccount.accountStatus !== 'active') {
      return await markTerminal({
        status: 'failed',
        errorCode: 'ACCOUNT_UNAVAILABLE',
        completionReason:
          'The linked Telegram account is no longer active. Reconnect it explicitly and retry.',
      });
    }

    const maxPages = options?.maxPagesPerStep ?? 5;
    let pagesProcessed = 0;

    while (pagesProcessed < maxPages) {
      // Check for external cancellation before each API page call
      const freshJob = await jobRepo.findById(job.id);
      if (!freshJob || freshJob.status === 'cancelled') {
        return freshJob ? toRetrievalJobDto(freshJob) : null;
      }

      try {
        const page = await this.mtprotoManager.fetchParticipantsPageWithAccount({
          userId: job.userId,
          accountId: ownedAccount.id,
          target: targetRef,
          filter: job.mode === 'admins' ? 'admins' : 'recent',
          offset: nextOffset,
          limit: this.pageSize,
        });

        pagesProcessed += 1;
        const previousOffset = nextOffset;

        const normalized = normalizeParticipantBatch(
          page.participants,
          'mtproto',
          seenIds,
        );

        recordsReturned += normalized.returnedCount;
        duplicateRecords += normalized.duplicateInBatchCount;
        invalidRecords += normalized.invalidCount;
        uniqueRecordsProcessed += normalized.uniqueInBatchCount;

        for (const r of normalized.validRecords) {
          seenIds.add(r.telegramUserId);
        }

        await participantRepo.upsertParticipantsBatch({
          userId: job.userId,
          communityId: community.id,
          jobId: job.id,
          records: normalized.validRecords,
        });

        const proposedNextOffset = page.nextOffset;
        const stalledCursor =
          page.hasMore &&
          (proposedNextOffset <= previousOffset ||
            (normalized.returnedCount > 0 && normalized.uniqueInBatchCount === 0));

        nextOffset = Math.max(previousOffset, proposedNextOffset);

        const countsAfterPage = await participantRepo.getCountsForCommunity(
          job.userId,
          community.id,
        );

        if (page.participants.length === 0) {
          if (uniqueRecordsProcessed === 0) {
            return await markTerminal({
              status: 'completed',
              errorCode: 'NO_ACCESSIBLE_RECORDS',
              completionReason:
                'Telegram returned 0 accessible participant records for this account.',
            });
          }
          return await markTerminal({
            status: 'completed',
            completionReason: `Completed retrieval with ${uniqueRecordsProcessed} new unique record(s).`,
          });
        }

        if (stalledCursor) {
          return await markTerminal({
            status: uniqueRecordsProcessed > 0 ? 'partial' : 'completed',
            errorCode: 'PAGINATION_TERMINATED_DUPLICATE_CURSOR',
            completionReason:
              'Stopped pagination safely after Telegram returned duplicate or non-advancing cursor offsets.',
          });
        }

        if (!page.hasMore) {
          return await markTerminal({
            status: 'completed',
            completionReason: `Completed official pagination (${uniqueRecordsProcessed} new unique record(s) processed).`,
          });
        }

        // Persist intermediate page checkpoint
        await jobRepo.saveCheckpoint({
          jobId: job.id,
          status: 'running',
          recordsReturned,
          uniqueRecordsProcessed,
          duplicateRecords,
          invalidRecords,
          exportableRecords: countsAfterPage.exportableRecords,
          nextOffset,
          nextRunAt: Date.now() + 300,
          startedAt,
          completedAt: null,
        });
      } catch (err) {
        const mapped =
          err instanceof MtprotoServiceError
            ? err
            : new MtprotoServiceError(
                'Participant retrieval interrupted due to an upstream error.',
                502,
                'MTPROTO_RPC_ERROR',
                undefined,
                true,
              );

        logStructured('warn', 'participant_retrieval_page_error', {
          jobId: job.id,
          code: mapped.code,
          uniqueRecordsProcessed,
          nextOffset,
        });

        if (mapped.code === 'FLOOD_WAIT') {
          const waitSec = Math.min(Math.max(5, mapped.retryAfterSeconds ?? 30), 3600);
          if (options?.stopOnFloodWait) {
            return await markTerminal({
              status: uniqueRecordsProcessed > 0 ? 'partial' : 'failed',
              errorCode: 'FLOOD_WAIT',
              completionReason: mapped.message,
              restrictions: [mapped.message],
            });
          }
          return await markTerminal({
            status: 'running',
            errorCode: 'FLOOD_WAIT',
            completionReason: `Rate limited by Telegram. Scheduled retry in ${waitSec}s after checkpoint offset ${nextOffset}.`,
            restrictions: [mapped.message],
            nextRunAt: Date.now() + waitSec * 1000,
            completedAt: null,
          });
        }

        if (
          mapped.code === 'CHAT_ADMIN_REQUIRED' ||
          mapped.code === 'CHANNEL_PRIVATE' ||
          mapped.code === 'PARTICIPANTS_HIDDEN' ||
          mapped.code === 'UNSUPPORTED_ENTITY'
        ) {
          const visibilityUpdate =
            mapped.code === 'PARTICIPANTS_HIDDEN'
              ? 'hidden'
              : mapped.code === 'CHAT_ADMIN_REQUIRED'
                ? 'admins_only'
                : 'restricted';
          await communityRepo.updateVisibilityStatus({
            communityId: community.id,
            userId: job.userId,
            accessStatus:
              mapped.code === 'CHANNEL_PRIVATE' ? 'inaccessible' : 'restricted',
            participantVisibility: visibilityUpdate,
            restrictions: [mapped.message],
          });

          return await markTerminal({
            status: uniqueRecordsProcessed > 0 ? 'partial' : 'restricted',
            errorCode: mapped.code,
            completionReason: mapped.message,
            restrictions: [mapped.message],
          });
        }

        if (
          mapped.code === 'MTPROTO_TIMEOUT' ||
          mapped.code === 'NETWORK_ERROR'
        ) {
          return await markTerminal({
            status: uniqueRecordsProcessed > 0 ? 'partial' : 'failed',
            errorCode:
              uniqueRecordsProcessed > 0 ? 'INTERRUPTED' : mapped.code,
            completionReason:
              uniqueRecordsProcessed > 0
                ? `Interrupted after ${uniqueRecordsProcessed} unique record(s) due to Telegram network timeout. Checkpoint preserved.`
                : mapped.message,
          });
        }

        return await markTerminal({
          status: uniqueRecordsProcessed > 0 ? 'partial' : 'failed',
          errorCode: mapped.code,
          completionReason: mapped.message,
        });
      }
    }

    // Reached per-tick page cap; remain running for next tick
    return await markTerminal({
      status: 'running',
      completionReason: `Processed ${uniqueRecordsProcessed} unique record(s); continuing pagination from offset ${nextOffset}.`,
      nextRunAt: Date.now() + 250,
      completedAt: null,
    });
  }
}
