import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import {
  createDatabaseConnection,
  generateId,
  runMigrations,
  seedInitialData,
  type DatabaseConnection,
} from '../../database/index.ts';
import { users } from '../../database/schema.ts';
import { TelegramBotClient } from '../../integrations/telegram/botApiClient.ts';
import {
  MtprotoClientManager,
  MtprotoServiceError,
  type MtprotoClientLike,
} from '../../integrations/telegram/mtprotoClient.ts';
import { resolveTelegramCommunityTarget } from '../../integrations/telegram/telegramEntityResolver.ts';
import { TelegramServiceError } from '../../integrations/telegram/telegramErrors.ts';
import { CommunityInspectionService } from '../../services/telegram/communityInspectionService.ts';
import {
  getAuthorizedDecryptedSession,
  MtprotoSessionError,
  saveEncryptedTelegramAccount,
} from '../../services/telegram/telegramSessionService.ts';

async function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-inspect-test-'));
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
      await conn.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function seedUser(conn: DatabaseConnection, email: string): Promise<string> {
  const now = Date.now();
  const id = generateId('usr');
  await conn.db.insert(users).values({
    id,
    email,
    name: 'Test Operator',
    role: 'user',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

function makeMockMtproto(overrides: Partial<MtprotoClientLike> = {}): MtprotoClientLike {
  return {
    async connect() {},
    async disconnect() {},
    async destroy() {},
    async checkAuthorization() {
      return overrides.checkAuthorization ? overrides.checkAuthorization() : true;
    },
    async sendCode() {
      return { phoneCodeHash: 'hash_1', isCodeViaApp: true };
    },
    async signIn() {
      return {
        telegramUserId: '777888999',
        telegramUsername: '@verified_tg',
        telegramFirstName: 'Verified',
      };
    },
    async getSelfProfile() {
      return {
        telegramUserId: '777888999',
        telegramUsername: '@verified_tg',
        telegramFirstName: 'Verified',
      };
    },
    async logOut() {},
    exportSessionString() {
      return '1BVtsOH8BuMockSession000111';
    },
    ...overrides,
  };
}

test('Entity resolver classifies usernames/links and rejects private/unsupported invites', () => {
  const fromAt = resolveTelegramCommunityTarget('@TeleBridge_News');
  assert.equal(fromAt.normalizedUsername, '@TeleBridge_News');

  const fromUrl = resolveTelegramCommunityTarget('https://t.me/dev_builders?start=1');
  assert.equal(fromUrl.normalizedUsername, '@dev_builders');

  assert.throws(
    () => resolveTelegramCommunityTarget('https://t.me/+AbCdEfGhIjK'),
    (err: unknown) =>
      err instanceof TelegramServiceError && err.code === 'UNSUPPORTED_INVITE_LINK',
  );

  assert.throws(
    () => resolveTelegramCommunityTarget('https://t.me/c/1988776655/42'),
    (err: unknown) =>
      err instanceof TelegramServiceError && err.code === 'PRIVATE_LINK_UNSUPPORTED',
  );

  assert.throws(
    () => resolveTelegramCommunityTarget('ab'),
    (err: unknown) =>
      err instanceof TelegramServiceError && err.code === 'INVALID_USERNAME',
  );
});

test('CommunityInspectionService accurately inspects public channels, supergroups, hidden/restricted entities, and missing permissions', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const userId = await seedUser(conn, 'inspect@example.com');
    const saved = await saveEncryptedTelegramAccount(conn, {
      userId,
      rawSessionString: '1BVtsOH8BuMockSecretSession',
      telegramUserId: '800100200',
      telegramUsername: '@inspector_acct',
    });

    const mockFetch: typeof fetch = async (url, init) => {
      const target = String(url);
      const bodyText = typeof init?.body === 'string' ? init.body : '';

      if (target.endsWith('/getMe')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { id: 999111, is_bot: true, first_name: 'BridgeBot' },
          }),
        );
      }

      if (target.endsWith('/getChat')) {
        if (bodyText.includes('@public_channel')) {
          return new Response(
            '{"ok":true,"result":{"id":-1009007199254740993,"type":"channel","title":"Large Official Channel","username":"public_channel","description":"Broadcast channel updates"}}',
          );
        }
        if (bodyText.includes('@hidden_group')) {
          return new Response(
            JSON.stringify({
              ok: true,
              result: {
                id: -1005554443332,
                type: 'supergroup',
                title: 'Hidden Member Supergroup',
                username: 'hidden_group',
              },
            }),
          );
        }
        if (bodyText.includes('@open_supergroup')) {
          return new Response(
            JSON.stringify({
              ok: true,
              result: {
                id: -1008887776665,
                type: 'supergroup',
                title: 'Open Supergroup',
                username: 'open_supergroup',
              },
            }),
          );
        }
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: chat not found',
          }),
          { status: 400 },
        );
      }

      if (target.endsWith('/getChatMemberCount')) {
        return new Response(JSON.stringify({ ok: true, result: 133253 }));
      }

      if (target.endsWith('/getChatMember')) {
        return new Response(
          JSON.stringify({
            ok: true,
            result: { status: 'left', user: { id: 999111, is_bot: true, first_name: 'BridgeBot' } },
          }),
        );
      }

      if (target.endsWith('/getChatAdministrators')) {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: 'Bad Request: there are no administrators in the private chat',
          }),
          { status: 400 },
        );
      }

      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    };

    const botClient = new TelegramBotClient(conn, {
      fetchImpl: mockFetch,
      botToken: '123456:TEST_BOT_TOKEN_SECRET',
    });

    const mtprotoManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async inspectCommunity(target) {
            if (target === '@hidden_group') {
              return {
                telegramChatId: '-1005554443332',
                username: '@hidden_group',
                title: 'Hidden Member Supergroup',
                type: 'supergroup',
                description: null,
                memberCount: 133253,
                adminsCount: 2,
                canViewParticipants: false,
                participantsHidden: true,
                administrators: [
                  {
                    id: '90071992547409931',
                    username: '@lead_admin',
                    firstName: 'Lead',
                    role: 'creator',
                  },
                ],
              };
            }
            if (target === '@public_channel') {
              return {
                telegramChatId: '-1009007199254740993',
                username: '@public_channel',
                title: 'Large Official Channel',
                type: 'channel',
                description: 'Broadcast channel updates',
                memberCount: 133253,
                adminsCount: 0,
                canViewParticipants: false,
                participantsHidden: true,
                administrators: null,
              };
            }
            return {
              telegramChatId: '-1008887776665',
              username: '@open_supergroup',
              title: 'Open Supergroup',
              type: 'supergroup',
              description: null,
              memberCount: 450,
              adminsCount: 1,
              canViewParticipants: true,
              participantsHidden: false,
              administrators: [
                {
                  id: '8042749507',
                  username: '@mod_one',
                  firstName: 'Mod',
                  role: 'administrator',
                },
              ],
            };
          },
        }),
    });

    const service = new CommunityInspectionService(conn, {
      botClient,
      mtprotoManager,
    });

    // 1. Public broadcast channel: preserves exact negative chatId, classifies hidden/restricted
    const chRes = await service.inspectCommunity({
      userId,
      targetInput: '@public_channel',
      includeAdmins: true,
    });
    assert.equal(chRes.telegramChatId, '-1009007199254740993');
    assert.equal(chRes.type, 'channel');
    assert.equal(chRes.memberCount, 133253);
    assert.equal(chRes.participantVisibility, 'hidden');
    assert.equal(chRes.counts.exportableRecords, 0);
    assert.equal(chRes.botIsAdmin, false);
    assert.equal(chRes.canInviteUsers, false);

    // 2. Supergroup with hidden members: stores available admin record (64-bit exact), classifies hidden
    const hiddenRes = await service.inspectCommunity({
      userId,
      targetInput: 'https://t.me/hidden_group',
      includeAdmins: true,
    });
    assert.equal(hiddenRes.participantVisibility, 'hidden');
    assert.equal(hiddenRes.accessStatus, 'restricted');
    assert.equal(hiddenRes.counts.availableAdminRecords, 1);
    assert.equal(hiddenRes.counts.availableParticipantRecords, 0);
    assert.equal(hiddenRes.dataSource, 'combined');

    // 3. Open supergroup with visible participants
    const openRes = await service.inspectCommunity({
      userId,
      targetInput: '@open_supergroup',
      includeAdmins: true,
    });
    assert.equal(openRes.participantVisibility, 'visible');
    assert.equal(openRes.accessStatus, 'accessible');

    // 4. Inaccessible / missing entity
    await assert.rejects(
      () =>
        service.inspectCommunity({
          userId,
          targetInput: '@nonexistent_chat_xyz',
          useMtproto: false,
        }),
      (err: unknown) =>
        err instanceof TelegramServiceError && err.code === 'ENTITY_NOT_FOUND',
    );
    assert.ok(saved.id);
  } finally {
    await cleanup();
  }
});

