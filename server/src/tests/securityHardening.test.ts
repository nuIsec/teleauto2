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
} from '../database/index.ts';
import {
  importedFiles,
  importRecords,
  joinRequests,
  participantRecords,
  retrievalJobs,
  sessions,
  telegramAccounts,
  telegramApiLogs,
  telegramCommunities,
  users,
} from '../database/schema.ts';
import {
  computeEncryptionKeyId,
  decryptSecret,
  decryptSecretWithMeta,
  encryptSecret,
  sha256Hex,
} from '../utils/crypto.ts';
import {
  redactSensitiveMeta,
  redactSensitiveText,
  sanitizeClientErrorMessage,
} from '../utils/errors.ts';
import { formatIdsCsv, formatParticipantsCsv } from '../utils/csv.ts';
import {
  getAuthorizedDecryptedSession,
  saveEncryptedTelegramAccount,
} from '../services/telegram/telegramSessionService.ts';
import { ensureUserSubscription } from '../services/subscriptionService.ts';
import { TelegramBotClient } from '../integrations/telegram/botApiClient.ts';
import { createApiApp } from '../../../server.ts';

function saveEnv(keys: string[]) {
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) prev[k] = process.env[k];
  return () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

test('AES-256-GCM supports key rotation, legacy v1 upgrade, and fails closed on wrong keys or tampered auth tags', async () => {
  const oldKey = 'old-encryption-key-material-0001';
  const newKey = 'new-active-encryption-key-0002';
  const newKeyId = 'key2026a';
  const plaintext = '1BVtsOH8BuSensitiveSessionMaterialXYZ123';

  // 1. v2 encryption uses explicit keyId + random IV
  const enc1 = encryptSecret(plaintext, oldKey, 'keyold01');
  const enc2 = encryptSecret(plaintext, oldKey, 'keyold01');
  assert.notEqual(enc1, enc2);
  assert.equal(enc1.startsWith('v2:keyold01:'), true);
  assert.equal(enc1.split(':').length, 5);

  // 2. Key rotation decrypts oldKey via previousKeys and flags re-encryption
  const rotated = decryptSecretWithMeta(enc1, newKey, {
    primaryKeyId: newKeyId,
    previousKeys: [{ keyId: 'keyold01', key: oldKey }],
  });
  assert.equal(rotated.plaintext, plaintext);
  assert.equal(rotated.needsReencryption, true);
  assert.equal(rotated.format, 'v2');

  // 3. Legacy 3-part v1 payload decrypts and flags re-encryption
  const iv = crypto.randomBytes(12);
  const derivedOld = crypto.createHash('sha256').update(oldKey, 'utf8').digest();
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedOld, iv);
  const ctext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const legacyPayload = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ctext.toString('hex')}`;

  const legacyResult = decryptSecretWithMeta(legacyPayload, newKey, {
    primaryKeyId: newKeyId,
    previousKeys: [oldKey],
  });
  assert.equal(legacyResult.plaintext, plaintext);
  assert.equal(legacyResult.format, 'v1');
  assert.equal(legacyResult.needsReencryption, true);

  // 4. Tampered ciphertext / auth tag / AAD / invalid key fail closed
  const parts = enc1.split(':');
  const tamperedTag = `${parts[0]}:${parts[1]}:${parts[2]}:${'ff'.repeat(16)}:${parts[4]}`;
  assert.throws(() => decryptSecret(tamperedTag, oldKey), /authentication failed/i);

  const tamperedKeyId = `${parts[0]}:wrongkid:${parts[2]}:${parts[3]}:${parts[4]}`;
  assert.throws(() => decryptSecret(tamperedKeyId, oldKey), /authentication failed/i);

  assert.throws(() => decryptSecret(enc1, 'completely-wrong-key'), /authentication failed/i);
  assert.throws(() => decryptSecret(enc1, ''), /unavailable/i);

  // 5. DB-backed Telegram session automatically re-encrypts onto active rotated key
  const restore = saveEnv(['ENCRYPTION_KEY', 'ENCRYPTION_KEY_ID', 'ENCRYPTION_PREVIOUS_KEYS']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-rotate-'));
  const conn = createDatabaseConnection({
    fallbackPath: path.join(dir, 'rotate.db'),
    forceLocalFallback: true,
  });

  try {
    await runMigrations(conn);
    await seedInitialData(conn);
    const now = Date.now();
    const userId = generateId('usr');
    await conn.db.insert(users).values({
      id: userId,
      email: 'rotate@example.com',
      name: 'Rotate Operator',
      role: 'user',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    process.env.ENCRYPTION_KEY = oldKey;
    process.env.ENCRYPTION_KEY_ID = 'keyold01';
    delete process.env.ENCRYPTION_PREVIOUS_KEYS;

    const saved = await saveEncryptedTelegramAccount(conn, {
      userId,
      rawSessionString: plaintext,
      telegramUserId: '888999000',
    });

    // Rotate active key while keeping oldKey in ENCRYPTION_PREVIOUS_KEYS
    process.env.ENCRYPTION_KEY = newKey;
    process.env.ENCRYPTION_KEY_ID = newKeyId;
    process.env.ENCRYPTION_PREVIOUS_KEYS = `keyold01=${oldKey}`;

    const decrypted = await getAuthorizedDecryptedSession(conn, {
      accountId: saved.id,
      userId,
    });
    assert.equal(decrypted.sessionString, plaintext);

    const [reencryptedRow] = await conn.db
      .select()
      .from(telegramAccounts)
      .where(eq(telegramAccounts.id, saved.id))
      .limit(1);
    assert.ok(reencryptedRow);
    assert.equal(reencryptedRow.encryptedSession.startsWith(`v2:${newKeyId}:`), true);
    assert.equal(decryptSecret(reencryptedRow.encryptedSession, newKey, { primaryKeyId: newKeyId }), plaintext);
    assert.equal(computeEncryptionKeyId(newKey).length, 8);
  } finally {
    await conn.close();
    fs.rmSync(dir, { recursive: true, force: true });
    restore();
  }
});

test('Log redaction and production error sanitizer strip bot tokens, MTProto sessions, OTPs, keys, and SQL/paths', async () => {
  const restore = saveEnv(['ENCRYPTION_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_API_HASH']);
  process.env.ENCRYPTION_KEY = 'super_secret_encryption_key_12345';
  process.env.TELEGRAM_BOT_TOKEN = '123456789:AAHSecretBotTokenValueXYZ12345';
  process.env.TELEGRAM_API_HASH = 'abcdef0123456789abcdef0123456789';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-redact-'));
  const conn = createDatabaseConnection({
    fallbackPath: path.join(dir, 'redact.db'),
    forceLocalFallback: true,
  });

  try {
    await runMigrations(conn);
    await seedInitialData(conn);

    const noisy =
      'Failed calling https://api.telegram.org/bot123456789:AAHSecretBotTokenValueXYZ12345/getChat ' +
      'with sessionString=1BVtsOH8BuSensitiveSessionABCDEF123456789 ' +
      'and apiHash=abcdef0123456789abcdef0123456789 otp=991827 ' +
      'payload=v2:k1234567:00112233445566778899aabb:00112233445566778899aabbccddeeff:aabbcc';

    const clean = redactSensitiveText(noisy);
    assert.equal(clean.includes('AAHSecretBotTokenValueXYZ12345'), false);
    assert.equal(clean.includes('1BVtsOH8BuSensitiveSessionABCDEF123456789'), false);
    assert.equal(clean.includes('abcdef0123456789abcdef0123456789'), false);
    assert.equal(clean.includes('991827'), false);
    assert.equal(clean.includes('aabbcc'), false);
    assert.ok(clean.includes('[REDACTED'));

    const metaRedacted = redactSensitiveMeta({
      phoneCodeHash: 'hash_secret_val',
      otp: '12345',
      encryptedSession: 'v2:abc:00:00:00',
      safeStatus: 'connected',
      nested: { botToken: '123456789:AAHSecretBotTokenValueXYZ12345' },
    }) as Record<string, unknown>;
    assert.equal(metaRedacted.phoneCodeHash, '[REDACTED]');
    assert.equal(metaRedacted.otp, '[REDACTED]');
    assert.equal(metaRedacted.encryptedSession, '[REDACTED]');
    assert.equal(metaRedacted.safeStatus, 'connected');
    assert.equal((metaRedacted.nested as Record<string, unknown>).botToken, '[REDACTED]');

    // Production error sanitization hides stack traces, file paths, and SQL errors
    const sqlErr = new Error('SQLITE_ERROR: SELECT * FROM users at /app/server/src/routes/userRoutes.ts:44');
    assert.equal(
      sanitizeClientErrorMessage(sqlErr, 'Operation failed.', true),
      'Operation failed.',
    );
    assert.equal(
      sanitizeClientErrorMessage(sqlErr, 'Operation failed.', false),
      'Operation failed.',
    );

    // Bot client persists redacted error descriptions to telegramApiLogs
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error_code: 401,
          description: 'Unauthorized for bot 123456789:AAHSecretBotTokenValueXYZ12345',
        }),
        { status: 401 },
      );

    const bot = new TelegramBotClient(conn, {
      fetchImpl: mockFetch,
      botToken: '123456789:AAHSecretBotTokenValueXYZ12345',
    });

    await assert.rejects(() => bot.getMe());
    const logs = await conn.db.select().from(telegramApiLogs);
    assert.equal(logs.length, 1);
    assert.equal((logs[0]?.errorDescription || '').includes('AAHSecretBotTokenValueXYZ12345'), false);
  } finally {
    await conn.close();
    fs.rmSync(dir, { recursive: true, force: true });
    restore();
  }
});

test('HTTP security hardening: strict ID-only CSV exports, data minimization, IDOR 404s, NaN-safe pagination, and safe error handling', async () => {
  const restore = saveEnv([
    'DATABASE_HOST',
    'DATABASE_USER',
    'DATABASE_NAME',
    'DATABASE_PASSWORD',
    'ENCRYPTION_KEY',
  ]);
  delete process.env.DATABASE_HOST;
  delete process.env.DATABASE_USER;
  delete process.env.DATABASE_NAME;
  delete process.env.DATABASE_PASSWORD;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telebridge-sec-http-'));
  await resetDatabaseCacheForTests({ fallbackPath: path.join(dir, 'sec.db') });

  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl =
    typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

  try {
    const { getDatabase } = await import('../database/index.ts');
    const conn = await getDatabase();
    const now = Date.now();
    const userA = generateId('usr');
    const userB = generateId('usr');
    const tokenA = crypto.randomBytes(24).toString('hex');
    const tokenB = crypto.randomBytes(24).toString('hex');

    await conn.db.insert(users).values([
      {
        id: userA,
        email: 'sec-a@example.com',
        name: 'Sec User A',
        role: 'user',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: userB,
        email: 'sec-b@example.com',
        name: 'Sec User B',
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

    const secretSession = '1BVtsOH8BuHttpOnlyEncryptedSessionABC';
    await saveEncryptedTelegramAccount(conn, {
      userId: userA,
      rawSessionString: secretSession,
      telegramUserId: '501020304',
      telegramUsername: '@should_not_appear',
      telegramFirstName: 'HiddenFirst',
    });

    const communityA = generateId('com');
    await conn.db.insert(telegramCommunities).values({
      id: communityA,
      userId: userA,
      telegramChatId: '-1009007199254740993',
      username: '@sec_community',
      title: 'Sec Community',
      type: 'supergroup',
      memberCount: 250,
      accessStatus: 'accessible',
      participantVisibility: 'visible',
      dataSource: 'combined',
      rawMetaJson: '{"internalSecret":"never_expose"}',
      lastSyncedAt: now,
      createdAt: now,
    });

    await conn.db.insert(participantRecords).values({
      id: generateId('prt'),
      userId: userA,
      communityId: communityA,
      telegramUserId: '90071992547409931',
      username: '@personal_handle',
      firstName: 'PersonalName',
      role: 'member',
      retrievalSource: 'mtproto',
      isExportable: true,
      retrievedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const jobB = generateId('rjob');
    await conn.db.insert(retrievalJobs).values({
      id: jobB,
      userId: userB,
      communityId: communityA,
      mode: 'participants',
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    });

    const fileA = generateId('file');
    await conn.db.insert(importedFiles).values({
      id: fileA,
      userId: userA,
      originalFilename: 'ids.csv',
      totalRows: 1,
      validRows: 1,
      invalidRows: 0,
      duplicateRows: 0,
      status: 'ready',
      createdAt: now,
    });
    await conn.db.insert(importRecords).values({
      id: generateId('rec'),
      fileId: fileA,
      userId: userA,
      rowNumber: 1,
      rawValue: '90071992547409931',
      normalizedId: '90071992547409931',
      isValid: true,
      isDuplicate: false,
      createdAt: now,
    });

    await conn.db.insert(joinRequests).values({
      id: generateId('jr'),
      communityId: communityA,
      telegramUserId: '90071992547409931',
      username: '@jr_personal',
      firstName: 'JrFirst',
      lastName: 'JrLast',
      status: 'pending',
      requestedAt: now,
      createdAt: now,
    });

    const headersA = {
      Cookie: `tb_session=${tokenA}`,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/json',
    };
    const headersB = {
      Cookie: `tb_session=${tokenB}`,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/json',
    };

    // 1. /api/mtproto/status omits sessions & personal Telegram username/firstName
    const mtStatusRes = await fetch(`${baseUrl}/api/mtproto/status`, { headers: headersA });
    assert.equal(mtStatusRes.status, 200);
    const mtStatusText = await mtStatusRes.text();
    assert.equal(mtStatusText.includes(secretSession), false);
    assert.equal(mtStatusText.includes('telegramUsername'), false);
    assert.equal(mtStatusText.includes('telegramFirstName'), false);
    assert.equal(mtStatusText.includes('@should_not_appear'), false);

    // 2. /api/telegram/communities/:id strips rawMetaJson & userId; /participants omits username/firstName
    const comDetailRes = await fetch(`${baseUrl}/api/telegram/communities/${communityA}`, {
      headers: headersA,
    });
    assert.equal(comDetailRes.status, 200);
    const comDetailText = await comDetailRes.text();
    assert.equal(comDetailText.includes('rawMetaJson'), false);
    assert.equal(comDetailText.includes('never_expose'), false);

    const partsRes = await fetch(
      `${baseUrl}/api/telegram/communities/${communityA}/participants?page=abc&pageSize=xyz`,
      { headers: headersA },
    );
    assert.equal(partsRes.status, 200);
    const partsJson = (await partsRes.json()) as {
      data: {
        participants: Array<Record<string, unknown>>;
        pagination: { page: number; pageSize: number };
      };
    };
    assert.equal(partsJson.data.pagination.page, 1);
    assert.equal(partsJson.data.pagination.pageSize, 50);
    assert.equal('username' in partsJson.data.participants[0], false);
    assert.equal('firstName' in partsJson.data.participants[0], false);
    assert.equal(partsJson.data.participants[0]?.telegramUserId, '90071992547409931');

    // 3. /api/join-requests omits username/firstName/lastName
    const jrRes = await fetch(`${baseUrl}/api/join-requests`, { headers: headersA });
    assert.equal(jrRes.status, 200);
    const jrText = await jrRes.text();
    assert.equal(jrText.includes('@jr_personal'), false);
    assert.equal(jrText.includes('JrFirst'), false);
    assert.equal(jrText.includes('JrLast'), false);
    assert.equal(jrText.includes('90071992547409931'), true);

    // 4. All CSV exports output exact single-column "Id" header only
    const exportCommunityRes = await fetch(
      `${baseUrl}/api/telegram/communities/${communityA}/export?mode=structured`,
      { headers: headersA },
    );
    assert.equal(exportCommunityRes.status, 200);
    assert.equal(await exportCommunityRes.text(), 'Id\n90071992547409931\n');

    const exportFileRes = await fetch(`${baseUrl}/api/export/file/${fileA}`, {
      headers: headersA,
    });
    assert.equal(exportFileRes.status, 200);
    assert.equal(await exportFileRes.text(), 'Id\n90071992547409931\n');

    const exportIdsRes = await fetch(`${baseUrl}/api/export/ids`, {
      method: 'POST',
      headers: headersA,
      body: JSON.stringify({ ids: ['90071992547409931'] }),
    });
    assert.equal(exportIdsRes.status, 200);
    assert.equal(await exportIdsRes.text(), 'Id\n90071992547409931\n');

    // Unsafe numeric integer (> Number.MAX_SAFE_INTEGER) in /api/export/ids is rejected instead of rounded
    const unsafeNumberRes = await fetch(`${baseUrl}/api/export/ids`, {
      method: 'POST',
      headers: headersA,
      body: '{"ids":[90071992547409931]}',
    });
    assert.equal(unsafeNumberRes.status, 400);

    // 5. Cross-user IDOR checks return 404 (including jobId parameter on export and file export)
    const crossFileExport = await fetch(`${baseUrl}/api/export/file/${fileA}`, {
      headers: headersB,
    });
    assert.equal(crossFileExport.status, 404);

    const crossJobExport = await fetch(
      `${baseUrl}/api/telegram/communities/${communityA}/export?jobId=${jobB}`,
      { headers: headersA },
    );
    assert.equal(crossJobExport.status, 404);

    // 6. Malformed JSON payload triggers global error handler cleanly without stack trace
    const malformedJsonRes = await fetch(`${baseUrl}/api/export/ids`, {
      method: 'POST',
      headers: headersA,
      body: '{"ids": [',
    });
    assert.equal(malformedJsonRes.status, 400);
    const malformedText = await malformedJsonRes.text();
    assert.equal(malformedText.includes('/server/'), false);
    assert.equal(malformedText.includes('node_modules'), false);

    // Direct CSV helper sanity check
    assert.equal(formatIdsCsv(['90071992547409931']).csv, 'Id\n90071992547409931\n');
    assert.equal(
      formatParticipantsCsv(
        [{ telegramUserId: '90071992547409931', username: '@x', firstName: 'Y', role: 'creator', retrievalSource: 'mtproto' }],
        { mode: 'structured', includeBom: true },
      ).csv,
      'Id\n90071992547409931\n',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetDatabaseCacheForTests({ fallbackPath: null });
    restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
