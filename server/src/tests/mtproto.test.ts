import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  createDatabaseConnection,
  generateId,
  resetDatabaseCacheForTests,
  runMigrations,
  seedInitialData,
  type DatabaseConnection,
} from '../database/index.ts';
import {
  sessions,
  telegramAccounts,
  telegramMtprotoChallenges,
  users,
} from '../database/schema.ts';
import {
  getIntegrationStatus,
  loadConfig,
  validateStartupConfig,
} from '../config/env.ts';
import {
  MtprotoClientManager,
  MtprotoServiceError,
  validateMtprotoCredentials,
  type MtprotoClientLike,
} from '../integrations/telegramMtproto.ts';
import {
  deleteAndScrubTelegramAccount,
  getAuthorizedDecryptedSession,
  listUserTelegramAccounts,
  MtprotoSessionError,
  saveEncryptedTelegramAccount,
} from '../services/mtprotoSessionService.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { createApiApp } from '../../../server.ts';

async function createTempTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-mtproto-test-'));
  const dbPath = path.join(dir, 'test.db');
  const conn = createDatabaseConnection({
    fallbackPath: dbPath,
    forceLocalFallback: true,
  });
  await runMigrations(conn);
  await seedInitialData(conn);
  return {
    conn,
    cleanup: async () => {
      try {
        await conn.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function seedTestUser(
  conn: DatabaseConnection,
  email: string,
  name: string,
): Promise<string> {
  const now = Date.now();
  const id = generateId('usr');
  await conn.db.insert(users).values({
    id,
    email,
    name,
    role: 'user',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

function createMockMtprotoClient(
  overrides: Partial<MtprotoClientLike> = {},
): MtprotoClientLike & {
  connectCalls: number;
  disconnectCalls: number;
  destroyCalls: number;
  logOutCalls: number;
} {
  const state: MtprotoClientLike & {
    connectCalls: number;
    disconnectCalls: number;
    destroyCalls: number;
    logOutCalls: number;
  } = {
    connectCalls: 0,
    disconnectCalls: 0,
    destroyCalls: 0,
    logOutCalls: 0,
    async connect() {
      state.connectCalls += 1;
      if (overrides.connect) return overrides.connect();
    },
    async disconnect() {
      state.disconnectCalls += 1;
      if (overrides.disconnect) return overrides.disconnect();
    },
    async destroy() {
      state.destroyCalls += 1;
      if (overrides.destroy) return overrides.destroy();
    },
    async checkAuthorization() {
      return overrides.checkAuthorization
        ? overrides.checkAuthorization()
        : true;
    },
    async sendCode(
      apiCredentials: { apiId: number; apiHash: string },
      phoneNumber: string,
      forceSMS?: boolean,
    ) {
      if (overrides.sendCode) {
        return overrides.sendCode(apiCredentials, phoneNumber, forceSMS);
      }
      return { phoneCodeHash: 'hash_test_123', isCodeViaApp: true };
    },
    async signIn(
      phoneNumber: string,
      phoneCodeHash: string,
      phoneCode: string,
    ) {
      if (overrides.signIn) {
        return overrides.signIn(phoneNumber, phoneCodeHash, phoneCode);
      }
      return {
        telegramUserId: '777888999',
        telegramUsername: '@verified_member',
        telegramFirstName: 'Verified',
      };
    },
    async getSelfProfile() {
      if (overrides.getSelfProfile) return overrides.getSelfProfile();
      return {
        telegramUserId: '777888999',
        telegramUsername: '@verified_member',
        telegramFirstName: 'Verified',
      };
    },
    async logOut() {
      state.logOutCalls += 1;
      if (overrides.logOut) return overrides.logOut();
    },
    exportSessionString() {
      return overrides.exportSessionString
        ? overrides.exportSessionString()
        : '1BVtsOH8BuMockSessionStringValue000111222';
    },
  };
  return state;
}

test('Missing MTProto credentials fail validation cleanly without exposing secrets', () => {
  assert.throws(
    () =>
      validateMtprotoCredentials({
        apiIdRaw: '',
        apiHash: '',
      }),
    (err: unknown) =>
      err instanceof MtprotoServiceError &&
      err.statusCode === 503 &&
      err.code === 'MTPROTO_NOT_CONFIGURED',
  );

  const prevId = process.env.TELEGRAM_API_ID;
  const prevHash = process.env.TELEGRAM_API_HASH;
  try {
    delete process.env.TELEGRAM_API_ID;
    delete process.env.TELEGRAM_API_HASH;
    const cfg = loadConfig();
    const status = getIntegrationStatus(cfg);
    assert.equal(status.telegramMtprotoConfigured, false);
    const startup = validateStartupConfig(cfg);
    assert.ok(
      startup.warnings.some((w) => w.includes('TELEGRAM_API_ID')),
    );
  } finally {
    if (prevId !== undefined) process.env.TELEGRAM_API_ID = prevId;
    if (prevHash !== undefined) process.env.TELEGRAM_API_HASH = prevHash;
  }
});

test('Invalid MTProto credentials fail validation without leaking credential values', () => {
  const secretLikeHash = 'not-a-valid-32-hex-secret-value';
  const badId = '999999abc';
  assert.throws(
    () =>
      validateMtprotoCredentials({
        apiIdRaw: badId,
        apiHash: secretLikeHash,
      }),
    (err: unknown) =>
      err instanceof MtprotoServiceError &&
      err.statusCode === 500 &&
      err.code === 'MTPROTO_INVALID_CREDENTIALS' &&
      !err.message.includes(secretLikeHash) &&
      !err.message.includes(badId),
  );
});

test('MTProto initialization prevents duplicate concurrent clients and verifies connection', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const userId = await seedTestUser(conn, 'owner@example.com', 'Owner');
    const saved = await saveEncryptedTelegramAccount(conn, {
      userId,
      rawSessionString: '1BVtsOH8BuTestSessionStringABCDEF',
      telegramUserId: '555111',
      telegramUsername: '@owner_tg',
      telegramFirstName: 'Owner',
    });

    let factoryInvocations = 0;
    const mockClient = createMockMtprotoClient({
      async connect() {
        await new Promise((r) => setTimeout(r, 30));
      },
    });

    const manager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
        timeoutMs: 3000,
      },
      clientFactory: () => {
        factoryInvocations += 1;
        return mockClient;
      },
    });

    // Trigger concurrent initializations; should construct and connect only once
    const [c1, c2] = await Promise.all([
      manager.getClientForAccount({ userId, accountId: saved.id }),
      manager.getClientForAccount({ userId, accountId: saved.id }),
    ]);

    assert.equal(c1, c2);
    assert.equal(factoryInvocations, 1);
    assert.equal(mockClient.connectCalls, 1);
    assert.equal(manager.getActiveClientCount(), 1);

    const verified = await manager.verifyAccountConnection({
      userId,
      accountId: saved.id,
    });
    assert.ok(verified.lastConnectedAt !== null);

    await manager.shutdownAll();
    assert.equal(manager.getActiveClientCount(), 0);
    assert.equal(mockClient.disconnectCalls, 1);
    assert.equal(mockClient.destroyCalls, 1);
  } finally {
    await cleanup();
  }
});

test('MTProto connection failures and timeouts clean up client resources safely', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const userId = await seedTestUser(conn, 'timeout@example.com', 'Timeout User');
    const saved = await saveEncryptedTelegramAccount(conn, {
      userId,
      rawSessionString: '1BVtsOH8BuTimeoutSessionString12345',
    });

    const slowClient = createMockMtprotoClient({
      async connect() {
        await new Promise((r) => setTimeout(r, 2500));
      },
    });

    const timeoutManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
        timeoutMs: 1000,
      },
      clientFactory: () => slowClient,
    });

    await assert.rejects(
      () =>
        timeoutManager.getClientForAccount({
          userId,
          accountId: saved.id,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'MTPROTO_TIMEOUT',
    );
    assert.equal(timeoutManager.getActiveClientCount(), 0);
    assert.equal(slowClient.disconnectCalls, 1);

    const failClient = createMockMtprotoClient({
      async connect() {
        throw new Error('AUTH_KEY_UNREGISTERED');
      },
    });

    const revokedManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
        timeoutMs: 3000,
      },
      clientFactory: () => failClient,
    });

    await assert.rejects(
      () =>
        revokedManager.getClientForAccount({
          userId,
          accountId: saved.id,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'SESSION_REVOKED',
    );

    const [row] = await conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, saved.id))
      .limit(1);
    assert.equal(row?.accountStatus, 'revoked');
    assert.equal(row?.encryptedSession, '');
  } finally {
    await cleanup();
  }
});

