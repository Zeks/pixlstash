// lightboxPerfTrace.js - what the lightbox's navigation actually costs.
//
// One CYCLE is one move to another picture. It opens the moment the gesture's
// target is committed (`setLightboxImageById` lands a different id) and closes
// when that picture's full <img> fires load (or error), when a newer move
// supersedes it, or 20 s later - whichever first.
//
// The gesture's PRESS is captured too: `setSource` is called the instant a key
// is pressed or a thumb clicked, before the async work that ends in the move.
// So every cycle knows not just "move → full image" but "press → full image",
// the number the user feels. A delete therefore reads as one block:
//
//   press X             (source-pressed, stamped before the move)
//     async delete work  (handleLightboxDelete → deleteSelected → preview)
//   move to successor   (the picture on screen changes)
//     <img> src set      (was the URL already warmed by a neighbour prefetch?)
//     metadata / faces / recipe / detections   (in parallel, their http times)
//   full image painted  (close)  ... and, when they overlap, the DELETE request
//
// One console block per finished cycle; everything is kept in memory, and
// `window.__lightboxPerf.dump()` prints every cycle captured so far as a
// table. `window.__lightboxPerf.clear()` drops them.
//
// On by default in every build (this is a measurement pass - the desktop
// window ships a production build, and its DevTools are not open); off behind
// `?perf=0`. The marks are plain pushes and the report is one console call,
// so the tracing adds noise but not measurable time.

function initialEnabled() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has("perf")) return params.get("perf") !== "0";
  } catch {
    /* no location: on by default */
  }
  return true;
}

const TIMEOUT_MS = 20000;
const MAX_CYCLES = 100;
// A gesture's press is attached to the next move only while it is recent: a
// press that produced no move (an arrow at the wall) must not relabel a later
// one, so a stale source is dropped rather than carried across.
const SOURCE_MAX_AGE_MS = 3000;

let enabled = initialEnabled();
let seq = 0;
let current = null; // the open cycle, or null
let source = null; // the last gesture recorded, consumed by the next move
let sourceT = null; // ...and when it was pressed
const cycles = [];

function now() {
  return performance.now();
}

/**
 * The browser's own record of one URL's fetch: how it was delivered and how
 * many bytes it carried. `delivery` is "cache" or "network" (a dedicated S3
 * worker shows as "dedicated"); `bytes` is the compressed transfer size, 0
 * when the browser does not report it.
 */
function res(url) {
  if (!url) return null;
  try {
    const entries = performance.getEntriesByName(url);
    const e = entries[entries.length - 1];
    if (!e) return null;
    return {
      delivery: e.deliveryType || "unknown",
      ttfbMs: Math.round(e.responseStart - e.requestStart),
      totalMs: Math.round(e.duration),
      bytes: e.encodedBodySize || 0,
    };
  } catch {
    return null;
  }
}

function metaText(meta) {
  if (meta == null) return "";
  const parts = [];
  for (const [k, v] of Object.entries(meta)) {
    if (v == null || v === "") continue;
    let s = v;
    if (typeof s === "object") {
      try {
        s = JSON.stringify(s);
      } catch {
        s = String(s);
      }
    }
    parts.push(`${k}=${s}`);
  }
  return parts.join(" ");
}

function markText(cycle, m) {
  const t = m.t - cycle.t0;
  const rel = `${t >= 1000 ? (t / 1000).toFixed(2) + "s" : Math.round(t) + "ms"}`.padStart(7);
  return `  ${rel}  ${m.name} ${metaText(m.meta)}`.trimEnd();
}

/** The first mark with this name, relative to the cycle's start; null. */
function phaseOf(cycle, name) {
  const m = cycle.marks.find((entry) => entry.name === name);
  return m ? m.t - cycle.t0 : null;
}

function report(cycle) {
  const total = cycle.tEnd - cycle.t0;
  const lines = [];
  const from = cycle.from ?? "∅";
  const via = cycle.via ? ` via=${cycle.via}` : "";
  // The number that matters: press → full image, not just move → full image.
  const fromGesture =
    cycle.sourceT != null
      ? ` | from ${cycle.source}: ${Math.round(cycle.tEnd - cycle.sourceT)}ms`
      : "";
  lines.push(
    `[lightbox-perf] #${cycle.n} move ${from}→${cycle.to} (source=${cycle.source || "?"}${via})${fromGesture} — ${cycle.closeReason} in ${Math.round(total)}ms`,
  );
  for (const m of cycle.marks) lines.push(markText(cycle, m));

  // The phases, each present only when its marks are:
  //   press→move   the async work between the gesture and the screen change
  //   src→load     the image fetch + decode + paint, and whether it was warmed
  //   delivery     how the browser actually delivered the final bytes
  //   meta/delete  the reads that ran in parallel or in the tail
  const bits = [];
  if (cycle.sourceT != null) {
    bits.push(`press→move ${Math.round(cycle.t0 - cycle.sourceT)}ms`);
  }
  const pSrc = phaseOf(cycle, "src-set");
  if (pSrc != null) {
    const preloaded = cycle.marks.find(
      (m) => m.name === "src-set" && m.meta?.preloaded,
    );
    bits.push(
      `src→load ${Math.round(cycle.tEnd - pSrc)}ms${preloaded ? " (warmed)" : " (cold)"}`,
    );
  }
  if (cycle.res) {
    bits.push(
      `delivery=${cycle.res.delivery} ${cycle.res.bytes}B ${cycle.res.totalMs}ms`,
    );
  }
  const pMeta = phaseOf(cycle, "meta-merged");
  const pMetaHttp = phaseOf(cycle, "meta-http");
  if (pMeta != null) {
    bits.push(
      `meta ${Math.round(pMeta)}ms (http ${pMetaHttp != null ? Math.round(pMetaHttp) : "?"}ms)`,
    );
  }
  const req = cycle.marks.find((m) => m.name === "delete-req-end");
  if (req) bits.push(`delete-http ${req.meta.ms}ms`);
  const queue = cycle.marks.find((m) => m.name === "delete-queue-wait");
  if (queue) bits.push(`delete-queue ${queue.meta.ms}ms`);
  if (bits.length) lines.push(`  Δ ${bits.join(" | ")}`);

  if (enabled) console.log(lines.join("\n"));
}

