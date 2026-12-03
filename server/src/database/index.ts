import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.ts';
import { loadConfig } from '../config/env.ts';

export type AppDb = BetterSQLite3Database<typeof schema>;

export interface DatabaseConnection {
  sqlite: Database.Database;
  db: AppDb;
  dbPath: string;
}

let cachedConnection: DatabaseConnection | null = null;

export function createDatabaseConnection(dbPath: string): DatabaseConnection {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });
  return { sqlite, db, dbPath };
}

export function runMigrations(conn: DatabaseConnection): void {
  const migrationsDir = path.resolve(
    process.cwd(),
    'server/src/database/migrations',
  );
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  conn.sqlite.exec(`
    CREATE TABLE IF NOT EXISTS "__migrations" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "applied_at" INTEGER NOT NULL
    );
  `);

  const appliedStmt = conn.sqlite.prepare(
    'SELECT id FROM "__migrations" WHERE id = ?',
  );
  const markStmt = conn.sqlite.prepare(
    'INSERT INTO "__migrations" (id, applied_at) VALUES (?, ?)',
  );

  for (const file of files) {
    const existing = appliedStmt.get(file);
    if (existing) continue;

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const applyTx = conn.sqlite.transaction(() => {
      conn.sqlite.exec(sql);
      markStmt.run(file, Date.now());
    });
    applyTx();
  }
}

export function seedInitialData(conn: DatabaseConnection): void {
  const now = Date.now();
  const { db } = conn;

  const existingPlans = db.select().from(schema.subscriptionPlans).all();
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
    db.insert(schema.subscriptionPlans).values(defaultPlans).run();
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
        db.update(schema.subscriptionPlans)
          .set({ featuresJson: JSON.stringify(target.features), updatedAt: now })
          .where(eq(schema.subscriptionPlans.id, row.id))
          .run();
      }
    }
  }

  const oldDefaultSubheadline =
    'Inspect public channels via the official Bot API, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.';
  const cleanDefaultSubheadline =
    'Inspect public channels, validate and export clean numeric member lists, and coordinate opt-in invitation links with join-request approvals.';

  const existingPlatform = db.select().from(schema.platformSettings).all();
  if (existingPlatform.length === 0) {
    db.insert(schema.platformSettings)
      .values({
        id: 'default',
        platformName: 'TeleBridge',
        logoUrl: '',
        faviconUrl: '',
        heroHeadline: 'Structured Telegram community operations without guesswork',
        heroSubheadline: cleanDefaultSubheadline,
        maintenanceMode: false,
        allowRegistrations: true,
        updatedAt: now,
      })
      .run();
  } else if (existingPlatform[0]?.heroSubheadline === oldDefaultSubheadline) {
    db.update(schema.platformSettings)
      .set({ heroSubheadline: cleanDefaultSubheadline, updatedAt: now })
      .run();
  }

  const existingAdminSettings = db.select().from(schema.adminSettings).all();
  if (existingAdminSettings.length === 0) {
    db.insert(schema.adminSettings)
      .values({
        id: 'default',
        adminEmail: process.env.ADMIN_EMAIL?.trim().toLowerCase() || '',
        maxFailedAttemptsBeforeBlock: 4,
        magicLinkTtlMinutes: 10,
        sessionTtlDays: 7,
        updatedAt: now,
      })
      .run();
  }
}

export function getDatabase(): DatabaseConnection {
  if (!cachedConnection) {
    const cfg = loadConfig();
    cachedConnection = createDatabaseConnection(cfg.databasePath);
    runMigrations(cachedConnection);
    seedInitialData(cachedConnection);
  }
  return cachedConnection;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}
