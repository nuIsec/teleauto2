import crypto from 'node:crypto';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

export interface EncryptionKeyEntry {
  keyId: string;
  key: string;
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  host: string;
  port: number;
  databaseHost: string;
  databaseUser: string;
  databaseName: string;
  databasePassword: string;
  databasePort: number;
  hasMysqlConfig: boolean;
  appUrl: string;
  trustProxy: boolean | number;
  sessionSecret: string;
  encryptionKey: string;
  encryptionKeyId: string;
  encryptionPreviousKeys: EncryptionKeyEntry[];
  adminEmail: string;
  googleClientId: string;
  googleClientSecret: string;
  googleCallbackUrl: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
  telegramBotToken: string;
  telegramWebhookSecret: string;
  telegramApiIdRaw: string;
  telegramApiId: number | null;
  telegramApiHash: string;
  telegramMtprotoTimeoutMs: number;
}

export function deriveEncryptionKeyId(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex').slice(0, 8);
}

export function parsePreviousEncryptionKeys(raw: string | undefined): EncryptionKeyEntry[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return [];

  const entries: EncryptionKeyEntry[] = [];
  const pushKey = (candidate: string, explicitId?: string) => {
    const clean = candidate.trim();
    if (!clean) return;
    entries.push({
      keyId: explicitId?.trim() || deriveEncryptionKeyId(clean),
      key: clean,
    });
  };

  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string') {
            pushKey(item);
          } else if (item && typeof item === 'object') {
            const rec = item as { key?: unknown; keyId?: unknown; id?: unknown };
            if (typeof rec.key === 'string') {
              pushKey(
                rec.key,
                typeof rec.keyId === 'string'
                  ? rec.keyId
                  : typeof rec.id === 'string'
                    ? rec.id
                    : undefined,
              );
            }
          }
        }
        return entries;
      }
    } catch {
      // Fall back to comma-separated parsing
    }
  }

  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0 && eqIdx < token.length - 1) {
      pushKey(token.slice(eqIdx + 1), token.slice(0, eqIdx));
    } else {
      pushKey(token);
    }
  }
  return entries;
}

export function parseTelegramApiId(raw: string | undefined): number | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