/** Close the open cycle without reporting it (the lightbox closed). */
function dropOpen() {
  current = null;
}

function closeOpen(reason, extra) {
  if (!current) return;
  const cycle = current;
  current = null;
  cycle.tEnd = now();
  cycle.closeReason = reason;
  if (extra) Object.assign(cycle, extra);
  cycles.push(cycle);
  if (cycles.length > MAX_CYCLES) cycles.shift();
  report(cycle);
}

/** A newer move overtakes the open one: report it as superseded. */
function supersedeOpen() {
  if (current && now() - current.t0 > 80) closeOpen("superseded");
  else current = null; // an instant re-resolve of the same picture, not a move
}

function sweepStale() {
  if (current && now() - current.t0 > TIMEOUT_MS) closeOpen("timed-out");
}

const perfNav = {
  /** The gesture behind the next move: "key-x", "arrow-key", ... */
  setSource(kind, meta = null) {
    if (!enabled) return;
    source = kind;
    sourceT = now();
    if (meta) perfNav.mark(`source-${kind}`, meta);
  },

  /** A move landed: open the cycle (or supersede the one that stood). */
  move(fromId, toId, meta = null) {
    if (!enabled) return;
    sweepStale();
    if (String(fromId ?? "") === String(toId ?? "")) {
      source = null;
      sourceT = null;
      return;
    }
    supersedeOpen();
    seq += 1;
    const t0 = now();
    const src = source;
    const srcT =
      sourceT != null && t0 - sourceT < SOURCE_MAX_AGE_MS ? sourceT : null;
    source = null;
    sourceT = null;
    current = {
      n: seq,
      from: fromId != null && fromId !== "" ? fromId : null,
      to: toId,
      source: src,
      sourceT: srcT,
      via: meta?.via ?? null,
      t0,
      marks: [],
      tEnd: null,
      closeReason: null,
    };
    // The press, stamped before the move: a negative offset in the timeline is
    // the async work the gesture spent before the screen changed.
    if (srcT != null) {
      current.marks.push({ t: srcT, name: "source-pressed", meta: { kind: src } });
    }
    current.marks.push({
      t: t0,
      name: "move",
      meta: { via: meta?.via ?? null, ...meta },
    });
  },

  /** One point on the open cycle; ambient (dropped) when none stands. */
  mark(name, meta = null) {
    if (!enabled) return;
    sweepStale();
    if (!current) return;
    current.marks.push({ t: now(), name, meta });
  },

  /** The picture's full image fired load: close on it, with its delivery. */
  load(imageId, meta = null) {
    if (!enabled) return;
    if (current && String(current.to) === String(imageId)) {
      closeOpen("loaded", meta);
    } else {
      perfNav.mark("full-load", { id: imageId, ...(meta || {}) });
    }
  },

  /** The picture's full image failed: close as an error. */
  error(imageId, meta = null) {
    if (!enabled) return;
    if (current && String(current.to) === String(imageId)) {
      closeOpen("error", meta);
    } else {
      perfNav.mark("full-error", { id: imageId, ...(meta || {}) });
    }
  },

  /** The lightbox closed: the open cycle will never complete. */
  close() {
    dropOpen();
  },

  res,
  get enabled() {
    return enabled;
  },
  setEnabled(on) {
    enabled = !!on;
  },

  /** Every cycle so far: the console table the user brings back. */
  dump() {
    if (!cycles.length) {
      console.log("[lightbox-perf] no cycles captured yet");
      return;
    }
    const rows = cycles.map((c) => ({
      cycle: `#${c.n}`,
      from: c.from ?? "∅",
      to: c.to,
      source: c.source || "?",
      fromGestureMs: c.sourceT != null ? Math.round(c.tEnd - c.sourceT) : null,
      moveMs: Math.round(c.tEnd - c.t0),
      outcome: c.closeReason,
      marks: c.marks.length,
    }));
    console.table(rows);
    console.log(
      "[lightbox-perf] full timelines above (one block per move); clear with __lightboxPerf.clear()",
    );
  },

  clear() {
    cycles.length = 0;
    seq = 0;
    current = null;
    source = null;
    sourceT = null;
  },
};

if (typeof window !== "undefined") {
  window.__lightboxPerf = {
    get cycles() {
      return cycles;
    },
    dump: perfNav.dump,
    clear: perfNav.clear,
    get enabled() {
      return enabled;
    },
    setEnabled: perfNav.setEnabled,
  };
}

export { perfNav, res as lightboxPerfRes };
