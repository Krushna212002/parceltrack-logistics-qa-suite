import fs from 'fs';
import path from 'path';
import initSqlJs, { BindParams, Database as SqlJsDatabase, SqlValue } from 'sql.js';

export class DatabaseClient {
  private db: SqlJsDatabase;
  private dbPath: string;
  private txDepth = 0;

  constructor(db: SqlJsDatabase, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
    this.db.run('PRAGMA foreign_keys = ON;');
  }

  public persist(): void {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
  }

  public exec(sql: string): void {
    this.db.exec(sql);
    if (this.txDepth === 0) {
      this.persist();
    }
  }

  public queryAll<T extends Record<string, SqlValue> = Record<string, SqlValue>>(
    sql: string,
    params: BindParams = []
  ): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  public queryOne<T extends Record<string, SqlValue> = Record<string, SqlValue>>(
    sql: string,
    params: BindParams = []
  ): T | undefined {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      if (stmt.step()) {
        return stmt.getAsObject() as T;
      }
      return undefined;
    } finally {
      stmt.free();
    }
  }

  public run(
    sql: string,
    params: BindParams = []
  ): { changes: number; lastInsertRowid: number } {
    this.db.run(sql, params);
    const changes = this.db.getRowsModified();
    const row = this.queryOne<{ id: number }>('SELECT last_insert_rowid() AS id');
    const lastInsertRowid = row ? Number(row.id) : 0;
    if (this.txDepth === 0) {
      this.persist();
    }
    return { changes, lastInsertRowid };
  }

  public transaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    if (isOuter) {
      this.db.run('BEGIN TRANSACTION;');
    }
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (isOuter) {
        this.db.run('COMMIT;');
        this.persist();
      }
      return result;
    } catch (err) {
      this.txDepth -= 1;
      if (isOuter) {
        try {
          this.db.run('ROLLBACK;');
        } catch {
          // ignore rollback error if transaction already closed
        }
      }
      throw err;
    }
  }

  public close(): void {
    this.db.close();
  }
}

let cachedClient: DatabaseClient | null = null;

export function getDbPath(): string {
  return process.env.PARCELTRACK_DB_PATH
    ? path.resolve(process.env.PARCELTRACK_DB_PATH)
    : path.resolve(process.cwd(), 'data', 'parceltrack.db');
}

export async function getDb(forceFresh = false): Promise<DatabaseClient> {
  if (cachedClient && !forceFresh) {
    return cachedClient;
  }

  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const SQL = await initSqlJs({
    locateFile: () => wasmPath,
  });

  const dbPath = getDbPath();
  let db: SqlJsDatabase;
  if (!forceFresh && fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  const client = new DatabaseClient(db, dbPath);
  const schemaPath = path.resolve(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  client.exec(schemaSql);

  cachedClient = client;
  return client;
}

export function resetCachedDb(): void {
  if (cachedClient) {
    cachedClient.close();
    cachedClient = null;
  }
}
