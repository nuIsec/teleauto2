import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import {
  getIntegrationStatus,
  loadConfig,
  validateStartupConfig,
} from '../config/env.ts';
import {
  buildMysqlPoolConfig,
  createDatabaseConnection,
  generateId,
  getDatabase,
  resetDatabaseCacheForTests,
  runMigrations,
  seedInitialData,
} from '../database/index.ts';
import {
  adminMagicTokens,
  blockedIps,
  importedFiles,
  importRecords,
  invitationCampaigns,
  sessions,
  subscriptions,
  telegramApiLogs,
  telegramCommunities,
  users,
} from '../database/schema.ts';
import {
  formatIdsCsv,
  parseCsvIdentifiers,
  sanitizeTelegramUsername,
} from '../utils/csv.ts';
import {
  encryptSecret,
  decryptSecret,
  generateSecureToken,
  sha256Hex,
} from '../utils/crypto.ts';
import {
  handleInvalidAdminAttempt,
  isIpBlocked,
  unblockIpAddress,
} from '../services/securityService.ts';
import {
  checkSubscriptionAllowance,
  ensureUserSubscription,
  getUserSubscriptionSummary,
} from '../services/subscriptionService.ts';
import {
  completeGoogleUserSignIn,
  verifyAdminMagicTokenAtomic,
} from '../routes/authRoutes.ts';
import { TelegramBotClient } from '../integrations/telegram.ts';
import { CampaignWorker } from '../jobs/campaignWorker.ts';
import { createApiApp } from '../../../server.ts';

