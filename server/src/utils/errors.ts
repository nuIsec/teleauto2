import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface ApiErrorBody {
  code: string;
  message: string;
  retryable: boolean;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: ApiErrorBody;
  requestId: string;
}

export interface RequestWithId extends Request {
  requestId?: string;
}

export function getOrCreateRequestId(req: Request): string {
  const withId = req as RequestWithId;
  if (withId.requestId) return withId.requestId;

  const incoming = req.headers['x-request-id'];
  const sanitized =
    typeof incoming === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(incoming.trim())
      ? incoming.trim()
      : `req_${crypto.randomBytes(8).toString('hex')}`;

  withId.requestId = sanitized;
  return sanitized;
}

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const requestId = getOrCreateRequestId(req);
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function sendApiSuccess<T>(
  res: Response,
  req: Request,
  data: T,
  statusCode = 200,
): void {
  const requestId = getOrCreateRequestId(req);
  const body: ApiResponse<T> = {
    success: true,
    data,
    requestId,
  };
  res.status(statusCode).json(body);
}

export function sendApiError(
  res: Response,
  req: Request,
  statusCode: number,
  code: string,
  message: string,
  retryable = false,
): void {
  const requestId = getOrCreateRequestId(req);
  const body: ApiResponse<never> = {
    success: false,
    error: {
      code,
      message,
      retryable,
    },
    requestId,
  };
  res.status(statusCode).json(body);
}

const BOT_TOKEN_PATTERN = /\b\d{5,16}:[A-Za-z0-9_-]{20,}\b/g;
const LONG_SECRET_KEY_PATTERN =
  /(sessionString|encryptedSession|apiHash|botToken|webhookSecret|password|token|secret|authorization|cookie)\s*[:=]\s*["']?[^"'\s,;]+/gi;

export function redactSensitiveText(input: string): string {
  return input
    .replace(BOT_TOKEN_PATTERN, '[REDACTED_BOT_TOKEN]')
    .replace(LONG_SECRET_KEY_PATTERN, '$1=[REDACTED]');
}

export function redactSensitiveMeta(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactSensitiveText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (
        /^(session|sessionstring|encryptedsession|encryptedtempsession|password|apihash|bottoken|webhooksecret|secret|token|authorization|cookie|encryptionkey)$/i.test(
          k,
        )
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}
