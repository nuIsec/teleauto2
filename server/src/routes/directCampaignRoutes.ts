import { Router } from 'express';
import { z } from 'zod';
import { getDatabase } from '../database/index.ts';
import {
  getClientIp,
  requireAuth,
  type RequestWithAuth,
} from '../middleware/security.ts';
import {
  DirectCampaignError,
  DirectMemberService,
} from '../services/telegram/directMemberService.ts';
import { sendApiError, sendApiSuccess } from '../utils/errors.ts';

function paramStr(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '');
}

const createDirectCampaignSchema = z.object({
  communityId: z.string().trim().min(3).max(120),
  telegramAccountId: z.string().trim().min(3).max(120),
  name: z.string().trim().min(2).max(120),
  delaySeconds: z.number().int().min(2).max(3600),
  maxSize: z.number().int().min(1).max(50000),
  userIds: z
    .array(z.string().trim().min(5).max(24))
    .min(1)
    .max(50000),
  consentConfirmed: z.literal(true),
});

export function createDirectCampaignRouter(): Router {
  const router = Router();
  router.use('/direct-campaigns', requireAuth);

  router.get('/direct-campaigns', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const campaigns = await new DirectMemberService(conn).listCampaigns(
      req.authUser!.id,
    );
    sendApiSuccess(res, req, { campaigns });
  });

  router.post('/direct-campaigns', async (req: RequestWithAuth, res) => {
    const parsed = createDirectCampaignSchema.safeParse(req.body);
    if (!parsed.success) {
      sendApiError(
        res,
        req,
        400,
        'INVALID_INPUT',
        parsed.error.issues[0]?.message ||
          'Provide a valid destination, Telegram account, consent confirmation, and numeric user IDs.',
      );
      return;
    }

    const conn = await getDatabase();
    const service = new DirectMemberService(conn);
    try {
      const campaign = await service.createCampaign({
        userId: req.authUser!.id,
        communityId: parsed.data.communityId,
        telegramAccountId: parsed.data.telegramAccountId,
        name: parsed.data.name,
        delaySeconds: parsed.data.delaySeconds,
        maxSize: parsed.data.maxSize,
        userIds: parsed.data.userIds,
        consentConfirmed: parsed.data.consentConfirmed,
        ipAddress: getClientIp(req),
      });
      sendApiSuccess(res, req, { campaign }, 201);
    } catch (err) {
      if (err instanceof DirectCampaignError) {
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
        'DIRECT_CAMPAIGN_CREATE_FAILED',
        'Unable to create direct member addition campaign.',
      );
    }
  });

  router.get('/direct-campaigns/:id', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    try {
      const details = await new DirectMemberService(conn).getOwnedCampaignDetails(
        paramStr(req.params.id),
        req.authUser!.id,
      );
      sendApiSuccess(res, req, details);
    } catch (err) {
      if (err instanceof DirectCampaignError) {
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
        'DIRECT_CAMPAIGN_FETCH_FAILED',
        'Unable to load direct campaign details.',
      );
    }
  });

  router.post(
    '/direct-campaigns/:id/:action',
    async (req: RequestWithAuth, res) => {
      const action = paramStr(req.params.action);
      if (
        action !== 'start' &&
        action !== 'pause' &&
        action !== 'resume' &&
        action !== 'cancel'
      ) {
        sendApiError(
          res,
          req,
          400,
          'INVALID_ACTION',
          'Unsupported direct campaign action.',
        );
        return;
      }

      const conn = await getDatabase();
      try {
        const campaign = await new DirectMemberService(conn).controlCampaign({
          campaignId: paramStr(req.params.id),
          userId: req.authUser!.id,
          action,
          ipAddress: getClientIp(req),
        });
        sendApiSuccess(res, req, { campaign });
      } catch (err) {
        if (err instanceof DirectCampaignError) {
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
          'DIRECT_CAMPAIGN_CONTROL_FAILED',
          'Unable to update direct campaign state.',
        );
      }
    },
  );

  return router;
}
