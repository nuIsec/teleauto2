import { Router } from 'express';
import { z } from 'zod';
import { getIntegrationStatus, loadConfig } from '../config/env.ts';
import { getDatabase } from '../database/index.ts';
import {
  getMtprotoManager,
  MtprotoServiceError,
} from '../integrations/telegram/mtprotoClient.ts';
import {
  authRateLimiter,
  getClientIp,
  requireAuth,
  type RequestWithAuth,
} from '../middleware/security.ts';
import { TelegramAccountService } from '../services/telegram/telegramAccountService.ts';
import { getOrCreateRequestId, sendApiError } from '../utils/errors.ts';

const startAuthSchema = z.object({
  phoneNumber: z
    .string()
    .trim()
    .regex(
      /^\+[1-9]\d{6,15}$/,
      'Enter an international phone number starting with + and country code.',
    ),
  explicitAuthorization: z.literal(true),
});

const verifyAuthSchema = z.object({
  challengeId: z.string().trim().min(6).max(100),
  code: z
    .string()
    .trim()
    .regex(/^\d{4,8}$/, 'Verification code must be 4 to 8 digits.'),
  confirmAccountLink: z.literal(true),
});

function paramStr(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] || '' : value || '';
}

export function createMtprotoRouter(): Router {
  const router = Router();
  router.use('/mtproto', requireAuth);

  router.get('/mtproto/status', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const cfg = loadConfig();
    const integrations = getIntegrationStatus(cfg);
    const accounts = await new TelegramAccountService(conn).listAccounts(
      req.authUser!.id,
    );
    const requestId = getOrCreateRequestId(req);

    res.json({
      success: true,
      data: {
        configured: integrations.telegramMtprotoConfigured,
        accounts,
      },
      configured: integrations.telegramMtprotoConfigured,
      accounts,
      requestId,
    });
  });

  router.post(
    '/mtproto/auth/start',
    authRateLimiter,
    async (req: RequestWithAuth, res) => {
      const parsed = startAuthSchema.safeParse(req.body);
      if (!parsed.success) {
        const msg =
          parsed.error.issues[0]?.message ||
          'Explicit authorization and a valid international phone number are required.';
        sendApiError(res, req, 400, 'INVALID_INPUT', msg);
        return;
      }

      const conn = await getDatabase();
      const manager = getMtprotoManager(conn);

      try {
        const result = await manager.startPhoneAuthorization({
          userId: req.authUser!.id,
          phoneNumber: parsed.data.phoneNumber,
          explicitAuthorization: parsed.data.explicitAuthorization,
          ipAddress: getClientIp(req),
        });
        const requestId = getOrCreateRequestId(req);
        res.json({
          success: true,
          data: result,
          ...result,
          requestId,
        });
      } catch (err) {
        if (err instanceof MtprotoServiceError) {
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
          'MTPROTO_AUTH_START_FAILED',
          'Unable to initiate Telegram MTProto verification.',
          true,
        );
      }
    },
  );

  router.post(
    '/mtproto/auth/verify',
    authRateLimiter,
    async (req: RequestWithAuth, res) => {
      const parsed = verifyAuthSchema.safeParse(req.body);
      if (!parsed.success) {
        const msg =
          parsed.error.issues[0]?.message ||
          'Challenge ID, verification code, and link confirmation are required.';
        sendApiError(res, req, 400, 'INVALID_INPUT', msg);
        return;
      }

      const conn = await getDatabase();
      const manager = getMtprotoManager(conn);

      try {
        const account = await manager.completePhoneAuthorization({
          userId: req.authUser!.id,
          challengeId: parsed.data.challengeId,
          code: parsed.data.code,
          confirmAccountLink: parsed.data.confirmAccountLink,
          ipAddress: getClientIp(req),
        });
        const requestId = getOrCreateRequestId(req);
        res.status(201).json({
          success: true,
          data: { account },
          account,
          requestId,
        });
      } catch (err) {
        if (err instanceof MtprotoServiceError) {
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
          'MTPROTO_AUTH_VERIFY_FAILED',
          'Unable to verify Telegram MTProto authorization.',
          true,
        );
      }
    },
  );

  router.post('/mtproto/accounts/:id/verify', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const service = new TelegramAccountService(conn);

    try {
      const account = await service.verifyConnection({
        userId: req.authUser!.id,
        accountId,
        ipAddress: getClientIp(req),
      });
      const requestId = getOrCreateRequestId(req);
      res.json({
        success: true,
        data: { account },
        account,
        requestId,
      });
    } catch (err) {
      if (err instanceof MtprotoServiceError) {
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
        'MTPROTO_VERIFY_FAILED',
        'Unable to verify MTProto session connectivity.',
        true,
      );
    }
  });

  router.post('/mtproto/accounts/:id/revoke', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const service = new TelegramAccountService(conn);

    const revoked = await service.revokeAccount({
      accountId,
      userId: req.authUser!.id,
      ipAddress: getClientIp(req),
    });

    if (!revoked) {
      sendApiError(res, req, 404, 'ACCOUNT_NOT_FOUND', 'Telegram account not found.');
      return;
    }
    const requestId = getOrCreateRequestId(req);
    res.json({ success: true, ok: true, data: { ok: true }, requestId });
  });

  router.delete('/mtproto/accounts/:id', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const service = new TelegramAccountService(conn);

    const removed = await service.disconnectAccount({
      userId: req.authUser!.id,
      accountId,
      ipAddress: getClientIp(req),
    });

    if (!removed) {
      sendApiError(res, req, 404, 'ACCOUNT_NOT_FOUND', 'Telegram account not found.');
      return;
    }
    const requestId = getOrCreateRequestId(req);
    res.json({ success: true, ok: true, data: { ok: true }, requestId });
  });

  return router;
}
