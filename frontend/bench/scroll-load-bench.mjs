// Scroll-load benchmark harness.
//
// Attaches to a RUNNING PixlStash desktop app over CDP (the Electron remote
// debugging port), reloads the picture grid, scrolls it top-to-bottom at a
// fixed pace, and records what scroll-loading a large library costs:
//
//   - wall time: reload -> grid scroller exists -> descent done -> network quiet
//   - main-thread time: Performance.getMetrics deltas (scripts / tasks /
//     layout / style recalc) across the run
//   - long tasks (>50 ms) observed by an injected PerformanceObserver
//   - network: /pictures/stream query count+elapsed, /pictures/thumbnails/*
//     count+bytes, /pictures/count
//   - a CDP CPU profile (the "profile" a reviewer can open in DevTools)
//
// One run == one page reload + one scripted descent. Run the harness against
// each build (before/after), then `node bench/compare.mjs` for the table.
// See README.md in this folder for the full before/after recipe.
//
// Usage:
//   node bench/scroll-load-bench.mjs [options]
//     --port=<n>        Electron remote-debugging port (default 9223)
//     --variant=<name>  label for this build (default: git describe)
//     --runs=<n>        measured runs per invocation (default 3)
//     --rows=<n>        descend through the first n rows only (default 6000;
//                       0 = all). The grid's own background stream still
//                       materialises the whole library either way — that is
//                       the app's load behaviour, and the PR's target.
//     --segment-rows=<n>  measure the run in segments of n rows: every n
//                       rows descended, a snapshot of main-thread / long-task
//                       / network deltas is recorded (default 3000 = "3
//                       jumps, measure, 3 more jumps" with --jump-rows=1000).
//     --jump-rows=<n>   rows per jump in jump mode (default 1000): jump n
//                       rows, wait until the new window's images have
//                       loaded, jump again. 0 = continuous mode (one
//                       viewport-height step per --pace ms).
//     --jump-settle-ms=<n>  per-jump cap waiting for images to load
//                       (default 20000)
//     --pace=<ms>       continuous-mode delay between steps (default 200;
//                       keep it the same across variants)
//     --settle=<ms>     network-quiet window that ends a run (default 5000)
//     --max-wait=<ms>   per-run cap (default 300000)
//     --out=<dir>       results folder (default bench-results)
//     --no-cpu-profile   skip the .cpuprofile capture
//     --list             only list the page targets found, then exit
//
// Zero dependencies: talks raw CDP over Node's built-in WebSocket.

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- CLI ----

function parseArgs(argv) {
  const opts = {
    port: 9223,
    variant: null,
    runs: 1,
    rows: 6000,
    segmentRows: 3000,
    jumpRows: 1000,
    jumpSettleMs: 20000,
    pace: 200,
    settle: 5000,
    maxWait: 300000,
    out: join(here, "..", "bench-results"),
    cpuProfile: true,
    list: false,
  };
  const VALUE_FLAGS = new Set(["port", "variant", "runs", "rows", "segment-rows", "jump-rows", "jump-settle-ms", "pace", "settle", "max-wait", "out"]);
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let value = null;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    const name = arg.replace(/^--/, "");
    if (VALUE_FLAGS.has(name) && value === null && argv[i + 1] !== undefined) {
      value = argv[++i];
    }
    switch (name) {
      case "port": opts.port = Number(value); break;
      case "variant": opts.variant = value; break;
      case "runs": opts.runs = Number(value); break;
      case "rows": opts.rows = Number(value); break;
      case "segment-rows": opts.segmentRows = Number(value); break;
      case "jump-rows": opts.jumpRows = Number(value); break;
      case "jump-settle-ms": opts.jumpSettleMs = Number(value); break;
      case "pace": opts.pace = Number(value); break;
      case "settle": opts.settle = Number(value); break;
      case "max-wait": opts.maxWait = Number(value); break;
      case "out": opts.out = value; break;
      case "no-cpu-profile": opts.cpuProfile = false; break;
      case "list": opts.list = true; break;
      default: throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function gitInfo() {
  const run = (cmd) => {
    try {
      return execSync(cmd, { cwd: join(here, ".."), stdio: ["ignore", "pipe", "ignore"] })
        .toString().trim();
    } catch {
      return null;
    }
  };
  return {
    head: run("git rev-parse --short HEAD"),
    branch: run("git rev-parse --abbrev-ref HEAD"),
    // Only the frontend source matters for the variant label.
    dirty: run("git status --porcelain -- src") !== "",
  };
}

// ------------------------------------------------------------- CDP --------

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`${msg.error.message} (${entry.method})`));
        else entry.resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) for (const h of [...handlers]) h(msg.params);
      }
    };
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = (ev) => reject(new Error(`websocket error: ${ev.message || ev.type}`));
      setTimeout(() => reject(new Error(`connect timeout: ${wsUrl}`)), 10000).unref?.();
    });
    return new Cdp(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 60000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
        method,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
  }

  close() {
    try { this.ws.close(); } catch { /* already gone */ }
  }
}

