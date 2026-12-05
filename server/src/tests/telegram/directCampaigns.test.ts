import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import {
  createDatabaseConnection,
  generateId,
  resetDatabaseCacheForTests,
  runMigrations,
  seedInitialData,
  type DatabaseConnection,
} from '../../database/index.ts';
import {
  directMemberCampaigns,
  importedFiles,
  sessions,
  telegramCommunities,
  users,
} from '../../database/schema.ts';
import { TelegramBotClient } from '../../integrations/telegram/botApiClient.ts';
import {
  MtprotoClientManager,
  type DirectAddMemberResult,
  type MtprotoClientLike,
} from '../../integrations/telegram/mtprotoClient.ts';
import { classifyTelegramDirectAddError } from '../../integrations/telegram/telegramErrors.ts';
import { DirectMemberWorker } from '../../jobs/directMemberWorker.ts';
import { ensureUserSubscription } from '../../services/subscriptionService.ts';
import { CommunityInspectionService } from '../../services/telegram/communityInspectionService.ts';
import {
  DirectCampaignError,
  DirectMemberService,
} from '../../services/telegram/directMemberService.ts';
import { saveEncryptedTelegramAccount } from '../../services/telegram/telegramSessionService.ts';
import { generateSecureToken, sha256Hex } from '../../utils/crypto.ts';
import { createApiApp } from '../../../../server.ts';

