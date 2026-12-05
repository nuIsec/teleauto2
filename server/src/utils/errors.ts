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
      message: redactSensitiveText(message),
      retryable,
    },
    requestId,
  };
  res.status(statusCode).json(body);
}

const BOT_TOKEN_URL_PATTERN = /(https?:\/\/api\.telegram\.org\/(?:file\/)?bot)[^/\s]+/gi;
const BOT_TOKEN_PATTERN = /\b\d{5,16}:[A-Za-z0-9_-]{20,}\b/g;
const BEARER_AUTH_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const GRAMJS_STRING_SESSION_PATTERN = /\b1[AB][A-Za-z0-9+/=_-]{24,}\b/g;
const VERSIONED_CIPHERTEXT_PATTERN = /\bv2:[a-zA-Z0-9_-]{4,16}:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]{2,}\b/gi;
const QUERY_SECRET_PATTERN = /([?&](?:token|secret|code|otp|access_token|refresh_token|apiHash|botToken)=)[^&\s]+/gi;
const SECRET_KV_PATTERN =
  /\b(sessionString|encryptedSession|encryptedTempSession|encryptedPhoneHashPayload|tempSessionString|phoneCodeHash|phoneCode|phoneNumber|otp|code|apiHash|TELEGRAM_API_HASH|botToken|TELEGRAM_BOT_TOKEN|webhookSecret|TELEGRAM_WEBHOOK_SECRET|encryptionKey|ENCRYPTION_KEY|ENCRYPTION_PREVIOUS_KEYS|sessionSecret|SESSION_SECRET|smtpPass|SMTP_PASS|DATABASE_PASSWORD|accessToken|refreshToken|password|token|secret|authorization|cookie)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

const SENSITIVE_FIELD_NAME_REGEX =
  /^(session|sessionstring|encryptedsession|encryptedtempsession|encryptedphonehashpayload|tempsessionstring|phonecodehash|phonecode|phonenumber|otp|code|password|smtppass|databasepassword|apihash|telegram_api_hash|bottoken|telegram_bot_token|webhooksecret|telegram_webhook_secret|secret|token|accesstoken|refreshtoken|authorization|cookie|set-cookie|encryptionkey|encryptionpreviouskeys|sessionsecret)$/i;

const ENV_SECRET_KEYS = [
  'ENCRYPTION_KEY',
  'SESSION_SECRET',
  'TELEGRAM_API_HASH',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'SMTP_PASS',
  'DATABASE_PASSWORD',
] as const;

export function redactSensitiveText(input: string): string {
  if (!input) return '';
  let out = input
    .replace(BOT_TOKEN_URL_PATTERN, '$1[REDACTED_BOT_TOKEN]')
    .replace(BOT_TOKEN_PATTERN, '[REDACTED_BOT_TOKEN]')
    .replace(BEARER_AUTH_PATTERN, '$1 [REDACTED_TOKEN]')
    .replace(GRAMJS_STRING_SESSION_PATTERN, '[REDACTED_SESSION]')
    .replace(VERSIONED_CIPHERTEXT_PATTERN, '[REDACTED_CIPHERTEXT]')
    .replace(QUERY_SECRET_PATTERN, '$1[REDACTED]')
    .replace(SECRET_KV_PATTERN, '$1$2[REDACTED]');

  for (const envName of ENV_SECRET_KEYS) {
    const val = process.env[envName]?.trim();
    if (val && val.length >= 8 && out.includes(val)) {
      out = out.split(val).join('[REDACTED]');
    }
  }

  return out;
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
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
    };
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_NAME_REGEX.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveMeta(v, depth + 1);
      }
    }
    return out;
  }
  return redactSensitiveText(String(value));
}

const INTERNAL_LEAK_PATTERN =
  /(SQLITE_|ER_|ECONN|ENOTFOUND|SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+.+\s+SET|DELETE\s+FROM|at\s+\S+\s*\(|\/app\/|\/Users\/|[A-Za-z]:\\|node_modules)/i;

export function sanitizeClientErrorMessage(
  err: unknown,
  fallbackMessage = 'An unexpected server error occurred.',
  isProduction = process.env.NODE_ENV === 'production',
): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const redacted = redactSensitiveText(raw).trim();
  if (!redacted) {
    return fallbackMessage;
  }
  if (isProduction || INTERNAL_LEAK_PATTERN.test(redacted)) {
    return fallbackMessage;
  }
  return redacted.slice(0, 240);
}
