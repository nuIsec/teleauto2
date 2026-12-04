import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export interface MysqlQueryOptions {
  sql: string;
  values?: unknown[];
  rowsAsArray?: boolean;
  typeCast?: unknown;
}

export interface MysqlResultHeader {
  insertId: number;
  affectedRows: number;
}

export interface MysqlLikeConnection {
  query(sqlOrOptions: string | MysqlQueryOptions, values?: unknown[]): Promise<[unknown, unknown]>;
  execute(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  release(): void;
}

export interface MysqlLikePool {
  query(sqlOrOptions: string | MysqlQueryOptions, values?: unknown[]): Promise<[unknown, unknown]>;
  execute(sql: string, values?: unknown[]): Promise<[unknown, unknown]>;
  getConnection(): Promise<MysqlLikeConnection>;
  end(): Promise<void>;
  execScript(sqlScript: string): void;
}

function normalizeParams(rawParams: unknown[]): unknown[] {
  return rawParams.map((value) => {
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value === undefined) return null;
    if (value instanceof Date) return value.getTime();
    return value;
  });
}

function adaptMysqlSqlForSqlite(sqlText: string): string {
  return sqlText
    .replace(/\s+ENGINE\s*=\s*\w+/gi, '')
    .replace(/\s+DEFAULT\s+CHARSET\s*=\s*\w+/gi, '')
    .replace(/\s+COLLATE\s*=\s*\w+/gi, '')
    .replace(/^INSERT\s+IGNORE\s+INTO\s+/i, 'INSERT OR IGNORE INTO ')
    .replace(/CREATE\s+UNIQUE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/gi, 'CREATE UNIQUE INDEX IF NOT EXISTS ')
    .replace(/CREATE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/gi, 'CREATE INDEX IF NOT EXISTS ');
}

function replaceInsertDefaultsForSqlite(
  sqlite: Database.Database,
  tableDefaultsCache: Map<string, Map<string, string>>,
  sqlText: string,
): string {
  const match = sqlText.match(
    /^(insert\s+(?:or\s+ignore\s+)?into\s+[`"]?(\w+)[`"]?\s*\(([^)]+)\)\s*values\s*)/i,
  );
  if (!match) return sqlText;

  const prefix = match[1];
  const tableName = match[2];
  const columns = match[3]
    .split(',')
    .map((c) => c.trim().replace(/^[`"]|[`"]$/g, ''));

  let defaults = tableDefaultsCache.get(tableName);
  if (!defaults) {
    defaults = new Map<string, string>();
    const info = sqlite.pragma(`table_info("${tableName}")`) as Array<{
      name: string;
      dflt_value: string | null;
    }>;
    for (const col of info) {
      defaults.set(col.name, col.dflt_value !== null ? col.dflt_value : 'NULL');
    }
    tableDefaultsCache.set(tableName, defaults);
  }

  const rest = sqlText.slice(prefix.length);
  // Fast path: no 'default' token appears anywhere in VALUES
  if (!/\bdefault\b/i.test(rest)) {
    return sqlText;
  }

  let out = prefix;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let depth = 0;
  let colIdx = 0;
  let token = '';

  const flushToken = () => {
    const trimmedToken = token.trim();
    if (depth === 1 && trimmedToken.toLowerCase() === 'default') {
      const colName = columns[colIdx] || '';
      const dflt = defaults!.get(colName) ?? 'NULL';
      const leadingWs = token.match(/^\s*/)?.[0] ?? '';
      const trailingWs = token.match(/\s*$/)?.[0] ?? '';
      out += `${leadingWs}${dflt}${trailingWs}`;
    } else {
      out += token;
    }
    token = '';
  };

  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest[i];
    const prev = i > 0 ? rest[i - 1] : '';

    if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') {
      inSingle = !inSingle;
      token += ch;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') {
      inDouble = !inDouble;
      token += ch;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      token += ch;
      continue;
    }

    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '(') {
        if (depth === 0) {
          out += token;
          token = '';
          out += ch;
          depth = 1;
          colIdx = 0;
          continue;
        }
        depth += 1;
        token += ch;
        continue;
      }
      if (ch === ')') {
        if (depth === 1) {
          flushToken();
          out += ch;
          depth = 0;
          continue;
        }
        depth -= 1;
        token += ch;
        continue;
      }
      if (ch === ',' && depth === 1) {
        flushToken();
        out += ch;
        colIdx += 1;
        continue;
      }
    }

    token += ch;
  }

  out += token;
  return out;
}

export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;

  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i];
    const prev = i > 0 ? script[i - 1] : '';

    if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
    }

    if (ch === ';' && !inSingle && !inDouble && !inBacktick) {
      const trimmed = current.trim();
      if (trimmed) {
        statements.push(trimmed);
      }
      current = '';
    } else {
      current += ch;
    }
  }

  const tail = current.trim();
  if (tail) {
    statements.push(tail);
  }
  return statements;
}

