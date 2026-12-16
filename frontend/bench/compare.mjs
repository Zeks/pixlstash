// Compare scroll-load bench runs across variants and print a Markdown table
// (the before/after profile for the PR description).
//
// Usage:
//   node bench/compare.mjs [resultsDir]     (default: ../bench-results)
//
// Reads every *.json the harness wrote, groups by `variant`, and reports the
// median (with min–max in the appendix) per metric. When the two variants are
// labelled `before` and `after`, the table gains a delta column.

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const resultsDir = process.argv[2] || join(here, "..", "bench-results");

let files;
try {
  files = readdirSync(resultsDir).filter((f) => f.endsWith(".json"));
} catch {
  console.error(`no results folder at ${resultsDir}`);
  process.exit(1);
}
if (files.length === 0) {
  console.error(`no run JSON in ${resultsDir}`);
  process.exit(1);
}

const runs = files
  .map((f) => {
    try {
      return JSON.parse(readFileSync(join(resultsDir, f), "utf8"));
    } catch {
      return null;
    }
  })
  .filter(Boolean);

const byVariant = new Map();
for (const r of runs) {
  if (!byVariant.has(r.variant)) byVariant.set(r.variant, []);
  byVariant.get(r.variant).push(r);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : Math.round(((s[n / 2 - 1] + s[n / 2]) / 2) * 1000) / 1000;
};

const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? null : o[k]), obj);

