import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import {
  createDatabaseConnection,
  generateId,
  resetDatabaseCacheForTests,
  runMigrations,
  seedInitialData,
  type DatabaseConnection,
} from '../../database/index.ts';
import {
  participantRecords,
  retrievalJobs,
  sessions,
  telegramCommunities,
  users,
} from '../../database/schema.ts';
import {
  MtprotoClientManager,
  type MtprotoClientLike,
} from '../../integrations/telegram/mtprotoClient.ts';
import { RetrievalWorker } from '../../jobs/retrievalWorker.ts';
import { ParticipantRetrievalService } from '../../services/telegram/participantRetrievalService.ts';
import { saveEncryptedTelegramAccount } from '../../services/telegram/telegramSessionService.ts';
import { RetrievalJobService } from '../../services/telegram/retrievalJobService.ts';
import { ensureUserSubscription } from '../../services/subscriptionService.ts';
import { sha256Hex } from '../../utils/crypto.ts';
import { createApiApp } from '../../../../server.ts';

async function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-jobs-test-'));
  const dbPath = path.join(dir, 'jobs.db');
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
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function seedCommunityAndAccount(conn: DatabaseConnection) {
  const now = Date.now();
  const userId = generateId('usr');
  await conn.db.insert(users).values({
    id: userId,
    email: `worker-${userId}@example.com`,
    name: 'Worker Tester',
    role: 'user',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  await ensureUserSubscription(conn, userId, 'user');

  const account = await saveEncryptedTelegramAccount(conn, {
    userId,
    rawSessionString: '1BVtsOH8BuJobWorkerSession123',
    telegramUserId: '500600700',
    telegramUsername: '@worker_acct',
  });

  const communityId = generateId('com');
  await conn.db.insert(telegramCommunities).values({
    id: communityId,
    userId,
    telegramChatId: '-1007778889991',
    username: '@test_supergroup',
    title: 'Test Supergroup',
    type: 'supergroup',
    memberCount: 1500,
    accessStatus: 'accessible',
    participantVisibility: 'public_participants',
    dataSource: 'combined',
    lastSyncedAt: now,
    createdAt: now,
  });

  return { userId, accountId: account.id, communityId };
}

function makeMtprotoManager(
  conn: DatabaseConnection,
  fetchPageImpl: MtprotoClientLike['fetchParticipantsPage'],
): MtprotoClientManager {
  return new MtprotoClientManager(conn, {
    credentialsOverride: {
      apiIdRaw: '123456',
      apiHash: '0123456789abcdef0123456789abcdef',
    },
    clientFactory: () => ({
      async connect() {},
      async disconnect() {},
      async destroy() {},
      async checkAuthorization() {
        return true;
      },
      async sendCode() {
        return { phoneCodeHash: 'h', isCodeViaApp: true };
      },
      async signIn() {
        return { telegramUserId: '500600700', telegramUsername: '@w', telegramFirstName: 'W' };
      },
      async getSelfProfile() {
        return { telegramUserId: '500600700', telegramUsername: '@w', telegramFirstName: 'W' };
      },
      async logOut() {},
      exportSessionString() {
        return 's';
      },
      fetchParticipantsPage: fetchPageImpl,
    }),
  });
}

test('RetrievalWorker executes paginated retrieval, deduplicates records, filters invalid IDs, and terminates cleanly', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const { userId, accountId, communityId } = await seedCommunityAndAccount(conn);
    const job = await new RetrievalJobService(conn).createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });

    // Reject duplicate active job submission for same community
    await assert.rejects(
      () =>
        new RetrievalJobService(conn).createRetrievalJob({
          userId,
          communityId,
          mode: 'participants',
          telegramAccountId: accountId,
        }),
      (err: unknown) => (err as { code?: string }).code === 'DUPLICATE_ACTIVE_JOB',
    );

    const manager = makeMtprotoManager(conn, async ({ offset }) => {
      if (offset === 0) {
        return {
          participants: [
            { id: '90071992547409931', username: '@alice', firstName: 'Alice', role: 'creator' },
            { id: '8042749507', username: '@bob', firstName: 'Bob', role: 'member' },
            { id: '8042749507', username: '@bob', firstName: 'Bob', role: 'member' }, // duplicate
            { id: 'bad_id', username: null, firstName: 'Invalid', role: 'member' }, // invalid
          ],
          reportedTotal: 3,
          nextOffset: 2,
          hasMore: true,
        };
      }
      return {
        participants: [
          { id: '3972539151', username: '@carol', firstName: 'Carol', role: 'member' },
        ],
        reportedTotal: 3,
        nextOffset: 3,
        hasMore: false,
      };
    });

    const worker = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, { mtprotoManager: manager }),
    );
    await worker.processSingleJob(job.jobId);

    const finished = await new RetrievalJobService(conn).getOwnedJob(job.jobId, userId);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.recordsReturned, 5);
    assert.equal(finished.uniqueRecordsProcessed, 3);
    assert.equal(finished.duplicateRecords, 1);
    assert.equal(finished.invalidRecords, 1);
    assert.equal(finished.exportableRecords, 3);

    const stored = await conn.db
      .select()
      .from(participantRecords)
      .where(eq(participantRecords.communityId, communityId));
    assert.equal(stored.length, 3);
    assert.ok(stored.some((r) => r.telegramUserId === '90071992547409931'));
  } finally {
    await cleanup();
  }
});