export function createSqliteMysqlShimPool(dbPath: string): MysqlLikePool {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const tableDefaultsCache = new Map<string, Map<string, string>>();

  const runStatement = (
    sqlOrOptions: string | MysqlQueryOptions,
    values?: unknown[],
  ): [unknown, unknown] => {
    const sqlText =
      typeof sqlOrOptions === 'string' ? sqlOrOptions : sqlOrOptions.sql;
    const rowsAsArray =
      typeof sqlOrOptions === 'object' && Boolean(sqlOrOptions.rowsAsArray);
    const rawParams =
      values ??
      (typeof sqlOrOptions === 'object' ? sqlOrOptions.values : undefined) ??
      [];
    const trimmed = sqlText.trim();
    const lower = trimmed.toLowerCase();

    if (
      lower === 'begin' ||
      lower === 'start transaction' ||
      lower === 'commit' ||
      lower === 'rollback' ||
      lower.startsWith('savepoint ') ||
      lower.startsWith('release savepoint ') ||
      lower.startsWith('rollback to savepoint ')
    ) {
      const mapped = lower === 'start transaction' ? 'begin' : trimmed;
      sqlite.exec(mapped);
      return [{ insertId: 0, affectedRows: 0 } satisfies MysqlResultHeader, undefined];
    }

    if (lower.startsWith('set transaction')) {
      return [{ insertId: 0, affectedRows: 0 } satisfies MysqlResultHeader, undefined];
    }

    let adaptedSql = adaptMysqlSqlForSqlite(trimmed);
    adaptedSql = replaceInsertDefaultsForSqlite(
      sqlite,
      tableDefaultsCache,
      adaptedSql,
    );
    const params = normalizeParams(rawParams);
    const stmt = sqlite.prepare(adaptedSql);

    if (stmt.reader) {
      const rows = rowsAsArray ? stmt.raw(true).all(...params) : stmt.all(...params);
      return [rows, []];
    }

    const info = stmt.run(...params);
    return [
      {
        insertId: Number(info.lastInsertRowid || 0),
        affectedRows: info.changes,
      } satisfies MysqlResultHeader,
      undefined,
    ];
  };

  const connection: MysqlLikeConnection = {
    async query(sqlOrOptions, values) {
      return runStatement(sqlOrOptions, values);
    },
    async execute(sqlText, values) {
      return runStatement(sqlText, values);
    },
    release() {
      // Single local connection does not require pool release
    },
  };

  return {
    async query(sqlOrOptions, values) {
      return runStatement(sqlOrOptions, values);
    },
    async execute(sqlText, values) {
      return runStatement(sqlText, values);
    },
    async getConnection() {
      return connection;
    },
    async end() {
      sqlite.close();
    },
    execScript(sqlScript: string) {
      for (const stmt of splitSqlStatements(sqlScript)) {
        sqlite.exec(adaptMysqlSqlForSqlite(stmt));
      }
      tableDefaultsCache.clear();
    },
  };
}
