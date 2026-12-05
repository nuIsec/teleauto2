import test from 'node:test';
import assert from 'node:assert/strict';
import {
  csvEscapeCell,
  extractFirstCsvCell,
  formatIdsCsv,
  formatParticipantsCsv,
  parseCsvIdentifiers,
  streamParticipantsToCsvLines,
} from '../../utils/csv.ts';
import {
  bigIntLikeToString,
  formatTelegramId,
  isValidTelegramId,
  normalizeTelegramChatId,
  normalizeTelegramUserId,
  parseJsonPreservingLargeIds,
  toBotApiChannelChatId,
} from '../../utils/telegramId.ts';

test('Telegram ID utilities preserve 64-bit integers beyond MAX_SAFE_INTEGER and negative chat IDs', () => {
  // Exceeds Number.MAX_SAFE_INTEGER (9007199254740991)
  const hugeUserId = '90071992547409931';
  const hugeChatId = '-1009007199254740993';

  assert.equal(normalizeTelegramUserId(hugeUserId), hugeUserId);
  assert.equal(normalizeTelegramUserId(BigInt('90071992547409931')), hugeUserId);
  assert.equal(normalizeTelegramChatId(hugeChatId), hugeChatId);
  assert.equal(isValidTelegramId(hugeUserId, 'user'), true);
  assert.equal(isValidTelegramId(hugeChatId, 'chat'), true);
  assert.equal(formatTelegramId(hugeUserId), hugeUserId);
  assert.equal(toBotApiChannelChatId('1999888777123'), '-1001999888777123');
  assert.equal(bigIntLikeToString({ toString: () => '90071992547409935' }), '90071992547409935');
});

test('Telegram ID utilities reject invalid IDs, scientific notation, and non-user negatives', () => {
  assert.equal(normalizeTelegramUserId('-100123456789'), null);
  assert.equal(normalizeTelegramUserId('0'), null);
  assert.equal(normalizeTelegramUserId('123'), null);
  assert.equal(normalizeTelegramUserId('abc12345'), null);
  assert.equal(normalizeTelegramUserId('=SUM(A1)'), null);
  assert.equal(normalizeTelegramChatId('not_a_chat'), null);
  assert.equal(isValidTelegramId('1e21', 'user'), false);
});

test('parseJsonPreservingLargeIds prevents rounding of >=15 digit Telegram JSON numbers', () => {
  const rawPayload =
    '{"ok":true,"result":{"id":-1009007199254740993,"user":{"id":90071992547409931,"username":"bigid"},"note":"number 90071992547409931 inside string","count":4200}}';

  const parsed = parseJsonPreservingLargeIds<{
    ok: boolean;
    result: { id: string; user: { id: string; username: string }; note: string; count: number };
  }>(rawPayload);

  assert.equal(String(parsed.result.id), '-1009007199254740993');
  assert.equal(String(parsed.result.user.id), '90071992547409931');
  assert.equal(parsed.result.count, 4200);
  assert.equal(parsed.result.note, 'number 90071992547409931 inside string');
});

test('CSV escaping prevents formula injection, preserves Unicode, commas, and quotes', () => {
  assert.equal(csvEscapeCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
  assert.equal(csvEscapeCell('+123456'), "'+123456");
  assert.equal(csvEscapeCell('-100123'), "'-100123");
  assert.equal(csvEscapeCell('@admin'), "'@admin");
  assert.equal(csvEscapeCell('Alice, "Team Lead"'), '"Alice, ""Team Lead"""');
  assert.equal(csvEscapeCell('Иван 🌸 القاهرة'), 'Иван 🌸 القاهرة');
  assert.equal(extractFirstCsvCell('"90071992547409931",extra'), '90071992547409931');
});

test('CSV parser and exporter handle empty, single, large, duplicate, and exact-ID datasets', () => {
  // Empty
  const emptyRes = formatIdsCsv([]);
  assert.equal(emptyRes.exportedCount, 0);
  assert.equal(emptyRes.csv, 'Id\n');

  // Single exact large ID
  const singleRes = formatIdsCsv(['90071992547409931']);
  assert.equal(singleRes.exportedCount, 1);
  assert.equal(singleRes.csv, 'Id\n90071992547409931\n');

  // Large batch streaming export (5000 records) ignores structured/BOM options
  const batch = Array.from({ length: 5000 }, (_, i) => ({
    telegramUserId: `9007199254741${String(1000 + i)}`,
    username: i === 0 ? '@unicode_user' : null,
    firstName: i === 0 ? 'Иван, "Dev"' : i === 1 ? '=HYPERLINK("bad")' : `User ${i}`,
    role: i < 2 ? 'administrator' : 'member',
    retrievalSource: 'mtproto',
    retrievedAt: 1700000000000 + i,
  }));

  const streamedChunks: string[] = [];
  const streamStats = streamParticipantsToCsvLines(
    batch,
    (chunk) => streamedChunks.push(chunk),
    { mode: 'structured', includeBom: true, jobId: 'rjob_test1' },
  );

  assert.equal(streamStats.exportedCount, 5000);
  assert.equal(streamStats.duplicateCount, 0);
  assert.equal(streamStats.invalidCount, 0);
  assert.equal(streamStats.jobId, 'rjob_test1');

  const fullOutput = streamedChunks.join('');
  assert.equal(fullOutput.startsWith('Id\n'), true);
  assert.equal(fullOutput.startsWith('\uFEFF'), false);
  assert.equal(fullOutput.includes('90071992547411000'), true);
  assert.equal(fullOutput.includes('@unicode_user'), false);
  assert.equal(fullOutput.includes('Иван'), false);
  assert.equal(fullOutput.includes('administrator'), false);
  assert.equal(fullOutput.includes('mtproto'), false);

  // CSV helper deduplicates duplicates cleanly and outputs Id column only
  const structuredDup = formatParticipantsCsv([
    ...batch.slice(0, 3),
    batch[0],
  ]);
  assert.equal(structuredDup.stats.exportedCount, 3);
  assert.equal(structuredDup.stats.duplicateCount, 1);
  assert.equal(
    structuredDup.csv,
    'Id\n90071992547411000\n90071992547411001\n90071992547411002\n',
  );

  // parseCsvIdentifiers preserves large exact IDs
  const parsedCsv = parseCsvIdentifiers('id\n90071992547409931\n90071992547409931\n=BAD\n');
  assert.equal(parsedCsv.validRows, 1);
  assert.equal(parsedCsv.duplicateRows, 1);
  assert.equal(parsedCsv.invalidRows, 1);
  assert.equal(parsedCsv.rows[0]?.normalizedId, '90071992547409931');
});
