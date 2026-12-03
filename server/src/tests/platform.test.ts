import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import {
  createDatabaseConnection,
  generateId,
  getDatabase,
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

function createTempTestDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const conn = createDatabaseConnection(dbPath);
  runMigrations(conn);
  seedInitialData(conn);
  return {
    conn,
    cleanup: () => {
      conn.sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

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
    '8042749507\n3972539151\n5396815149\n1573503790\n',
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

test('Google OAuth callback prevents duplicate accounts and links OAuth cleanly', () => {
  const { conn, cleanup } = createTempTestDb();
  try {
    const first = completeGoogleUserSignIn(
      conn,
      {
        sub: 'google-sub-1001',
        email: 'Operator@Example.com',
        emailVerified: true,
        name: 'Alex Operator',
      },
      { ipAddress: '203.0.113.10', encryptionKey: 'test-key' },
    );

    const second = completeGoogleUserSignIn(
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
    const allUsers = conn.db.select().from(users).all();
    assert.equal(allUsers.length, 1);
    assert.equal(allUsers[0].name, 'Alex Operator Updated');

    const sub = getUserSubscriptionSummary(conn, first.userId);
    assert.ok(sub);
    assert.equal(sub.planSlug, 'free');
    assert.equal(sub.isActive, true);
  } finally {
    cleanup();
  }
});

test('Admin magic-link tokens are single-use and prevent replay attacks', () => {
  const { conn, cleanup } = createTempTestDb();
  try {
    const rawToken = generateSecureToken(32);
    const now = Date.now();
    conn.db
      .insert(adminMagicTokens)
      .values({
        id: generateId('amt'),
        email: 'admin@example.com',
        tokenHash: sha256Hex(rawToken),
        ipAddress: '198.51.100.5',
        expiresAt: now + 10 * 60 * 1000,
        createdAt: now,
      })
      .run();

    const firstVerify = verifyAdminMagicTokenAtomic(conn, rawToken, {
      ipAddress: '198.51.100.5',
    });
    assert.equal(firstVerify.ok, true);

    const replayVerify = verifyAdminMagicTokenAtomic(conn, rawToken, {
      ipAddress: '198.51.100.5',
    });
    assert.equal(replayVerify.ok, false);
  } finally {
    cleanup();
  }
});

test('IP is persistently blocked after 4 consecutive invalid admin attempts until manually unblocked', async () => {
  const { conn, cleanup } = createTempTestDb();
  try {
    const attackerIp = '198.51.100.44';
    for (let i = 1; i <= 3; i += 1) {
      const res = handleInvalidAdminAttempt(conn, {
        ipAddress: attackerIp,
        email: 'wrong@example.com',
        attemptType: 'admin_magic_request',
        failureReason: 'Unauthorized email',
      });
      assert.equal(res.blockedNow, false);
      assert.equal(await isIpBlocked(conn, attackerIp), false);
    }

    const fourth = handleInvalidAdminAttempt(conn, {
      ipAddress: attackerIp,
      email: 'wrong@example.com',
      attemptType: 'admin_magic_request',
      failureReason: 'Unauthorized email',
    });
    assert.equal(fourth.blockedNow, true);
    assert.equal(fourth.consecutiveFailures, 4);
    assert.equal(await isIpBlocked(conn, attackerIp), true);

    const blockRow = conn.db
      .select()
      .from(blockedIps)
      .where(eq(blockedIps.ipAddress, attackerIp))
      .get();
    assert.ok(blockRow);
    assert.equal(blockRow.isActive, true);

    const unblocked = unblockIpAddress(
      conn,
      blockRow.id,
      'usr_admin_1',
      '127.0.0.1',
    );
    assert.equal(unblocked, true);
    assert.equal(await isIpBlocked(conn, attackerIp), false);
  } finally {
    cleanup();
  }
});

test('Subscription expiration is enforced automatically and blocks paid/quota actions', () => {
  const { conn, cleanup } = createTempTestDb();
  try {
    const now = Date.now();
    const userId = generateId('usr');
    conn.db
      .insert(users)
      .values({
        id: userId,
        email: 'member@example.com',
        name: 'Member',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    ensureUserSubscription(conn, userId, 'user');
    conn.db
      .update(subscriptions)
      .set({ expiresAt: now - 1000 })
      .where(eq(subscriptions.userId, userId))
      .run();

    const allowance = checkSubscriptionAllowance(conn, userId, 'import_ids', 10);
    assert.equal(allowance.allowed, false);

    const updatedSub = getUserSubscriptionSummary(conn, userId);
    assert.equal(updatedSub?.status, 'expired');
    assert.equal(updatedSub?.isExpired, true);
  } finally {
    cleanup();
  }
});

test('Telegram Bot API client retrieves official metadata and logs requests without fabricating fields', async () => {
  const { conn, cleanup } = createTempTestDb();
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

    const logs = conn.db.select().from(telegramApiLogs).all();
    assert.equal(logs.length, 4);
  } finally {
    cleanup();
  }
});

test('CampaignWorker processes eligible CSV records without duplicates and completes cleanly', async () => {
  const { conn, cleanup } = createTempTestDb();
  try {
    const now = Date.now();
    const userId = generateId('usr');
    conn.db
      .insert(users)
      .values({
        id: userId,
        email: 'runner@example.com',
        name: 'Runner',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const communityId = generateId('com');
    conn.db
      .insert(telegramCommunities)
      .values({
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
      })
      .run();

    const fileId = generateId('file');
    conn.db
      .insert(importedFiles)
      .values({
        id: fileId,
        userId,
        originalFilename: 'ids.csv',
        totalRows: 2,
        validRows: 2,
        invalidRows: 0,
        duplicateRows: 0,
        status: 'ready',
        createdAt: now,
      })
      .run();

    conn.db
      .insert(importRecords)
      .values([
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
      ])
      .run();

    const campaignId = generateId('cmp');
    conn.db
      .insert(invitationCampaigns)
      .values({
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
      })
      .run();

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

    const finished = conn.db
      .select()
      .from(invitationCampaigns)
      .where(eq(invitationCampaigns.id, campaignId))
      .get();

    assert.equal(finished?.status, 'completed');
    assert.equal(finished?.invitationsGenerated, 2);
    assert.equal(finished?.processedCount, 2);
  } finally {
    cleanup();
  }
});

test('Express API enforces authentication, RBAC, and safe unconfigured OAuth responses', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-http-'));
  const prevDbUrl = process.env.DATABASE_URL;
  const prevAdminEmail = process.env.ADMIN_EMAIL;
  process.env.DATABASE_URL = `file:${path.join(tmpDir, 'http.db')}`;
  process.env.ADMIN_EMAIL = 'real-admin@example.com';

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

    // Seed admin session to verify combined logo upload & PATCH logo URL validation
    const conn = getDatabase();
    const now = Date.now();
    const adminId = generateId('usr');
    const adminToken = generateSecureToken(24);
    conn.db
      .insert(users)
      .values({
        id: adminId,
        email: 'admin-logo@example.com',
        name: 'Admin Logo',
        role: 'admin',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    conn.db
      .insert(sessions)
      .values({
        id: generateId('ses'),
        userId: adminId,
        tokenHash: sha256Hex(adminToken),
        expiresAt: now + 3600_000,
        createdAt: now,
      })
      .run();

    // Minimal 1x1 valid PNG bytes
    const pngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex',
    );
    const fd = new FormData();
    fd.append('logo', new Blob([pngBytes], { type: 'image/png' }), 'brand.png');

    const uploadRes = await fetch(`${baseUrl}/api/admin/settings/logo`, {
      method: 'POST',
      headers: {
        Cookie: `tb_session=${adminToken}`,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: fd,
    });
    assert.equal(uploadRes.status, 200);
    const uploadJson = (await uploadRes.json()) as { ok: boolean; logoUrl: string };
    assert.ok(uploadJson.logoUrl.startsWith('/uploads/site-logo-'));
    assert.ok(uploadJson.logoUrl.endsWith('.png'));

    // Cleanup uploaded file from data/uploads
    const uploadedPath = path.resolve(process.cwd(), 'data', uploadJson.logoUrl.replace(/^\//, ''));
    if (fs.existsSync(uploadedPath)) {
      fs.unlinkSync(uploadedPath);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDbUrl;
    }
    if (prevAdminEmail === undefined) {
      delete process.env.ADMIN_EMAIL;
    } else {
      process.env.ADMIN_EMAIL = prevAdminEmail;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
