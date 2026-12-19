# Lightbox delete & navigation performance — diagnosis

**Status:** investigation done, root causes identified, no fix merged yet.
**Branch context:** experiments ran on branch `measure` (2026-12-18/19). This doc is
written to be actionable on a **clean branch** where nothing is disabled; the
`measure` branch carries the experiment switches (list at the end).

**Symptom (user report, screen recording `E:\temp\2026-12-19 05-08-23.mkv`):**
deleting pictures from the (detached) lightbox is "slow as fuck and is queued";
rapid successive deletes pile up; the main grid visibly churns (tiles, selection,
scroll, counter) on every lightbox delete/step.

---

## 1. Environment / library facts

- Desktop app (Electron), local backend at `http://127.0.0.1:63778`.
- Database: `F:\gallery\vault.db` — **SQLite, `journal_mode=wal` already on**.
- Row counts (2026-12-19): `picture` **76,639** (12,527 soft-deleted → ≈64,100 live,
  matching the UI's "All media 64,138"), `tag` **1,709,402**, `tag_prediction` 115,038,
  `face` 147,511, `operation` 31,008, `picturelikeness` 704,541,
  `picturestack` 3,638 (20,823 pictures in stacks).
- **Indexes: the delete path is indexed.** `ix_picture_deleted`,
  `ix_picture_deleted_at`, `ix_picture_stack_id`, `ix_picture_library_id`,
  `ix_tag_picture_id`, `ix_picturesetmember_picture_id`, … all present.
  No missing index found on the delete query path.
- ⚠️ Unexamined artifact: **`F:\gallery\vault_slow.zip` (~542 MiB, dated 2026-12-18/19)**
  sits next to the DB. Looks like a slow-query capture from an earlier episode.
  Inspect it — it may contain historical DB-side evidence.
- Logs:
  - client perf trace: `C:\Users\zeks\AppData\Roaming\pixlstash-desktop\logs\lightbox-perf.log` (**UTC** timestamps)
  - server: `C:\Users\zeks\AppData\Roaming\pixlstash-desktop\logs\pixlstash-server.log` (**local time, UTC+3**)

## 2. Measured numbers

### 2.1 Server side — deletes are fast (NOT the bottleneck)

From `pixlstash-server.log`, the video window (local 05:08 = 02:08 UTC):

| time (local) | op | targets | record→200 |
|---|---|---|---|
| 05:07:00,251 | `pictures.scrapheap.move` | 5 | 2 ms |
| 05:07:11,325 | `pictures.scrapheap.move` | **162** | 7 ms |
| 05:08:26,330 | `pictures.scrapheap.move` | 1 | 10 ms |
| 05:08:27,476 | `pictures.scrapheap.move` | 1 | 3 ms |
| 05:08:31,734 | `pictures.scrapheap.move` | 1 | 9 ms |
| 05:08:35,054 | `pictures.scrapheap.move` | 1 | 6 ms |
| 05:08:38,975 | `pictures.scrapheap.move` | 1 | 5 ms |

A single-id `DELETE /api/v1/pictures` costs the server **~3–10 ms** (soft delete
`deleted`/`deleted_at` + operation-log record + stack-position normalisation + WS
broadcast). Even 162 ids in one call: 7 ms. **The database is not stalling on
deletes.** (The earlier suspicion that "updates stall because of data size" is
not supported by these numbers — WAL + indexes are in place.)

### 2.2 Client side — the same request takes 3+ s on the wire

From `lightbox-perf.log` (video window, 02:08:23–02:08:49 UTC):

```
#17 move 67826→47389 (source=key-delete) | from key-delete: 2486ms — superseded in 2454ms
#19 move 71760→54844 (source=key-delete) | from key-delete: 1832ms
    403ms  delete-req-end ms=3151          ← one 1-id DELETE took 3.15 s
    1.53s  delete-queue-wait ms=4198       ← next delete waited 4.2 s for the queue
  Δ press→move 27ms | src→load 116212ms (warmed) | delete-http 3151ms | delete-queue 4198ms
```

- `src→load` of 72–116 s "(warmed)" is a **trace artifact** (preloaded image's
  `load` event fired in an earlier cycle; the delta is computed from a stale
  baseline). Fix `lightboxPerfTrace.js` before trusting that metric.
- Other per-navigation reads in the same window: `meta-http ms=1377`
  (metadata+smartScore fetch), preloads `preload-end ms=1752/3364/4114`.
- The lightbox itself **moves fast**: `press→move` 16–37 ms, `src-set`
  84–174 ms. Navigation is not blocked on the delete.

### 2.3 Video observation (24 s, 2 fps frame extraction)

- Lightbox steps through pictures on delete; the main window's grid re-lays out
  repeatedly, the right-rail counter ticks, selection/scroll follow the lightbox
  cursor. Delete receipt toasts appear late (consistent with the queued response).

## 3. Root causes (ranked by impact)

### RC1 — The serial delete queue releases only on the *response*

`frontend/src/components/views/ImageGrid.vue`, `handleLightboxDelete` /
`deleteSelected`: every lightbox delete joins `lightboxDeleteTail` and does
`await lightboxDelete.previous` before sending its request. `previous` resolves
only when the prior delete's **full HTTP round-trip** has returned. Combined with
RC2, each successive delete waits ~3 s for nothing but the previous response.
This is the "it's queued and SLOW" the user sees, and the cause of the 4.2 s
`delete-queue-wait`.

### RC2 — The DELETE request itself waits ~3 s client-side

Server handles it in ~10 ms; client measures 3.15 s. Prime hypothesis: the
**Chromium per-host connection pool (6 sockets for `127.0.0.1:63778`) is
saturated by full-size picture downloads** (originals are multi-MB PNGs) plus the
`Image()` preload probes (`preloadAdjacentImages`), so a small API request waits
for a free socket. *Not yet verified* — see step 1 of the plan.

### RC3 — Grid coupling: every lightbox delete mutates the main grid several times

1. **Same-window path** (`deleteSelected` success path, ImageGrid.vue):
   `operationStore.markGhosted` / `removeImagesById` (tile removal from the
   ≈64k-row virtualized grid), selection rewrite, `emit("refresh-sidebar")`, and
   **`debouncedFetchAllGridImages()` when the deleted picture was the leader of
   an expanded stack** — a full-library refetch per stack-leader delete.
2. **WS echo path** (`useGridRealtimeSync.js`): the detached lightbox is a
   **separate window with its own `X-Client-Id`** (`?window=lightbox`,
   sessionStorage key `pixlstash:clientId:lightbox`, see `useWsStore.js`). Its
   deletes arrive at the main window as `source:"ui"`, `change_kind:"removed"`,
   *foreign* origin → `handleForeignUi` → `enqueueRemoved` → coalesced
   `grid.removeImagesById` (tiles **and** selection scrubbed), plus
   `refreshSidebar` for *every* `removed` in `handleMessage`. This is why the
   grid kept updating even after stubbing the same-window path.
3. **Shared cursor** (`useDetachedLightbox.js`): the lightbox window announces
   every picture it shows (`here` over BroadcastChannel
   `pixlstash:lightbox-window`); the main window answers with
   `selectAndRevealPicture` — **selecting and scrolling the grid on every
   lightbox step** (not just deletes).

### RC4 — Per-navigation analysis in the lightbox (secondary)

On every `image.id` change (Lightbox.vue id-watcher): `fetchFaceBboxes`
(+per-face character-name lookups), `fetchDetections`,
`fetchLightboxMetadata` (`GET /pictures/{id}/metadata?smart_score=true` —
server-side that endpoint also does an **embedded-EXIF file read** and
`frame_count` file read, plus tag + locked-set queries), `fetchComfyWorkflow`.
These run in parallel with navigation and don't block the step (150–250 ms), but
they add HTTP load to the same 6-socket pool (feeds RC2) and keep the renderer
busy. **Disabling tag loading had no measurable effect** (user: "not that");
the COLOURS rail section is fed by `colour_shares` from the metadata response
(cheap server-side JSON parse — the expensive parts of that endpoint are the two
file reads).

## 4. What was tried on `measure` (evidence, not the fix)

All switches are marked `PERF-TEST` in the code; user verdict after the full
combination: *"seems better, not quite ideal but not horrible anymore"* —
improvements were cumulative, attribution between them not isolated:

| experiment | files | result |
|---|---|---|
| Tags off (backend `?tags=false` + client) | `pixlstash/routes/pictures/_crud.py`, `frontend/src/api/pictures.js`, `Lightbox.vue`, `useRailPicture.js`, `RailTags.vue` | **no effect** ("not that") |
| Per-nav analysis off (faces/detections/meta/recipe; only src + preload + filmstrip thumbs) | `Lightbox.vue` (`PERF_TEST_NO_ANALYSIS`) | led to the delete investigation |
| Lightbox delete early-returns before grid work | `ImageGrid.vue` (`PERF_TEST_LIGHTBOX_DETACH` in `deleteSelected`) | "grid is still being updated" (WS path was missed) |
| + WS foreign-origin `removed` suppressed while lightbox window live | `useGridRealtimeSync.js` (`handleMessage`) | "better… still tracking image selection" |
| + delete **fire-and-forget** (queue releases on send, not response) | `ImageGrid.vue` (perf-test block in `deleteSelected`) | biggest perceived win |
| + shared cursor off (no `selectAndRevealPicture` on `here`) | `useDetachedLightbox.js` (`handle`) | final verdict above |

## 5. Action plan on the clean branch

1. **Verify RC2 (cheap, first).** While the lightbox is streaming a large picture,
   time a 1-id `DELETE /api/v1/pictures` (the existing perf trace's
   `delete-req-end` mark suffices). Repeat with preloads disabled
   (`preloadAdjacentImages` stubbed). If the delta collapses → pool saturation
   confirmed. (Alternative proof: watch `netstat`/DevTools Network for the DELETE
   sitting in "Stalled" state.)
2. **Fix the queue (RC1) — the highest-value change.** In
   `handleLightboxDelete`/`deleteSelected`: release `lightboxDeleteTail` when the
   request is **sent**, not when it responds; advance the lightbox from the
   existing `previewDelete` (it already moves the filmstrip optimistically).
   Keep undo ordering by sending requests in gesture order (they will be, same
   socket) — verify the operation log still orders them by server receipt.
   This is exactly what the measure-branch fire-and-forget did; port it as the
   real design (with an error path that reconciles on failure).
3. **Decouple the grid from lightbox deletes (RC3).**
   a. The main window already knows the deleted ids (they originate in the
      partner window it controls): apply one targeted
      `removeImagesById(deletedIds)` on the WS `removed` from the lightbox
      window instead of the generic foreign path — or, simpler, reuse the
      existing §9.1 deferral pattern (`pendingLightboxGridRefresh`): reconcile
      the grid once, on lightbox close, not per delete.
   b. Replace the `debouncedFetchAllGridImages()` on stack-leader delete with a
      targeted stack refetch (`GET /stacks/{id}/pictures?fields=grid` — the
      lightbox already uses it; the server log shows it costs ~1–5 ms).
   c. Shared cursor: while the lightbox is actively stepping, select **without**
      `reveal` (no scroll) — `selectAndRevealPicture`'s scroll of a 64k virtual
      grid is the visible churn.
4. **Protect API sockets (RC2, if confirmed).** Cap in-flight preload probes
   (e.g. max 2) so ≥4 sockets stay free for API traffic; the preload Set already
   de-dupes, a simple counter in-flight gate is the missing piece.
5. **Inspect `F:\gallery\vault_slow.zip`** (542 MiB, 2026-12-18/19) — if it is a
   slow-query capture, check whether any delete-path query was ever slow;
   otherwise note and ignore.
6. **Fix the trace artifact** in `frontend/src/utils/lightboxPerfTrace.js`
   (`src→load` delta uses a stale baseline for preloaded images) so future
   numbers are trustworthy.
7. **Optional follow-up (only if pool fix is insufficient):** make the metadata
   endpoint's two file reads (embedded EXIF, frame_count) lazy/cached — that's
   the ~0.8–1.4 s `meta-http` — but it doesn't block navigation, so last.

## 6. Key code locations (clean branch)

| what | where |
|---|---|
| delete queue + fire the delete | `frontend/src/components/views/ImageGrid.vue` — `handleLightboxDelete` (~L9113), `deleteSelected` (~L4340, queue wait + success-path grid work) |
| lightbox preview/advance | `frontend/src/components/views/Lightbox.vue` — `previewDelete` (~L3669), `removePictures` (~L3729), per-nav fetch id-watcher (~L7361), `preloadAdjacentImages` (~L7295) |
| WS → grid decision table | `frontend/src/composables/useGridRealtimeSync.js` — `handleMessage` (~L820), `handleForeignUi`/`enqueueRemoved`/`flushCoalesced`, `useUpdatesSocket.js` wiring (~L361) |
| detached lightbox windows | `frontend/src/composables/useDetachedLightbox.js` (cursor `handle` ~L166, `announce` watcher ~L215), `frontend/src/stores/useLightboxWindowStore.js` (BroadcastChannel protocol), `frontend/src/stores/useWsStore.js` (client ids) |
| bulk delete endpoint | `pixlstash/routes/pictures/_crud.py` — `delete_pictures_bulk` (~L1854), `scrapheap_pictures` (~L424) |
| metadata endpoint | `pixlstash/routes/pictures/_crud.py` — `get_picture_metadata` (~L1107; tag/locked-set queries + EXIF + frame_count file reads) |
| perf trace | `frontend/src/utils/lightboxPerfTrace.js`; logs in `C:\Users\zeks\AppData\Roaming\pixlstash-desktop\logs\` |
