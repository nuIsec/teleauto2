const MAX_SIGNED_INT64 = BigInt('9223372036854775807');
const ZERO_BIGINT = BigInt(0);
const POSITIVE_USER_ID_REGEX = /^[1-9]\d{4,18}$/;
const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export interface LocalCsvRowPreview {
  rowNumber: number;
  rawValue: string;
  normalizedId: string | null;
  isValid: boolean;
  isDuplicate: boolean;
  validationError: string | null;
}

export interface LocalCsvParseResult {
  headerValid: boolean;
  headerError: string | null;
  totalRows: number;
  validIds: string[];
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  rows: LocalCsvRowPreview[];
}

export function isAcceptedLocalCsvFilename(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  return lower.endsWith('.csv');
}

export function parseSingleCsvLineCells(line: string): {
  cells: string[];
  malformedQuote: boolean;
} {
  const cells: string[] = [];
  let i = 0;

  while (i <= line.length) {
    if (i === line.length) {
      cells.push('');
      break;
    }

    if (line[i] === '"') {
      let cell = '';
      i += 1;
      let closed = false;
      while (i < line.length) {
        const ch = line[i];
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        cell += ch;
        i += 1;
      }

      if (!closed) {
        return { cells, malformedQuote: true };
      }

      // Skip optional trailing spaces before comma or EOL
      while (i < line.length && line[i] === ' ') {
        i += 1;
      }

      if (i < line.length) {
        if (line[i] !== ',') {
          return { cells, malformedQuote: true };
        }
        cells.push(cell);
        i += 1;
        if (i === line.length) {
          // Trailing comma creates an empty trailing column
          cells.push('');
          break;
        }
        continue;
      }

      cells.push(cell);
      break;
    }

    const commaIdx = line.indexOf(',', i);
    if (commaIdx === -1) {
      cells.push(line.slice(i));
      break;
    }
    cells.push(line.slice(i, commaIdx));
    i = commaIdx + 1;
    if (i === line.length) {
      cells.push('');
      break;
    }
  }

  return { cells, malformedQuote: false };
}

export function validateNumericTelegramUserIdString(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed || FORMULA_PREFIX_REGEX.test(trimmed)) {
    return null;
  }
  if (!POSITIVE_USER_ID_REGEX.test(trimmed)) {
    return null;
  }
  try {
    const parsed = BigInt(trimmed);
    if (parsed <= ZERO_BIGINT || parsed > MAX_SIGNED_INT64) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function parseLocalIdsCsv(content: string): LocalCsvParseResult {
  const normalizedContent = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const lines = normalizedContent.split('\n');
  let headerIdx = 0;
  while (headerIdx < lines.length && lines[headerIdx].trim() === '') {
    headerIdx += 1;
  }

  if (headerIdx >= lines.length) {
    return {
      headerValid: false,
      headerError: 'CSV file is empty. Expected a single "Id" column.',
      totalRows: 0,
      validIds: [],
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  const headerLine = lines[headerIdx];
  const parsedHeader = parseSingleCsvLineCells(headerLine);
  if (parsedHeader.malformedQuote || parsedHeader.cells.length !== 1) {
    return {
      headerValid: false,
      headerError: 'CSV must contain exactly one column with header "Id".',
      totalRows: 0,
      validIds: [],
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  const headerCell = parsedHeader.cells[0].trim();
  if (headerCell !== 'Id') {
    return {
      headerValid: false,
      headerError: 'Invalid CSV header. The single column header must be exactly "Id".',
      totalRows: 0,
      validIds: [],
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      rows: [],
    };
  }

  const validIds: string[] = [];
  const seen = new Set<string>();
  const rows: LocalCsvRowPreview[] = [];
  let invalidCount = 0;
  let duplicateCount = 0;

  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (rawLine.trim() === '') continue;

    const rowNumber = i + 1;
    const parsedRow = parseSingleCsvLineCells(rawLine);

    if (parsedRow.malformedQuote || parsedRow.cells.length !== 1) {
      invalidCount += 1;
      rows.push({
        rowNumber,
        rawValue: rawLine.trim().slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError:
          parsedRow.cells.length !== 1
            ? 'Extra columns are not allowed; expected single "Id" column'
            : 'Malformed CSV row syntax',
      });
      continue;
    }

    const rawCell = parsedRow.cells[0].trim();
    if (!rawCell) {
      invalidCount += 1;
      rows.push({
        rowNumber,
        rawValue: '',
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Empty ID entry',
      });
      continue;
    }

    const normalizedId = validateNumericTelegramUserIdString(rawCell);
    if (!normalizedId) {
      invalidCount += 1;
      rows.push({
        rowNumber,
        rawValue: rawCell.slice(0, 120),
        normalizedId: null,
        isValid: false,
        isDuplicate: false,
        validationError: 'Must be a valid numeric Telegram user ID',
      });
      continue;
    }

    if (seen.has(normalizedId)) {
      duplicateCount += 1;
      rows.push({
        rowNumber,
        rawValue: rawCell,
        normalizedId,
        isValid: true,
        isDuplicate: true,
        validationError: 'Duplicate ID',
      });
      continue;
    }

    seen.add(normalizedId);
    validIds.push(normalizedId);
    rows.push({
      rowNumber,
      rawValue: rawCell,
      normalizedId,
      isValid: true,
      isDuplicate: false,
      validationError: null,
    });
  }

  return {
    headerValid: true,
    headerError: null,
    totalRows: rows.length,
    validIds,
    validCount: validIds.length,
    invalidCount,
    duplicateCount,
    rows,
  };
}
