# 🤠 Lookout

**Watch the ranch's databases live.** A standalone TypeScript + Bun webapp: the ranch
dashboard's UI, deforked and given a backend that streams database changes over a
websocket in real time.

## What it is

- **Frontend:** Svelte 5 + Vite + Tailwind (deforked from the ranch dashboard —
  copied once, then made fully ours: own repo, no upstream remote, no fork relationship).
- **Backend:** Bun (`server/`) — serves the built frontend, polls the database, and
  pushes `insert` / `update` / `delete` events over `/ws`.
- **Detection:** poll-based diffing (`LOOKOUT_POLL_MS`, default 1000ms) over the
  websocket push transport. Per-table `rowid → hash` tracking; trivial to add tables.

## Quick start

```sh
bun install
bun run build        # vite build -> dist/
bun server/index.ts  # serves :25220, streams $LOOKOUT_DB
```

Open http://localhost:25220/#/lookout — the **Lookout** nav item.

## Config (env)

| Var | Default | What |
|---|---|---|
| `LOOKOUT_PORT` | `25220` | HTTP + websocket port |
| `LOOKOUT_DB` | `/home/toxic/.local/share/llama-swap/store.db` | SQLite file to watch (herd's live activity + cache) |
| `LOOKOUT_TABLES` | `activity,cache` | Comma-separated tables to stream |
| `LOOKOUT_POLL_MS` | `1000` | Poll interval |
| `LOOKOUT_SNAPSHOT_LIMIT` | `50` | Rows per snapshot |

## Protocol

- `GET /api/tables` → `{ db, tables: [{ name, columns, pkColumn, count }], pollMs }`
- `GET /api/snapshot/:table?limit=` → `{ table, rows }`
- `GET /api/health` → `{ ok, db, clients }`
- `WS /ws` → server pushes `{ type: "tables" }`, `{ type: "snapshot", table, rows }`,
  `{ type: "insert"|"update", table, row }`, `{ type: "delete", table, rid }`;
  client may send `{ type: "snapshot", table }` to re-pull.

## Layout

```
lookout/
  server/          Bun backend (index.ts, watcher.ts) — no Python, ever
  src/routes/     Svelte routes; LiveDb.svelte is the new live-stream view
  dist/           vite build output (served by the backend; gitignored)
```

## Name

A lookout watches over the ranch. Fits right next to herd, flock, roundup, and the remuda.