async function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-direct-test-'));
  const dbPath = path.join(dir, 'test.db');
  const conn = createDatabaseConnection({
    fallbackPath: dbPath,
    forceLocalFallback: true,
  });
  await runMigrations(conn);
  await seedInitialData(conn);
  return {
    conn,
    dbPath,
    cleanup: async () => {
      await conn.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function seedUserWithSession(
  conn: DatabaseConnection,
  email: string,
  subscriptionRole: 'user' | 'admin' = 'admin',
): Promise<{ userId: string; sessionCookie: string }> {
  const now = Date.now();
  const userId = generateId('usr');
  await conn.db.insert(users).values({
    id: userId,
    email,
    name: 'Direct Operator',
    role: 'user',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  await ensureUserSubscription(conn, userId, subscriptionRole);

  const rawToken = generateSecureToken(24);
  await conn.db.insert(sessions).values({
    id: generateId('ses'),
    userId,
    tokenHash: sha256Hex(rawToken),
    expiresAt: now + 3600_000,
    createdAt: now,
  });

  return {
    userId,
    sessionCookie: `tb_session=${rawToken}`,
  };
}

function makeMockMtproto(overrides: Partial<MtprotoClientLike> = {}): MtprotoClientLike {
  return {
    async connect() {},
    async disconnect() {},
    async destroy() {},
    async checkAuthorization() {
      return true;
    },
    async sendCode() {
      return { phoneCodeHash: 'hash_1', isCodeViaApp: true };
    },
    async signIn() {
      return { telegramUserId: '777888999' };
    },
    async getSelfProfile() {
      return { telegramUserId: '777888999' };
    },
    async logOut() {},
    exportSessionString() {
      return '1BVtsOH8BuSecretSessionValue999';
    },
    ...overrides,
  };
}

test('classifyTelegramDirectAddError distinguishes all Telegram direct-addition outcomes accurately', () => {
  assert.equal(
    classifyTelegramDirectAddError(new Error('USER_ALREADY_PARTICIPANT')).outcome,
    'already_member',
  );
  assert.equal(
    classifyTelegramDirectAddError(new Error('USER_PRIVACY_RESTRICTED')).outcome,
    'skipped_privacy',
  );
  assert.equal(
    classifyTelegramDirectAddError(new Error('USER_CHANNELS_TOO_MUCH')).outcome,
    'not_eligible',
  );
  assert.equal(
    classifyTelegramDirectAddError(new Error('Could not find the input entity for 123456')).outcome,
    'not_eligible',
  );

  const flood = classifyTelegramDirectAddError({ errorMessage: 'FLOOD_WAIT_42' });
  assert.equal(flood.outcome, 'rate_limited');
  assert.equal(flood.retryAfterSeconds, 42);
  assert.equal(flood.pauseCampaign, false);

  const peerFlood = classifyTelegramDirectAddError(new Error('PEER_FLOOD'));
  assert.equal(peerFlood.outcome, 'rate_limited');
  assert.equal(peerFlood.pauseCampaign, true);

  const permErr = classifyTelegramDirectAddError(new Error('CHAT_ADMIN_REQUIRED'));
  assert.equal(permErr.outcome, 'failed');
  assert.equal(permErr.fatalForCampaign, true);
});

test('Destination validation verifies selected account ownership and add-member permissions', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const owner = await seedUserWithSession(conn, 'owner-dest@example.com');
    const other = await seedUserWithSession(conn, 'other-dest@example.com');

    const acctOwner = await saveEncryptedTelegramAccount(conn, {
      userId: owner.userId,
      rawSessionString: '1BVtsOH8BuOwnerSessionSecret',
      telegramUserId: '100200300',
    });

    const botClient = new TelegramBotClient(conn, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ ok: false, error_code: 400, description: 'not configured' }),
          { status: 400 },
        ),
      botToken: '',
    });

    const mtprotoManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async inspectCommunity(target) {
            if (target === '@allowed_group') {
              return {
                telegramChatId: '-100111222333',
                username: '@allowed_group',
                title: 'Allowed Community',
                type: 'supergroup',
                description: null,
                memberCount: 25,
                adminsCount: 1,
                canViewParticipants: true,
                participantsHidden: false,
                administrators: null,
                accountPermission: {
                  canAddMembers: true,
                  role: 'administrator',
                  reason: null,
                },
              };
            }
            return {
              telegramChatId: '-100444555666',
              username: '@readonly_channel',
              title: 'Broadcast Only',
              type: 'channel',
              description: null,
              memberCount: 1000,
              adminsCount: 2,
              canViewParticipants: false,
              participantsHidden: true,
              administrators: null,
              accountPermission: {
                canAddMembers: false,
                role: 'member',
                reason: 'Broadcast channels require administrator rights with Add Members permission.',
              },
            };
          },
        }),
    });

    const service = new CommunityInspectionService(conn, {
      botClient,
      mtprotoManager,
    });

    // Cross-user selected account rejected with 404
    await assert.rejects(
      () =>
        service.inspectCommunity({
          userId: other.userId,
          targetInput: '@allowed_group',
          telegramAccountId: acctOwner.id,
        }),
      (err: unknown) =>
        err && typeof err === 'object' && 'statusCode' in err && (err as { statusCode: number }).statusCode === 404,
    );

    const allowed = await service.inspectCommunity({
      userId: owner.userId,
      targetInput: '@allowed_group',
      telegramAccountId: acctOwner.id,
    });
    assert.equal(allowed.canInviteUsers, true);
    assert.equal(allowed.accountValidation?.canAddMembers, true);
    assert.equal(allowed.accountValidation?.role, 'administrator');

    const denied = await service.inspectCommunity({
      userId: owner.userId,
      targetInput: '@readonly_channel',
      telegramAccountId: acctOwner.id,
    });
    assert.equal(denied.canInviteUsers, false);
    assert.equal(denied.accountValidation?.canAddMembers, false);
    assert.match(denied.accountValidation?.reason || '', /Broadcast channels/i);
  } finally {
    await cleanup();
  }
});

