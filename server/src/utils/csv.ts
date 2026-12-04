import { formatTelegramId, normalizeTelegramUserId } from './telegramId.ts';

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

export interface ParticipantCsvRecord {
  telegramUserId: string;
  username?: string | null;
  firstName?: string | null;
  role?: string | null;
  retrievalSource?: string | null;
}

export interface CsvExportStats {
  selectedCount: number;
  exportedCount: number;
  duplicateCount: number;
  invalidCount: number;
  exportedAt: string;
  jobId: string | null;
}

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;
const HEADER_NAMES = new Set([
  'id',
  'user_id',
  'userid',
  'telegram_id',
  'telegramid',
  'member_id',
  'telegram_user_id',
]);

export function sanitizeTelegramUsername(input: string): string | null {
  const cleaned = input
    .trim()
    .replace(/^https?:\/\/(?:www\.)?(?:t|telegram)\.me\//i, '')
    .replace(/^(?:t|telegram)\.me\//i, '')
    .split(/[/?#]/)[0]
    ?.replace(/^@/, '') ?? '';

  if (!/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(cleaned)) {
    return null;
  }
  return `@${cleaned}`;
}

export function hasCsvFormulaRisk(value: string): boolean {
  return FORMULA_PREFIX_REGEX.test(value);
}

/**
 * Neutralizes spreadsheet formula prefixes (=, +, -, @, tab, CR) and
 * RFC-4180 quotes values containing commas, quotes, or newlines.
 */
export function csvEscapeCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  if (hasCsvFormulaRisk(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Splits a single CSV row honoring RFC-4180 quotes and escaped double quotes.
 */
export function extractFirstCsvCell(line: string): string {
  const trimmedStart = line.trimStart();
  if (!trimmedStart) return '';

  if (!trimmedStart.startsWith('"')) {
    const commaIdx = trimmedStart.indexOf(',');
    const raw = commaIdx === -1 ? trimmedStart : trimmedStart.slice(0, commaIdx);
    return raw.trim();
  }

  let cell = '';
  let i = 1;
  while (i < trimmedStart.length) {
    const ch = trimmedStart[i];
    if (ch === '"') {
      if (trimmedStart[i + 1] === '"') {
        cell += '"';
        i += 2;
        continue;
      }
      break;
    }
    cell += ch;
    i += 1;
  }
  return cell.trim();
}

export function parseCsvIdentifiers(content: string): CsvImportReport {
  const normalizedContent = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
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
    const firstCell = extractFirstCsvCell(rawLines[startIndex]).toLowerCase();
    if (firstCell && HEADER_NAMES.has(firstCell)) {
      startIndex += 1;
    }
  }

  for (let i = startIndex; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.trim() === '') continue;

    const trimmed = extractFirstCsvCell(line);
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
        validationError: 'Must be a valid numeric Telegram user ID',
      });
      continue;
    }

    const normalizedId = normalizeTelegramUserId(trimmed);
    if (!normalizedId) {
      invalidRows += 1;
      rows.push({
        rowNumber,
        rawValue: trimmed.slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Must be a valid numeric Telegram user ID',
      });
      continue;
    }

    if (seenIds.has(normalizedId)) {
      duplicateRows += 1;
      rows.push({
        rowNumber,
        rawValue: trimmed,
        normalizedId,
        isValid: true,
        isDuplicate: true,
        validationError: 'Duplicate numeric ID',
      });
      continue;
    }

    seenIds.add(normalizedId);
    validRows += 1;
    rows.push({
      rowNumber,
      rawValue: trimmed,
      normalizedId,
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

export function formatIdsCsv(
  ids: Array<string | number | bigint>,
  options?: { jobId?: string | null },
): {
  csv: string;
  exportedCount: number;
  rejectedCount: number;
  duplicateCount: number;
  stats: CsvExportStats;
} {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  let rejectedCount = 0;
  let duplicateCount = 0;

  for (const entry of ids) {
    if (typeof entry === 'string' && hasCsvFormulaRisk(entry.trim())) {
      rejectedCount += 1;
      continue;
    }
    const normalized = normalizeTelegramUserId(entry);
    if (!normalized) {
      rejectedCount += 1;
      continue;
    }
    if (seen.has(normalized)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(normalized);
    uniqueIds.push(normalized);
  }

  const csv = uniqueIds.length > 0 ? `${uniqueIds.join('\n')}\n` : '';
  const exportedAt = new Date().toISOString();
  return {
    csv,
    exportedCount: uniqueIds.length,
    rejectedCount,
    duplicateCount,
    stats: {
      selectedCount: ids.length,
      exportedCount: uniqueIds.length,
      duplicateCount,
      invalidCount: rejectedCount,
      exportedAt,
      jobId: options?.jobId ?? null,
    },
  };
}

export function formatParticipantsCsv(
  records: ParticipantCsvRecord[],
  options?: {
    mode?: 'ids_only' | 'structured';
    includeBom?: boolean;
    jobId?: string | null;
    limit?: number;
  },
): {
  csv: string;
  stats: CsvExportStats;
} {
  const mode = options?.mode ?? 'ids_only';
  const lines: string[] = [];
  let duplicateCount = 0;
  let invalidCount = 0;
  let exportedCount = 0;

  const stats = streamParticipantsToCsvLines(
    records,
    (chunk) => {
      lines.push(chunk);
    },
    {
      mode,
      includeBom: options?.includeBom,
      jobId: options?.jobId,
      limit: options?.limit,
    },
  );
  duplicateCount = stats.duplicateCount;
  invalidCount = stats.invalidCount;
  exportedCount = stats.exportedCount;

  return {
    csv: lines.join(''),
    stats: {
      ...stats,
      duplicateCount,
      invalidCount,
      exportedCount,
    },
  };
}

/**
 * Streams validated, deduplicated, injection-safe UTF-8 CSV chunks directly to a sink
 * (e.g. Express Response.write) without buffering large datasets in memory.
 */
export function streamParticipantsToCsvLines(
  records: Iterable<ParticipantCsvRecord>,
  writeChunk: (chunk: string) => void,
  options?: {
    mode?: 'ids_only' | 'structured';
    includeBom?: boolean;
    jobId?: string | null;
    limit?: number;
  },
): CsvExportStats {
  const mode = options?.mode ?? 'ids_only';
  const maxLimit =
    options?.limit && Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : Number.POSITIVE_INFINITY;

  const seenIds = new Set<string>();
  let selectedCount = 0;
  let exportedCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;
  let headerWritten = false;

  const ensureHeader = () => {
    if (headerWritten) return;
    headerWritten = true;
    if (options?.includeBom) {
      writeChunk('\uFEFF');
    }
    if (mode === 'structured') {
      writeChunk('telegram_user_id,username,first_name,role,retrieval_source\n');
    }
  };

  for (const record of records) {
    if (exportedCount >= maxLimit) {
      break;
    }
    selectedCount += 1;

    const normalizedId = formatTelegramId(record.telegramUserId, 'user');
    if (!normalizedId) {
      invalidCount += 1;
      continue;
    }

    if (seenIds.has(normalizedId)) {
      duplicateCount += 1;
      continue;
    }
    seenIds.add(normalizedId);

    ensureHeader();

    if (mode === 'ids_only') {
      writeChunk(`${normalizedId}\n`);
    } else {
      const usernameCell = csvEscapeCell(record.username ?? '');
      const firstNameCell = csvEscapeCell(record.firstName ?? '');
      const roleCell = csvEscapeCell(record.role ?? 'member');
      const sourceCell = csvEscapeCell(record.retrievalSource ?? '');
      writeChunk(
        `${normalizedId},${usernameCell},${firstNameCell},${roleCell},${sourceCell}\n`,
      );
    }

    exportedCount += 1;
  }

  return {
    selectedCount,
    exportedCount,
    duplicateCount,
    invalidCount,
    exportedAt: new Date().toISOString(),
    jobId: options?.jobId ?? null,
  };
}