test('RetrievalWorker handles empty, partial, hidden/restricted, FloodWait, network error, non-advancing cursor, and restart recovery', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const { userId, accountId, communityId } = await seedCommunityAndAccount(conn);
    const service = new RetrievalJobService(conn);

    // 1. Empty response
    const jEmpty = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wEmpty = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async () => ({
          participants: [],
          reportedTotal: 0,
          nextOffset: 0,
          hasMore: false,
        })),
      }),
    );
    await wEmpty.processSingleJob(jEmpty.jobId);
    const rEmpty = await service.getOwnedJob(jEmpty.jobId, userId);
    assert.equal(rEmpty.status, 'completed');
    assert.equal(rEmpty.recordsReturned, 0);

    // 2. Partial response (page 1 ok, page 2 fails mid-way)
    const jPartial = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wPartial = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async ({ offset }) => {
          if (offset === 0) {
            return {
              participants: [
                { id: '5396815149', username: '@p1', firstName: 'P1', role: 'member' },
              ],
              reportedTotal: 100,
              nextOffset: 1,
              hasMore: true,
            };
          }
          throw new Error('CHAT_ADMIN_REQUIRED');
        }),
      }),
    );
    await wPartial.processSingleJob(jPartial.jobId);
    const rPartial = await service.getOwnedJob(jPartial.jobId, userId);
    assert.equal(rPartial.status, 'partial');
    assert.equal(rPartial.uniqueRecordsProcessed, 1);

    // 3. Hidden / permission denied on first page -> restricted
    const jRestricted = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wRestricted = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async () => {
          throw new Error('CHAT_ADMIN_REQUIRED');
        }),
      }),
    );
    await wRestricted.processSingleJob(jRestricted.jobId);
    const rRestricted = await service.getOwnedJob(jRestricted.jobId, userId);
    assert.equal(rRestricted.status, 'restricted');
    assert.equal(rRestricted.errorCode, 'CHAT_ADMIN_REQUIRED');

    // 4. FloodWait reschedules safely
    const jFlood = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wFlood = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async () => {
          throw new Error('FLOOD_WAIT_15');
        }),
      }),
    );
    await wFlood.processSingleJob(jFlood.jobId);
    const rFlood = await service.getOwnedJob(jFlood.jobId, userId);
    assert.equal(rFlood.status, 'running');
    assert.ok(rFlood.floodWaitUntil !== null);
    await service.cancelOwnedJob({ jobId: jFlood.jobId, userId });

    // 5. Network failure with 0 retrieved -> failed
    const jFail = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wFail = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async () => {
          throw new Error('ECONNRESET');
        }),
      }),
    );
    await wFail.processSingleJob(jFail.jobId);
    const rFail = await service.getOwnedJob(jFail.jobId, userId);
    assert.equal(rFail.status, 'failed');

    // 6. Non-advancing cursor terminates without infinite loop
    const jLoop = await service.createRetrievalJob({
      userId,
      communityId,
      mode: 'participants',
      telegramAccountId: accountId,
    });
    const wLoop = new RetrievalWorker(
      conn,
      new ParticipantRetrievalService(conn, {
        mtprotoManager: makeMtprotoManager(conn, async ({ offset }) => ({
          participants: [
            { id: '1573503790', username: '@loopguard', firstName: 'Guard', role: 'member' },
          ],
          reportedTotal: 500,
          nextOffset: offset, // intentionally non-advancing!
          hasMore: true,
        })),
      }),
    );
    await wLoop.processSingleJob(jLoop.jobId);
    const rLoop = await service.getOwnedJob(jLoop.jobId, userId);
    assert.equal(rLoop.status, 'partial');
    assert.ok((rLoop.completionReason || '').includes('cursor'));

    // 7. Server restart recovery transitions interrupted running jobs safely
    const interruptedId = generateId('rjob');
    const now = Date.now();
    await conn.db.insert(retrievalJobs).values({
      id: interruptedId,
      userId,
      communityId,
      telegramAccountId: accountId,
      mode: 'participants',
      status: 'running',
      uniqueRecordsProcessed: 42,
      startedAt: now - 5000,
      createdAt: now - 5000,
      updatedAt: now - 5000,
    });

    await wLoop.recoverInterruptedJobs();
    const recovered = await service.getOwnedJob(interruptedId, userId);
    assert.equal(recovered.status, 'partial');
  } finally {
    await cleanup();
  }
});

