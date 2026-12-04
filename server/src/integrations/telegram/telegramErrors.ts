import { redactSensitiveText } from '../../utils/errors.ts';

export class TelegramServiceError extends Error {
  statusCode: number;
  code: string;
  retryAfterSeconds?: number;
  retryable: boolean;

  constructor(
    message: string,
    statusCode = 400,
    retryAfterSecondsOrCode?: number | string,
    code = 'TELEGRAM_API_ERROR',
    retryable = false,
  ) {
    super(redactSensitiveText(message));
    this.statusCode = statusCode;
    if (typeof retryAfterSecondsOrCode === 'number') {
      this.retryAfterSeconds = retryAfterSecondsOrCode;
      this.code = code;
    } else if (typeof retryAfterSecondsOrCode === 'string') {
      this.code = retryAfterSecondsOrCode;
    } else {
      this.code = code;
    }
    this.retryable = retryable;
  }
}

export class MtprotoServiceError extends Error {
  statusCode: number;
  code: string;
  retryAfterSeconds?: number;
  retryable: boolean;

  constructor(
    message: string,
    statusCode = 400,
    code = 'MTPROTO_ERROR',
    retryAfterSeconds?: number,
    retryable = false,
  ) {
    super(redactSensitiveText(message));
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.retryable = retryable;
  }
}

export function extractTelegramErrorRaw(err: unknown): {
  rawCode: string;
  floodWaitSeconds?: number;
} {
  if (!err || typeof err !== 'object') {
    return { rawCode: typeof err === 'string' ? err : 'UNKNOWN_ERROR' };
  }

  const anyErr = err as {
    errorMessage?: string;
    message?: string;
    seconds?: number;
    code?: string | number;
  };
  const raw =
    (typeof anyErr.errorMessage === 'string' && anyErr.errorMessage) ||
    (typeof anyErr.message === 'string' && anyErr.message) ||
    'UNKNOWN_ERROR';

  let floodWaitSeconds: number | undefined;
  if (typeof anyErr.seconds === 'number' && Number.isFinite(anyErr.seconds) && anyErr.seconds > 0) {
    floodWaitSeconds = Math.ceil(anyErr.seconds);
  } else {
    const match = raw.match(/FLOOD_WAIT[_\s:]*(\d+)/i);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        floodWaitSeconds = Math.ceil(parsed);
      }
    }
  }

  return { rawCode: raw, floodWaitSeconds };
}

export function mapBotApiError(
  description: string | undefined,
  httpStatus: number,
  retryAfter?: number,
): TelegramServiceError {
  const safeDesc = redactSensitiveText(description || 'Telegram Bot API request failed.');
  const upper = safeDesc.toUpperCase();

  if (httpStatus === 429 || retryAfter || upper.includes('TOO MANY REQUESTS')) {
    return new TelegramServiceError(
      safeDesc,
      429,
      retryAfter,
      'RATE_LIMITED',
      true,
    );
  }
  if (
    upper.includes('CHAT_NOT_FOUND') ||
    upper.includes('CHAT NOT FOUND') ||
    upper.includes('PEER_ID_INVALID')
  ) {
    return new TelegramServiceError(
      'Telegram could not find a public community matching that username or ID.',
      404,
      undefined,
      'ENTITY_NOT_FOUND',
      false,
    );
  }
  if (upper.includes('USERNAME_NOT_OCCUPIED') || upper.includes('USERNAME_INVALID')) {
    return new TelegramServiceError(
      'No public Telegram channel or group exists with that username.',
      404,
      undefined,
      'INVALID_USERNAME',
      false,
    );
  }
  if (
    upper.includes('CHAT_ADMIN_REQUIRED') ||
    upper.includes('NOT ENOUGH RIGHTS') ||
    upper.includes('HAVE NO RIGHTS')
  ) {
    return new TelegramServiceError(
      'Administrator permissions are required by Telegram to access this resource.',
      403,
      undefined,
      'CHAT_ADMIN_REQUIRED',
      false,
    );
  }
  if (upper.includes('CHANNEL_PRIVATE') || upper.includes('USER_NOT_PARTICIPANT')) {
    return new TelegramServiceError(
      'This Telegram community is private or inaccessible.',
      403,
      undefined,
      'CHANNEL_PRIVATE',
      false,
    );
  }
  if (upper.includes('MEMBER LIST IS INACCESSIBLE') || upper.includes('PARTICIPANTS_HIDDEN')) {
    return new TelegramServiceError(
      'Participant list visibility is restricted by Telegram for this community.',
      403,
      undefined,
      'PARTICIPANTS_HIDDEN',
      false,
    );
  }

  return new TelegramServiceError(
    safeDesc,
    httpStatus >= 400 ? httpStatus : 400,
    retryAfter,
    httpStatus >= 500 ? 'TELEGRAM_UPSTREAM_ERROR' : 'TELEGRAM_API_ERROR',
    httpStatus >= 500,
  );
}