export function isValidTelegramApiHash(hash: string | undefined): boolean {
  const trimmed = (hash || '').trim();
  return /^[a-f0-9]{32}$/i.test(trimmed);
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';

  const host = process.env.IP || process.env.HOST || (isProduction ? '::' : '0.0.0.0');
  const parsedPort = process.env.PORT ? Number(process.env.PORT) : 3000;
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;

  const databaseHost = (process.env.DATABASE_HOST || '').trim();
  const databaseUser = (process.env.DATABASE_USER || '').trim();
  const databaseName = (process.env.DATABASE_NAME || '').trim();
  const databasePassword = process.env.DATABASE_PASSWORD ?? '';
  const parsedDbPort = Number(process.env.DATABASE_PORT || 3306);
  const databasePort =
    Number.isFinite(parsedDbPort) && parsedDbPort > 0 && parsedDbPort <= 65535
      ? Math.floor(parsedDbPort)
      : 3306;
  const hasMysqlConfig = Boolean(databaseHost && databaseUser && databaseName);

  const trustProxyEnv = process.env.TRUST_PROXY;
  let trustProxy: boolean | number = 1;
  if (trustProxyEnv === 'false' || trustProxyEnv === '0') {
    trustProxy = false;
  } else if (trustProxyEnv && !Number.isNaN(Number(trustProxyEnv))) {
    trustProxy = Number(trustProxyEnv);
  }

  const sessionSecret = process.env.SESSION_SECRET?.trim() || EPHEMERAL_SESSION_SECRET;
  const encryptionKey = process.env.ENCRYPTION_KEY?.trim() || EPHEMERAL_ENCRYPTION_KEY;
  const encryptionKeyId =
    process.env.ENCRYPTION_KEY_ID?.trim() || deriveEncryptionKeyId(encryptionKey);
  const encryptionPreviousKeys = parsePreviousEncryptionKeys(
    process.env.ENCRYPTION_PREVIOUS_KEYS,
  );

  const appUrl =
    process.env.APP_URL?.trim() ||
    (isProduction ? '' : `http://localhost:${port}`);

  const smtpPortParsed = Number(process.env.SMTP_PORT || 587);
  const telegramApiIdRaw = (process.env.TELEGRAM_API_ID || '').trim();
  const telegramApiId = parseTelegramApiId(telegramApiIdRaw);
  const telegramApiHash = (process.env.TELEGRAM_API_HASH || '').trim();
  const mtprotoTimeoutParsed = Number(process.env.TELEGRAM_MTPROTO_TIMEOUT_MS || 10000);
  const telegramMtprotoTimeoutMs =
    Number.isFinite(mtprotoTimeoutParsed) && mtprotoTimeoutParsed >= 1000
      ? Math.min(Math.floor(mtprotoTimeoutParsed), 60000)
      : 10000;

  return {
    nodeEnv,
    isProduction,
    host,
    port,
    databaseHost,
    databaseUser,
    databaseName,
    databasePassword,
    databasePort,
    hasMysqlConfig,
    appUrl,
    trustProxy,
    sessionSecret,
    encryptionKey,
    encryptionKeyId,
    encryptionPreviousKeys,
    adminEmail: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    googleCallbackUrl: (process.env.GOOGLE_CALLBACK_URL || '').trim(),
    smtpHost: (process.env.SMTP_HOST || '').trim(),
    smtpPort: Number.isFinite(smtpPortParsed) ? smtpPortParsed : 587,
    smtpUser: (process.env.SMTP_USER || '').trim(),
    smtpPass: (process.env.SMTP_PASS || '').trim(),
    smtpFrom: (process.env.SMTP_FROM || '').trim(),
    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramWebhookSecret: (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim(),
    telegramApiIdRaw,
    telegramApiId,
    telegramApiHash,
    telegramMtprotoTimeoutMs,
  };
}

export interface IntegrationStatus {
  googleOAuthConfigured: boolean;
  adminAuthConfigured: boolean;
  smtpConfigured: boolean;
  telegramBotConfigured: boolean;
  telegramWebhookConfigured: boolean;
  telegramMtprotoConfigured: boolean;
  persistentSecretsConfigured: boolean;
  mysqlConfigured: boolean;
}

export function getIntegrationStatus(cfg: AppConfig): IntegrationStatus {
  return {
    googleOAuthConfigured: Boolean(
      cfg.googleClientId && cfg.googleClientSecret && cfg.googleCallbackUrl,
    ),
    adminAuthConfigured: Boolean(cfg.adminEmail),
    smtpConfigured: Boolean(cfg.smtpHost && cfg.smtpFrom),
    telegramBotConfigured: Boolean(cfg.telegramBotToken),
    telegramWebhookConfigured: Boolean(cfg.telegramWebhookSecret),
    telegramMtprotoConfigured: Boolean(
      cfg.telegramApiId !== null && isValidTelegramApiHash(cfg.telegramApiHash),
    ),
    persistentSecretsConfigured: Boolean(
      process.env.SESSION_SECRET?.trim() && process.env.ENCRYPTION_KEY?.trim(),
    ),
    mysqlConfigured: cfg.hasMysqlConfig,
  };
}

export function validateStartupConfig(cfg: AppConfig): { warnings: string[]; errors: string[] } {
  const warnings: string[] = [];
  const errors: string[] = [];

  const anyDbFieldSet = Boolean(
    cfg.databaseHost ||
      cfg.databaseUser ||
      cfg.databaseName ||
      cfg.databasePassword,
  );
  if (anyDbFieldSet && (!cfg.databaseHost || !cfg.databaseUser || !cfg.databaseName)) {
    errors.push(
      'Incomplete MySQL configuration: DATABASE_HOST, DATABASE_USER, and DATABASE_NAME are all required when configuring MySQL.',
    );
  } else if (!anyDbFieldSet) {
    warnings.push(
      'MySQL credentials (DATABASE_HOST, DATABASE_USER, DATABASE_NAME, DATABASE_PASSWORD) are not set; using local fallback storage.',
    );
  }

  if (cfg.isProduction && !process.env.PORT) {
    warnings.push('PORT is not set; defaulting to 3000. On AlwaysData, PORT is injected automatically.');
  }
  if (!process.env.SESSION_SECRET?.trim()) {
    warnings.push('SESSION_SECRET is not set; using an ephemeral runtime key (sessions reset on restart).');
  }
  if (!process.env.ENCRYPTION_KEY?.trim()) {
    warnings.push('ENCRYPTION_KEY is not set; using an ephemeral runtime encryption key.');
  }
  if (!cfg.googleClientId || !cfg.googleClientSecret || !cfg.googleCallbackUrl) {
    warnings.push('Google OAuth credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_CALLBACK_URL) are not fully configured.');
  }
  if (!cfg.adminEmail) {
    warnings.push('ADMIN_EMAIL is not configured; administrator login requests will not dispatch emails.');
  }
  if (!cfg.smtpHost || !cfg.smtpFrom) {
    warnings.push('SMTP settings (SMTP_HOST, SMTP_FROM) are incomplete; outbound emails will be unavailable.');
  }
  if (!cfg.telegramBotToken) {
    warnings.push('TELEGRAM_BOT_TOKEN is not configured; live Telegram Bot API lookups and invite links require a token.');
  }
  if (!cfg.telegramApiIdRaw && !cfg.telegramApiHash) {
    warnings.push('TELEGRAM_API_ID and TELEGRAM_API_HASH are not configured; Telegram MTProto account features are inactive.');
  } else if (cfg.telegramApiId === null || !isValidTelegramApiHash(cfg.telegramApiHash)) {
    warnings.push('Telegram MTProto credentials (TELEGRAM_API_ID, TELEGRAM_API_HASH) are incomplete or invalid.');
  }

  return { warnings, errors };
}