test('DirectMemberWorker processes outcomes, FloodWait, concurrency lock, cancellation, and never creates importedFiles', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const owner = await seedUserWithSession(conn, 'worker-owner@example.com');
    const other = await seedUserWithSession(conn, 'worker-other@example.com');

    const acct = await saveEncryptedTelegramAccount(conn, {
      userId: owner.userId,
      rawSessionString: '1BVtsOH8BuWorkerSecretSession',
      telegramUserId: '500600700',
    });

    const now = Date.now();
    const communityId = generateId('com');
    await conn.db.insert(telegramCommunities).values({
      id: communityId,
      userId: owner.userId,
      telegramChatId: '-100999888777',
      username: '@direct_target_group',
      title: 'Direct Target Group',
      type: 'supergroup',
      botIsAdmin: false,
      canInviteUsers: true,
      accessStatus: 'accessible',
      participantVisibility: 'visible',
      dataSource: 'mtproto',
      lastSyncedAt: now,
      createdAt: now,
    });

    let activeConcurrentCalls = 0;
    let maxConcurrentCalls = 0;
    let triggerFloodOnce = true;

    const mtprotoManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async addMemberToCommunity({ telegramUserId }): Promise<DirectAddMemberResult> {
            activeConcurrentCalls += 1;
            maxConcurrentCalls = Math.max(maxConcurrentCalls, activeConcurrentCalls);
            await new Promise((r) => setTimeout(r, 15));
            try {
              if (telegramUserId === '90071992547409931') {
                return {
                  userId: telegramUserId,
                  outcome: 'added',
                  code: 'ADDED',
                  message: 'Member directly added.',
                };
              }
              if (telegramUserId === '90071992547409932') {
                return {
                  userId: telegramUserId,
                  outcome: 'already_member',
                  code: 'USER_ALREADY_PARTICIPANT',
                  message: 'Already a member.',
                };
              }
              if (telegramUserId === '90071992547409933') {
                if (triggerFloodOnce) {
                  triggerFloodOnce = false;
                  return {
                    userId: telegramUserId,
                    outcome: 'rate_limited',
                    code: 'FLOOD_WAIT',
                    message: 'Telegram requested a 5s cooldown.',
                    retryAfterSeconds: 5,
                  };
                }
                return {
                  userId: telegramUserId,
                  outcome: 'skipped_privacy',
                  code: 'USER_PRIVACY_RESTRICTED',
                  message: 'Privacy restricted.',
                };
              }
              if (telegramUserId === '90071992547409934') {
                return {
                  userId: telegramUserId,
                  outcome: 'not_eligible',
                  code: 'PEER_NOT_ACCESSIBLE',
                  message: 'Not eligible.',
                };
              }
              return {
                userId: telegramUserId,
                outcome: 'failed',
                code: 'DIRECT_ADD_FAILED',
                message: 'Failed.',
              };
            } finally {
              activeConcurrentCalls -= 1;
            }
          },
        }),
    });

    // Verify account-level concurrency serialization on parallel direct calls
    await Promise.all([
      mtprotoManager.addMemberToCommunityWithAccount({
        userId: owner.userId,
        accountId: acct.id,
        target: '@direct_target_group',
        telegramUserId: '90071992547409931',
      }),
      mtprotoManager.addMemberToCommunityWithAccount({
        userId: owner.userId,
        accountId: acct.id,
        target: '@direct_target_group',
        telegramUserId: '90071992547409932',
      }),
    ]);
    assert.equal(maxConcurrentCalls, 1);

    const directService = new DirectMemberService(conn);
    const campaign = await directService.createCampaign({
      userId: owner.userId,
      communityId,
      telegramAccountId: acct.id,
      name: 'Direct Add Batch 1',
      delaySeconds: 2,
      maxSize: 5,
      userIds: [
        '90071992547409931',
        '90071992547409931', // duplicate should be deduplicated
        '90071992547409932',
        '90071992547409933',
        '90071992547409934',
        '90071992547409935',
      ],
      consentConfirmed: true,
    });
    assert.equal(campaign.totalValidIds, 5);
    assert.equal(campaign.maxSize, 5);

    // Zero rows created in imported_files!
    const [importedCount] = await conn.db
      .select({ count: sql<number>`count(*)` })
      .from(importedFiles);
    assert.equal(Number(importedCount?.count ?? 0), 0);

    // Cross-user isolation: other user cannot inspect or control campaign
    await assert.rejects(
      () => directService.getOwnedCampaignDetails(campaign.id, other.userId),
      (err: unknown) => err instanceof DirectCampaignError && err.statusCode === 404,
    );
    await assert.rejects(
      () =>
        directService.controlCampaign({
          campaignId: campaign.id,
          userId: other.userId,
          action: 'cancel',
        }),
      (err: unknown) => err instanceof DirectCampaignError && err.statusCode === 404,
    );

    // Start campaign 1 -> blocks second concurrent campaign on same Telegram account
    await directService.controlCampaign({
      campaignId: campaign.id,
      userId: owner.userId,
      action: 'start',
    });

    const campaign2 = await directService.createCampaign({
      userId: owner.userId,
      communityId,
      telegramAccountId: acct.id,
      name: 'Direct Add Batch 2',
      delaySeconds: 2,
      maxSize: 1,
      userIds: ['90071992547409939'],
      consentConfirmed: true,
    });

    await assert.rejects(
      () =>
        directService.controlCampaign({
          campaignId: campaign2.id,
          userId: owner.userId,
          action: 'start',
        }),
      (err: unknown) => err instanceof DirectCampaignError && err.code === 'ACCOUNT_BUSY',
    );

    const worker = new DirectMemberWorker(conn, { mtprotoManager });

    // Target 1 -> added
    await worker.processNextTargetForCampaign(campaign.id);
    // Target 2 -> already_member
    await worker.processNextTargetForCampaign(campaign.id);
    // Target 3 -> hits FLOOD_WAIT once -> moves campaign to rate_limited
    await worker.processNextTargetForCampaign(campaign.id);

    const afterFlood = await directService.getOwnedCampaignDetails(
      campaign.id,
      owner.userId,
    );
    assert.equal(afterFlood.campaign.status, 'rate_limited');
    assert.ok(afterFlood.campaign.floodWaitUntil && afterFlood.campaign.floodWaitUntil > Date.now());
    assert.equal(afterFlood.campaign.processedCount, 2);

    // Simulate FloodWait cooldown elapsed
    await conn.db
      .update(directMemberCampaigns)
      .set({ floodWaitUntil: Date.now() - 1000, nextProcessAt: Date.now() - 1000 })
      .where(eq(directMemberCampaigns.id, campaign.id));

    // Target 3 retried -> skipped_privacy
    await worker.processNextTargetForCampaign(campaign.id);
    // Target 4 -> not_eligible
    await worker.processNextTargetForCampaign(campaign.id);
    // Target 5 -> failed -> completes campaign
    await worker.processNextTargetForCampaign(campaign.id);

    const finalDetails = await directService.getOwnedCampaignDetails(
      campaign.id,
      owner.userId,
    );
    assert.equal(finalDetails.campaign.status, 'completed');
    assert.equal(finalDetails.campaign.processedCount, 5);
    assert.equal(finalDetails.campaign.addedCount, 1);
    assert.equal(finalDetails.campaign.alreadyMemberCount, 1);
    assert.equal(finalDetails.campaign.skippedPrivacyCount, 1);
    assert.equal(finalDetails.campaign.notEligibleCount, 1);
    assert.equal(finalDetails.campaign.failedCount, 1);

    // Verify large 64-bit IDs preserved without precision loss
    assert.deepEqual(
      finalDetails.targets.map((t) => t.telegramUserId),
      [
        '90071992547409931',
        '90071992547409932',
        '90071992547409933',
        '90071992547409934',
        '90071992547409935',
      ],
    );

    // Pause and cancel workflow on campaign 2
    await directService.controlCampaign({
      campaignId: campaign2.id,
      userId: owner.userId,
      action: 'start',
    });
    const paused = await directService.controlCampaign({
      campaignId: campaign2.id,
      userId: owner.userId,
      action: 'pause',
    });
    assert.equal(paused.status, 'paused');

    const canceled = await directService.controlCampaign({
      campaignId: campaign2.id,
      userId: owner.userId,
      action: 'cancel',
    });
    assert.equal(canceled.status, 'canceled');
  } finally {
    await cleanup();
  }
});

