import { Router } from 'express';
import { z } from 'zod';
import { getDatabase } from '../database/index.ts';
import { TelegramBotClient } from '../integrations/telegram/botApiClient.ts';
import { MtprotoServiceError, TelegramServiceError } from '../integrations/telegram/telegramErrors.ts';
import {
  getClientIp,
  requireAuth,
  retrievalJobRateLimiter,
  type RequestWithAuth,
} from '../middleware/security.ts';
import { CommunityRepository } from '../repositories/communityRepository.ts';
import { ParticipantRepository } from '../repositories/participantRepository.ts';
import {
  RetrievalJobRepository,
  toRetrievalJobDto,
} from '../repositories/retrievalJobRepository.ts';
import { logAudit } from '../services/securityService.ts';
import { checkSubscriptionAllowance, getUserSubscriptionSummary } from '../services/subscriptionService.ts';
import { CommunityInspectionService } from '../services/telegram/communityInspectionService.ts';
import {
  RetrievalJobError,
  RetrievalJobService,
} from '../services/telegram/retrievalJobService.ts';
import { streamParticipantsToCsvLines } from '../utils/csv.ts';
import {
  getOrCreateRequestId,
  sendApiError,
  sendApiSuccess,
} from '../utils/errors.ts';

function paramStr(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '');
}

const inspectChannelSchema = z.object({
  username: z.string().trim().min(2).max(160),
  includeAdmins: z.boolean().optional().default(false),
  useMtproto: z.boolean().optional().default(true),
});

const createRetrievalJobSchema = z.object({
  communityId: z.string().trim().min(3).max(120),
  mode: z.enum(['admins', 'participants']).default('participants'),
  telegramAccountId: z.string().trim().min(3).max(120).optional().nullable(),
});

function parseRestrictionsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    return [];
  }
}

