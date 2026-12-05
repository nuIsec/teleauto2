import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { getIntegrationStatus, loadConfig } from '../config/env.ts';
import {
  generateId,
  getAffectedRows,
  getDatabase,
  type AppDb,
  type DatabaseConnection,
} from '../database/index.ts';
import {
  adminMagicTokens,
  adminSettings,
  oauthAccounts,
  platformSettings,
  sessions,
  users,
} from '../database/schema.ts';
import {
  authRateLimiter,
  blockCheckMiddleware,
  clearSessionCookie,
  getClientIp,
  OAUTH_STATE_COOKIE_NAME,
  type RequestWithAuth,
  setSessionCookie,
  setTempCookie,
} from '../middleware/security.ts';
import {
  sendAdminMagicLinkEmail,
  sendSecurityAlertEmail,
} from '../services/emailService.ts';
import {
  handleInvalidAdminAttempt,
  isIpBlocked,
  logAudit,
  logSecurityEvent,
  recordLoginAttempt,
} from '../services/securityService.ts';
import {
  ensureUserSubscription,
  getUserSubscriptionSummary,
  getUserUsageMetrics,
} from '../services/subscriptionService.ts';
import {
  decryptSecret,
  encryptSecret,
  generateSecureToken,
  sha256Hex,
  timingSafeEqualStr,
} from '../utils/crypto.ts';

const adminRequestSchema = z.object({
  email: z.string().trim().email().max(255),
});

export interface GoogleIdentityProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
}

function safeDecryptOptional(
  payload: string | null | undefined,
  cfg: ReturnType<typeof loadConfig>,
): string {
  if (!payload) return '';
  try {
    return decryptSecret(payload, cfg.encryptionKey, {
      primaryKeyId: cfg.encryptionKeyId,
      previousKeys: cfg.encryptionPreviousKeys,
    });
  } catch {
    return '';
  }
}

