# Proposal: split user curation state into a sidecar database (`curation.db`)

**Status:** proposal
**Date:** 2026-12-17
**Measured against:** one live library, 46,042 pictures, 11 days old, vault.db 704.6 MB

## 1. Problem

All measurements below are from a single running vault (`F:\gallery\vault.db`, WAL mode,
4096-byte pages, 180,374 pages). The file has only 69 freelist pages (0.3 MB) — there is no
fragmentation to reclaim, every byte is live data.

Three issues follow from putting everything in one file:

**a) The precious part is 96% of the backup cost.**
The user's actual work — current state of scores, favourites, live/deleted, tags, sets,
stacks, descriptions — is ≈ 30 MB of payload. It sits in the same 704.6 MB file as the
model output. To back up the user's work you must copy the whole file, including ≈ 287 MB
(41%) of re-derivable model output (embeddings, face features, likeness, tag predictions).

**b) The operation log is unbounded and 94% of it is re-derivable cascade.**
The log is append-only by design and nothing is pruned (all 24,259 applied operations are
still undoable). Parsing every `before_state`/`after_state` in the log:

| Content | All-time (11 days) | Last 24 h |
|---|---|---|
| `stack` facet bytes on *remaining* stack members (position renumbering cascade) | 52.2 MB | 25.3 MB |
| `stack` facet bytes on the targets the op actually moved | 0.4 MB | 0.2 MB |
| Core user facets: `deleted` / `score` / `tags` / `sets` / `favourite` | 3.1 MB | 2.4 MB |

1,017,004 cascade entries vs 7,618 entries for pictures actually moved. The log grew
39.8 MB in the last 24 h — at that pace ≈ 1.2 GB/month, almost none of it the user's data.
The single largest contributor is bulk scrapheap moves (9,565 ops, 58 MB, up to 1,269
pictures per op, 161.5 KB of state each): each one also records the position shift of every
*other* member of the affected stacks.

**c) User curation writes contend with model jobs.**
Curation writes (bulk moves touch ~1,269 `picture` rows at ~572 B/row on disk, plus the
44.9 MB of `picture` indexes) share one WAL with the background model jobs (embedding, face
detection, tagger, likeness). In this library the heaviest curation days (Dec 14–17,
1,200–6,400 ops/day) overlapped the tail of the model jobs.

## 2. Goals

1. The user's work must be extractable as one small file (the **curation token**), independent
   of the size of the model output.
2. The token carries **state, not history**: the current truth of every user change, plus a
   bounded operation log for undo/recent audit.
3. Operation speed must not regress; where the numbers below show improvement, the change
   should be kept even if the split is otherwise deferred.
4. No new storage format: both files are ordinary SQLite databases in WAL mode.

## 3. Design

### 3.1 File layout

Two files in the vault directory:

- `vault.db` — the library and everything a model job produces or re-derives (large,
  regenerable).
- `curation.db` — user work state + the operation log (small, precious). **This file is the
  backup token.**

The app opens one connection to `vault.db` and `ATTACH`es `curation.db` on every
`connect` (event listener). SQLAlchemy models that live in the sidecar are declared with
`__table_args__ = {"schema": "curation"}`; cross-file joins are ordinary joins on integer
primary keys, same process, same planner.

### 3.2 What moves where