async function createTempTestDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const conn = createDatabaseConnection({
    fallbackPath: dbPath,
    forceLocalFallback: true,
  });
  await runMigrations(conn);
  await seedInitialData(conn);
  return {
    conn,
    cleanup: async () => {
      await conn.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function saveAndClearMysqlEnv() {
  const prev = {
    DATABASE_HOST: process.env.DATABASE_HOST,
    DATABASE_USER: process.env.DATABASE_USER,
    DATABASE_NAME: process.env.DATABASE_NAME,
    DATABASE_PASSWORD: process.env.DATABASE_PASSWORD,
    DATABASE_PORT: process.env.DATABASE_PORT,
  };
  delete process.env.DATABASE_HOST;
  delete process.env.DATABASE_USER;
  delete process.env.DATABASE_NAME;
  delete process.env.DATABASE_PASSWORD;
  delete process.env.DATABASE_PORT;
  return () => {
    for (const [key, val] of Object.entries(prev)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  };
}

test('MySQL environment configuration parses separate variables and validates partial configs without leaking password', () => {
  const restore = saveAndClearMysqlEnv();
  try {
    // 1. Unset -> local fallback mode with warning
    const unsetCfg = loadConfig();
    assert.equal(unsetCfg.hasMysqlConfig, false);
    assert.equal(getIntegrationStatus(unsetCfg).mysqlConfigured, false);
    assert.equal(unsetCfg.databasePort, 3306);
    const unsetValidation = validateStartupConfig(unsetCfg);
    assert.equal(unsetValidation.errors.length, 0);
    assert.ok(unsetValidation.warnings.some((w) => w.includes('DATABASE_HOST')));

    // 2. Partial config -> startup error without exposing password
    process.env.DATABASE_HOST = 'mysql-example.alwaysdata.net';
    process.env.DATABASE_USER = '12345_user';
    process.env.DATABASE_PASSWORD = 'SuperSecretMysqlPassword!99';
    const partialCfg = loadConfig();
    assert.equal(partialCfg.hasMysqlConfig, false);
    const partialValidation = validateStartupConfig(partialCfg);
    assert.equal(partialValidation.errors.length, 1);
    assert.ok(partialValidation.errors[0].includes('DATABASE_NAME'));
    assert.equal(
      JSON.stringify(partialValidation).includes('SuperSecretMysqlPassword!99'),
      false,
    );

    // 3. Complete separate MySQL config -> builds pool options cleanly
    process.env.DATABASE_NAME = '12345_telebridge';
    process.env.DATABASE_PORT = '3307';
    const fullCfg = loadConfig();
    assert.equal(fullCfg.hasMysqlConfig, true);
    assert.equal(getIntegrationStatus(fullCfg).mysqlConfigured, true);
    const poolOpts = buildMysqlPoolConfig(fullCfg);
    assert.equal(poolOpts.host, 'mysql-example.alwaysdata.net');
    assert.equal(poolOpts.user, '12345_user');
    assert.equal(poolOpts.database, '12345_telebridge');
    assert.equal(poolOpts.password, 'SuperSecretMysqlPassword!99');
    assert.equal(poolOpts.port, 3307);
    assert.equal(validateStartupConfig(fullCfg).errors.length, 0);
  } finally {
    restore();
  }
});

test('CSV parser validates numeric IDs, detects duplicates, and blocks formula injection', () => {
  const input = [
    'id',
    '8042749507',
    '3972539151',
    '8042749507',
    '=CMD|"/C calc"!A0',
    'not_a_number',
    '+123456',
    '5396815149',
  ].join('\n');

  const report = parseCsvIdentifiers(input);
  assert.equal(report.totalRows, 7);
  assert.equal(report.validRows, 3);
  assert.equal(report.duplicateRows, 1);
  assert.equal(report.invalidRows, 3);
  const formulaRow = report.rows.find((r) => r.rawValue.startsWith('=CMD'));
  assert.ok(formulaRow && !formulaRow.isValid);
  assert.equal(/formula|xss|blocked/i.test(formulaRow.validationError || ''), false);
});

test('CSV exporter produces strict UTF-8 numeric-only ids.csv without duplicates or metadata', () => {
  const result = formatIdsCsv([
    '8042749507',
    '3972539151',
    '8042749507',
    '=1+1',
    'invalid',
    '5396815149',
    '1573503790',
  ]);

  assert.equal(result.exportedCount, 4);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.rejectedCount, 2);
  assert.equal(
    result.csv,
    'Id\n8042749507\n3972539151\n5396815149\n1573503790\n',
  );
});

test('Telegram username sanitizer accepts valid usernames and rejects malformed values', () => {
  assert.equal(sanitizeTelegramUsername('@TeleBridge_News'), '@TeleBridge_News');
  assert.equal(sanitizeTelegramUsername('https://t.me/channel_one'), '@channel_one');
  assert.equal(sanitizeTelegramUsername('ab'), null);
  assert.equal(sanitizeTelegramUsername('12345invalid'), null);
});

test('AES-256-GCM encryption round-trips sensitive tokens securely', () => {
  const key = '0123456789abcdef0123456789abcdef';
  const secret = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
  const encrypted = encryptSecret(secret, key);
  assert.notEqual(encrypted, secret);
  assert.equal(decryptSecret(encrypted, key), secret);
});

test('Google OAuth callback prevents duplicate accounts and links OAuth cleanly', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const first = await completeGoogleUserSignIn(
      conn,
      {
        sub: 'google-sub-1001',
        email: 'Operator@Example.com',
        emailVerified: true,
        name: 'Alex Operator',
      },
      { ipAddress: '203.0.113.10', encryptionKey: 'test-key' },
    );

    const second = await completeGoogleUserSignIn(
      conn,
      {
        sub: 'google-sub-1001',
        email: 'operator@example.com',
        emailVerified: true,
        name: 'Alex Operator Updated',
      },
      { ipAddress: '203.0.113.10', encryptionKey: 'test-key' },
    );

    assert.equal(first.userId, second.userId);
    const allUsers = await conn.db.select().from(users);
    assert.equal(allUsers.length, 1);
    assert.equal(allUsers[0].name, 'Alex Operator Updated');

    const sub = await getUserSubscriptionSummary(conn, first.userId);
    assert.ok(sub);
    assert.equal(sub.planSlug, 'free');
    assert.equal(sub.isActive, true);
  } finally {
    await cleanup();
  }
});

test('Admin magic-link tokens are single-use and prevent replay attacks', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const rawToken = generateSecureToken(32);
    const now = Date.now();
    await conn.db.insert(adminMagicTokens).values({
      id: generateId('amt'),
      email: 'admin@example.com',
      tokenHash: sha256Hex(rawToken),
      ipAddress: '198.51.100.5',
      expiresAt: now + 10 * 60 * 1000,
      createdAt: now,
    });

    const firstVerify = await verifyAdminMagicTokenAtomic(conn, rawToken, {
      ipAddress: '198.51.100.5',
    });
    assert.equal(firstVerify.ok, true);

    const replayVerify = await verifyAdminMagicTokenAtomic(conn, rawToken, {
      ipAddress: '198.51.100.5',
    });
    assert.equal(replayVerify.ok, false);
  } finally {
    await cleanup();
  }
});

