const MAX_SIGNED_INT64 = BigInt('9223372036854775807');
const MIN_SIGNED_INT64 = BigInt('-9223372036854775808');
const ZERO_BIGINT = BigInt(0);

// Positive Telegram User IDs are 5..19 digit integers within signed 64-bit positive range
const POSITIVE_USER_ID_REGEX = /^[1-9]\d{4,18}$/;
// Telegram Chat IDs (groups, supergroups, channels) may be positive or negative (-100...)
const TELEGRAM_CHAT_ID_REGEX = /^-?[1-9]\d{4,20}$/;

export function bigIntLikeToString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'bigint') {
    return value.toString(10);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || !Number.isSafeInteger(value)) {
      return null;
    }
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!/^-?\d+$/.test(trimmed)) return null;
    return trimmed;
  }
  if (typeof value === 'object' && typeof (value as { toString?: unknown }).toString === 'function') {
    const raw = (value as { toString: (radix?: number) => string }).toString(10).trim();
    if (/^-?\d+$/.test(raw)) {
      return raw;
    }
  }
  return null;
}

export function normalizeTelegramUserId(input: unknown): string | null {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input <= 0) {
      return null;
    }
    const str = String(input);
    return POSITIVE_USER_ID_REGEX.test(str) ? str : null;
  }

  let raw = '';
  if (typeof input === 'bigint') {
    if (input <= ZERO_BIGINT || input > MAX_SIGNED_INT64) {
      return null;
    }
    raw = input.toString(10);
  } else if (typeof input === 'string') {
    raw = input.trim();
  } else if (
    input &&
    typeof input === 'object' &&
    typeof (input as { toString?: unknown }).toString === 'function'
  ) {
    raw = (input as { toString: () => string }).toString().trim();
  } else {
    return null;
  }

  if (!POSITIVE_USER_ID_REGEX.test(raw)) {
    return null;
  }

  try {
    const parsed = BigInt(raw);
    if (parsed <= ZERO_BIGINT || parsed > MAX_SIGNED_INT64) {
      return null;
    }
    return parsed.toString(10);
  } catch {
    return null;
  }
}

export function normalizeTelegramChatId(input: unknown): string | null {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input === 0) {
      return null;
    }
    const str = String(input);
    return TELEGRAM_CHAT_ID_REGEX.test(str) ? str : null;
  }

  let raw = '';
  if (typeof input === 'bigint') {
    if (input === ZERO_BIGINT || input < MIN_SIGNED_INT64 || input > MAX_SIGNED_INT64) {
      return null;
    }
    raw = input.toString(10);
  } else if (typeof input === 'string') {
    raw = input.trim();
  } else if (
    input &&
    typeof input === 'object' &&
    typeof (input as { toString?: unknown }).toString === 'function'
  ) {
    raw = (input as { toString: () => string }).toString().trim();
  } else {
    return null;
  }

  if (!TELEGRAM_CHAT_ID_REGEX.test(raw)) {
    return null;
  }

  try {
    const parsed = BigInt(raw);
    if (parsed === ZERO_BIGINT || parsed < MIN_SIGNED_INT64 || parsed > MAX_SIGNED_INT64) {
      return null;
    }
    return parsed.toString(10);
  } catch {
    return null;
  }
}

export function isValidTelegramId(
  input: unknown,
  kind: 'user' | 'chat' | 'any' = 'any',
): boolean {
  if (kind === 'user') {
    return normalizeTelegramUserId(input) !== null;
  }
  if (kind === 'chat') {
    return normalizeTelegramChatId(input) !== null;
  }
  return normalizeTelegramUserId(input) !== null || normalizeTelegramChatId(input) !== null;
}

export function formatTelegramId(
  input: unknown,
  kind: 'user' | 'chat' | 'any' = 'any',
): string {
  if (kind === 'user') {
    return normalizeTelegramUserId(input) ?? '';
  }
  if (kind === 'chat') {
    return normalizeTelegramChatId(input) ?? '';
  }
  return normalizeTelegramUserId(input) ?? normalizeTelegramChatId(input) ?? '';
}

/**
 * Converts a GramJS positive channel ID (e.g. "1999888777") into Bot API
 * "-100..." chat ID form when needed, or preserves already-prefixed IDs.
 */
export function toBotApiChannelChatId(rawChannelId: unknown): string | null {
  const str = bigIntLikeToString(rawChannelId);
  if (!str) return null;
  if (str.startsWith('-100')) {
    return normalizeTelegramChatId(str);
  }
  if (str.startsWith('-')) {
    return normalizeTelegramChatId(str);
  }
  return normalizeTelegramChatId(`-100${str}`);
}

/**
 * Quotes large integer literals (>= 15 digits) outside JSON string literals
 * before calling JSON.parse so >53-bit Telegram IDs never lose precision.
 */
export function parseJsonPreservingLargeIds<T = unknown>(rawJson: string): T {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < rawJson.length) {
    const ch = rawJson[i];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    // Detect numeric tokens outside strings
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const slice = rawJson.slice(i);
      const numMatch = slice.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        const token = numMatch[0];
        const digitsOnly = token.replace('-', '');
        if (/^\d+$/.test(digitsOnly) && digitsOnly.length >= 15) {
          out += `"${token}"`;
        } else {
          out += token;
        }
        i += token.length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return JSON.parse(out) as T;
}