| To `curation.db` (user work) | Stays in `vault.db` (library + model output) |
|---|---|
| `picture_state` (new, one row per picture: `deleted`, `deleted_at`, `score`, `favourite`, `stack_id`, `stack_position`, `description`, `comfyui_*`, `tags_file`, `project_id`, `reference_folder_id`, `original_file_name`, `import_source_folder`) — ≈ 7.0 MB payload today | `picture` technical columns: file path/dimensions, hashes, `image_embedding` (89.9 MB), `text_embedding` (67.4 MB), OCR, workflow, layout, smart scores |
| `tag` (all 890,112 rows, ≈ 16.9 MB) + **new `source` column** (`user` / `auto` / `import`) | `tag_prediction` (115,036 rows), `tag_suggestion`, `tagger_run` |
| `tag_group`, `tag_group_member` | `face` (`features` 92.7 MB), `detection` |
| `pictureset`, `picturesetmember`, `picturestack` | `picturelikeness` (+ queue/frontier), `quality`, `generation` |
| `project`, `character`, membership tables, `review`, `studio_favourite`, `guest_score` | `dedup*`, `scene*`, `skin_detail*`, `video_copy`, `pending_*` queues |
| `operation` (slimmed, §3.3) + `deleted_file_log` | `import_folder`, `library*`, `user`, `usertoken`, adapters |

Rationale for the boundary: a row moves to the sidecar iff a human can authoritatively set
it and losing it would lose user work. Model scores (`aesthetic_score`, `smart_score`,
`prompt_match`) stay with the models — they are re-runnable. Auto-confirmed tags move too:
they are curation output and keeping all `tag` rows in one file keeps tag-filtered queries
single-file; the new `source` column makes a later "prune re-derivable tags" pass possible.

### 3.3 Slim operation log

Three independent changes, each measurable:

1. **Record only the op's own targets' changed facets.** The per-target state of a bulk op
   already stores, for every *remaining* stack member, its new `stack.position` — bytes that
   are a deterministic function of "position − count of members removed ahead of it". Keep
   the moved targets' own `stack` entries (needed to restore exact order on undo); drop the
   cascade entries. Replay recomputes the renumbering with one `UPDATE ... row_number()`
   per affected stack instead of N row restores.
2. **Bulk compression.** For ops whose per-target value is uniform (verified: 100% of
   `tags.bulk_add` ops, 99.9% of `score`, the `deleted` facet of scrapheap moves), the state
   collapses to one facet transition + the existing `target_ids` list (3.04 MB for all
   465,024 scrapheap picture-targets vs 58.0 MB of per-target JSON).
3. **Retention.** Prune applied ops older than a configurable window (suggested default:
   14 days; the undo window itself stays intact — only *applied* ops leave). Undoing a
   pruned op becomes a no-op with a notice, matching how the app already treats an undo
   whose targets have moved on.

Expected effect (measured, this library): 11-day log state 55.7 → 3.5 MB (−94%); 24-h growth
27.9 → 2.6 MB/day (−91%); with the retention window the log is bounded at ≈ 40 MB regardless
of curation volume.

### 3.4 Backup token definition

The token is `curation.db` itself: the current state of every user change (≈ 30 MB of
payload today → file ≈ 45 MB with indexes and the bounded log) plus the undo/audit history
within the retention window. Restoring the token onto a fresh or re-imported library
re-applies the user's work; the model output can be regenerated by re-running jobs.

## 4. Performance: why speed is preserved (or improves)

| Path | Today | After split |
|---|---|---|
| Bulk scrapheap move, 1,269 pictures | ~1,269 `picture` leaf-page rewrites (~572 B/row) + index maintenance over the 44.9 MB `picture` index set + 161.5 KB of op state | ~50 `picture_state` page writes (~150 B rows, ~25/page) + ~0.5 MB of sidecar indexes + ~75 KB of slim op state |
| WAL checkpoint during curation | dirtied pages span a 704.6 MB file shared with model jobs | curation writes dirty only the ~45 MB sidecar; model jobs dirty only `vault.db`; two independent, small WALs |
| List/filter queries (`deleted=0`, score, tag filters) | single-table columns + 44.9 MB of indexes | indexed join on the integer PK of `picture_state` (46,042 rows) or on the co-located `tag` table — same b-tree cost, one file |
| Heavy reads (embedding/face BLOB loads) | unchanged | unchanged (still in `vault.db`) |
| Undo replay | N row restores from recorded cascade | per-target restore + one renumbering `UPDATE` per stack |