async function listTargets(port) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/json/list`);
  } catch {
    throw new Error(
      `nothing listening on 127.0.0.1:${port}. Launch the app with the bench ` +
      `launcher (start-desktop-bench.cmd, which adds --remote-debugging-port=${port}).`
    );
  }
  if (!res.ok) throw new Error(`CDP endpoint answered HTTP ${res.status}`);
  const targets = await res.json();
  return targets.filter(
    (t) => t.type === "page" && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(t.url || "")
  );
}

async function evaluateJson(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error(`page evaluate failed: ${JSON.stringify(r.exceptionDetails)}`);
  }
  return r.result.value;
}

// ------------------------------------------------------- measurement -------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LONG_TASK_OBSERVER = `
  window.__benchLongTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__benchLongTasks.push({ start: e.startTime, duration: e.duration });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch (e) { /* observer unavailable: long-task metric stays empty */ }
`;

const SCROLLER_PROBE = `
  (() => {
    const el = document.querySelector(".grid-scroll-wrapper");
    if (!el) return null;
    return { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight,
             width: el.clientWidth, dpr: window.devicePixelRatio,
             vw: window.innerWidth, vh: window.innerHeight };
  })()
`;

const SCROLL_STEP = `
  (() => {
    const el = document.querySelector(".grid-scroll-wrapper");
    if (!el) return null;
    el.scrollTop = el.scrollTop + Math.max(64, Math.floor(el.clientHeight));
    return { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight };
  })()
`;

// Identity of the currently rendered image window: count + first/last src.
// Changes when the virtual window moves to new cards.
const IMG_SIGNATURE = `
  (() => {
    const imgs = document.querySelectorAll(".grid-scroll-wrapper img");
    return imgs.length + ":" + (imgs[0] && imgs[0].src) + ":" + (imgs[imgs.length - 1] && imgs[imgs.length - 1].src);
  })()
