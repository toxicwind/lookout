import { DbWatcher, type DbEvent } from "./watcher";

const PORT = Number(process.env.LOOKOUT_PORT ?? process.env.PORT ?? 25220);
const DB_PATH = process.env.LOOKOUT_DB ?? "/home/toxic/.local/share/llama-swap/store.db";
const TABLES = (process.env.LOOKOUT_TABLES ?? "activity,cache")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const POLL_MS = Number(process.env.LOOKOUT_POLL_MS ?? 1000);
const SNAPSHOT_LIMIT = Number(process.env.LOOKOUT_SNAPSHOT_LIMIT ?? 50);

const DIST = new URL("../dist/", import.meta.url).pathname.replace(/\/$/, "");

const clients = new Set<any>();

function broadcast(ev: DbEvent) {
  const msg = JSON.stringify(ev);
  for (const ws of clients) {
    try {
      ws.send(msg);
    } catch {
      /* drop dead sockets on next close */
    }
  }
}

const watcher = new DbWatcher({
  dbPath: DB_PATH,
  tables: TABLES,
  pollMs: POLL_MS,
  snapshotLimit: SNAPSHOT_LIMIT,
  onEvent: broadcast,
  onError: (err) => console.error("[lookout] watcher error:", err),
});
watcher.start();
console.log(`[lookout] watching ${DB_PATH} :: ${TABLES.join(", ")} every ${POLL_MS}ms`);

const server = Bun.serve({
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);

    if (url.pathname === "/ws") {
      const ok = srv.upgrade(req);
      return ok ? undefined as unknown as Response : new Response("ws upgrade failed", { status: 400 });
    }

    if (url.pathname === "/api/tables") {
      return Response.json({ db: DB_PATH, tables: watcher.tables(), pollMs: POLL_MS });
    }

    if (url.pathname.startsWith("/api/snapshot/")) {
      const table = decodeURIComponent(url.pathname.slice("/api/snapshot/".length));
      const limit = Number(url.searchParams.get("limit") ?? SNAPSHOT_LIMIT);
      try {
        return Response.json({ table, rows: watcher.snapshot(table, limit) });
      } catch (err) {
        return Response.json({ error: String(err) }, { status: 400 });
      }
    }

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, db: DB_PATH, clients: clients.size });
    }

    // Static: dist/; SPA fallback to index.html.
    let filePath = DIST + url.pathname;
    if (url.pathname === "/") filePath = DIST + "/index.html";
    let res: Response | null = null;
    try {
      const f = Bun.file(filePath);
      if (await f.exists()) res = new Response(f);
    } catch {
      /* fall through to index */
    }
    if (!res && !url.pathname.startsWith("/api/")) {
      const index = Bun.file(DIST + "/index.html");
      if (await index.exists()) res = new Response(index);
    }
    return res ?? new Response("not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      clients.add(ws);
      ws.send(JSON.stringify({ type: "tables", tables: watcher.tables() }));
      for (const t of TABLES) {
        try {
          ws.send(JSON.stringify({ type: "snapshot", table: t, rows: watcher.snapshot(t) }));
        } catch (err) {
          ws.send(JSON.stringify({ type: "error", error: String(err) }));
        }
      }
    },
    message(ws, message) {
      // Client -> server: { type: "snapshot", table } to re-pull.
      try {
        const msg = JSON.parse(String(message));
        if (msg?.type === "snapshot" && typeof msg.table === "string") {
          ws.send(JSON.stringify({ type: "snapshot", table: msg.table, rows: watcher.snapshot(msg.table) }));
        }
      } catch {
        /* ignore malformed */
      }
    },
    close(ws) {
      clients.delete(ws);
    },
  },
});

console.log(`[lookout] listening on :${server.port} (db=${DB_PATH})`);
