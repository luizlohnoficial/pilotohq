import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

/**
 * Armazenamento de documentos por coleção. Três implementações com o mesmo contrato:
 * - MemoryDb: testes;
 * - FileDb: uso local, um JSON por coleção;
 * - PgDb: PostgreSQL (produção), tabela `agente_docs` com JSONB e views para o Grafana (sql/schema.sql).
 */
export interface Db {
  get<T>(col: string, id: string): Promise<T | undefined>;
  put<T>(col: string, id: string, doc: T): Promise<void>;
  list<T>(col: string): Promise<T[]>;
  delete(col: string, id: string): Promise<void>;
  close(): Promise<void>;
}

export class MemoryDb implements Db {
  protected data = new Map<string, Map<string, unknown>>();
  protected colMap(col: string) {
    if (!this.data.has(col)) this.data.set(col, new Map());
    return this.data.get(col)!;
  }
  async get<T>(col: string, id: string) {
    const v = this.colMap(col).get(id);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put<T>(col: string, id: string, doc: T) {
    this.colMap(col).set(id, structuredClone(doc));
  }
  async list<T>(col: string) {
    return [...this.colMap(col).values()].map((v) => structuredClone(v) as T);
  }
  async delete(col: string, id: string) {
    this.colMap(col).delete(id);
  }
  async close() {}
}

export class FileDb extends MemoryDb {
  private dirty = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  constructor(private dir: string) {
    super();
    mkdirSync(dir, { recursive: true });
  }
  protected override colMap(col: string) {
    if (!this.data.has(col)) {
      const file = join(this.dir, `${col}.json`);
      const m = new Map<string, unknown>();
      if (existsSync(file)) for (const [k, v] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) m.set(k, v);
      this.data.set(col, m);
    }
    return this.data.get(col)!;
  }
  override async put<T>(col: string, id: string, doc: T) {
    await super.put(col, id, doc);
    this.schedule(col);
  }
  override async delete(col: string, id: string) {
    await super.delete(col, id);
    this.schedule(col);
  }
  private schedule(col: string) {
    this.dirty.add(col);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 50);
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const col of this.dirty) {
      const file = join(this.dir, `${col}.json`);
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(this.colMap(col)), null, 1));
      renameSync(`${file}.tmp`, file);
    }
    this.dirty.clear();
  }
  override async close() {
    this.flush();
  }
}

export class PgDb implements Db {
  private pool: pg.Pool;
  private ready: Promise<void>;
  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 5 });
    this.ready = this.pool
      .query(`CREATE TABLE IF NOT EXISTS agente_docs (
        col text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (col, id))`)
      .then(() => undefined);
  }
  async get<T>(col: string, id: string) {
    await this.ready;
    const r = await this.pool.query('SELECT data FROM agente_docs WHERE col=$1 AND id=$2', [col, id]);
    return r.rows[0]?.data as T | undefined;
  }
  async put<T>(col: string, id: string, doc: T) {
    await this.ready;
    await this.pool.query(
      `INSERT INTO agente_docs (col, id, data) VALUES ($1,$2,$3)
       ON CONFLICT (col, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [col, id, JSON.stringify(doc)],
    );
  }
  async list<T>(col: string) {
    await this.ready;
    const r = await this.pool.query('SELECT data FROM agente_docs WHERE col=$1 ORDER BY id', [col]);
    return r.rows.map((x) => x.data as T);
  }
  async delete(col: string, id: string) {
    await this.ready;
    await this.pool.query('DELETE FROM agente_docs WHERE col=$1 AND id=$2', [col, id]);
  }
  async close() {
    await this.pool.end();
  }
}

export function openDb(url: string | undefined): Db {
  if (!url || url === 'memory') return new MemoryDb();
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return new PgDb(url);
  return new FileDb(url.replace(/^file:/, ''));
}
