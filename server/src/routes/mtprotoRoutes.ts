import { Router } from 'express';
import { z } from 'zod';
import { getIntegrationStatus, loadConfig } from '../config/env.ts';
import { getDatabase } from '../database/index.ts';
import {
  getMtprotoManager,
  MtprotoServiceError,
} from '../integrations/telegramMtproto.ts';
import {
  authRateLimiter,
  getClientIp,
  requireAuth,
  type RequestWithAuth,
} from '../middleware/security.ts';
import { listUserTelegramAccounts } from '../services/mtprotoSessionService.ts';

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
    const accounts = await listUserTelegramAccounts(conn, req.authUser!.id);

    res.json({
      configured: integrations.telegramMtprotoConfigured,
      accounts,
    });
  });

  router.post(
    '/mtproto/auth/start',
    authRateLimiter,
    async (req: RequestWithAuth, res) => {
      const parsed = startAuthSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Explicit authorization and a valid international phone number are required.',
        });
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
        res.json(result);
      } catch (err) {
        if (err instanceof MtprotoServiceError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({ error: 'Unable to initiate Telegram MTProto verification.' });
      }
    },
  );

  router.post(
    '/mtproto/auth/verify',
    authRateLimiter,
    async (req: RequestWithAuth, res) => {
      const parsed = verifyAuthSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Challenge ID, verification code, and link confirmation are required.',
        });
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
        res.status(201).json({ account });
      } catch (err) {
        if (err instanceof MtprotoServiceError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(502).json({ error: 'Unable to verify Telegram MTProto authorization.' });
      }
    },
  );

  router.post('/mtproto/accounts/:id/verify', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const manager = getMtprotoManager(conn);

    try {
      const account = await manager.verifyAccountConnection({
        userId: req.authUser!.id,
        accountId,
        ipAddress: getClientIp(req),
      });
      res.json({ account });
    } catch (err) {
      if (err instanceof MtprotoServiceError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ error: 'Unable to verify MTProto session connectivity.' });
    }
  });

  router.post('/mtproto/accounts/:id/revoke', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const manager = getMtprotoManager(conn);

    const revoked = await manager.revokeAccount({
      accountId,
      userId: req.authUser!.id,
      actorUserId: req.authUser!.id,
      reason: 'Revoked by account owner',
      ipAddress: getClientIp(req),
    });

    if (!revoked) {
      res.status(404).json({ error: 'Telegram account not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/mtproto/accounts/:id', async (req: RequestWithAuth, res) => {
    const accountId = paramStr(req.params.id);
    const conn = await getDatabase();
    const manager = getMtprotoManager(conn);

    const removed = await manager.disconnectAccount({
      userId: req.authUser!.id,
      accountId,
      ipAddress: getClientIp(req),
    });

    if (!removed) {
      res.status(404).json({ error: 'Telegram account not found.' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