`;

function classify(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return "other"; }
  if (path.endsWith("/pictures/stream")) return "stream";
  if (path.endsWith("/pictures/count")) return "count";
  if (path.includes("/pictures/thumbnails/")) return "thumbnail";
  return "other";
}

// The grid's own stream query, minus the paging params, asked of the count
// endpoint through the page (same origin, cookies included).
async function countRows(cdp, streamUrl) {
  if (!streamUrl) return null;
  const u = new URL(streamUrl);
  const q = u.searchParams;
  q.delete("offset");
  q.delete("batch_limit");
  const qs = q.toString();
  const url = u.origin + u.pathname.replace(/stream$/, "count") + (qs ? "?" + qs : "");
  return evaluateJson(
    cdp,
    `fetch(${JSON.stringify(url)}, { credentials: "same-origin" })
       .then((r) => r.json()).then((b) => (b && typeof b.count === "number" ? b.count : null))
       .catch(() => null)`,
  );
}

async function runOnce(cdp, opts, label, runIndex) {
  const T0 = Date.now();
  const net = { stream: [], thumbnail: [], count: [], other: [] };
  const kindById = new Map();
  const byRequestId = new Map();
  let lastClassifiedWall = 0;
  let quiet = false;
  let quietTimer = null;
  let streamSeen = false;
  let loadFired = false;

  const onLoadFired = () => { loadFired = true; };
  cdp.on("Page.loadEventFired", onLoadFired);

  const noteRequest = (kind) => {
    if (kind === "stream") streamSeen = true;
    // Only grid traffic keeps a run "alive": background app polling must not
    // hold the quiet window open forever.
    if (kind === "other") return;
    lastClassifiedWall = Date.now();
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => { quiet = true; }, opts.settle);
  };

  cdp.on("Network.requestWillBeSent", (p) => {
    const kind = classify(p.request.url);
    kindById.set(p.requestId, kind);
    noteRequest(kind);
    if (kind === "other") return; // counted, not tracked in detail
    net[kind].push({
      requestId: p.requestId,
      url: p.request.url,
      sentWallMs: Date.now() - T0,
      sentCdpTs: p.timestamp,
      responseWallMs: null,
      elapsedMs: null,
      bytes: null,
    });
    byRequestId.set(p.requestId, net[kind][net[kind].length - 1]);
  });
  cdp.on("Network.responseReceived", (p) => {
    const kind = kindById.get(p.requestId);
    if (!kind || kind === "other") return;
    const entry = byRequestId.get(p.requestId);
    if (entry) {
      entry.responseWallMs = Date.now() - T0;
      if (entry.sentCdpTs != null) entry.elapsedMs = (p.timestamp - entry.sentCdpTs) * 1000;
      entry.bytes = p.response.encodedDataLength ?? null;
    }
  });
  cdp.on("Network.loadingFinished", (p) => {
    const kind = kindById.get(p.requestId);
    if (!kind || kind === "other") return;
    const entry = byRequestId.get(p.requestId);
    if (entry) {
      entry.bytes = p.encodedDataLength ?? entry.bytes;
      if (entry.sentCdpTs != null && entry.elapsedMs == null) {
        entry.elapsedMs = (p.timestamp - entry.sentCdpTs) * 1000;
      }
    }
  });

  // Clean reload of the grid. The main-thread counters reset per navigation,
  // so the Performance baseline is taken AFTER the reload settles, not before.
  loadFired = false;
  await cdp.send("Page.reload", { ignoreCache: true });

  // Wait for the new document's load event, then for the grid scroller to
  // exist (the app re-auths from the seeded session cookie and lands on the
  // grid; give it a moment).
  const loadDeadline = Date.now() + 60000;
  while (!loadFired && Date.now() < loadDeadline) await sleep(50);
  const loadEventMs = loadFired ? Date.now() - T0 : null;
  let gridReadyMs = null;
  const gridReadyDeadline = Date.now() + 60000;
  while (Date.now() < gridReadyDeadline) {
    const probe = await evaluateJson(cdp, SCROLLER_PROBE).catch(() => null);
    if (probe) { gridReadyMs = Date.now() - T0; break; }
    await sleep(100);
  }
  if (gridReadyMs == null) {
    throw new Error(
      "no .grid-scroll-wrapper appeared within 60 s of reload. Open the picture " +
      "grid in the app window (not the setup/library-recovery page) and retry."
    );
  }

  // Baseline the main-thread counters on the fresh document, just before any
  // grid work of this run lands.
  const perfBefore = await cdp.send("Performance.getMetrics");
  if (opts.cpuProfile) await cdp.send("Profiler.start");

  // Segment snapshots: the "3 jumps, measure, 3 more jumps" boundary. Every
  // --segment-rows rows descended, capture main-thread + long-task + network
  // deltas since the previous boundary, so a run shows how the cost evolves
  // as the grid grows instead of one blended number.
  const segmentSnapshots = [];
  const metricVal = (snap, name) => {
    const m = (snap.metrics || []).find((x) => x.name === name);
    return m ? m.value * 1000 : 0;
  };
  let prevMain = {
    scriptsMs: metricVal(perfBefore, "ScriptDuration"),
    taskMs: metricVal(perfBefore, "TaskDuration"),
    layoutMs: metricVal(perfBefore, "LayoutDuration"),
    recalcStyleMs: metricVal(perfBefore, "RecalcStyleDuration"),
  };
  let prevLong = { count: 0, totalMs: 0 };
  let prevNet = { thumbs: 0, bytes: 0, streams: 0 };
  const takeSegmentSnapshot = async (rowsReached) => {
    const perf = await cdp.send("Performance.getMetrics");
    const curMain = {
      scriptsMs: metricVal(perf, "ScriptDuration"),
      taskMs: metricVal(perf, "TaskDuration"),
      layoutMs: metricVal(perf, "LayoutDuration"),
      recalcStyleMs: metricVal(perf, "RecalcStyleDuration"),
    };
    const longTasks = await evaluateJson(cdp, "window.__benchLongTasks || []").catch(() => []);
    const curLong = {
      count: (longTasks || []).length,
      totalMs: (longTasks || []).reduce((s, t) => s + (t.duration || 0), 0),
    };
    const curNet = {
      thumbs: net.thumbnail.length,
      bytes: net.thumbnail.reduce((s, e) => s + (e.bytes || 0), 0),
      streams: net.stream.length,
    };
    segmentSnapshots.push({
      rows: rowsReached,
      wallMs: Date.now() - T0,
      scriptsMs: curMain.scriptsMs - prevMain.scriptsMs,
      taskMs: curMain.taskMs - prevMain.taskMs,
      layoutMs: curMain.layoutMs - prevMain.layoutMs,
      recalcStyleMs: curMain.recalcStyleMs - prevMain.recalcStyleMs,
      longTaskCount: curLong.count - prevLong.count,
      longTaskTotalMs: curLong.totalMs - prevLong.totalMs,
      thumbnailCount: curNet.thumbs - prevNet.thumbs,
      thumbnailBytes: curNet.bytes - prevNet.bytes,
      streamCount: curNet.streams - prevNet.streams,
    });
    prevMain = curMain;
    prevLong = curLong;
    prevNet = curNet;
  };

  // Start the descent from the top, whatever scroll restoration did.
  await evaluateJson(
    cdp,
    `(() => { try { history.scrollRestoration = "manual"; } catch {}
       const el = document.querySelector(".grid-scroll-wrapper");
       if (el) el.scrollTop = 0;
       return true; })()`,
  ).catch(() => {});

  // ── Descent ──────────────────────────────────────────────────────────────
  // Two modes:
  //   jump mode (--jump-rows=N, default): jump N rows, wait until the images
  //     of the new window have actually loaded, jump again — a realistic
  //     PageDown-ish scroll-load where every stop's thumbnails resolve.
  //   continuous mode (--jump-rows=0): one viewport-height step per --pace ms.
  // Either way the grid's own background stream materialises the whole library
  // during load; that is the app's behaviour and the PR's target, and it runs
  // regardless of how the descent is driven.
  const descentStartMs = Date.now() - T0;
  let lastHeight = -1;
  let stableChecks = 0;
  let atBottom = false;
  let totalRows = null;
  let rowsAskedFor = false;
  let coveredRows = 0;
  let jumps = 0;
  let jumpCapHits = 0;
  const descentDeadline = Date.now() + opts.maxWait;

  const askRowCount = () => {
    if (rowsAskedFor || !streamSeen) return;
    rowsAskedFor = true;
    countRows(cdp, net.stream[0]?.url)
      .then((n) => { if (n) totalRows = n; })
      .catch(() => {});
  };

  if (opts.jumpRows > 0) {
    // Jump mode needs the row count first, to turn rows into pixels. The count
    // query goes out with the grid's first load; give it a minute.
    const rowsDeadline = Date.now() + 60000;
    while (totalRows == null && Date.now() < rowsDeadline) {
      askRowCount();
      await sleep(100);
    }
    const targetRows =
      opts.rows > 0 && totalRows ? Math.min(opts.rows, totalRows) : Infinity;
    while (Date.now() < descentDeadline) {
      const probe = await evaluateJson(cdp, SCROLLER_PROBE).catch(() => null);
      if (!probe) { await sleep(100); continue; }
      lastHeight = probe.height;
      atBottom = probe.top + probe.view >= probe.height - 2;
      const descended = totalRows ? Math.floor((probe.top / probe.height) * totalRows) : 0;
      if (
        (targetRows !== Infinity && descended >= targetRows) ||
        (targetRows === Infinity && atBottom)
      ) break;
      const rowPx = totalRows && probe.height > 0 ? probe.height / totalRows : probe.view;
      const jumpPx = Math.max(probe.view, Math.round(opts.jumpRows * rowPx));
      const sigBefore = await evaluateJson(cdp, IMG_SIGNATURE).catch(() => "");
      await evaluateJson(
        cdp,
        `(() => { const el = document.querySelector(".grid-scroll-wrapper");
           if (el) el.scrollTop = el.scrollTop + ${jumpPx};
           return el ? el.scrollTop : -1; })()`,
      ).catch(() => null);
      jumps += 1;
      // Wait until every img in the scroller is complete AND the window has
      // actually moved (or the grid bottom is reached), or the settle cap hits.
      const waited = await evaluateJson(
        cdp,
        `new Promise((resolve) => {
           const t0 = performance.now();
           const cap = ${opts.jumpSettleMs};
           const sigBefore = ${JSON.stringify(sigBefore || "")};
           const tick = () => {
             const imgs = document.querySelectorAll(".grid-scroll-wrapper img");
             let pending = 0;
             for (const im of imgs) if (!im.complete) pending++;
             const el = document.querySelector(".grid-scroll-wrapper");
             const bottom = el ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : true;
             const sig = imgs.length + ":" + (imgs[0] && imgs[0].src) + ":" + (imgs[imgs.length - 1] && imgs[imgs.length - 1].src);
             if ((pending === 0 && (sig !== sigBefore || bottom)) || performance.now() - t0 > cap) {
               resolve({ pending, moved: sig !== sigBefore, bottom, waited: performance.now() - t0 });
               return;
             }
             setTimeout(tick, 100);
           };
           tick();
         })`,
      ).catch(() => null);
      if (!waited || waited.pending > 0) jumpCapHits += 1;
      // Segment boundary: every --segment-rows rows descended, measure the
      // segment ("3 jumps, measure, 3 more jumps").
      if (opts.segmentRows > 0 && totalRows) {
        const p2 = await evaluateJson(cdp, SCROLLER_PROBE).catch(() => null);
        if (p2 && p2.height > 0) {
          const rowsNow = Math.min(
            totalRows,
            Math.floor(((p2.top + p2.view) / p2.height) * totalRows),
          );
          const due = Math.floor(rowsNow / opts.segmentRows);
          while (segmentSnapshots.length < due) {
            await takeSegmentSnapshot((segmentSnapshots.length + 1) * opts.segmentRows);
          }
        }
      }
    }
    const probe = await evaluateJson(cdp, SCROLLER_PROBE).catch(() => null);
    if (probe && totalRows) coveredRows = Math.min(totalRows, Math.floor((probe.top / probe.height) * totalRows));
  } else {
    // Continuous mode: one viewport-height step per --pace ms. It may only
    // finish once the grid really streamed (streamSeen) AND the target is
    // reached — the pre-count scroller is viewport-tall and would otherwise
    // read as "at the bottom" before a single row has loaded.
    while (Date.now() < descentDeadline) {
      const step = await evaluateJson(cdp, SCROLL_STEP).catch(() => null);
      if (step) {
        atBottom = step.top + step.view >= step.height - 2;
        if (step.height === lastHeight) stableChecks += 1;
        else stableChecks = 0;
        lastHeight = step.height;
        askRowCount();
        if (totalRows && step.height > 0) {
          coveredRows = Math.min(
            totalRows,
            Math.floor(((step.top + step.view) / step.height) * totalRows),
          );
        }
      } else {
        stableChecks += 1; // page mid-reload: not progress
      }
      const target = opts.rows > 0 && totalRows ? Math.min(opts.rows, totalRows) : Infinity;
      const rowDone = totalRows != null && coveredRows >= target;
      const bottomDone = atBottom && stableChecks >= 3 && streamSeen;
      if (opts.segmentRows > 0 && totalRows) {
        const due = Math.floor(coveredRows / opts.segmentRows);
        while (segmentSnapshots.length < due) {
          await takeSegmentSnapshot((segmentSnapshots.length + 1) * opts.segmentRows);
        }
      }
      if (rowDone || (target === Infinity && bottomDone)) break;
      await sleep(opts.pace);
    }
  }
  const descentEndMs = Date.now() - T0;

  // Quiet phase: wait for the grid traffic to go idle (thumbnail fetches
  // trailing the descent), bounded by the remaining cap.
  const quietDeadline = Date.now() + opts.maxWait;
  while (!quiet && Date.now() < quietDeadline) await sleep(100);
  if (quietTimer) clearTimeout(quietTimer);
  const quietMs = quiet ? Date.now() - T0 : null;

  // Collect.
  const perfAfter = await cdp.send("Performance.getMetrics");
  const main = {
    scriptsMs: null, taskMs: null, layoutMs: null, recalcStyleMs: null,
    jsHeapUsedDeltaBytes: null, nodesDelta: null,
  };
  {
    const get = (name, snap) => {
      const m = (snap.metrics || []).find((x) => x.name === name);
      return m ? m.value : null;
    };
    const d = (name) => {
      const b = get(name, perfBefore);
      const a = get(name, perfAfter);
      return b == null || a == null ? null : Math.round((a - b) * 1e6) / 1e3;
    };
    main.scriptsMs = d("ScriptDuration");
    main.taskMs = d("TaskDuration");
    main.layoutMs = d("LayoutDuration");
    main.recalcStyleMs = d("RecalcStyleDuration");
    main.jsHeapUsedDeltaBytes = (() => {
      const b = get("JSHeapUsedSize", perfBefore);
      const a = get("JSHeapUsedSize", perfAfter);
      return b == null || a == null ? null : a - b;
    })();
    main.nodesDelta = (() => {
      const b = get("Nodes", perfBefore);
      const a = get("Nodes", perfAfter);
      return b == null || a == null ? null : a - b;
    })();
  }

  let profilePath = null;
  if (opts.cpuProfile) {
    try {
      const { profile } = await cdp.send("Profiler.stop");
      profilePath = join(opts.out, `${label}-run${runIndex}-profile.cpuprofile`);
      writeFileSync(profilePath, JSON.stringify(profile));
    } catch (e) {
      console.warn(`  (CPU profile capture failed: ${e.message})`);
    }
  }

  const longTasks = await evaluateJson(cdp, "window.__benchLongTasks || []").catch(() => []);
  const ltDurations = (longTasks || []).map((t) => t.duration);
  const stream = net.stream.map((e) => e.elapsedMs).filter((v) => v != null);
  const thumbnails = net.thumbnail;

  // Library size, asked through the page (same origin, cookies included), with
  // the grid's own stream query so the count matches what the grid shows.
  let libraryCount = null;
  let streamQuery = null;
  const firstStream = net.stream[0];
  if (firstStream) {
    try {
      const u = new URL(firstStream.url);
      const q = u.searchParams;
      q.delete("offset");
      q.delete("batch_limit");
      streamQuery = q.toString();
      libraryCount = await countRows(cdp, firstStream.url);
    } catch { /* leave null */ }
  }

  const env = await evaluateJson(
    cdp,
    "({ ua: navigator.userAgent, vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio })",
  ).catch(() => null);

  const summarize = (entries) => {
    const elapsed = entries.map((e) => e.elapsedMs).filter((v) => v != null);
    elapsed.sort((a, b) => a - b);
    const pick = (p) => (elapsed.length ? elapsed[Math.min(elapsed.length - 1, Math.floor(elapsed.length * p))] : null);
    return {
      count: entries.length,
      totalMs: elapsed.length ? Math.round(elapsed.reduce((s, v) => s + v, 0)) : null,
      maxMs: elapsed.length ? Math.round(elapsed[elapsed.length - 1]) : null,
      medianMs: pick(0.5),
      firstWallMs: entries.length ? Math.min(...entries.map((e) => e.sentWallMs)) : null,
      lastWallMs: entries.length ? Math.max(...entries.map((e) => e.sentWallMs)) : null,
      totalBytes: entries.reduce((s, e) => s + (e.bytes || 0), 0),
    };
  };

  return {
    variant: label,
    run: runIndex,
    startedAt: new Date(T0).toISOString(),
    finishedAt: new Date().toISOString(),
    node: process.version,
    git: gitInfo(),
    pageUrl: null, // filled by caller
    opts: { pace: opts.pace, settle: opts.settle, cpuProfile: opts.cpuProfile },
    env,
    timing: {
      loadEventMs,
      gridReadyMs,
      rowsTarget: opts.rows,
      rowsDescended: coveredRows || null,
      jumps,
      jumpCapHits,
      segments: segmentSnapshots,
      descentStartMs,
      descentEndMs,
      descentMs: descentEndMs - descentStartMs,
      quietMs,
      totalMs: quietMs,
      atBottom,
      scrollHeightPx: lastHeight,
    },
    main,
    longTasks: {
      count: ltDurations.length,
      totalMs: ltDurations.length ? Math.round(ltDurations.reduce((s, v) => s + v, 0)) : 0,
      maxMs: ltDurations.length ? Math.round(Math.max(...ltDurations)) : 0,
      over500ms: ltDurations.filter((v) => v >= 500).length,
    },
    network: {
      streamQueries: summarize(net.stream),
      thumbnails: summarize(thumbnails),
      countQueries: { count: net.count.length },
      otherRequests: net.other.length,
      streamQuery,
      libraryCount,
    },
    profilePath,
  };
}

// ------------------------------------------------------------- main --------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.out, { recursive: true });

  const candidates = await listTargets(opts.port);
  if (opts.list) {
    console.log(JSON.stringify(candidates, null, 2));
    return;
  }
  if (candidates.length === 0) {
    throw new Error(
      `no app page target on port ${opts.port}. Is the desktop app running with ` +
      `--remote-debugging-port=${opts.port}? (start-desktop-bench.cmd)`
    );
  }

  // Find the target that actually shows the grid: attach, wait briefly for the
  // scroller. The main window is the one with .grid-scroll-wrapper; setup /
  // recovery pages never grow it.
  let cdp = null;
  let chosen = null;
  for (const t of candidates) {
    const attempt = await Cdp.connect(t.webSocketDebuggerUrl).catch(() => null);
    if (!attempt) continue;
    await attempt.send("Runtime.enable").catch(() => {});
    const probe = await sleep(1500).then(() => evaluateJson(attempt, SCROLLER_PROBE).catch(() => null));
    if (probe) { cdp = attempt; chosen = t; break; }
    attempt.close();
  }
  if (!cdp) {
    throw new Error(
      `connected to port ${opts.port} but no page shows a .grid-scroll-wrapper. ` +
      `Open the picture grid in the app window, then retry.`
    );
  }

  console.log(`attached: ${chosen.url}`);

  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Performance.enable");
  if (opts.cpuProfile) await cdp.send("Profiler.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: LONG_TASK_OBSERVER });

  const label = opts.variant || (() => {
    const g = gitInfo();
    return `${g.head || "unknown"}${g.dirty ? "-dirty" : ""}`;
  })();

  const results = [];
  for (let i = 1; i <= opts.runs; i++) {
    console.log(`run ${i}/${opts.runs} — reloading grid…`);
    const r = await runOnce(cdp, opts, label, i);
    r.pageUrl = chosen.url;
    results.push(r);
    const t = r.timing;
    console.log(
      `  gridReady=${t.gridReadyMs}ms descent=${t.descentMs}ms ` +
      `rows=${t.rowsDescended ?? "?"}/${t.rowsTarget || "all"} jumps=${t.jumps}${t.jumpCapHits ? `(cap:${t.jumpCapHits})` : ""} ` +
      `quiet=${t.quietMs ?? "cap"}ms total=${t.totalMs ?? "cap"}ms | ` +
      `scripts=${r.main.scriptsMs}ms task=${r.main.taskMs}ms | ` +
      `streams=${r.network.streamQueries.count} thumbs=${r.network.thumbnails.count} ` +
      `(${(r.network.thumbnails.totalBytes / 1e6).toFixed(1)} MB) | longtasks=${r.longTasks.count}` +
      (r.network.libraryCount != null ? ` | library=${r.network.libraryCount}` : "")
    );
    writeFileSync(join(opts.out, `${label}-run${i}-${Date.now()}.json`), JSON.stringify(r, null, 2));
    if (i < opts.runs) await sleep(3000);
  }

  cdp.close();
  console.log(`\n${results.length} run(s) written to ${opts.out}`);
  console.log(`compare with: node bench/compare.mjs`);
}

main().catch((e) => {
  console.error(`\nbench failed: ${e.message}`);
  process.exit(1);
});