test('Session encryption at rest, cross-user isolation, revocation, and disconnection work strictly', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const userA = await seedTestUser(conn, 'usera@example.com', 'User A');
    const userB = await seedTestUser(conn, 'userb@example.com', 'User B');
    const secretSession = '1BVtsOH8BuSensitiveSecretSessionValueXYZ';

    const saved = await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: secretSession,
      telegramUserId: '111222',
      telegramUsername: '@user_a',
    });

    // Safe summary never contains encrypted or decrypted session string
    assert.equal('encryptedSession' in saved, false);
    assert.equal(JSON.stringify(saved).includes(secretSession), false);

    // Raw DB row stores AES-256-GCM ciphertext, not plaintext
    const [dbRow] = await conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, saved.id))
      .limit(1);
    assert.ok(dbRow);
    assert.notEqual(dbRow.encryptedSession, secretSession);
    assert.equal(dbRow.encryptedSession.includes(secretSession), false);
    assert.equal(dbRow.encryptedSession.startsWith('v2:'), true);
    assert.equal(dbRow.encryptedSession.split(':').length, 5);

    // Owner decrypts cleanly
    const decrypted = await getAuthorizedDecryptedSession(conn, {
      accountId: saved.id,
      userId: userA,
    });
    assert.equal(decrypted.sessionString, secretSession);

    // Cross-user isolation: User B cannot access User A's session
    await assert.rejects(
      () =>
        getAuthorizedDecryptedSession(conn, {
          accountId: saved.id,
          userId: userB,
        }),
      (err: unknown) =>
        err instanceof MtprotoSessionError && err.statusCode === 404,
    );
    assert.equal((await listUserTelegramAccounts(conn, userB)).length, 0);

    // Revocation blocks future decryption and scrubs encrypted bytes
    const mockClient = createMockMtprotoClient();
    const manager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () => mockClient,
    });
    await manager.getClientForAccount({ userId: userA, accountId: saved.id });
    assert.equal(manager.getActiveClientCount(), 1);

    const revoked = await manager.revokeAccount({
      accountId: saved.id,
      userId: userA,
      actorUserId: userA,
      reason: 'User revoked session',
    });
    assert.equal(revoked, true);
    assert.equal(manager.getActiveClientCount(), 0);
    await assert.rejects(
      () =>
        getAuthorizedDecryptedSession(conn, {
          accountId: saved.id,
          userId: userA,
        }),
      (err: unknown) =>
        err instanceof MtprotoSessionError && err.statusCode === 403,
    );

    // Re-link then test full disconnection + remote logOut + DB deletion
    const saved2 = await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: '1BVtsOH8BuSecondSessionXYZ',
    });
    const mockClient2 = createMockMtprotoClient();
    const manager2 = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () => mockClient2,
    });

    // Cross-user disconnect attempt must fail
    const crossUserDelete = await deleteAndScrubTelegramAccount(conn, {
      accountId: saved2.id,
      userId: userB,
    });
    assert.equal(crossUserDelete, false);

    const disconnected = await manager2.disconnectAccount({
      userId: userA,
      accountId: saved2.id,
    });
    assert.equal(disconnected, true);
    assert.equal(mockClient2.logOutCalls, 1);

    const remaining = await conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, saved2.id));
    assert.equal(remaining.length, 0);
  } finally {
    await cleanup();
  }
});