export function createTelegramRouter(): Router {
  const router = Router();
  router.use('/telegram', requireAuth);

  const handleInspect = async (req: RequestWithAuth, res: import('express').Response) => {
    const parsed = inspectChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      sendApiError(
        res,
        req,
        400,
        'INVALID_INPUT',
        'Provide a valid Telegram channel username or public t.me link.',
      );
      return;
    }

    const conn = await getDatabase();
    const userId = req.authUser!.id;
    const quota = await checkSubscriptionAllowance(conn, userId, 'channel_lookup');
    if (!quota.allowed) {
      sendApiError(res, req, 403, 'QUOTA_EXCEEDED', quota.reason || 'Quota exceeded.');
      return;
    }

    try {
      const inspectionService = new CommunityInspectionService(conn);
      const community = await inspectionService.inspectCommunity({
        userId,
        targetInput: parsed.data.username,
        includeAdmins: parsed.data.includeAdmins,
        useMtproto: parsed.data.useMtproto,
        ipAddress: getClientIp(req),
      });

      const requestId = getOrCreateRequestId(req);
      res.json({
        success: true,
        data: { community },
        community,
        requestId,
      });
    } catch (err) {
      if (err instanceof TelegramServiceError || err instanceof MtprotoServiceError) {
        sendApiError(
          res,
          req,
          err.statusCode,
          err.code,
          err.message,
          err.retryable,
        );
        return;
      }
      sendApiError(
        res,
        req,
        502,
        'INSPECTION_FAILED',
        'Unable to retrieve Telegram community information.',
        true,
      );
    }
  };

  router.post('/telegram/inspect', handleInspect);
  router.post('/telegram/communities/inspect', handleInspect);

  router.get('/telegram/communities', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const userId = req.authUser!.id;
    const communityRepo = new CommunityRepository(conn);
    const participantRepo = new ParticipantRepository(conn);
    const rows = await communityRepo.listByUser(userId, 50);

    const list = await Promise.all(
      rows.map(async (c) => {
        const counts = await participantRepo.getCountsForCommunity(userId, c.id);
        return {
          ...c,
          accessStatus: c.accessStatus || 'accessible',
          participantVisibility: c.participantVisibility || 'unknown',
          dataSource: c.dataSource || 'bot_api',
          restrictions: parseRestrictionsJson(c.restrictionsJson),
          inspectedAt: new Date(c.lastSyncedAt).toISOString(),
          photoUrl: c.photoFileId
            ? `/api/telegram/photo/${encodeURIComponent(c.photoFileId)}`
            : null,
          counts,
        };
      }),
    );

    const requestId = getOrCreateRequestId(req);
    res.json({
      success: true,
      data: { communities: list },
      communities: list,
      requestId,
    });
  });

  router.get('/telegram/communities/:id', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const userId = req.authUser!.id;
    const communityId = paramStr(req.params.id);

    const communityRepo = new CommunityRepository(conn);
    const participantRepo = new ParticipantRepository(conn);
    const jobRepo = new RetrievalJobRepository(conn);

    const community = await communityRepo.findOwnedById(communityId, userId);
    if (!community) {
      sendApiError(res, req, 404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
      return;
    }

    const [counts, jobs, exports] = await Promise.all([
      participantRepo.getCountsForCommunity(userId, community.id),
      jobRepo.listByUser(userId, community.id, 10),
      jobRepo.listExportHistory(userId, community.id, 10),
    ]);

    sendApiSuccess(res, req, {
      community: {
        ...community,
        accessStatus: community.accessStatus || 'accessible',
        participantVisibility: community.participantVisibility || 'unknown',
        dataSource: community.dataSource || 'bot_api',
        restrictions: parseRestrictionsJson(community.restrictionsJson),
        inspectedAt: new Date(community.lastSyncedAt).toISOString(),
        photoUrl: community.photoFileId
          ? `/api/telegram/photo/${encodeURIComponent(community.photoFileId)}`
          : null,
      },
      counts,
      latestJob: jobs[0] ? toRetrievalJobDto(jobs[0]) : null,
      jobs: jobs.map(toRetrievalJobDto),
      exportHistory: exports,
    });
  });

  router.get(
    '/telegram/communities/:id/participants',
    async (req: RequestWithAuth, res) => {
      const conn = await getDatabase();
      const userId = req.authUser!.id;
      const communityId = paramStr(req.params.id);

      const community = await new CommunityRepository(conn).findOwnedById(
        communityId,
        userId,
      );
      if (!community) {
        sendApiError(res, req, 404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
        return;
      }

      const rawRole = typeof req.query.role === 'string' ? req.query.role : 'all';
      const roleFilter: 'all' | 'admins' | 'members' =
        rawRole === 'admins' || rawRole === 'members' ? rawRole : 'all';
      const page = Math.max(1, Number(req.query.page || 1));
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize || 50)));

      const participantRepo = new ParticipantRepository(conn);
      const [{ rows, total }, counts] = await Promise.all([
        participantRepo.listByCommunity({
          userId,
          communityId: community.id,
          roleFilter,
          page,
          pageSize,
        }),
        participantRepo.getCountsForCommunity(userId, community.id),
      ]);

      sendApiSuccess(res, req, {
        participants: rows.map((r) => ({
          id: r.id,
          telegramUserId: r.telegramUserId,
          username: r.username,
          firstName: r.firstName,
          role: r.role,
          retrievalSource: r.retrievalSource,
          isExportable: r.isExportable,
          retrievedAt: new Date(r.retrievedAt).toISOString(),
        })),
        counts,
        restrictions: parseRestrictionsJson(community.restrictionsJson),
        participantVisibility: community.participantVisibility || 'unknown',
        pagination: { page, pageSize, total },
      });
    },
  );

  router.get('/telegram/communities/:id/export', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const userId = req.authUser!.id;
    const communityId = paramStr(req.params.id);

    const community = await new CommunityRepository(conn).findOwnedById(
      communityId,
      userId,
    );
    if (!community) {
      sendApiError(res, req, 404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
      return;
    }

    const mode = req.query.mode === 'structured' ? 'structured' : 'ids_only';
    const rawRole = typeof req.query.role === 'string' ? req.query.role : 'all';
    const roleFilter: 'all' | 'admins' | 'members' =
      rawRole === 'admins' || rawRole === 'members' ? rawRole : 'all';
    const requestedLimit = req.query.limit ? Number(req.query.limit) : undefined;
    const limit =
      requestedLimit && Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(Math.floor(requestedLimit), 100000)
        : undefined;
    const jobId =
      typeof req.query.jobId === 'string' && req.query.jobId.trim()
        ? req.query.jobId.trim()
        : null;

    const participantRepo = new ParticipantRepository(conn);
    const records = await participantRepo.listAllForExport({
      userId,
      communityId: community.id,
      roleFilter,
      limit,
    });

    if (records.length === 0) {
      sendApiError(
        res,
        req,
        400,
        'NO_EXPORTABLE_RECORDS',
        'No authorized participant records are available to export for this community.',
      );
      return;
    }

    const filename = mode === 'structured' ? 'participants.csv' : 'ids.csv';
    const chunks: string[] = [];
    const stats = streamParticipantsToCsvLines(
      records,
      (chunk) => chunks.push(chunk),
      {
        mode,
        includeBom: mode === 'structured',
        jobId,
        limit,
      },
    );

    if (stats.exportedCount === 0) {
      sendApiError(
        res,
        req,
        400,
        'NO_EXPORTABLE_RECORDS',
        'No valid Telegram user IDs remained for export.',
      );
      return;
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Export-Selected', String(stats.selectedCount));
    res.setHeader('X-Export-Count', String(stats.exportedCount));
    res.setHeader('X-Export-Duplicates', String(stats.duplicateCount));
    res.setHeader('X-Export-Invalid', String(stats.invalidCount));
    res.setHeader('X-Export-Timestamp', stats.exportedAt);

    for (const chunk of chunks) {
      res.write(chunk);
    }
    res.end();

    const jobRepo = new RetrievalJobRepository(conn);
    await Promise.all([
      jobRepo.recordExportLog({
        userId,
        communityId: community.id,
        jobId,
        exportType: 'community_participants',
        selectedCount: stats.selectedCount,
        exportedCount: stats.exportedCount,
        duplicateCount: stats.duplicateCount,
        invalidCount: stats.invalidCount,
        status: 'completed',
      }),
      logAudit(conn, {
        actorUserId: userId,
        action: 'export_community_participants_csv',
        resourceType: 'telegram_community',
        resourceId: community.id,
        ipAddress: getClientIp(req),
        details: {
          mode,
          roleFilter,
          exportedCount: stats.exportedCount,
          duplicateCount: stats.duplicateCount,
          invalidCount: stats.invalidCount,
        },
      }),
    ]);
  });

  router.get('/telegram/exports/history', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const communityId =
      typeof req.query.communityId === 'string' && req.query.communityId.trim()
        ? req.query.communityId.trim()
        : undefined;
    const history = await new RetrievalJobRepository(conn).listExportHistory(
      req.authUser!.id,
      communityId,
      20,
    );
    sendApiSuccess(res, req, { exports: history });
  });

  router.post(
    '/telegram/retrieval-jobs',
    retrievalJobRateLimiter,
    async (req: RequestWithAuth, res) => {
      const parsed = createRetrievalJobSchema.safeParse(req.body);
      if (!parsed.success) {
        sendApiError(
          res,
          req,
          400,
          'INVALID_INPUT',
          'Provide a valid communityId and retrieval mode.',
        );
        return;
      }

      const conn = await getDatabase();
      const userId = req.authUser!.id;
      const sub = await getUserSubscriptionSummary(conn, userId);
      if (!sub || !sub.isActive) {
        sendApiError(
          res,
          req,
          403,
          'SUBSCRIPTION_REQUIRED',
          'An active subscription is required to start participant retrieval jobs.',
        );
        return;
      }

      try {
        const service = new RetrievalJobService(conn);
        const job = await service.createRetrievalJob({
          userId,
          communityId: parsed.data.communityId,
          mode: parsed.data.mode,
          telegramAccountId: parsed.data.telegramAccountId ?? null,
          ipAddress: getClientIp(req),
        });
        sendApiSuccess(res, req, { job }, 201);
      } catch (err) {
        if (err instanceof RetrievalJobError) {
          sendApiError(
            res,
            req,
            err.statusCode,
            err.code,
            err.message,
            err.retryable,
          );
          return;
        }
        sendApiError(
          res,
          req,
          500,
          'JOB_CREATION_FAILED',
          'Unable to queue participant retrieval job.',
          true,
        );
      }
    },
  );

  router.get('/telegram/retrieval-jobs', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const communityId =
      typeof req.query.communityId === 'string' && req.query.communityId.trim()
        ? req.query.communityId.trim()
        : undefined;
    const jobs = await new RetrievalJobService(conn).listOwnedJobs(
      req.authUser!.id,
      communityId,
    );
    sendApiSuccess(res, req, { jobs });
  });

  router.get('/telegram/retrieval-jobs/:id', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    try {
      const job = await new RetrievalJobService(conn).getOwnedJob(
        paramStr(req.params.id),
        req.authUser!.id,
      );
      sendApiSuccess(res, req, { job });
    } catch (err) {
      if (err instanceof RetrievalJobError) {
        sendApiError(res, req, err.statusCode, err.code, err.message, err.retryable);
        return;
      }
      sendApiError(res, req, 500, 'JOB_FETCH_FAILED', 'Unable to load job status.');
    }
  });

  router.post(
    '/telegram/retrieval-jobs/:id/cancel',
    async (req: RequestWithAuth, res) => {
      const conn = await getDatabase();
      try {
        const job = await new RetrievalJobService(conn).cancelOwnedJob({
          jobId: paramStr(req.params.id),
          userId: req.authUser!.id,
          ipAddress: getClientIp(req),
        });
        sendApiSuccess(res, req, { job });
      } catch (err) {
        if (err instanceof RetrievalJobError) {
          sendApiError(
            res,
            req,
            err.statusCode,
            err.code,
            err.message,
            err.retryable,
          );
          return;
        }
        sendApiError(res, req, 500, 'JOB_CANCEL_FAILED', 'Unable to cancel job.');
      }
    },
  );

  router.get('/telegram/photo/:fileId', async (req: RequestWithAuth, res) => {
    const fileId = paramStr(req.params.fileId);
    if (!fileId || !/^[a-zA-Z0-9_-]{8,200}$/.test(fileId)) {
      sendApiError(res, req, 400, 'INVALID_MEDIA_ID', 'Invalid media identifier.');
      return;
    }
    const conn = await getDatabase();
    try {
      const client = new TelegramBotClient(conn);
      const { buffer, contentType } = await client.getFileBytes(fileId);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buffer);
    } catch {
      res.status(404).end();
    }
  });

  return router;
}