export async function completeGoogleUserSignIn(
  conn: DatabaseConnection,
  profile: GoogleIdentityProfile,
  meta: {
    ipAddress: string;
    userAgent?: string;
    encryptionKey: string;
    encryptionKeyId?: string;
  },
): Promise<{ userId: string; role: 'user' | 'admin'; rawSessionToken: string; expiresAt: number }> {
  if (!profile.emailVerified) {
    throw new Error('Google account email is not verified.');
  }

  const normalizedEmail = profile.email.trim().toLowerCase();
  const now = Date.now();
  const cfg = loadConfig();

  const [platform] = await conn.db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.id, 'default'))
    .limit(1);

  const [existingOauth] = await conn.db
    .select()
    .from(oauthAccounts)
    .where(
      and(
        eq(oauthAccounts.provider, 'google'),
        eq(oauthAccounts.providerAccountId, profile.sub),
      ),
    )
    .limit(1);

  const [existingUserByEmail] = await conn.db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!existingOauth && !existingUserByEmail && platform && !platform.allowRegistrations) {
    throw new Error('New registrations are currently disabled by the administrator.');
  }

  const txResult = await conn.db.transaction(async (tx) => {
    let user = existingOauth
      ? (
          await tx
            .select()
            .from(users)
            .where(eq(users.id, existingOauth.userId))
            .limit(1)
        )[0]
      : existingUserByEmail;

    if (user && user.status === 'suspended') {
      throw new Error('This account has been suspended.');
    }

    const isConfiguredAdmin =
      Boolean(cfg.adminEmail) && timingSafeEqualStr(normalizedEmail, cfg.adminEmail);

    if (!user) {
      const newUserId = generateId('usr');
      const role: 'user' | 'admin' = isConfiguredAdmin ? 'admin' : 'user';
      await tx.insert(users).values({
        id: newUserId,
        email: normalizedEmail,
        name: profile.name || normalizedEmail.split('@')[0],
        avatarUrl: profile.picture ?? null,
        role,
        status: 'active',
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      });
      [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, newUserId))
        .limit(1);
    } else {
      await tx
        .update(users)
        .set({
          name: profile.name || user.name,
          avatarUrl: profile.picture ?? user.avatarUrl,
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, user.id));
    }

    if (!existingOauth) {
      await tx.insert(oauthAccounts).values({
        id: generateId('oa'),
        userId: user.id,
        provider: 'google',
        providerAccountId: profile.sub,
        accessTokenEnc: profile.accessToken
          ? encryptSecret(profile.accessToken, meta.encryptionKey, meta.encryptionKeyId)
          : null,
        refreshTokenEnc: profile.refreshToken
          ? encryptSecret(profile.refreshToken, meta.encryptionKey, meta.encryptionKeyId)
          : null,
        expiresAt: profile.expiresAt ?? null,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await tx
        .update(oauthAccounts)
        .set({
          accessTokenEnc: profile.accessToken
            ? encryptSecret(profile.accessToken, meta.encryptionKey, meta.encryptionKeyId)
            : existingOauth.accessTokenEnc,
          refreshTokenEnc: profile.refreshToken
            ? encryptSecret(profile.refreshToken, meta.encryptionKey, meta.encryptionKeyId)
            : existingOauth.refreshTokenEnc,
          expiresAt: profile.expiresAt ?? existingOauth.expiresAt,
          updatedAt: now,
        })
        .where(eq(oauthAccounts.id, existingOauth.id));
    }

    const role: 'user' | 'admin' = user.role === 'admin' ? 'admin' : 'user';
    await ensureUserSubscription(tx as unknown as AppDb, user.id, role);

    const rawSessionToken = generateSecureToken(32);
    const expiresAt = now + 7 * 24 * 60 * 60 * 1000;
    await tx.insert(sessions).values({
      id: generateId('ses'),
      userId: user.id,
      tokenHash: sha256Hex(rawSessionToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      expiresAt,
      createdAt: now,
    });

    await recordLoginAttempt(tx as unknown as AppDb, {
      email: normalizedEmail,
      ipAddress: meta.ipAddress,
      attemptType: 'google_oauth',
      success: true,
      userAgent: meta.userAgent,
    });

    await logAudit(tx as unknown as AppDb, {
      actorUserId: user.id,
      action: 'google_oauth_login',
      resourceType: 'session',
      ipAddress: meta.ipAddress,
    });

    return { userId: user.id, role, rawSessionToken, expiresAt };
  });

  return txResult;
}

export async function verifyAdminMagicTokenAtomic(
  conn: DatabaseConnection,
  rawToken: string,
  meta: { ipAddress: string; userAgent?: string },
): Promise<
  | { ok: true; rawSessionToken: string; expiresAt: number; userId: string }
  | { ok: false; reason: string }
> {
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
    await handleInvalidAdminAttempt(conn, {
      ipAddress: meta.ipAddress,
      email: 'unknown',
      attemptType: 'admin_magic_verify',
      failureReason: 'Malformed magic token',
      userAgent: meta.userAgent,
    });
    return { ok: false, reason: 'Invalid verification link.' };
  }

  const tokenHash = sha256Hex(rawToken);
  const now = Date.now();

  const tokenRow = await conn.db.transaction(async (tx) => {
    const [candidate] = await tx
      .select()
      .from(adminMagicTokens)
      .where(
        and(
          eq(adminMagicTokens.tokenHash, tokenHash),
          isNull(adminMagicTokens.usedAt),
          gt(adminMagicTokens.expiresAt, now),
        ),
      )
      .limit(1);

    if (!candidate) {
      return null;
    }

    const updated = await tx
      .update(adminMagicTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(adminMagicTokens.id, candidate.id),
          isNull(adminMagicTokens.usedAt),
        ),
      );

    if (getAffectedRows(updated) !== 1) {
      return null;
    }

    return candidate;
  });

  if (!tokenRow) {
    await handleInvalidAdminAttempt(conn, {
      ipAddress: meta.ipAddress,
      email: 'unknown',
      attemptType: 'admin_magic_verify',
      failureReason: 'Expired, missing, or replayed magic token',
      userAgent: meta.userAgent,
    });
    return { ok: false, reason: 'Verification link is invalid or expired.' };
  }

  const adminEmail = tokenRow.email.toLowerCase();
  const sessionResult = await conn.db.transaction(async (tx) => {
    let [user] = await tx
      .select()
      .from(users)
      .where(eq(users.email, adminEmail))
      .limit(1);

    if (!user) {
      const newId = generateId('usr');
      await tx.insert(users).values({
        id: newId,
        email: adminEmail,
        name: 'Platform Administrator',
        role: 'admin',
        status: 'active',
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      });
      [user] = await tx.select().from(users).where(eq(users.id, newId)).limit(1);
    } else {
      await tx
        .update(users)
        .set({
          role: 'admin',
          status: 'active',
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, user.id));
    }

    await ensureUserSubscription(tx as unknown as AppDb, user.id, 'admin');

    const [settings] = await tx
      .select()
      .from(adminSettings)
      .where(eq(adminSettings.id, 'default'))
      .limit(1);
    const sessionTtlDays = settings?.sessionTtlDays ?? 7;
    const rawSessionToken = generateSecureToken(32);
    const expiresAt = now + sessionTtlDays * 24 * 60 * 60 * 1000;

    await tx.insert(sessions).values({
      id: generateId('ses'),
      userId: user.id,
      tokenHash: sha256Hex(rawSessionToken),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      expiresAt,
      createdAt: now,
    });

    await recordLoginAttempt(tx as unknown as AppDb, {
      email: adminEmail,
      ipAddress: meta.ipAddress,
      attemptType: 'admin_magic_verify',
      success: true,
      userAgent: meta.userAgent,
    });

    await logSecurityEvent(tx as unknown as AppDb, {
      eventType: 'admin_session_established',
      severity: 'info',
      ipAddress: meta.ipAddress,
      userId: user.id,
    });

    await logAudit(tx as unknown as AppDb, {
      actorUserId: user.id,
      action: 'admin_magic_login',
      resourceType: 'session',
      ipAddress: meta.ipAddress,
    });

    return { userId: user.id, rawSessionToken, expiresAt };
  });

  return { ok: true, ...sessionResult };
}

