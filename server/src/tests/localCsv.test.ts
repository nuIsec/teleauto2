import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAcceptedLocalCsvFilename,
  parseLocalIdsCsv,
  validateNumericTelegramUserIdString,
} from '../../../lib/localCsv.ts';

test('localCsv validates exact "Id" header and rejects wrong or multi-column headers', () => {
  assert.equal(isAcceptedLocalCsvFilename('ids.csv'), true);
  assert.equal(isAcceptedLocalCsvFilename('IDS.CSV'), true);
  assert.equal(isAcceptedLocalCsvFilename('ids.txt'), false);

  const empty = parseLocalIdsCsv('   \n  ');
  assert.equal(empty.headerValid, false);
  assert.match(empty.headerError || '', /empty/i);

  const wrongHeader = parseLocalIdsCsv('username\nalice\n');
  assert.equal(wrongHeader.headerValid, false);
  assert.match(wrongHeader.headerError || '', /"Id"/);

  const lowercaseHeader = parseLocalIdsCsv('id\n123456\n');
  assert.equal(lowercaseHeader.headerValid, false);
  assert.match(lowercaseHeader.headerError || '', /"Id"/);

  const multiColumnHeader = parseLocalIdsCsv('Id,username\n123456,@alice\n');
  assert.equal(multiColumnHeader.headerValid, false);
  assert.match(multiColumnHeader.headerError || '', /exactly one column/i);

  const trailingCommaHeader = parseLocalIdsCsv('Id,\n123456,\n');
  assert.equal(trailingCommaHeader.headerValid, false);
});

test('localCsv preserves large 64-bit numeric Telegram IDs as exact strings without JS Number precision loss', () => {
  const hugeId1 = '90071992547409931'; // > Number.MAX_SAFE_INTEGER
  const hugeId2 = '90071992547409932'; // distinguishes +1 beyond MAX_SAFE_INTEGER
  const maxInt64 = '9223372036854775807';
  const overflowInt64 = '9223372036854775808';

  assert.equal(validateNumericTelegramUserIdString(hugeId1), hugeId1);
  assert.equal(validateNumericTelegramUserIdString(hugeId2), hugeId2);
  assert.equal(validateNumericTelegramUserIdString(maxInt64), maxInt64);
  assert.equal(validateNumericTelegramUserIdString(overflowInt64), null);

  const csv = `\uFEFF"Id"\r\n${hugeId1}\r\n"${hugeId2}"\r\n${maxInt64}\r\n${overflowInt64}\r\n`;
  const parsed = parseLocalIdsCsv(csv);

  assert.equal(parsed.headerValid, true);
  assert.equal(parsed.validCount, 3);
  assert.equal(parsed.invalidCount, 1);
  assert.equal(parsed.duplicateCount, 0);
  assert.deepEqual(parsed.validIds, [hugeId1, hugeId2, maxInt64]);
  assert.equal(typeof parsed.validIds[0], 'string');
  assert.notEqual(parsed.validIds[0], parsed.validIds[1]);
});

test('localCsv deduplicates IDs and rejects malformed rows, extra columns, and formula prefixes', () => {
  const csv = [
    'Id',
    '123456789',
    '123456789',
    '90071992547409931',
    '90071992547409931',
    '@username',
    '1234', // too short (<5 digits)
    '-100123456789', // negative / chat id
    '=123456',
    '+123456',
    '123456,extra_column',
    '"unclosed_quote',
    'abc12345',
    '987654321',
  ].join('\n');

  const parsed = parseLocalIdsCsv(csv);
  assert.equal(parsed.headerValid, true);
  assert.equal(parsed.totalRows, 13);
  assert.equal(parsed.validCount, 3);
  assert.equal(parsed.duplicateCount, 2);
  assert.equal(parsed.invalidCount, 8);
  assert.deepEqual(parsed.validIds, ['123456789', '90071992547409931', '987654321']);
  assert.equal(parsed.rows[1]?.isDuplicate, true);
  assert.equal(parsed.rows[9]?.isValid, false);
  assert.match(parsed.rows[9]?.validationError || '', /Extra columns/i);
});

test('localCsv handles header-only or invalid-only files cleanly with zero valid IDs', () => {
  const headerOnly = parseLocalIdsCsv('Id\n\n');
  assert.equal(headerOnly.headerValid, true);
  assert.equal(headerOnly.validCount, 0);
  assert.deepEqual(headerOnly.validIds, []);

  const invalidOnly = parseLocalIdsCsv('Id\nnot_a_number\n0012345\n9223372036854775808\n');
  assert.equal(invalidOnly.headerValid, true);
  assert.equal(invalidOnly.validCount, 0);
  assert.equal(invalidOnly.invalidCount, 3);
  assert.deepEqual(invalidOnly.validIds, []);
});

