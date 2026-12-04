import type { DatabaseConnection } from '../../database/index.ts';
import { CommunityRepository } from '../../repositories/communityRepository.ts';
import { ParticipantRepository } from '../../repositories/participantRepository.ts';
import {
  RetrievalJobRepository,
  toRetrievalJobDto,
  type RetrievalJobStatusDto,
} from '../../repositories/retrievalJobRepository.ts';
import { TelegramAccountRepository } from '../../repositories/telegramAccountRepository.ts';
import { logAudit } from '../securityService.ts';

export class RetrievalJobError extends Error {
  statusCode: number;
  code: string;
  retryable: boolean;

  constructor(
    message: string,
    statusCode = 400,
    code = 'RETRIEVAL_JOB_ERROR',
    retryable = false,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = retryable;
  }
}

export class RetrievalJobService {
  private readonly conn: DatabaseConnection;

  constructor(conn: DatabaseConnection) {
    this.conn = conn;
  }

  async createRetrievalJob(params: {
    userId: string;
    communityId: string;
    mode: 'admins' | 'participants';
    telegramAccountId?: string | null;
    ipAddress?: string;
  }): Promise<RetrievalJobStatusDto> {
    const communityRepo = new CommunityRepository(this.conn);
    const jobRepo = new RetrievalJobRepository(this.conn);
    const accountRepo = new TelegramAccountRepository(this.conn);
    const participantRepo = new ParticipantRepository(this.conn);

    const community = await communityRepo.findOwnedById(
      params.communityId,
      params.userId,
    );
    if (!community) {
      throw new RetrievalJobError(
        'Community not found or access denied.',
        404,
        'COMMUNITY_NOT_FOUND',
      );
    }

    const activeExisting = await jobRepo.findActiveForCommunity(
      params.userId,
      community.id,
    );
    if (activeExisting) {
      throw new RetrievalJobError(
        'An active retrieval job is already running for this community. Wait for completion or cancel it first.',
        409,
        'DUPLICATE_ACTIVE_JOB',
        true,
      );
    }

    let selectedAccountId: string | null = null;
    if (params.telegramAccountId) {
      const account = await accountRepo.findRawOwnedAccount(
        params.telegramAccountId,
        params.userId,
      );
      if (!account || account.accountStatus !== 'active') {
        throw new RetrievalJobError(
          'Selected Telegram account is unavailable or inactive.',
          400,
          'ACCOUNT_UNAVAILABLE',
        );
      }
      selectedAccountId = account.id;
    } else {
      const activeAccount = await accountRepo.findActiveByUser(params.userId);
      selectedAccountId = activeAccount?.id ?? null;
    }

    if (params.mode === 'participants' && !selectedAccountId) {
      throw new RetrievalJobError(
        'Participant retrieval requires an active connected Telegram account.',
        400,
        'MTPROTO_ACCOUNT_REQUIRED',
      );
    }

    const job = await jobRepo.createJob({
      userId: params.userId,
      communityId: community.id,
      telegramAccountId: selectedAccountId,
      mode: params.mode,
      reportedMemberCount: community.memberCount ?? null,
    });

    const counts = await participantRepo.getCountsForCommunity(
      params.userId,
      community.id,
    );

    await logAudit(this.conn, {
      actorUserId: params.userId,
      action: 'retrieval_job_created',
      resourceType: 'retrieval_job',
      resourceId: job.id,
      ipAddress: params.ipAddress,
      details: {
        communityId: community.id,
        mode: params.mode,
        hasMtprotoAccount: Boolean(selectedAccountId),
      },
    });

    return {
      ...toRetrievalJobDto(job),
      exportableRecords: counts.exportableRecords,
    };
  }

  async getOwnedJob(
    jobId: string,
    userId: string,
  ): Promise<RetrievalJobStatusDto> {
    const jobRepo = new RetrievalJobRepository(this.conn);
    const job = await jobRepo.findOwnedById(jobId, userId);
    if (!job) {
      throw new RetrievalJobError('Retrieval job not found.', 404, 'JOB_NOT_FOUND');
    }
    return toRetrievalJobDto(job);
  }

  async listOwnedJobs(
    userId: string,
    communityId?: string,
  ): Promise<RetrievalJobStatusDto[]> {
    const rows = await new RetrievalJobRepository(this.conn).listByUser(
      userId,
      communityId,
      25,
    );
    return rows.map(toRetrievalJobDto);
  }

  async cancelOwnedJob(params: {
    jobId: string;
    userId: string;
    ipAddress?: string;
  }): Promise<RetrievalJobStatusDto> {
    const jobRepo = new RetrievalJobRepository(this.conn);
    const cancelled = await jobRepo.cancelOwnedJob(params.jobId, params.userId);
    if (!cancelled) {
      throw new RetrievalJobError('Retrieval job not found.', 404, 'JOB_NOT_FOUND');
    }

    await logAudit(this.conn, {
      actorUserId: params.userId,
      action: 'retrieval_job_cancelled',
      resourceType: 'retrieval_job',
      resourceId: cancelled.id,
      ipAddress: params.ipAddress,
    });

    return toRetrievalJobDto(cancelled);
  }
}
