# Scroll-load bench

Before/after measurement for the grid index work: what does scroll-loading a
large library cost, and how much of it is the grid's reactive index?

Two scripts, zero dependencies (raw CDP over Node's built-in WebSocket):

- `scroll-load-bench.mjs` — attaches to a **running** PixlStash desktop app
  (Electron remote-debugging port), reloads the picture grid, scrolls it
  top-to-bottom at a fixed pace, and records wall time, main-thread time
  (`Performance.getMetrics` deltas), long tasks, `/pictures/stream` query
  counts+elapsed, `/pictures/thumbnails/*` counts+bytes, and a CDP CPU profile.
- `compare.mjs` — aggregates the run JSONs per variant into the Markdown table
  for the PR description.

## One-time

```bat
:: the app must run with the remote-debugging port on (9223):
E:\pixlcode\pixlstash-dev\start-desktop-bench.cmd
```

That launcher is `start-desktop.cmd` with `--remote-debugging-port=9223` added
(`npm run dev -- --remote-debugging-port=9223` → dev-run.mjs passes it through
to Electron). Open the picture grid in the app window and leave it alone.

## Measuring a variant

A "variant" is whatever frontend build `frontend/dist` currently holds — the
desktop backend serves `pixlstash/frontend/dist`, which is exactly where
`npm run build` (vite `outDir`) writes. So the variant is swapped by rebuilding:

```bat
cd frontend

:: ---- AFTER (the branch under test) ----
npm run build
node bench/scroll-load-bench.mjs --variant after --runs 3

:: ---- BEFORE (the merge base) ----
git show <base>:frontend/src/components/views/ImageGrid.vue > src\components\views\ImageGrid.vue
npm run build
node bench/scroll-load-bench.mjs --variant before --runs 3

:: ---- restore ----
git checkout -- src\components\views\ImageGrid.vue
npm run build
```

The app does **not** need restarting between variants: every bench run reloads
the page (`Page.reload`, cache disabled), and the server re-reads `index.html`
whenever its mtime changes, so the reload picks up the freshly built chunks.

Then:

```bat
node bench/compare.mjs
```

prints the per-metric table (median of runs, per-run appendix) and writes
`bench-results/compare.md` — paste that into the PR.

## Fairness rules

- **Same window size** for every run (the grid's column count follows the
  window width; the harness records `env` per run — check they match).
- **Same `--pace`** (default 80 ms/step) for every variant.
- The renderer HTTP cache is disabled per session (`Network.setCacheDisabled`),
  so every run really fetches the thumbnails; the **server-side** thumbnail
  cache is not touched — the first cold run generates thumbnails on demand,
  later runs serve them from disk. Run 1 of each variant is the cold one; the
  median of 3 lands on warm. Report run 1 separately if you want the cold story.
- Nothing else on the machine should be busy: no imports, no scans, no other
  app rendering. The harness records the git HEAD and dirty state per run so a
  result can always be traced to a build.
- A run ends when the network has been quiet for `--settle` (default 5 s) after
  the descent reaches the bottom; `timing.atBottom` and `timing.quietMs` say
  whether that happened or the cap was hit.

## Options

```
--port=9223        Electron remote-debugging port
--variant=<name>   label for this build (default: <git short sha>[-dirty])
--runs=3           measured runs per invocation
--rows=5000        descend through the first n rows only (0 = all). The grid's
                   background stream materialises the whole library regardless —
                   that is the app's load behaviour, and the PR's target.
--jump-rows=1000   rows per jump: jump n rows, wait until the new window's
                   images have loaded (img.complete), jump again. 0 = continuous
                   mode (one viewport-height step per --pace ms).
--jump-settle-ms=20000  per-jump cap waiting for images to load
--pace=200          continuous-mode ms between steps (same across variants)
--settle=5000      network-quiet window that ends a run
--max-wait=300000  per-run cap
--out=<dir>        results folder (default frontend/bench-results)
--no-cpu-profile   skip the .cpuprofile sidecar
--list             list the page targets the port exposes, then exit
```

## What the numbers mean

| metric | source | reading |
|---|---|---|
| `timing.totalMs` | harness wall clock, reload → network quiet | the user-visible "large library loaded" time |
| `timing.descentMs` | first scroll step → bottom stable | scripted scroll duration |
| `main.scriptsMs` / `main.taskMs` | `Performance.getMetrics` deltas | main-thread scripting / total task time for the run |
| `longTasks.*` | injected `PerformanceObserver({entryTypes:["longtask"]})` | jank the user feels |
| `network.streamQueries.*` | CDP `Network.*` on `/pictures/stream` | how many batch queries, how long they took |
| `network.thumbnails.*` | CDP `Network.*` on `/pictures/thumbnails/*` | the thumbnail-fetch path: count + bytes |
| `*.cpuprofile` | `Profiler.stop` | open in DevTools → Performance → load profile |
