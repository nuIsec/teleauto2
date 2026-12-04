import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import mysql from 'mysql2/promise';
import { eq } from 'drizzle-orm';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import * as schema from './schema.ts';
import { loadConfig, type AppConfig } from '../config/env.ts';
import {
  createSqliteMysqlShimPool,
  splitSqlStatements,
  type MysqlLikePool,
} from './sqliteMysqlShim.ts';

export type AppDb = MySql2Database<typeof schema>;

export interface DatabaseConnection {
  driver: 'mysql' | 'local-fallback';
  db: AppDb;
  pool: mysql.Pool | MysqlLikePool;
  executeRaw(sql: string, params?: unknown[]): Promise<unknown>;
  close(): Promise<void>;
}

let cachedPromise: Promise<DatabaseConnection> | null = null;
let cachedConn: DatabaseConnection | null = null;
let testFallbackPathOverride: string | null = null;

export function getAffectedRows(result: unknown): number {
  if (Array.isArray(result) && result[0] && typeof result[0] === 'object') {
    const header = result[0] as { affectedRows?: number };
    return Number(header.affectedRows ?? 0);
  }
  if (result && typeof result === 'object') {
    const header = result as { affectedRows?: number; changes?: number };
    return Number(header.affectedRows ?? header.changes ?? 0);
  }
  return 0;
}

export function buildMysqlPoolConfig(cfg: AppConfig): mysql.PoolOptions {
  return {
    host: cfg.databaseHost,
    port: cfg.databasePort,
    user: cfg.databaseUser,
    database: cfg.databaseName,
    password: cfg.databasePassword,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    connectTimeout: 10000,
    charset: 'utf8mb4',
  };
}

export function createDatabaseConnection(options?: {
  fallbackPath?: string;
  forceLocalFallback?: boolean;
}): DatabaseConnection {
  const cfg = loadConfig();

  if (!options?.forceLocalFallback && cfg.hasMysqlConfig) {
    const pool = mysql.createPool(buildMysqlPoolConfig(cfg));
    const db = drizzle(pool, { schema, mode: 'default' });
    return {
      driver: 'mysql',
      db,
      pool,
      async executeRaw(sqlText: string, params: unknown[] = []) {
        const [rows] = await pool.query(sqlText, params);
        return rows;
      },
      async close() {
        await pool.end();
      },
    };
  }

  const localPath =
    options?.fallbackPath ||
    testFallbackPathOverride ||
    path.resolve(process.cwd(), 'data/local-fallback.db');
  const shimPool = createSqliteMysqlShimPool(localPath);
  const db = drizzle(shimPool as unknown as mysql.Pool, {
    schema,
    mode: 'default',
  });
  return {
    driver: 'local-fallback',
    db,
    pool: shimPool,
    async executeRaw(sqlText: string, params: unknown[] = []) {
      const [rows] = await shimPool.query(sqlText, params);
      return rows;
    },
    async close() {
      await shimPool.end();
    },
  };
}

function isIgnorableMysqlIndexError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { errno?: number; code?: string; message?: string };
  if (anyErr.errno === 1060 || anyErr.code === 'ER_DUP_FIELDNAME') return true;
  if (anyErr.errno === 1061 || anyErr.code === 'ER_DUP_KEYNAME') return true;
  if (anyErr.errno === 1050 || anyErr.code === 'ER_TABLE_EXISTS_ERROR') return true;
  return Boolean(
    anyErr.message &&
      /Duplicate key name|Duplicate column name|already exists/i.test(anyErr.message),
  );
}

export async function runMigrations(conn: DatabaseConnection): Promise<void> {
  const migrationsDir = path.resolve(
    process.cwd(),
    'server/src/database/migrations',
  );
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  await conn.executeRaw(`
    CREATE TABLE IF NOT EXISTS \`__migrations\` (
      \`id\` VARCHAR(191) PRIMARY KEY NOT NULL,
      \`applied_at\` BIGINT NOT NULL
    )
  `);

  for (const file of files) {
    const existingRows = (await conn.executeRaw(
      'SELECT `id` FROM `__migrations` WHERE `id` = ?',
      [file],
    )) as Array<{ id: string }>;
    if (Array.isArray(existingRows) && existingRows.length > 0) continue;

    const sqlScript = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    if (conn.driver === 'local-fallback') {
      (conn.pool as MysqlLikePool).execScript(sqlScript);
    } else {
      const statements = splitSqlStatements(sqlScript);
      for (const stmt of statements) {
        try {
          await conn.executeRaw(stmt);
        } catch (err) {
          if (!isIgnorableMysqlIndexError(err)) {
            throw err;
          }
        }
      }
    }

    await conn.executeRaw(
      'INSERT INTO `__migrations` (`id`, `applied_at`) VALUES (?, ?)',
      [file, Date.now()],
    );
  }
}

