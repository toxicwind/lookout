import { Database } from "bun:sqlite";

export interface TableInfo {
  name: string;
  columns: string[];
  pkColumn: string | null;
  count: number;
}

export type DbEvent =
  | { type: "tables"; tables: TableInfo[] }
  | { type: "snapshot"; table: string; rows: Record<string, unknown>[] }
  | { type: "insert"; table: string; row: Record<string, unknown> }
  | { type: "update"; table: string; row: Record<string, unknown> }
  | { type: "delete"; table: string; rid: number };

export interface WatcherOptions {
  dbPath: string;
  tables: string[];
  pollMs: number;
  snapshotLimit: number;
  onEvent: (ev: DbEvent) => void;
  onError?: (err: unknown) => void;
}

function hashRow(row: Record<string, unknown>): string {
  const s = JSON.stringify(row);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

/** Polls SQLite tables and emits insert/update/delete events on change. */
export class DbWatcher {
  private db: Database;
  private timer: Timer | null = null;
  private state = new Map<string, Map<number, string>>(); // table -> rid -> hash
  private running = false;

  constructor(private opts: WatcherOptions) {
    this.db = new Database(opts.dbPath, { readonly: true });
  }

  tables(): TableInfo[] {
    const out: TableInfo[] = [];
    for (const t of this.opts.tables) {
      try {
        const cols = this.db
          .query(`PRAGMA table_info(${quoteIdent(t)})`)
          .all() as { name: string; pk: number }[];
        if (cols.length === 0) continue;
        const pk = cols.find((c) => c.pk === 1);
        const count = (
          this.db.query(`SELECT COUNT(*) AS n FROM ${quoteIdent(t)}`).get() as { n: number }
        ).n;
        out.push({ name: t, columns: cols.map((c) => c.name), pkColumn: pk?.name ?? null, count });
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
    return out;
  }

  snapshot(table: string, limit?: number): Record<string, unknown>[] {
    const n = limit ?? this.opts.snapshotLimit;
    return this.db
      .query(`SELECT rowid AS _rid, * FROM ${quoteIdent(table)} ORDER BY _rid DESC LIMIT ?`)
      .all(n) as Record<string, unknown>[];
  }

  /** Full resync: compare current rows against baseline, emit events on change. */
  private poll(silent = false) {
    const emit = silent ? () => {} : this.opts.onEvent;
    for (const t of this.opts.tables) {
      try {
        const rows = this.db
          .query(`SELECT rowid AS _rid, * FROM ${quoteIdent(t)} ORDER BY _rid ASC`)
          .all() as (Record<string, unknown> & { _rid: number })[];
        const prev = this.state.get(t) ?? new Map<number, string>();
        const next = new Map<number, string>();
        for (const row of rows) {
          const rid = row._rid;
          const h = hashRow(row);
          next.set(rid, h);
          const old = prev.get(rid);
          if (old === undefined) emit({ type: "insert", table: t, row });
          else if (old !== h) emit({ type: "update", table: t, row });
        }
        for (const rid of prev.keys()) {
          if (!next.has(rid)) emit({ type: "delete", table: t, rid });
        }
        this.state.set(t, next);
      } catch (err) {
        this.opts.onError?.(err);
      }
    }
  }

  /** Prime baseline silently, then start emitting on change. */
  start() {
    if (this.running) return;
    this.running = true;
    this.poll(true);
    this.timer = setInterval(() => this.poll(), this.opts.pollMs);
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.db.close();
  }
}