test('IP is persistently blocked after 4 consecutive invalid admin attempts until manually unblocked', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const attackerIp = '198.51.100.44';
    for (let i = 1; i <= 3; i += 1) {
      const res = await handleInvalidAdminAttempt(conn, {
        ipAddress: attackerIp,
        email: 'wrong@example.com',
        attemptType: 'admin_magic_request',
        failureReason: 'Unauthorized email',
      });
      assert.equal(res.blockedNow, false);
      assert.equal(await isIpBlocked(conn, attackerIp), false);
    }

    const fourth = await handleInvalidAdminAttempt(conn, {
      ipAddress: attackerIp,
      email: 'wrong@example.com',
      attemptType: 'admin_magic_request',
      failureReason: 'Unauthorized email',
    });
    assert.equal(fourth.blockedNow, true);
    assert.equal(fourth.consecutiveFailures, 4);
    assert.equal(await isIpBlocked(conn, attackerIp), true);

    const [blockRow] = await conn.db
      .select()
      .from(blockedIps)
      .where(eq(blockedIps.ipAddress, attackerIp))
      .limit(1);
    assert.ok(blockRow);
    assert.equal(blockRow.isActive, true);

    const unblocked = await unblockIpAddress(
      conn,
      blockRow.id,
      'usr_admin_1',
      '127.0.0.1',
    );
    assert.equal(unblocked, true);
    assert.equal(await isIpBlocked(conn, attackerIp), false);
  } finally {
    await cleanup();
  }
});

test('Subscription expiration is enforced automatically and blocks paid/quota actions', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const now = Date.now();
    const userId = generateId('usr');
    await conn.db.insert(users).values({
      id: userId,
      email: 'member@example.com',
      name: 'Member',
      role: 'user',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    await ensureUserSubscription(conn, userId, 'user');
    await conn.db
      .update(subscriptions)
      .set({ expiresAt: now - 1000 })
      .where(eq(subscriptions.userId, userId));

    const allowance = await checkSubscriptionAllowance(conn, userId, 'import_ids', 10);
    assert.equal(allowance.allowed, false);

    const updatedSub = await getUserSubscriptionSummary(conn, userId);
    assert.equal(updatedSub?.status, 'expired');
    assert.equal(updatedSub?.isExpired, true);
  } finally {
    await cleanup();
  }
});

test('Telegram Bot API client retrieves official metadata and logs requests without fabricating fields', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const mockFetch: typeof fetch = async (url) => {
      const target = String(url);
      if (target.endsWith('/getChat')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              id: -1001999888777,
              type: 'channel',
              title: 'Official Updates',
              username: 'official_updates',
            },
          }),
        );
      }
      if (target.endsWith('/getChatMemberCount')) {
        return new Response(JSON.stringify({ ok: true, result: 4200 }));
      }
      if (target.endsWith('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 999000, is_bot: true, first_name: 'BridgeBot', username: 'bridge_bot' },
          }),
        );
      }
      if (target.endsWith('/getChatMember')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: {
              status: 'administrator',
              can_invite_users: true,
              user: { id: 999000, is_bot: true, first_name: 'BridgeBot' },
            },
          }),
        );
      }
      return new Response(JSON.stringify({ ok: false, description: 'Not found' }), {
        status: 404,
      });
    };

    const client = new TelegramBotClient(conn, {
      fetchImpl: mockFetch,
      botToken: '12345:mock-token',
    });

    const info = await client.inspectPublicCommunity('@official_updates');
    assert.equal(info.title, 'Official Updates');
    assert.equal(info.memberCount, 4200);
    assert.equal(info.description, null);
    assert.equal(info.canInviteUsers, true);

    const logs = await conn.db.select().from(telegramApiLogs);
    assert.equal(logs.length, 4);
  } finally {
    await cleanup();
  }
});