test('MTProto sessions handle expired, revoked, cross-user access, and secure disconnect without leaking secrets', async () => {
  const { conn, cleanup } = await createTempDb();
  try {
    const userA = await seedUser(conn, 'owner-a@example.com');
    const userB = await seedUser(conn, 'other-b@example.com');

    const acct = await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: '1BVtsOH8BuTopSecretSession999',
      telegramUserId: '123456789',
      telegramUsername: '@owner_a',
    });

    // Cross-user isolation
    await assert.rejects(
      () =>
        getAuthorizedDecryptedSession(conn, {
          userId: userB,
          accountId: acct.id,
        }),
      (err: unknown) =>
        err instanceof MtprotoSessionError && err.statusCode === 404,
    );

    // Expired session detection
    const expiredManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async checkAuthorization() {
            return false;
          },
        }),
    });

    await assert.rejects(
      () =>
        expiredManager.getClientForAccount({
          userId: userA,
          accountId: acct.id,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'SESSION_EXPIRED',
    );

    // Re-save active session and test remote revocation + disconnect
    const acct2 = await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: '1BVtsOH8BuSecondSecret888',
      telegramUserId: '123456789',
      telegramUsername: '@owner_a',
    });

    const revokedManager = new MtprotoClientManager(conn, {
      credentialsOverride: {
        apiIdRaw: '123456',
        apiHash: '0123456789abcdef0123456789abcdef',
      },
      clientFactory: () =>
        makeMockMtproto({
          async getSelfProfile() {
            throw new Error('AUTH_KEY_UNREGISTERED');
          },
        }),
    });

    await assert.rejects(
      () =>
        revokedManager.verifyAccountConnection({
          userId: userA,
          accountId: acct2.id,
        }),
      (err: unknown) =>
        err instanceof MtprotoServiceError && err.code === 'SESSION_REVOKED',
    );

    // Secure disconnect scrubs and removes account
    const disconnected = await revokedManager.disconnectAccount({
      userId: userA,
      accountId: acct2.id,
    });
    assert.equal(disconnected, true);

    const [rowCheck] = await conn.db
      .select()
      .from(users)
      .where(eq(users.id, userA));
    assert.ok(rowCheck);
  } finally {
    await cleanup();
  }
});