test('Official 2-step explicit phone auth links encrypted session and rejects insecure 2FA password prompts', async () => {
  const { conn, cleanup } = await createTempTestDb();
  try {
    const userId = await seedTestUser(conn, 'authflow@example.com', 'Auth User');
    const mockClient = createMockMtprotoClient();
    const manager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () => mockClient,
    });

    // Missing explicit authorization is rejected
    await assert.rejects(
      () =>
        manager.startPhoneAuthorization({
          userId,
          phoneNumber: '+15551234567',
          explicitAuthorization: false,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'AUTHORIZATION_REQUIRED',
    );

    // Valid start creates encrypted temporary challenge and never stores plaintext code
    const start = await manager.startPhoneAuthorization({
      userId,
      phoneNumber: '+15551234567',
      explicitAuthorization: true,
    });
    assert.ok(start.challengeId.startsWith('mtc_'));

    // Missing confirmation on completion is rejected
    await assert.rejects(
      () =>
        manager.completePhoneAuthorization({
          userId,
          challengeId: start.challengeId,
          code: '12345',
          confirmAccountLink: false,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'CONFIRMATION_REQUIRED',
    );

    const linked = await manager.completePhoneAuthorization({
      userId,
      challengeId: start.challengeId,
      code: '12345',
      confirmAccountLink: true,
    });
    assert.equal(linked.accountStatus, 'active');
    assert.equal('telegramUsername' in linked, false);
    assert.equal('telegramFirstName' in linked, false);

    // Challenge is consumed and deleted (cannot be replayed)
    const leftoverChallenges = await conn.db
      .select()
      .from(telegramMtprotoChallenges)
      .where(eq(telegramMtprotoChallenges.id, start.challengeId));
    assert.equal(leftoverChallenges.length, 0);

    // 2FA password requirement fails cleanly without requesting password
    const twoFaManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        createMockMtprotoClient({
          async signIn() {
            throw new Error('SESSION_PASSWORD_NEEDED');
          },
        }),
    });
    const start2fa = await twoFaManager.startPhoneAuthorization({
      userId,
      phoneNumber: '+15557654321',
      explicitAuthorization: true,
    });
    await assert.rejects(
      () =>
        twoFaManager.completePhoneAuthorization({
          userId,
          challengeId: start2fa.challengeId,
          code: '54321',
          confirmAccountLink: true,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError &&
        err.statusCode === 422 &&
        err.code === 'SESSION_PASSWORD_NEEDED',
    );
  } finally {
    await cleanup();
  }
});

test('MTProto HTTP endpoints enforce auth, strict user isolation, and never leak credentials', async () => {
  const prevDb = {
    DATABASE_HOST: process.env.DATABASE_HOST,
    DATABASE_USER: process.env.DATABASE_USER,
    DATABASE_NAME: process.env.DATABASE_NAME,
    DATABASE_PASSWORD: process.env.DATABASE_PASSWORD,
  };
  delete process.env.DATABASE_HOST;
  delete process.env.DATABASE_USER;
  delete process.env.DATABASE_NAME;
  delete process.env.DATABASE_PASSWORD;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-mtproto-http-'));
  const dbPath = path.join(dir, 'http.db');
  await resetDatabaseCacheForTests({ fallbackPath: dbPath });

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl =
    typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

  try {
    // Unauthenticated call returns 401
    const unauth = await fetch(`${baseUrl}/api/mtproto/status`);
    assert.equal(unauth.status, 401);

    // Seed two authenticated users directly in test DB
    const { getDatabase } = await import('../database/index.ts');
    const conn = await getDatabase();
    const now = Date.now();
    const userA = generateId('usr');
    const userB = generateId('usr');
    const tokenB = crypto.randomBytes(24).toString('hex');
    await conn.db.insert(users).values([
      {
        id: userA,
        email: 'http-a@example.com',
        name: 'User A',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userB,
        email: 'http-b@example.com',
        name: 'User B',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const accountA = await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: '1BVtsOH8BuSecretHttpSessionA',
      telegramUsername: '@http_a',
    });

    await conn.db.insert(sessions).values({
      id: generateId('ses'),
      userId: userB,
      tokenHash: sha256Hex(tokenB),
      expiresAt: now + 3600000,
      createdAt: now,
    });

    // User B status never returns User A's accounts or any secrets
    const statusRes = await fetch(`${baseUrl}/api/mtproto/status`, {
      headers: { Cookie: `tb_session=${tokenB}` },
    });
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      configured: boolean;
      accounts: unknown[];
    };
    assert.equal(statusBody.accounts.length, 0);
    assert.equal(JSON.stringify(statusBody).includes('SecretHttpSessionA'), false);

    // User B cannot revoke or disconnect User A's MTProto account
    const crossRevoke = await fetch(
      `${baseUrl}/api/mtproto/accounts/${accountA.id}/revoke`,
      {
        method: 'POST',
        headers: {
          Cookie: `tb_session=${tokenB}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
    );
    assert.equal(crossRevoke.status, 404);

    const crossDelete = await fetch(
      `${baseUrl}/api/mtproto/accounts/${accountA.id}`,
      {
        method: 'DELETE',
        headers: {
          Cookie: `tb_session=${tokenB}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
      },
    );
    assert.equal(crossDelete.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetDatabaseCacheForTests({ fallbackPath: null });
    for (const [k, v] of Object.entries(prevDb)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