test('CampaignWorker processes eligible CSV records without duplicates and completes cleanly', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const now = Date.now();
    const userId = generateId('usr');
    await conn.db.insert(users).values({
      id: userId,
      email: 'runner@example.com',
      name: 'Runner',
      role: 'user',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    const communityId = generateId('com');
    await conn.db.insert(telegramCommunities).values({
      id: communityId,
      userId,
      telegramChatId: '-100555111222',
      username: '@target_group',
      title: 'Target Group',
      type: 'supergroup',
      botIsAdmin: true,
      canInviteUsers: true,
      lastSyncedAt: now,
      createdAt: now,
    });

    const fileId = generateId('file');
    await conn.db.insert(importedFiles).values({
      id: fileId,
      userId,
      originalFilename: 'ids.csv',
      totalRows: 2,
      validRows: 2,
      invalidRows: 0,
      duplicateRows: 0,
      status: 'ready',
      createdAt: now,
    });

    await conn.db.insert(importRecords).values([
      {
        id: generateId('rec'),
        fileId,
        userId,
        rowNumber: 1,
        rawValue: '8042749507',
        normalizedId: '8042749507',
        isValid: true,
        isDuplicate: false,
        createdAt: now,
      },
      {
        id: generateId('rec'),
        fileId,
        userId,
        rowNumber: 2,
        rawValue: '3972539151',
        normalizedId: '3972539151',
        isValid: true,
        isDuplicate: false,
        createdAt: now,
      },
    ]);

    const campaignId = generateId('cmp');
    await conn.db.insert(invitationCampaigns).values({
      id: campaignId,
      userId,
      communityId,
      fileId,
      name: 'Mock Invite Wave',
      messageTemplate: 'Join our group',
      delaySeconds: 2,
      maxSize: 2,
      createsJoinRequest: true,
      status: 'running',
      totalEligible: 2,
      nextProcessAt: now,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    let callSeq = 0;
    const mockFetch: typeof fetch = async () => {
      callSeq += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            invite_link: `https://t.me/+mockInvite${callSeq}`,
            creates_join_request: true,
          },
        }),
      );
    };

    const worker = new CampaignWorker(conn, {
      botClientFactory: (dbConn) =>
        new TelegramBotClient(dbConn, {
          fetchImpl: mockFetch,
          botToken: 'mock-bot-token',
        }),
    });

    await worker.processNextRecordForCampaign(campaignId);
    await worker.processNextRecordForCampaign(campaignId);

    const [finished] = await conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.id, campaignId))
      .limit(1);

    assert.equal(finished?.status, 'completed');
    assert.equal(finished?.invitationsGenerated, 2);
    assert.equal(finished?.processedCount, 2);
  } finally {
    await cleanup();
  }
});