export async function seedInitialData(conn: DatabaseConnection): Promise<void> {
  const now = Date.now();
  const { db } = conn;

  const existingPlans = await db.select().from(schema.subscriptionPlans);
  if (existingPlans.length === 0) {
    const defaultPlans = [
      {
        id: 'plan_free',
        slug: 'free',
        name: 'Free',
        tagline: 'For evaluating channel inspection and CSV formatting',
        priceMonthlyCents: 0,
        currency: 'USD',
        maxImportedIdsPerMonth: 250,
        maxCampaignsPerMonth: 1,
        maxCampaignSize: 50,
        maxChannelLookupsPerDay: 10,
        featuresJson: JSON.stringify([
          'Public channel metadata inspection',
          'Up to 250 validated CSV records / month',
          '1 opt-in invitation campaign / month',
          '7-day activity history',
        ]),
        isActive: true,
        sortOrder: 1,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'plan_starter',
        slug: 'starter',
        name: 'Starter',
        tagline: 'For growing community moderators and creators',
        priceMonthlyCents: 2900,
        currency: 'USD',
        maxImportedIdsPerMonth: 5000,
        maxCampaignsPerMonth: 10,
        maxCampaignSize: 500,
        maxChannelLookupsPerDay: 60,
        featuresJson: JSON.stringify([
          'Up to 5,000 validated CSV records / month',
          '10 opt-in invitation campaigns / month',
          'Clean ids.csv member exports',
          'Join-request approval queue',
        ]),
        isActive: true,
        sortOrder: 2,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'plan_professional',
        slug: 'professional',
        name: 'Professional',
        tagline: 'For active multi-community operators and teams',
        priceMonthlyCents: 7900,
        currency: 'USD',
        maxImportedIdsPerMonth: 50000,
        maxCampaignsPerMonth: 50,
        maxCampaignSize: 2500,
        maxChannelLookupsPerDay: 300,
        featuresJson: JSON.stringify([
          'Up to 50,000 validated CSV records / month',
          '50 opt-in invitation campaigns / month',
          'Priority scheduled invitation pacing',
          'Full join-request & membership activity tracking',
        ]),
        isActive: true,
        sortOrder: 3,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'plan_enterprise',
        slug: 'enterprise',
        name: 'Enterprise',
        tagline: 'For organizations needing custom limits and oversight',
        priceMonthlyCents: 19900,
        currency: 'USD',
        maxImportedIdsPerMonth: 500000,
        maxCampaignsPerMonth: 500,
        maxCampaignSize: 25000,
        maxChannelLookupsPerDay: 2000,
        featuresJson: JSON.stringify([
          'Up to 500,000 validated CSV records / month',
          '500 opt-in invitation campaigns / month',
          'Custom usage quotas & dedicated support',
          'Detailed workspace activity history',
        ]),
        isActive: true,
        sortOrder: 4,
        createdAt: now,
        updatedAt: now,
      },
    ];
    await db.insert(schema.subscriptionPlans).values(defaultPlans);
  } else {
    const planUpgrades: Array<{ id: string; features: string[] }> = [
      {
        id: 'plan_starter',
        features: [
          'Up to 5,000 validated CSV records / month',
          '10 opt-in invitation campaigns / month',
          'Clean ids.csv member exports',
          'Join-request approval queue',
        ],
      },
      {
        id: 'plan_professional',
        features: [
          'Up to 50,000 validated CSV records / month',
          '50 opt-in invitation campaigns / month',
          'Priority scheduled invitation pacing',
          'Full join-request & membership activity tracking',
        ],
      },
      {
        id: 'plan_enterprise',
        features: [
          'Up to 500,000 validated CSV records / month',
          '500 opt-in invitation campaigns / month',
          'Custom usage quotas & dedicated support',
          'Detailed workspace activity history',
        ],
      },
    ];
    for (const row of existingPlans) {
      const target = planUpgrades.find((u) => u.id === row.id);
      if (
        target &&
        /(UTF-8|webhook|telemetry|API request logs|queue scheduling)/i.test(
          row.featuresJson,
        )
      ) {
        await db
          .update(schema.subscriptionPlans)
          .set({ featuresJson: JSON.stringify(target.features), updatedAt: now })
          .where(eq(schema.subscriptionPlans.id, row.id));
      }
    }
  }

  const oldDefaultSubheadline =
    'Inspect public channels via the official Bot API, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.';
  const cleanDefaultSubheadline =
    'Inspect public channels, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.';

  const existingPlatform = await db.select().from(schema.platformSettings);
  if (existingPlatform.length === 0) {
    await db.insert(schema.platformSettings).values({
      id: 'default',
      platformName: 'TeleBridge',
      logoUrl: '',
      faviconUrl: '',
      heroHeadline: 'Structured Telegram community operations without guesswork',
      heroSubheadline: cleanDefaultSubheadline,
      maintenanceMode: false,
      allowRegistrations: true,
      updatedAt: now,
    });
  } else if (existingPlatform[0]?.heroSubheadline === oldDefaultSubheadline) {
    await db
      .update(schema.platformSettings)
      .set({ heroSubheadline: cleanDefaultSubheadline, updatedAt: now });
  }

  const existingAdminSettings = await db.select().from(schema.adminSettings);
  if (existingAdminSettings.length === 0) {
    await db.insert(schema.adminSettings).values({
      id: 'default',
      adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || '',
      maxFailedAttemptsBeforeBlock: 4,
      magicLinkTtlMinutes: 10,
      sessionTtlDays: 7,
      updatedAt: now,
    });
  }
}

export async function getDatabase(): Promise<DatabaseConnection> {
  if (cachedConn) {
    return cachedConn;
  }
  if (!cachedPromise) {
    cachedPromise = (async () => {
      const conn = createDatabaseConnection();
      await runMigrations(conn);
      await seedInitialData(conn);
      cachedConn = conn;
      return conn;
    })().catch((err) => {
      cachedPromise = null;
      throw err;
    });
  }
  return cachedPromise;
}

export async function resetDatabaseCacheForTests(options?: {
  fallbackPath?: string | null;
}): Promise<void> {
  if (cachedConn) {
    await cachedConn.close();
  }
  cachedConn = null;
  cachedPromise = null;
  if (options && 'fallbackPath' in options) {
    testFallbackPathOverride = options.fallbackPath ?? null;
  }
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}