The one new query shape is the `picture JOIN curation.picture_state` on primary keys; it
should be added to `tests/test_finder_query_cost.py` so any regression is caught by the
existing cost harness.

## 5. Migration

One-time, offline (app already has `alembic_version` + `schema_compat`):

1. Build `curation.db` (WAL, 4096 pages), create sidecar tables.
2. Copy rows; populate `tag.source` from the operation log (ops with `actor` = user id ⇒
   `user`, else `auto`) where determinable, `import` for import-time tags.
3. Drop the moved columns from `picture`; `VACUUM` both files.
4. Keep `vault.db.<timestamp>.bak` until the next clean startup verifies checksums of the
   copied state (row counts + per-table hash of the user-state columns).

Failure mode if `curation.db` is missing/corrupt: start read-only with a loud notice —
never silently re-create it, since that would present empty user state.

## 6. Backup protocol

1. In-process `sqlite3` backup API (or `PRAGMA wal_checkpoint(TRUNCATE)` + copy) on
   `curation.db` — consistent snapshot without stopping the app.
2. Copy the ≤ ~70 MB file to the user's backup destination.
3. `vault.db` remains an optional full-file backup; its loss is recoverable by re-running
   model jobs against the files on disk.

## 7. Growth projection

| | Today | After split |
|---|---|---|
| File the user must back up | 704.6 MB | ≈ 45–70 MB |
| Log growth at the measured Dec 14–17 curation pace | ≈ 1.2 GB/month | ≈ 78 MB/month (slim log, unbounded) |
| Log with 14-day retention | — | bounded ≈ 40 MB |
| Curation-token growth from state changes | n/a | 2.4 MB/day at measured pace, but state is *current values* — it plateaus as curation matures (tags/scores stop changing), unlike the append-only log |

## 8. Alternatives considered

- **VACUUM / freelist tuning:** no slack to reclaim (69 free pages); treats the symptom.
- **Retention only, single file:** caps log growth (the 1.2 GB/month problem) but does not
  create the small backup token; the 704 MB copy requirement stays.
- **Slim log only, single file:** worth doing on its own (−91% log growth, ~25× fewer pages
  per bulk op); this proposal bundles it with the split because the log must live with the
  state it restores anyway.

## 9. Open questions

1. Retention default: 14 days, or "last K undoable operations"? (K keeps a fixed undo depth
   regardless of time; days is simpler to explain.)
2. Should app-generated ops (`dedup.stack`, `stacks.create` — 3,569 ops, 4.4 MB here) keep
   state at all, or degrade to audit-only rows (op type + target ids, no before/after)?
3. Does the `tag.source` backfill from the log need a fallback for libraries whose log was
   already pruned? (Suggested: default `auto` — re-runnable, so a wrong guess is recoverable.)

## Appendix: measured library (2026-12-17)

- vault.db 704.6 MB; 180,374 pages × 4096 B; freelist 69 pages; WAL 4.0 MB; 46,042 pictures
  (imported 2026-12-06; 9,949 soft-deleted), 91,355 faces, 890,112 tag rows, 627,268
  likeness rows, 24,365 operations.
- Payload (SUM(LENGTH)): face.features 92.7 MB; picture.image_embedding 89.9 MB;
  picture.text_embedding 67.4 MB; operation before/after 68.0 MB; picturelikeness 25.4 MB;
  tag ≈ 16.9 MB; picture user-work columns 7.0 MB.
- Operation log: 9,565 scrapheap moves (58.0 MB state, bulk up to 1,269 pictures/op),
  6,754 scores, 2,168 favourites, 2,162 bulk tag-adds; 24-h growth 39.8 MB; all 24,259
  applied ops still undoable.
- Log state parse: cascade `stack` entries 52.2 MB (1,017,004), moved-target `stack` 0.4 MB
  (7,618), core facets 3.1 MB.
- `picture` b-tree ≈ 25.1 MB, ~572 B/row on disk; picture index set ≈ 44.9 MB; tag index set
  ≈ 40.3 MB.