// metric rows: [label, json path, formatter]
const fmtInt = (v) => (v == null ? "–" : Math.round(v).toLocaleString("en-US"));
const fmtMs = (v) => (v == null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const fmtBytes = (v) => (v == null ? "–" : `${(v / 1e6).toFixed(1)} MB`);

const METRICS = [
  ["Time to quiet (open → no network)", "timing.totalMs", fmtMs, "lower"],
  ["Descent (scroll top → bottom)", "timing.descentMs", fmtMs, "lower"],
  ["Main-thread scripting", "main.scriptsMs", fmtMs, "lower"],
  ["Main-thread task time", "main.taskMs", fmtMs, "lower"],
  ["Layout + style recalc", null, fmtMs, "lower"], // computed: layoutMs + recalcStyleMs
  ["Long tasks (count / total / max)", null, null, "lower"], // computed triple
  ["Picture-stream queries", null, null, "lower"], // computed: count / total / max
  ["Thumbnail fetches", null, null, null], // computed: count / bytes
  ["Library size (pictures)", "network.libraryCount", fmtInt, null],
];

function metricValue(run, path) {
  if (path === null) return undefined; // computed rows handled inline
  return get(run, path);
}

function renderRow(label, path, fmt) {
  const cells = [];
  for (const variant of variants) {
    const rs = byVariant.get(variant);
    const vals = rs.map((r) => metricValue(r, path)).filter((v) => v != null);
    cells.push(vals.length ? fmt(median(vals)) : "–");
  }
  return cells;
}

const variants = [...byVariant.keys()].sort();

const lines = [];
lines.push(`# Scroll-load bench — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`);
lines.push("");
lines.push(`Variants: ${variants.map((v) => `\`${v}\` (${byVariant.get(v).length} runs)`).join(", ")}`);
lines.push("");

// Main table: one column per variant, median per metric.
const header = ["Metric", ...variants];
const rows = [];
for (const [label, path, fmt] of METRICS) {
  if (path !== null) {
    rows.push([label, ...renderRow(label, path, fmt)]);
    continue;
  }
  // computed rows
  if (label.startsWith("Layout")) {
    rows.push([label, ...variants.map((v) => {
      const vals = byVariant.get(v).map((r) => (r.main.layoutMs ?? 0) + (r.main.recalcStyleMs ?? 0));
      return fmtMs(median(vals));
    })]);
  } else if (label.startsWith("Long tasks")) {
    rows.push([label, ...variants.map((v) => {
      const rs = byVariant.get(v);
      return `${median(rs.map((r) => r.longTasks.count))} / ${fmtMs(median(rs.map((r) => r.longTasks.totalMs)))} / ${fmtMs(median(rs.map((r) => r.longTasks.maxMs)))}`;
    })]);
  } else if (label.startsWith("Picture-stream")) {
    rows.push([label, ...variants.map((v) => {
      const rs = byVariant.get(v);
      return `${median(rs.map((r) => r.network.streamQueries.count))} / ${fmtMs(median(rs.map((r) => r.network.streamQueries.totalMs)))} / ${fmtMs(median(rs.map((r) => r.network.streamQueries.maxMs)))}`;
    })]);
  } else if (label.startsWith("Thumbnail")) {
    rows.push([label, ...variants.map((v) => {
      const rs = byVariant.get(v);
      return `${median(rs.map((r) => r.network.thumbnails.count))} / ${fmtBytes(median(rs.map((r) => r.network.thumbnails.totalBytes)))}`;
    })]);
  }
}

const colWidths = header.map((_, i) =>
  Math.max(String(header[i]).length, ...rows.map((r) => String(r[i] ?? "").length))
);
const mdRow = (cells) =>
  `| ${cells.map((c, i) => String(c ?? "").padEnd(colWidths[i])).join(" | ")} |`;
lines.push(mdRow(header));
lines.push(`|${colWidths.map((w) => "-".repeat(w + 2)).join("|")}|`);
for (const r of rows) lines.push(mdRow(r));
lines.push("");

// Delta table when we have exactly two variants.
if (variants.length === 2) {
  const [a, b] = variants; // alphabetical: "after" < "before"
  lines.push(`## ${b} vs ${a} (median of runs)`);
  lines.push("");
  lines.push(`| Metric | ${a} | ${b} | Δ |`);
  lines.push("|---|---:|---:|---:|");
  const deltaRow = (label, va, vb, fmt) => {
    const d = va != null && vb != null && va !== 0 ? ((vb - va) / va) * 100 : null;
    const arrow = d == null ? "–" : `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`;
    lines.push(`| ${label} | ${fmt(va)} | ${fmt(vb)} | ${arrow} |`);
  };
  const med = (v, path) => {
    const vals = byVariant.get(v).map((r) => get(r, path)).filter((x) => x != null);
    return vals.length ? median(vals) : null;
  };
  const medOf = (v, fn) => {
    const vals = byVariant.get(v).map(fn).filter((x) => x != null);
    return vals.length ? median(vals) : null;
  };
  deltaRow("Time to quiet", med(a, "timing.totalMs"), med(b, "timing.totalMs"), fmtMs);
  deltaRow("Descent", med(a, "timing.descentMs"), med(b, "timing.descentMs"), fmtMs);
  deltaRow("Main-thread scripting", med(a, "main.scriptsMs"), med(b, "main.scriptsMs"), fmtMs);
  deltaRow("Main-thread task time", med(a, "main.taskMs"), med(b, "main.taskMs"), fmtMs);
  deltaRow("Long tasks (total)", medOf(a, (r) => r.longTasks.totalMs), medOf(b, (r) => r.longTasks.totalMs), fmtMs);
  deltaRow("Long tasks (count)", medOf(a, (r) => r.longTasks.count), medOf(b, (r) => r.longTasks.count), fmtInt);
  deltaRow("Stream queries total", medOf(a, (r) => r.network.streamQueries.totalMs ?? 0), medOf(b, (r) => r.network.streamQueries.totalMs ?? 0), fmtMs);
  deltaRow("Stream queries (count)", medOf(a, (r) => r.network.streamQueries.count), medOf(b, (r) => r.network.streamQueries.count), fmtInt);
  deltaRow("Thumbnail fetches (count)", medOf(a, (r) => r.network.thumbnails.count), medOf(b, (r) => r.network.thumbnails.count), fmtInt);
  deltaRow("Thumbnail bytes", medOf(a, (r) => r.network.thumbnails.totalBytes), medOf(b, (r) => r.network.thumbnails.totalBytes), fmtBytes);
  lines.push("");
}

// Per-run appendix.
lines.push("## Runs");
lines.push("");
lines.push("| Variant | Run | Total | Descent | Scripting | Task | Long tasks | Streams | Thumbnails | Library |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const r of runs.sort((x, y) => (x.variant + x.run).localeCompare(y.variant + y.run))) {
  lines.push(
    `| ${r.variant} | ${r.run} | ${fmtMs(r.timing.totalMs)} | ${fmtMs(r.timing.descentMs)} | ` +
    `${fmtMs(r.main.scriptsMs)} | ${fmtMs(r.main.taskMs)} | ${r.longTasks.count} / ${fmtMs(r.longTasks.totalMs)} | ` +
    `${r.network.streamQueries.count} | ${r.network.thumbnails.count} (${fmtBytes(r.network.thumbnails.totalBytes)}) | ` +
    `${r.network.libraryCount ?? "–"} |`
  );
}
lines.push("");

const out = lines.join("\n");
console.log(out);
try {
  writeFileSync(join(resultsDir, "compare.md"), out + "\n");
  console.error(`\n(written to ${join(resultsDir, "compare.md")})`);
} catch { /* read-only fs: the table above is enough */ }