export function mapTelegramMtprotoError(err: unknown): MtprotoServiceError {
  if (err instanceof MtprotoServiceError) return err;

  const { rawCode, floodWaitSeconds } = extractTelegramErrorRaw(err);
  const upper = rawCode.toUpperCase();

  if (
    upper.includes('TIMEOUT') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('ECONNRESET') ||
    upper.includes('ENETUNREACH') ||
    upper.includes('ECONNREFUSED')
  ) {
    return new MtprotoServiceError(
      'Telegram MTProto connection timed out or encountered a network interruption. Please try again.',
      504,
      upper.includes('TIMEOUT') || upper.includes('ETIMEDOUT') ? 'MTPROTO_TIMEOUT' : 'NETWORK_ERROR',
      undefined,
      true,
    );
  }
  if (upper.includes('API_ID_INVALID') || upper.includes('API_ID_PUBLISHED_FLOOD')) {
    return new MtprotoServiceError(
      'Telegram rejected the configured MTProto API credentials.',
      502,
      'API_ID_INVALID',
      undefined,
      false,
    );
  }
  if (upper.includes('PHONE_NUMBER_INVALID')) {
    return new MtprotoServiceError(
      'The phone number format was rejected by Telegram. Use international format (e.g. +15551234567).',
      400,
      'PHONE_NUMBER_INVALID',
      undefined,
      false,
    );
  }
  if (upper.includes('PHONE_CODE_INVALID')) {
    return new MtprotoServiceError(
      'The verification code is invalid.',
      400,
      'PHONE_CODE_INVALID',
      undefined,
      false,
    );
  }
  if (upper.includes('PHONE_CODE_EXPIRED')) {
    return new MtprotoServiceError(
      'The verification code has expired. Start a new login request.',
      410,
      'PHONE_CODE_EXPIRED',
      undefined,
      false,
    );
  }
  if (upper.includes('SESSION_PASSWORD_NEEDED')) {
    return new MtprotoServiceError(
      'This Telegram account has Two-Step Verification enabled. Password prompts are disabled over web channels for account safety.',
      422,
      'SESSION_PASSWORD_NEEDED',
      undefined,
      false,
    );
  }
  if (
    upper.includes('AUTH_KEY_UNREGISTERED') ||
    upper.includes('SESSION_REVOKED') ||
    upper.includes('SESSION_EXPIRED') ||
    upper.includes('USER_DEACTIVATED')
  ) {
    return new MtprotoServiceError(
      'The stored Telegram MTProto session is no longer valid or was revoked.',
      401,
      'SESSION_REVOKED',
      undefined,
      false,
    );
  }
  if (upper.includes('FLOOD_WAIT') || upper.includes('SLOWMODE_WAIT')) {
    const waitMsg = floodWaitSeconds
      ? `Telegram rate-limited this request. Wait ${floodWaitSeconds} seconds before retrying.`
      : 'Telegram rate-limited this request. Wait before retrying.';
    return new MtprotoServiceError(
      waitMsg,
      429,
      'FLOOD_WAIT',
      floodWaitSeconds ?? 30,
      true,
    );
  }
  if (upper.includes('CHAT_ADMIN_REQUIRED')) {
    return new MtprotoServiceError(
      'This Telegram account does not have administrator permissions to view participant records in this community.',
      403,
      'CHAT_ADMIN_REQUIRED',
      undefined,
      false,
    );
  }
  if (upper.includes('CHANNEL_PRIVATE') || upper.includes('CHANNEL_INVALID')) {
    return new MtprotoServiceError(
      'This Telegram community is private or inaccessible for the connected account.',
      403,
      'CHANNEL_PRIVATE',
      undefined,
      false,
    );
  }
  if (upper.includes('PARTICIPANTS_TOO_MUCH')) {
    return new MtprotoServiceError(
      'Telegram restricts listing full participants for this community size or visibility configuration.',
      403,
      'PARTICIPANTS_HIDDEN',
      undefined,
      false,
    );
  }
  if (upper.includes('USERNAME_NOT_OCCUPIED') || upper.includes('USERNAME_INVALID')) {
    return new MtprotoServiceError(
      'No public Telegram entity matches that username.',
      404,
      'INVALID_USERNAME',
      undefined,
      false,
    );
  }
  if (upper.includes('CHAT_ID_INVALID') || upper.includes('PEER_ID_INVALID')) {
    return new MtprotoServiceError(
      'Unsupported or inaccessible Telegram entity identifier.',
      400,
      'UNSUPPORTED_ENTITY',
      undefined,
      false,
    );
  }

  return new MtprotoServiceError(
    'Unable to complete Telegram MTProto operation.',
    502,
    'MTPROTO_RPC_ERROR',
    undefined,
    true,
  );
}