test('Express API enforces authentication, RBAC, and safe unconfigured OAuth responses', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-http-'));
  const restoreMysql = saveAndClearMysqlEnv();
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.ADMIN_EMAIL = 'real-admin@example.com';

  await resetDatabaseCacheForTests({ fallbackPath: path.join(tmpDir, 'http.db') });

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl =
    typeof address === 'object' && address
      ? `http://127.0.0.1:${address.port}`
      : 'http://127.0.0.1:0';

  try {
    const dashRes = await fetch(`${baseUrl}/api/dash/overview`);
    assert.equal(dashRes.status, 401);

    const adminRes = await fetch(`${baseUrl}/api/admin/overview`);
    assert.equal(adminRes.status, 401);

    const googleRes = await fetch(`${baseUrl}/api/auth/google`, {
      redirect: 'manual',
    });
    assert.equal(googleRes.status, 503);

    const publicRes = await fetch(`${baseUrl}/api/public/landing`);
    assert.equal(publicRes.status, 200);
    const landingJson = (await publicRes.json()) as Record<string, unknown>;
    assert.equal('adminEmail' in landingJson, false);
    assert.ok(Array.isArray(landingJson.plans));

    // Unauthenticated /api/auth/me exposes brand info but hides internal integration status flags
    const meRes = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as {
      authenticated: boolean;
      brand: { platformName: string; logoUrl: string };
      integrations: Record<string, boolean>;
    };
    assert.equal(meJson.authenticated, false);
    assert.equal(meJson.brand.platformName, 'TeleBridge');
    assert.equal('telegramBotConfigured' in meJson.integrations, false);

    // Trigger IP block silently (4 invalid attempts) + verify 5th request never reveals block/ban
    for (let i = 0; i < 5; i += 1) {
      const attemptRes = await fetch(`${baseUrl}/api/auth/admin/request-link`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: 'attacker@example.com' }),
      });
      assert.equal(attemptRes.status, 200);
      const attemptBody = (await attemptRes.json()) as { ok: boolean; message: string };
      assert.equal(/block|ban|rate/i.test(attemptBody.message), false);
    }

    // Verify blockCheckMiddleware intercepts /api/auth/admin/verify when IP is blocked
    const blockedVerifyRes = await fetch(`${baseUrl}/api/auth/admin/verify?token=nonexistent`, {
      redirect: 'manual',
    });
    assert.equal(blockedVerifyRes.status, 302);
    assert.ok(
      (blockedVerifyRes.headers.get('location') || '').includes('/login-admin?error=invalid_or_expired'),
    );

    // Seed admin session to verify combined logo upload, plan features consistency, dash/admin overviews & CSV cleanup
    const conn = await getDatabase();
    const now = Date.now();
    const adminId = generateId('usr');
    const adminToken = generateSecureToken(24);
    await conn.db.insert(users).values({
      id: adminId,
      email: 'admin-logo@example.com',
      name: 'Admin Logo',
      role: 'admin',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    await ensureUserSubscription(conn, adminId, 'admin');
    await conn.db.insert(sessions).values({
      id: generateId('ses'),
      userId: adminId,
      tokenHash: sha256Hex(adminToken),
      expiresAt: now + 3600_000,
      createdAt: now,
    });

    const authHeaders = {
      Cookie: `tb_session=${adminToken}`,
      'X-Requested-With': 'XMLHttpRequest',
    };

    // Minimal 1x1 valid PNG bytes
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const fd = new FormData();
    fd.append('logo', new Blob([pngBytes], { type: 'image/png' }), 'brand.png');

    const uploadRes = await fetch(`${baseUrl}/api/admin/settings/logo`, {
      method: 'POST',
      headers: authHeaders,
      body: fd,
    });
    assert.equal(uploadRes.status, 200);
    const uploadJson = (await uploadRes.json()) as { ok: boolean; logoUrl: string };
    assert.ok(uploadJson.logoUrl.startsWith('/uploads/site-logo-'));
    assert.ok(uploadJson.logoUrl.endsWith('.png'));

    // Plan POST & PATCH both return parsed features array
    const createPlanRes = await fetch(`${baseUrl}/api/admin/plans`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'regression_plan',
        name: 'Regression Plan',
        tagline: 'Automated regression check plan',
        priceMonthlyCents: 1900,
        currency: 'USD',
        maxImportedIdsPerMonth: 2500,
        maxCampaignsPerMonth: 10,
        maxCampaignSize: 500,
        maxChannelLookupsPerDay: 50,
        features: ['Feature Alpha', 'Feature Beta'],
        isActive: true,
        sortOrder: 99,
      }),
    });
    assert.equal(createPlanRes.status, 201);
    const createdPlanJson = (await createPlanRes.json()) as {
      plan: { id: string; features: string[] };
    };
    assert.deepEqual(createdPlanJson.plan.features, ['Feature Alpha', 'Feature Beta']);

    const patchPlanRes = await fetch(`${baseUrl}/api/admin/plans/${createdPlanJson.plan.id}`, {
      method: 'PATCH',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ features: ['Updated Feature'] }),
    });
    assert.equal(patchPlanRes.status, 200);
    const patchedPlanJson = (await patchPlanRes.json()) as {
      plan: { features: string[] };
    };
    assert.deepEqual(patchedPlanJson.plan.features, ['Updated Feature']);

    // Authenticated dash & admin overview + CSV import/cleanup round-trip
    const dashOkRes = await fetch(`${baseUrl}/api/dash/overview`, { headers: authHeaders });
    assert.equal(dashOkRes.status, 200);
    const adminOkRes = await fetch(`${baseUrl}/api/admin/overview`, { headers: authHeaders });
    assert.equal(adminOkRes.status, 200);

    const importRes = await fetch(`${baseUrl}/api/files/import`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'test.csv',
        content: '8042749507\n8042749507\ninvalid_id\n3972539151',
      }),
    });
    assert.equal(importRes.status, 201);
    const importJson = (await importRes.json()) as {
      file: { id: string; validRows: number; invalidRows: number; duplicateRows: number };
    };
    assert.equal(importJson.file.validRows, 2);
    assert.equal(importJson.file.invalidRows, 1);
    assert.equal(importJson.file.duplicateRows, 1);

    const cleanRes = await fetch(`${baseUrl}/api/files/${importJson.file.id}/remove-invalid`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(cleanRes.status, 200);
    const cleanJson = (await cleanRes.json()) as {
      file: { validRows: number; invalidRows: number; duplicateRows: number };
    };
    assert.equal(cleanJson.file.validRows, 2);
    assert.equal(cleanJson.file.invalidRows, 0);
    assert.equal(cleanJson.file.duplicateRows, 0);

    // Cleanup uploaded file from data/uploads
    const uploadedPath = path.resolve(process.cwd(), 'data', uploadJson.logoUrl.replace(/^\//, ''));
    if (fs.existsSync(uploadedPath)) {
      fs.unlinkSync(uploadedPath);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetDatabaseCacheForTests({ fallbackPath: null });
    restoreMysql();
    if (prevAdminEmail === undefined) {
      delete process.env.ADMIN_EMAIL;
    } else {
      process.env.ADMIN_EMAIL = prevAdminEmail;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