export function createAuthRouter(): Router {
  const router = Router();

  router.get('/auth/me', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    const cfg = loadConfig();
    const integrations = getIntegrationStatus(cfg);
    const [platform] = await conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .limit(1);
    const brand = {
      platformName: platform?.platformName || 'TeleBridge',
      logoUrl: platform?.logoUrl || '',
    };

    if (!req.authUser) {
      res.json({
        authenticated: false,
        user: null,
        subscription: null,
        usage: null,
        brand,
        integrations: {
          googleOAuthConfigured: integrations.googleOAuthConfigured,
        },
      });
      return;
    }

    const subscription = await getUserSubscriptionSummary(conn, req.authUser.id);
    const usage = await getUserUsageMetrics(conn, req.authUser.id);

    res.json({
      authenticated: true,
      user: req.authUser,
      subscription,
      usage,
      brand,
      integrations:
        req.authUser.role === 'admin'
          ? integrations
          : { googleOAuthConfigured: integrations.googleOAuthConfigured },
    });
  });

  router.post('/auth/logout', async (req: RequestWithAuth, res) => {
    const conn = await getDatabase();
    if (req.authSessionId) {
      await conn.db.delete(sessions).where(eq(sessions.id, req.authSessionId));
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.get('/auth/google', authRateLimiter, (req, res) => {
    const cfg = loadConfig();
    if (!cfg.googleClientId || !cfg.googleClientSecret || !cfg.googleCallbackUrl) {
      res.status(503).json({
        error:
          'Google OAuth is not configured on this server. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL.',
      });
      return;
    }

    const state = generateSecureToken(24);
    const nonce = generateSecureToken(24);
    const signedPayload = `${state}.${nonce}.${sha256Hex(`${state}:${nonce}:${cfg.sessionSecret}`)}`;
    setTempCookie(req, res, OAUTH_STATE_COOKIE_NAME, signedPayload, 10 * 60 * 1000);

    const client = new OAuth2Client(
      cfg.googleClientId,
      cfg.googleClientSecret,
      cfg.googleCallbackUrl,
    );
    const authUrl = client.generateAuthUrl({
      access_type: 'offline',
      scope: ['openid', 'email', 'profile'],
      state,
      nonce,
      prompt: 'select_account',
    });

    res.redirect(authUrl);
  });

  router.get('/auth/google/callback', authRateLimiter, async (req, res) => {
    const cfg = loadConfig();
    if (!cfg.googleClientId || !cfg.googleClientSecret || !cfg.googleCallbackUrl) {
      res.redirect('/?auth_error=oauth_unconfigured');
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const stateCookie = req.cookies?.[OAUTH_STATE_COOKIE_NAME];

    if (!code || !state || typeof stateCookie !== 'string') {
      res.redirect('/?auth_error=invalid_oauth_state');
      return;
    }

    const [cookieState, cookieNonce, cookieSig] = stateCookie.split('.');
    const expectedSig = sha256Hex(`${cookieState}:${cookieNonce}:${cfg.sessionSecret}`);
    if (
      !cookieState ||
      !cookieNonce ||
      !cookieSig ||
      !timingSafeEqualStr(cookieState, state) ||
      !timingSafeEqualStr(cookieSig, expectedSig)
    ) {
      res.redirect('/?auth_error=oauth_csrf_mismatch');
      return;
    }

    const conn = await getDatabase();
    const clientIp = getClientIp(req);
    const userAgent = req.headers['user-agent'];

    try {
      const oauth2Client = new OAuth2Client(
        cfg.googleClientId,
        cfg.googleClientSecret,
        cfg.googleCallbackUrl,
      );
      const { tokens } = await oauth2Client.getToken(code);
      if (!tokens.id_token) {
        throw new Error('Missing Google ID token.');
      }

      const ticket = await oauth2Client.verifyIdToken({
        idToken: tokens.id_token,
        audience: cfg.googleClientId,
      });
      const payload = ticket.getPayload();
      if (!payload || !payload.sub || !payload.email) {
        throw new Error('Incomplete Google identity payload.');
      }
      if (payload.nonce && !timingSafeEqualStr(payload.nonce, cookieNonce)) {
        throw new Error('Invalid OIDC nonce.');
      }

      const result = await completeGoogleUserSignIn(
        conn,
        {
          sub: payload.sub,
          email: payload.email,
          emailVerified: Boolean(payload.email_verified),
          name: payload.name || payload.email.split('@')[0],
          picture: payload.picture,
          accessToken: tokens.access_token || undefined,
          refreshToken: tokens.refresh_token || undefined,
          expiresAt: tokens.expiry_date || undefined,
        },
        {
          ipAddress: clientIp,
          userAgent,
          encryptionKey: cfg.encryptionKey,
          encryptionKeyId: cfg.encryptionKeyId,
        },
      );

      res.clearCookie(OAUTH_STATE_COOKIE_NAME, { path: '/' });
      setSessionCookie(req, res, result.rawSessionToken, 7 * 24 * 60 * 60 * 1000);
      res.redirect('/dash');
    } catch (err) {
      await recordLoginAttempt(conn, {
        email: 'google_oauth',
        ipAddress: clientIp,
        attemptType: 'google_oauth',
        success: false,
        failureReason: err instanceof Error ? err.message : 'OAuth error',
        userAgent,
      });
      res.redirect('/?auth_error=google_signin_failed');
    }
  });

  router.post(
    '/auth/admin/request-link',
    authRateLimiter,
    blockCheckMiddleware,
    async (req, res) => {
      const conn = await getDatabase();
      const cfg = loadConfig();
      const ip = getClientIp(req);
      const userAgent = req.headers['user-agent'];

      if (await isIpBlocked(conn, ip)) {
        res.json({
          ok: true,
          message:
            'If the submitted address is authorized, a verification link has been sent.',
        });
        return;
      }

      const parsed = adminRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        await handleInvalidAdminAttempt(conn, {
          ipAddress: ip,
          email: typeof req.body?.email === 'string' ? req.body.email : 'invalid',
          attemptType: 'admin_magic_request',
          failureReason: 'Invalid email format',
          userAgent,
        });
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }

      const submittedEmail = parsed.data.email.toLowerCase();
      const configuredAdminEmail = cfg.adminEmail;

      if (!configuredAdminEmail) {
        res.status(503).json({
          error: 'Administrator sign-in is currently unavailable.',
        });
        return;
      }

      const matches = timingSafeEqualStr(submittedEmail, configuredAdminEmail);
      const [platform] = await conn.db
        .select()
        .from(platformSettings)
        .where(eq(platformSettings.id, 'default'))
        .limit(1);
      const platformName = platform?.platformName || 'TeleBridge';

      if (!matches) {
        const result = await handleInvalidAdminAttempt(conn, {
          ipAddress: ip,
          email: submittedEmail,
          attemptType: 'admin_magic_request',
          failureReason: 'Unauthorized email address',
          userAgent,
        });

        const smtpOverride = platform?.smtpHost
          ? {
              host: platform.smtpHost,
              port: platform.smtpPort,
              user: platform.smtpUser,
              pass: safeDecryptOptional(platform.smtpPassEnc, cfg),
              from: platform.smtpFrom,
            }
          : undefined;

        if (result.blockedNow) {
          void sendSecurityAlertEmail(
            {
              platformName,
              to: configuredAdminEmail,
              eventTitle: 'IP Blocked After Repeated Invalid Admin Attempts',
              details: `IP address ${ip} reached ${result.consecutiveFailures} consecutive invalid administrator authentication attempts and has been persistently blocked.`,
              ipAddress: ip,
            },
            smtpOverride,
          );
        }

        res.json({
          ok: true,
          message:
            'If the submitted address is authorized, a verification link has been sent.',
        });
        return;
      }

      const rawToken = generateSecureToken(32);
      const tokenHash = sha256Hex(rawToken);
      const now = Date.now();
      const [settings] = await conn.db
        .select()
        .from(adminSettings)
        .where(eq(adminSettings.id, 'default'))
        .limit(1);
      const ttlMinutes = settings?.magicLinkTtlMinutes ?? 10;

      await conn.db.insert(adminMagicTokens).values({
        id: generateId('amt'),
        email: configuredAdminEmail,
        tokenHash,
        ipAddress: ip,
        expiresAt: now + ttlMinutes * 60 * 1000,
        createdAt: now,
      });

      await recordLoginAttempt(conn, {
        email: configuredAdminEmail,
        ipAddress: ip,
        attemptType: 'admin_magic_request',
        success: true,
        userAgent,
      });

      const hostHeader =
        (typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim()
          : undefined) || req.headers.host;
      const proto =
        (typeof req.headers['x-forwarded-proto'] === 'string'
          ? req.headers['x-forwarded-proto'].split(',')[0].trim()
          : undefined) || req.protocol;
      const origin = cfg.appUrl || `${proto}://${hostHeader}`;
      const magicUrl = `${origin}/api/auth/admin/verify?token=${rawToken}`;

      const smtpOverride = platform?.smtpHost
        ? {
            host: platform.smtpHost,
            port: platform.smtpPort,
            user: platform.smtpUser,
            pass: safeDecryptOptional(platform.smtpPassEnc, cfg),
            from: platform.smtpFrom,
          }
        : undefined;

      const mailResult = await sendAdminMagicLinkEmail(
        {
          platformName,
          to: configuredAdminEmail,
          magicUrl,
          expiresMinutes: ttlMinutes,
          requestIp: ip,
        },
        smtpOverride,
      );

      if (!mailResult.sent) {
        res.status(503).json({
          error: 'Email delivery is currently unavailable. Please check your mail configuration.',
        });
        return;
      }

      res.json({
        ok: true,
        message:
          'If the submitted address is authorized, a verification link has been sent.',
      });
    },
  );

  router.get(
    '/auth/admin/verify',
    authRateLimiter,
    blockCheckMiddleware,
    async (req, res) => {
      const conn = await getDatabase();
      const ip = getClientIp(req);
      const userAgent = req.headers['user-agent'];

      if (await isIpBlocked(conn, ip)) {
        res.redirect('/login-admin?error=invalid_or_expired');
        return;
      }

      const token = typeof req.query.token === 'string' ? req.query.token : '';
      const result = await verifyAdminMagicTokenAtomic(conn, token, {
        ipAddress: ip,
        userAgent,
      });

      if (!result.ok) {
        res.redirect('/login-admin?error=invalid_or_expired');
        return;
      }

      const [settings] = await conn.db
        .select()
        .from(adminSettings)
        .where(eq(adminSettings.id, 'default'))
        .limit(1);
      const ttlMs = (settings?.sessionTtlDays ?? 7) * 24 * 60 * 60 * 1000;

      setSessionCookie(req, res, result.rawSessionToken, ttlMs);
      res.redirect('/dashboard');
    },
  );

  return router;
}