test('Direct campaigns HTTP API enforces auth, ownership, and never exposes raw session credentials', async () => {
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

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-direct-http-'));
  await resetDatabaseCacheForTests({ fallbackPath: path.join(dir, 'http.db') });

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  try {
    const { getDatabase } = await import('../../database/index.ts');
    const conn = await getDatabase();
    const user1 = await seedUserWithSession(conn, 'http-u1@example.com');
    const user2 = await seedUserWithSession(conn, 'http-u2@example.com');

    const acct1 = await saveEncryptedTelegramAccount(conn, {
      userId: user1.userId,
      rawSessionString: '1BVtsOH8BuTopSecretHttpSessionString007',
      telegramUserId: '888777666',
    });

    const now = Date.now();
    const comId = generateId('com');
    await conn.db.insert(telegramCommunities).values({
      id: comId,
      userId: user1.userId,
      telegramChatId: '-100777666555',
      username: '@http_test_group',
      title: 'HTTP Test Group',
      type: 'supergroup',
      botIsAdmin: false,
      canInviteUsers: true,
      accessStatus: 'accessible',
      participantVisibility: 'visible',
      dataSource: 'mtproto',
      lastSyncedAt: now,
      createdAt: now,
    });

    // Unauthenticated rejected
    const unauthRes = await fetch(`${baseUrl}/api/direct-campaigns`);
    assert.equal(unauthRes.status, 401);

    // Create direct campaign via JSON (no FormData / CSV file)
    const createRes = await fetch(`${baseUrl}/api/direct-campaigns`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: user1.sessionCookie,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        communityId: comId,
        telegramAccountId: acct1.id,
        name: 'HTTP Direct Campaign',
        delaySeconds: 2,
        maxSize: 2,
        userIds: ['90071992547409931', '90071992547409932'],
        consentConfirmed: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const createText = await createRes.text();
    assert.equal(createText.includes('TopSecretHttpSessionString007'), false);
    const createJson = JSON.parse(createText) as {
      data: { campaign: { id: string } };
    };
    const cmpId = createJson.data.campaign.id;

    // Cross-user GET & cancel blocked with 404
    const crossGet = await fetch(`${baseUrl}/api/direct-campaigns/${cmpId}`, {
      headers: { Cookie: user2.sessionCookie },
    });
    assert.equal(crossGet.status, 404);

    const crossCancel = await fetch(`${baseUrl}/api/direct-campaigns/${cmpId}/cancel`, {
      method: 'POST',
      headers: {
        Cookie: user2.sessionCookie,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.equal(crossCancel.status, 404);

    // Owner list & response contain zero encrypted or raw sessions
    const listRes = await fetch(`${baseUrl}/api/direct-campaigns`, {
      headers: { Cookie: user1.sessionCookie },
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    assert.equal(listText.includes('TopSecretHttpSessionString007'), false);
    assert.equal(listText.includes('encryptedSession'), false);

    // Zero rows created in imported_files by HTTP flow
    const [importedCount] = await conn.db
      .select({ count: sql<number>`count(*)` })
      .from(importedFiles);
    assert.equal(Number(importedCount?.count ?? 0), 0);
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

test('Destination validation binds to selected account and PEER_FLOOD pauses campaign while marking account rate_limited', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const owner = await seedUserWithSession(conn, 'bind-owner@example.com');
    const acctA = await saveEncryptedTelegramAccount(conn, {
      userId: owner.userId,
      rawSessionString: '1BVtsOH8BuAccountASecretString',
      telegramUserId: '101010101',
    });

    const botClient = new TelegramBotClient(conn, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: false, error_code: 400 }), { status: 400 }),
      botToken: '',
    });

    let simulatePeerFlood = false;
    const mtprotoManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async inspectCommunity() {
            return {
              telegramChatId: '-100333444555',
              username: '@bound_group',
              title: 'Bound Group',
              type: 'supergroup',
              description: null,
              memberCount: 12,
              adminsCount: 1,
              canViewParticipants: true,
              participantsHidden: false,
              administrators: null,
              accountPermission: {
                canAddMembers: true,
                role: 'administrator',
                reason: null,
              },
            };
          },
          async addMemberToCommunity({ telegramUserId }): Promise<DirectAddMemberResult> {
            if (simulatePeerFlood) {
              throw new Error('PEER_FLOOD');
            }
            return {
              userId: telegramUserId,
              outcome: 'added',
              code: 'ADDED',
              message: 'Added.',
            };
          },
        }),
    });

    const inspectService = new CommunityInspectionService(conn, {
      botClient,
      mtprotoManager,
    });
    const inspected = await inspectService.inspectCommunity({
      userId: owner.userId,
      targetInput: '@bound_group',
      telegramAccountId: acctA.id,
    });
    assert.equal(inspected.accountValidation?.telegramAccountId, acctA.id);

    // Insert a second active account directly so acctA and acctB both exist for test verification
    const now = Date.now();
    const acctBId = generateId('tga');
    const { telegramAccounts } = await import('../../database/schema.ts');
    const { encryptSecret } = await import('../../utils/crypto.ts');
    const { loadConfig } = await import('../../config/env.ts');
    const cfg = loadConfig();
    await conn.db.insert(telegramAccounts).values({
      id: acctBId,
      userId: owner.userId,
      encryptedSession: encryptSecret('1BVtsOH8BuAccountBSecretString', cfg.encryptionKey, cfg.encryptionKeyId),
      accountStatus: 'active',
      connectionStatus: 'connected',
      telegramUserId: '202020202',
      createdAt: now,
      updatedAt: now,
    });

    const directService = new DirectMemberService(conn);
    // Attempting to launch campaign with acctB against community inspected for acctA must fail
    await assert.rejects(
      () =>
        directService.createCampaign({
          userId: owner.userId,
          communityId: inspected.id,
          telegramAccountId: acctBId,
          name: 'Mismatched Account Campaign',
          delaySeconds: 2,
          maxSize: 1,
          userIds: ['90071992547409931'],
          consentConfirmed: true,
        }),
      (err: unknown) =>
        err instanceof DirectCampaignError && err.code === 'DESTINATION_ACCOUNT_MISMATCH',
    );

    // Valid account A succeeds and hits PEER_FLOOD on target 1
    const campaign = await directService.createCampaign({
      userId: owner.userId,
      communityId: inspected.id,
      telegramAccountId: acctA.id,
      name: 'Peer Flood Test Campaign',
      delaySeconds: 2,
      maxSize: 2,
      userIds: ['90071992547409931', '90071992547409932'],
      consentConfirmed: true,
    });
    await directService.controlCampaign({
      campaignId: campaign.id,
      userId: owner.userId,
      action: 'start',
    });

    simulatePeerFlood = true;
    const worker = new DirectMemberWorker(conn, { mtprotoManager });
    await worker.processNextTargetForCampaign(campaign.id);

    const afterPeerFlood = await directService.getOwnedCampaignDetails(
      campaign.id,
      owner.userId,
    );
    assert.equal(afterPeerFlood.campaign.status, 'paused');
    assert.equal(afterPeerFlood.campaign.rateLimitedCount, 1);
    assert.equal(afterPeerFlood.campaign.processedCount, 1);

    // Account connection status reflects rate_limited
    const [acctRow] = await conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, acctA.id))
      .limit(1);
    assert.equal(acctRow?.connectionStatus, 'rate_limited');
  } finally {
    await cleanup();
  }
});

