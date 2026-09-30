<script lang="ts">
  import { onMount, onDestroy, tick } from "svelte";
  import { Pause, Play, Trash2, RefreshCw, Database, Radio, CircleDot } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import * as Card from "$lib/components/ui/card/index.js";
  import { Tabs, TabsList, TabsTrigger } from "$lib/components/ui/tabs/index.js";

  interface TableInfo {
    name: string;
    columns: string[];
    pkColumn: string | null;
    count: number;
  }
  interface StreamEvent {
    seq: number;
    at: number;
    type: "snapshot" | "insert" | "update" | "delete";
    table: string;
    row?: Record<string, unknown>;
    rid?: number;
  }

  let tables = $state<TableInfo[]>([]);
  let dbPath = $state("");
  let pollMs = $state(1000);
  let activeTable = $state("");
  let events = $state<StreamEvent[]>([]);
  let snapshots = $state<Record<string, Record<string, unknown>[]>>({});
  let connected = $state(false);
  let paused = $state(false);
  let autoScroll = $state(true);
  let evps = $state(0);

  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  let recentTs: number[] = [];
  let feedEl: HTMLElement | null = null;
  let shouldStick = true;

  const MAX_EVENTS = 500;

  function wsUrl(): string {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${location.host}/ws`;
  }

  function trackRate() {
    const now = Date.now();
    recentTs.push(now);
    recentTs = recentTs.filter((t) => now - t < 5000);
    evps = Math.round((recentTs.length / 5) * 10) / 10;
  }

  function pushEvent(type: StreamEvent["type"], table: string, row?: Record<string, unknown>, rid?: number) {
    if (paused && type !== "snapshot") return;
    events = [{ seq: ++seq, at: Date.now(), type, table, row, rid }, ...events].slice(0, MAX_EVENTS);
    trackRate();
    if (type === "insert" || type === "update") {
      const snap = snapshots[table] ?? [];
      const key = row?._rid as number | undefined;
      const idx = snap.findIndex((r) => r._rid === key);
      const next = idx >= 0 ? snap.map((r, i) => (i === idx ? row! : r)) : [row!, ...snap];
      snapshots = { ...snapshots, [table]: next.slice(0, 100) };
    } else if (type === "delete") {
      snapshots = { ...snapshots, [table]: (snapshots[table] ?? []).filter((r) => r._rid !== rid) };
    }
  }

  function connect() {
    if (ws) ws.close();
    const sock = new WebSocket(wsUrl());
    ws = sock;
    sock.onopen = () => {
      connected = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    };
    sock.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (ev.type === "tables") {
          tables = ev.tables;
          if (!activeTable && tables.length > 0) activeTable = tables[0].name;
        } else if (ev.type === "snapshot") {
          snapshots = { ...snapshots, [ev.table]: ev.rows };
          pushEvent("snapshot", ev.table);
        } else if (ev.type === "insert" || ev.type === "update") {
          pushEvent(ev.type, ev.table, ev.row);
        } else if (ev.type === "delete") {
          pushEvent("delete", ev.table, undefined, ev.rid);
        }
      } catch (e) {
        console.error("lookout: bad ws message", e);
      }
    };
    sock.onclose = () => {
      connected = false;
      ws = null;
      reconnectTimer = setTimeout(connect, 2000);
    };
    sock.onerror = () => sock.close();
  }

  async function loadMeta() {
    try {
      const r = await fetch("/api/tables");
      const j = await r.json();
      dbPath = j.db ?? "";
      pollMs = j.pollMs ?? 1000;
      tables = j.tables ?? [];
      if (!activeTable && tables.length > 0) activeTable = tables[0].name;
    } catch (e) {
      console.error("lookout: /api/tables failed", e);
    }
  }

  function resnapshot() {
    ws?.send(JSON.stringify({ type: "snapshot", table: activeTable }));
  }

  function fmtVal(v: unknown): string {
    if (v === null || v === undefined) return "—";
    if (typeof v === "string" && v.length > 80) return v.slice(0, 80) + "…";
    if (v instanceof Uint8Array) return `<${v.length} bytes>`;
    return String(v);
  }

  function fmtTime(ts: number): string {
    return new Date(ts).toLocaleTimeString();
  }

  $effect(() => {
    // auto-scroll the feed when new events arrive and we're stuck to bottom
    void events.length;
    if (autoScroll && shouldStick && feedEl) {
      tick().then(() => { if (feedEl) feedEl.scrollTop = 0; });
    }
  });

  onMount(() => { loadMeta(); connect(); });
  onDestroy(() => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  });

  const activeInfo = $derived(tables.find((t) => t.name === activeTable));
  const activeRows = $derived(snapshots[activeTable] ?? []);
  const tableEvents = $derived(events.filter((e) => !activeTable || e.table === activeTable));
</script>

<div class="flex h-full flex-col gap-4 p-4">
  <div class="flex flex-wrap items-center gap-3">
    <div class="flex items-center gap-2">
      <Database class="size-5" />
      <h1 class="text-lg font-semibold">Lookout</h1>
      <span class="text-muted-foreground text-sm">live database stream</span>
    </div>
    <div class="flex items-center gap-2 text-xs">
      <span class="inline-flex items-center gap-1.5 rounded-full border px-2 py-1">
        <CircleDot class={connected ? "size-3 text-green-500" : "size-3 text-red-500"} />
        {connected ? "connected" : "reconnecting…"}
      </span>
      <span class="text-muted-foreground font-mono">{dbPath}</span>
      <span class="text-muted-foreground">poll {pollMs}ms · {evps} ev/s</span>
    </div>
    <div class="ml-auto flex items-center gap-2">
      <Button variant="outline" size="sm" onclick={() => (paused = !paused)}>
        {#if paused}<Play class="size-4" /> Resume{:else}<Pause class="size-4" /> Pause{/if}
      </Button>
      <Button variant="outline" size="sm" onclick={() => (events = [])}>
        <Trash2 class="size-4" /> Clear
      </Button>
      <Button variant="outline" size="sm" onclick={resnapshot}>
        <RefreshCw class="size-4" /> Snapshot
      </Button>
      <label class="flex items-center gap-1.5 text-xs">
        <input type="checkbox" bind:checked={autoScroll} class="accent-current" /> follow
      </label>
    </div>
  </div>

  {#if tables.length > 0}
    <Tabs value={activeTable} onValueChange={(v) => (activeTable = v ?? "")}>
      <TabsList>
        {#each tables as t}
          <TabsTrigger value={t.name}>{t.name} <span class="text-muted-foreground ml-1">({t.count})</span></TabsTrigger>
        {/each}
      </TabsList>
    </Tabs>
  {/if}

  <div class="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
    <Card.Root class="flex min-h-0 flex-col">
      <Card.Header class="pb-2">
        <Card.Title class="flex items-center gap-2 text-sm">
          <Radio class="size-4" /> Event stream
          {#if activeInfo}<span class="text-muted-foreground font-normal">{activeTable}</span>{/if}
        </Card.Title>
      </Card.Header>
      <Card.Content class="min-h-0 flex-1 overflow-hidden p-0">
        <div
          bind:this={feedEl}
          onscroll={(e) => { shouldStick = (e.currentTarget as HTMLElement).scrollTop < 40; }}
          class="h-full overflow-y-auto px-4 pb-4 font-mono text-xs"
        >
          {#if tableEvents.length === 0}
            <p class="text-muted-foreground py-8 text-center font-sans text-sm">
              {connected ? "Waiting for database changes…" : "Connecting to the stream…"}
            </p>
          {/if}
          {#each tableEvents as e (e.seq)}
            <div class="border-border/50 flex gap-2 border-b py-1.5">
              <span class="text-muted-foreground w-20 shrink-0">{fmtTime(e.at)}</span>
              {#if e.type === "insert"}
                <span class="w-14 shrink-0 font-bold text-green-600">INSERT</span>
              {:else if e.type === "update"}
                <span class="w-14 shrink-0 font-bold text-amber-600">UPDATE</span>
              {:else if e.type === "delete"}
                <span class="w-14 shrink-0 font-bold text-red-600">DELETE</span>
              {:else}
                <span class="text-muted-foreground w-14 shrink-0">SNAP</span>
              {/if}
              <span class="break-all">
                {#if e.row}
                  {Object.entries(e.row)
                    .filter(([k]) => k !== "_rid" && k !== "metadata_json")
                    .map(([k, v]) => `${k}=${fmtVal(v)}`)
                    .join(" ")}
                {:else if e.rid !== undefined}
                  rid={e.rid}
                {:else}
                  snapshot received
                {/if}
              </span>
            </div>
          {/each}
        </div>
      </Card.Content>
    </Card.Root>

    <Card.Root class="flex min-h-0 flex-col">
      <Card.Header class="pb-2">
        <Card.Title class="text-sm">Latest rows <span class="text-muted-foreground font-normal">— {activeTable}</span></Card.Title>
      </Card.Header>
      <Card.Content class="min-h-0 flex-1 overflow-auto p-0">
        {#if activeInfo}
          <table class="w-full font-mono text-xs">
            <thead class="bg-muted/50 sticky top-0">
              <tr>
                {#each activeInfo.columns.slice(0, 6) as c}
                  <th class="px-2 py-1.5 text-left font-semibold">{c}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each activeRows.slice(0, 60) as r (r._rid)}
                <tr class="border-border/50 border-t">
                  {#each activeInfo.columns.slice(0, 6) as c}
                    <td class="max-w-48 truncate px-2 py-1" title={fmtVal(r[c])}>{fmtVal(r[c])}</td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </Card.Content>
    </Card.Root>
  </div>
</div>