test('HTTP /api/telegram/* endpoints enforce ownership, standard ApiResponse envelope, and streaming CSV exports', async () => {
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

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-telegram-http-'));
  await resetDatabaseCacheForTests({ fallbackPath: path.join(dir, 'http.db') });

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl =
    typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

  try {
    const { getDatabase } = await import('../../database/index.ts');
    const conn = await getDatabase();
    const now = Date.now();
    const userA = generateId('usr');
    const userB = generateId('usr');
    const tokenA = crypto.randomBytes(24).toString('hex');
    const tokenB = crypto.randomBytes(24).toString('hex');

    await conn.db.insert(users).values([
      {
        id: userA,
        email: 'tg-a@example.com',
        name: 'TG User A',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userB,
        email: 'tg-b@example.com',
        name: 'TG User B',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await ensureUserSubscription(conn, userA, 'user');
    await ensureUserSubscription(conn, userB, 'user');
    await conn.db.insert(sessions).values([
      {
        id: generateId('ses'),
        userId: userA,
        tokenHash: sha256Hex(tokenA),
        expiresAt: now + 3600000,
        createdAt: now,
      },
      {
        id: generateId('ses'),
        userId: userB,
        tokenHash: sha256Hex(tokenB),
        expiresAt: now + 3600000,
        createdAt: now,
      },
    ]);

    const communityId = generateId('com');
    await conn.db.insert(telegramCommunities).values({
      id: communityId,
      userId: userA,
      telegramChatId: '-1009007199254740993',
      username: '@owned_by_a',
      title: 'Owned By A',
      type: 'supergroup',
      memberCount: 50000,
      accessStatus: 'limited',
      participantVisibility: 'admins_only',
      dataSource: 'bot_api',
      lastSyncedAt: now,
      createdAt: now,
    });

    await conn.db.insert(participantRecords).values({
      id: generateId('prt'),
      userId: userA,
      communityId,
      telegramUserId: '90071992547409931',
      username: '@big_admin',
      firstName: 'Иван, "Admin"',
      role: 'administrator',
      retrievalSource: 'bot_api',
      isExportable: true,
      retrievedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    // User B cannot inspect User A's community details, participants, or export
    const crossDetail = await fetch(`${baseUrl}/api/telegram/communities/${communityId}`, {
      headers: { Cookie: `tb_session=${tokenB}` },
    });
    assert.equal(crossDetail.status, 404);
    const crossDetailJson = (await crossDetail.json()) as {
      success: boolean;
      error: { code: string };
      requestId: string;
    };
    assert.equal(crossDetailJson.success, false);
    assert.equal(crossDetailJson.error.code, 'COMMUNITY_NOT_FOUND');
    assert.ok(crossDetailJson.requestId);

    const crossExport = await fetch(
      `${baseUrl}/api/telegram/communities/${communityId}/export`,
      { headers: { Cookie: `tb_session=${tokenB}` } },
    );
    assert.equal(crossExport.status, 404);

    // User A retrieves community details & exact streaming CSV
    const okDetail = await fetch(`${baseUrl}/api/telegram/communities/${communityId}`, {
      headers: { Cookie: `tb_session=${tokenA}` },
    });
    assert.equal(okDetail.status, 200);
    const detailJson = (await okDetail.json()) as {
      success: boolean;
      data: {
        counts: { availableAdminRecords: number; exportableRecords: number };
      };
    };
    assert.equal(detailJson.data.counts.availableAdminRecords, 1);
    assert.equal(detailJson.data.counts.exportableRecords, 1);

    const csvRes = await fetch(
      `${baseUrl}/api/telegram/communities/${communityId}/export?mode=structured&limit=10`,
      { headers: { Cookie: `tb_session=${tokenA}` } },
    );
    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.headers.get('x-export-count'), '1');
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('90071992547409931'));
    assert.ok(csvText.includes('"Иван, ""Admin"""'));

    // Export history recorded for User A
    const histRes = await fetch(
      `${baseUrl}/api/telegram/exports/history?communityId=${communityId}`,
      { headers: { Cookie: `tb_session=${tokenA}` } },
    );
    assert.equal(histRes.status, 200);
    const histJson = (await histRes.json()) as {
      data: { exports: Array<{ exportedCount: number }> };
    };
    assert.equal(histJson.data.exports.length, 1);
    assert.equal(histJson.data.exports[0]?.exportedCount, 1);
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
