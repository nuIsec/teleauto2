import type { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { and, eq, gt } from 'drizzle-orm';
import { loadConfig } from '../config/env.ts';
import { getDatabase } from '../database/index.ts';
import { platformSettings, sessions, users } from '../database/schema.ts';
import { normalizeIp, sha256Hex } from '../utils/crypto.ts';
import { isIpBlocked } from '../services/securityService.ts';

export const SESSION_COOKIE_NAME = 'tb_session';
export const OAUTH_STATE_COOKIE_NAME = 'tb_oauth_state';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
}

export interface RequestWithAuth extends Request {
  authUser?: AuthenticatedUser;
  authSessionId?: string;
}

export function createSecurityHeadersMiddleware() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'self'", 'https://*.google.com', 'https://aistudio.google.com'],
      },
    },
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
}

export function isHttpsRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') {
    return true;
  }
  return Boolean(req.secure);
}

export function setSessionCookie(
  req: Request,
  res: Response,
  rawToken: string,
  maxAgeMs: number,
): void {
  const maxAgeSec = Math.floor(maxAgeMs / 1000);
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
    );
  } else {
    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeMs,
    });
  }
}

export function clearSessionCookie(req: Request, res: Response): void {
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
    );
  } else {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  }
}

export function setTempCookie(
  req: Request,
  res: Response,
  name: string,
  value: string,
  maxAgeMs: number,
): void {
  const maxAgeSec = Math.floor(maxAgeMs / 1000);
  if (isHttpsRequest(req)) {
    res.append(
      'Set-Cookie',
      `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`,
    );
  } else {
    res.cookie(name, value, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeMs,
    });
  }
}

export function getClientIp(req: Request): string {
  return normalizeIp(req.ip || req.socket.remoteAddress || 'unknown');
}

export function verifyCsrfOrigin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
  if (safeMethods.has(req.method)) {
    next();
    return;
  }
  const fullPath = req.originalUrl.split('?')[0] || req.path;
  if (fullPath === '/api/telegram/webhook' || req.path === '/telegram/webhook') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const xRequestedWith = req.headers['x-requested-with'];
  const hostHeader =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : undefined) || req.headers.host;

  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (hostHeader && originHost === hostHeader) {
        next();
        return;
      }
      const cfg = loadConfig();
      if (cfg.appUrl) {
        const appHost = new URL(cfg.appUrl).host;
        if (originHost === appHost) {
          next();
          return;
        }
      }
      res.status(403).json({ error: 'Invalid request.' });
      return;
    } catch {
      res.status(403).json({ error: 'Invalid request.' });
      return;
    }
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      const refHost = new URL(referer).host;
      const cfg = loadConfig();
      const appHost = cfg.appUrl ? new URL(cfg.appUrl).host : null;
      if ((hostHeader && refHost === hostHeader) || (appHost && refHost === appHost)) {
        next();
        return;
      }
      res.status(403).json({ error: 'Invalid request.' });
      return;
    } catch {
      res.status(403).json({ error: 'Invalid request.' });
      return;
    }
  }

  if (
    xRequestedWith === 'XMLHttpRequest' ||
    req.headers['content-type']?.includes('application/json')
  ) {
    next();
    return;
  }

  res.status(403).json({ error: 'CSRF verification required.' });
}

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Unable to complete this request right now. Please try again later.' },
});

export const retrievalJobRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Please wait before starting additional retrieval jobs.' },
});

export const exportRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Export rate limit exceeded. Please wait before downloading again.' },
});

export const inspectRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Inspection rate limit exceeded. Please wait before trying again.' },
});

export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Please wait a moment before sending more requests.' },
});

export async function blockCheckMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const fullPath = req.originalUrl.split('?')[0] || req.path;
  if (!fullPath.startsWith('/api/auth/admin')) {
    next();
    return;
  }
  try {
    const conn = await getDatabase();
    const ip = getClientIp(req);
    if (await isIpBlocked(conn, ip)) {
      if (fullPath.endsWith('/verify')) {
        res.redirect('/login-admin?error=invalid_or_expired');
        return;
      }
      res.json({
        ok: true,
        message:
          'If the submitted address is authorized, a verification link has been sent.',
      });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function attachAuthUser(
  req: RequestWithAuth,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (!rawToken || typeof rawToken !== 'string') {
    next();
    return;
  }

  try {
    const conn = await getDatabase();
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();

    const [row] = await conn.db
      .select({
        sessionId: sessions.id,
        user: users,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);

    if (row) {
      req.authSessionId = row.sessionId;
      req.authUser = {
        id: row.user.id,
        email: row.user.email,
        name: row.user.name,
        avatarUrl: row.user.avatarUrl,
        role: row.user.role === 'admin' ? 'admin' : 'user',
        status: row.user.status === 'suspended' ? 'suspended' : 'active',
      };
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.status === 'suspended') {
    res.status(403).json({ error: 'Your account has been suspended.' });
    return;
  }

  try {
    const conn = await getDatabase();
    const [settings] = await conn.db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.id, 'default'))
      .limit(1);
    if (settings?.maintenanceMode && req.authUser.role !== 'admin') {
      res.status(503).json({
        error: 'Platform is temporarily in maintenance mode.',
        maintenanceMode: true,
      });
      return;
    }

    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(
  req: RequestWithAuth,
  res: Response,
  next: NextFunction,
): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.status === 'suspended') {
    res.status(403).json({ error: 'Account suspended.' });
    return;
  }
  if (req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}
