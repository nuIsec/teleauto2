export interface ParsedCsvRow {
  rowNumber: number;
  rawValue: string;
  normalizedId: string | null;
  isValid: boolean;
  isDuplicate: boolean;
  validationError: string | null;
}

export interface CsvImportReport {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  rows: ParsedCsvRow[];
}

const NUMERIC_ID_REGEX = /^\d{5,20}$/;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const HEADER_NAMES = new Set([
  'id',
  'user_id',
  'userid',
  'telegram_id',
  'telegramid',
  'member_id',
]);

export function sanitizeTelegramUsername(input: string): string | null {
  const cleaned = input.trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
  if (!/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(cleaned)) {
    return null;
  }
  return `@${cleaned}`;
}

export function hasCsvFormulaRisk(value: string): boolean {
  return FORMULA_PREFIX_REGEX.test(value);
}

export function parseCsvIdentifiers(content: string): CsvImportReport {
  const normalizedContent = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalizedContent.split('\n');

  const rows: ParsedCsvRow[] = [];
  const seenIds = new Set<string>();
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;

  let startIndex = 0;
  while (startIndex < rawLines.length && rawLines[startIndex].trim() === '') {
    startIndex += 1;
  }

  if (startIndex < rawLines.length) {
    const firstCell = rawLines[startIndex].split(',')[0]?.trim().replace(/^"|"$/g, '').toLowerCase();
    if (firstCell && HEADER_NAMES.has(firstCell)) {
      startIndex += 1;
    }
  }

  for (let i = startIndex; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.trim() === '') continue;

    const firstColumn = line.split(',')[0] ?? '';
    const trimmed = firstColumn.trim().replace(/^"|"$/g, '');
    const rowNumber = i + 1;

    if (!trimmed) {
      invalidRows += 1;
      rows.push({
        rowNumber,
        rawValue: line.slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Empty cell value',
      });
      continue;
    }

    if (hasCsvFormulaRisk(trimmed)) {
      invalidRows += 1;
      rows.push({
        rowNumber,
        rawValue: trimmed.slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Blocked potentially unsafe formula prefix',
      });
      continue;
    }

    if (!NUMERIC_ID_REGEX.test(trimmed)) {
      invalidRows += 1;
      rows.push({
        rowNumber,
        rawValue: trimmed.slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Must be a 5-20 digit numeric Telegram ID',
      });
      continue;
    }

    if (seenIds.has(trimmed)) {
      duplicateRows += 1;
      rows.push({
        rowNumber,
        rawValue: trimmed,
        normalizedId: trimmed,
        isValid: true,
        isDuplicate: true,
        validationError: 'Duplicate numeric ID',
      });
      continue;
    }

    seenIds.add(trimmed);
    validRows += 1;
    rows.push({
      rowNumber,
      rawValue: trimmed,
      normalizedId: trimmed,
      isValid: true,
      isDuplicate: false,
      validationError: null,
    });
  }

  return {
    totalRows: rows.length,
    validRows,
    invalidRows,
    duplicateRows,
    rows,
  };
}

export function formatIdsCsv(ids: Array<string | number>): {
  csv: string;
  exportedCount: number;
  rejectedCount: number;
  duplicateCount: number;
} {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  let rejectedCount = 0;
  let duplicateCount = 0;

  for (const entry of ids) {
    const str = String(entry).trim();
    if (!NUMERIC_ID_REGEX.test(str) || hasCsvFormulaRisk(str)) {
      rejectedCount += 1;
      continue;
    }
    if (seen.has(str)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(str);
    uniqueIds.push(str);
  }

  const csv = uniqueIds.length > 0 ? `${uniqueIds.join('\n')}\n` : '';
  return {
    csv,
    exportedCount: uniqueIds.length,
    rejectedCount,
    duplicateCount,
  };
}
