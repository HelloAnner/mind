# AGENTS.md — Mind (Zotero Custom Build)

This repository (`/Volumes/d/Users/anner/mind`, symlinked at `~/mind`) is a personal customized build of Zotero for macOS.

## Repository Structure

- `zotero/` — Zotero desktop application source code (including inlined submodules `reader/`, `note-editor/`, `document-worker/`, `translators/`, `styles/`, etc.).
- `plugins/` — Inlined local Zotero plugin sources (e.g., `plugins/zotero-pdf-translate/`, `plugins/zotero-mind-bridge/`), incrementally built and automatically staged/synced into `/Applications/Zotero.app` and the local Zotero profile during `make build` / `make install`.
- `cli/` — Local `zmind` CLI (`cli/zmind.mjs`, symlinked to `~/bin/zmind`) communicating with `plugins/zotero-mind-bridge` over localhost HTTP + `X-Zmind-Token`.
- `UPSTREAM.md` — Upstream GitHub URLs, baseline commits/tags, and merge instructions for Zotero and inlined plugins.
- `Makefile` — Unified entry point for static checks, production/fast macOS builds, local plugin builds, installation to `/Applications/Zotero.app`, and dev commands.
- `scripts/check.mjs` — Fast ESLint static check for syntax errors, `no-undef`, `no-dupe-keys`, `no-const-assign`, and `no-unreachable` on modified JS/JSX/MJS files.
- `scripts/build-plugins.mjs` — Incremental builder and profile sync script for all plugins under `plugins/`.
- `.gitignore` — Excludes `node_modules/`, build outputs, `zotero/app/xulrunner/`, and large submodule PDF test fixtures. Keep tracked contents strictly valuable source code.

## Local Data Directory Convention (`~/Zotero`)

All runtime data, parsed caches, inverted indexes, vector embeddings, and plugin-specific persistent files MUST live under the user's single Zotero data directory `~/Zotero/` (resolved dynamically inside Zotero via `Zotero.DataDirectory.dir`, never scattered across `~/.local/share/` or ad-hoc home directories):

- `~/Zotero/zotero.sqlite` & `~/Zotero/storage/` — Managed exclusively by Zotero itself (synced via Zotero Cloud / WebDAV). **Never modify `zotero.sqlite` directly or write arbitrary files into `~/Zotero/storage/`.**
- `~/Zotero/mind-index/` — Dedicated directory for the local knowledge-base indexing & vectorization plugin (`plugins/zotero-mind-index/`), sibling to `storage/`, `cache/`, `styles/`, and `translators/` so it stays inside `~/Zotero/` without interfering with Zotero Cloud / WebDAV attachment sync:
  - `config.json` — Local plugin settings (configurable HTTP port default `23121`, Qwen DashScope endpoint, model `text-embedding-v4`, `1024` vector dimensions, API key with `0600` permissions, file/note/annotation scope, rate-limit, and event-driven auto-index toggles).
  - `registry.json` — Index relationship & deduplication ledger (`attKey` / `ann:<attKey>` / `note:<noteKey>` ↔ `itemKey` ↔ `sourceHash` MD5 ↔ `contentHash` SHA-256 ↔ `embedModel`/`embedDim`/vector artifact + API usage & reuse metrics) preventing duplicate paid re-vectorization.
  - `manifest.json` — Document metadata & chunk summary index (titles, authors, collections, tags, RLE chunk types, sync state).
  - `docs/<docKey>.chunks.json` — Per-document structured chunks (PDF paragraphs, headings, Markdown tables, lists, code, section path, page index, PDF `rects`; PDF annotations linked to `linkedChunkIndex` + `linkedOriginalSnippet`; Zotero notes linked to `linkedAttKey`).
  - `docs/<docKey>.vec.f32` — Per-document L2-normalized `Float32Array` binary embeddings (zero-parse fast load).
  - `cache/inverted.json` — Persisted in-memory inverted index (BM25 v2 integer-ID snapshot) for fast startup.
  - `cache/query-vec-lru.json` — Local LRU cache for recent query embeddings.
  - `cache/part-<docKey>.json` — Transient crash-resume vectorization checkpoints for large documents (auto-deleted once `.vec.f32` finalizes).
- `~/Zotero/mind-mcp/` — Dedicated directory for the remote Streamable HTTP MCP server plugin (`plugins/zotero-mind-mcp/`), sibling to `mind-index/`:
  - `config.json` — Local MCP server settings (`0600` permissions: default port `23120`, Tailscale + loopback IP allowlist `bindMode`, global read/write toggle defaulting to full read/write, optional custom `wikiDir`, and per-client Bearer tokens with independent enable/read-only controls).
- `~/Zotero/mind-wiki/` — Default compiled LLM Wiki directory managed by `plugins/zotero-mind-mcp/` (`SCHEMA.md`, `index.md`, `log.md`, `sources/`, `concepts/`, `entities/`, `syntheses/`). Pure Markdown with YAML frontmatter and `[[wikilinks]]`; Zotero library remains the immutable raw source layer.
- `~/Zotero/mind-vocab/` — Hierarchical English reading vocabulary book & permanent single-copy neural TTS audio library managed by `plugins/zotero-pdf-translate/`, sibling to `storage/` and `mind-index/`:
  - `index.json` — Global document catalog & summary metrics (`docKey`, `title`, `count`, `totalUniqueWords`, `updatedAt`).
  - `words.json` — Global canonical vocabulary inverted index keyed by lowercase word (`word`, `phonetic`, `translation`, single shared `wordAudio`, `docKeys[]`, accumulated cross-document `examples[]`, `lookupCount`).
  - `docs/<docKey>.json` — Per-document position & underline ledger (`id`, `word`, `pageIndex`, `pageLabel`, `rects`, `occurrences[]`, `lookupCount`).
  - `audio/words/<2-char-shard>/<hash>.mp3` — Strictly single-copy permanent neural TTS audio per canonical word across all documents & voices (never duplicated, never evicted).
  - `audio/sentences/<2-char-shard>/<hash>.mp3` — Strictly single-copy permanent neural TTS audio per normalized sentence across all documents & voices (never duplicated, never evicted).
- `~/Zotero/mind-sources/` — Persistent archive of native LaTeX (`.tex`) and vector SVG (`figures/*.svg`) sources for AI-generated PDFs managed by `cli/zmind.mjs` (`cli/mind-sources.mjs`), sibling to `storage/` and `mind-vocab/`:
  - `index.json` — Master provenance & version-lineage index mapping Zotero `itemKey` / `attachmentKey` / `parentItemKey` ↔ `seriesId`, version (`v1`, `v2`, `v3`), `mainTex`, `svgFiles[]`, `pdfSha256`, and `basedOnKey`.
  - `<seriesId>/v<N>/` — Immutable per-version source snapshot (`<main>.tex`, `figures/*.svg`, companion `.sty`/`.bib`, `meta.json`); revisions fork into a new working directory (`zmind source fork`) and import as `v2`/`v3` without ever overwriting historical PDFs or sources.
- `~/Zotero/mind-graph/` — Persistent Obsidian-style knowledge graph connecting Zotero documents, PDF annotations, and notes (`ZoteroMindGraph` in `mindGraph.js`, `zotero-mind-bridge`, and `cli/mind-graph.mjs`), sibling to `storage/` and `mind-sources/`:
  - `graph.json` — Typed directed relation store (`version`, `updatedAt`, `categories[]`, `relations[]` with `sourceKey`, `targetKey`, `type`, `label`, `origin`, `annotationKey`, `snippet`, timestamps). Built-in categories: `references` (`引用`), `extends` (`延伸`), `supports` (`佐证`), `contradicts` (`矛盾`), `prerequisite` (`前置`), `related` (`相关`), plus custom categories. Automatically synced from `@[标题|ITEMKEY]` mentions in PDF annotation comments and Zotero notes via `Zotero.Notifier`.
- `~/Zotero/mind-plan/` — Persistent infinite-canvas mind-map plan board (`ZoteroMindPlan` in `mindPlan.js` and `ZoteroMindPlanView` in `mindPlanView.js`, sidebar entry「我的计划」 / `⌘P`), sibling to `storage/` and `mind-graph/`:
  - `plans.json` — Active board plan tree, viewport, store/node optimistic lock revisions (`rev`, `updatedBy`), and auto-archive settings (`version`, `rev`, `updatedAt`, `viewport`, `settings` `{ autoArchiveEnabled, autoArchiveDays }`, `nodes[]` with `id`, `parentId`, `kind` `plan|deliverable|criterion`, `title`, `note`, `deliverable`, `criteria`, `status`, `dependsOn[]` prerequisite DAG node IDs with cycle rejection, `parallelGroup` parallel lane label, `worktree` isolated git worktree/workspace tag, `humanGate` `reading|annotate|review` human-in-the-loop gate, `docCollection` inheritable Zotero target collection path injected into Orca prompts, `rev`, `updatedBy`, `(x, y)`, `collapsed`, `schedule` `{ date, endDate, startTime, endTime }`, `docs[]`, timestamps). Supports serialized multi-agent writes (`withWriteLock`), server-side partial `schedulePatch` / `addDocs` merging, `--if-rev` optimistic locking (`HTTP 409 Conflict`), atomic `plan batch` transactions (`--op-id` idempotency, including `dep.add`/`dep.remove`), parallel-readiness & topological wave planning (`zmind plan ready --waves`, same-worktree conflict detection), human reading/annotation queue (`zmind plan reading` / UI「待阅读」popover), and 1-click Zotero document links.
  - `.lock/` & `ops.jsonl` — Cross-process POSIX atomic directory lock (auto-reaping stale dead-PID locks > 15s) protecting all disk writes with process-unique `.tmp` files, plus an auto-rotating JSONL audit log (`ops.jsonl`, capped at 2 MB) recording external CLI/Agent mutations separately from the UI Undo stack.
  - `archive/index.json` & `archive/YYYY/MM/YYYY-MM-DD.json` — Daily archived plans partitioned into year/month folders and per-day JSON files (`archive/2026/12/2026-12-20.json`). Automatically sweeps plans expired beyond 3 days (configurable) off the active canvas while preserving full node metadata, ancestor context, deliverables/criteria, and linked Zotero documents, with 1-click restore back to the active board.
- `~/Zotero/mind-reading/` — File-persisted active reading queue (`reading.json`, synced with `ZoteroWorkspaceSidebar` in `workspaceSidebar.js`), sibling to `mind-plan/`:
  - `reading.json` — Durable record of all「正在阅读」documents (`itemID`, `itemKey`, `parentKey`, `title`, `format`, `lastPage`, `pagesCount`, `pinned`, `addedAt`, `lastAccessed`, `lastClosedAt`) and tab auto-close settings. Automatically closes hidden background reader tabs on document switch and auto-closes any idle reader tab after 6 hours (flushing page progress to `reading.json` first and invoking `ZoteroWorkspaceSidebar.onAutoCloseTab` callbacks + `zotero-mind-tab-autoclosed` events).
- `~/Zotero/mind-herdr/` — Persistent Mind-to-Herdr collaborative control plane (`ZoteroMindHerdr` in `mindHerdr.js`, `/mind/herdr/*` with `/mind/orca/*` compatibility aliases in `zotero-mind-bridge`, `zmind herdr` CLI with `zmind orca` alias, Reader toolbar multi-buttons, Plan card GPU animations & one-click Wave dispatch, and left-sidebar「等待处理」unified queue), sibling to `mind-plan/` and `mind-reading/` (auto-migrates legacy `~/Zotero/mind-orca/` data on first load):
  - `config.json` — Herdr binary path (`/usr/local/bin/herdr`), UI mode (`popover`/`instant`, `focusOrcaOnLaunch`), defaults (`agent` defaulting to `agy`, `surface`, `model`, `effort`, `fallbackTarget` defaulting to `1002`), per-preset runtime overrides (`pdf-revise`, `plan-execute`, `pdf-to-code`, `pdf-discuss`, `pdf-export-feishu`), annotation color classification rules, and L1 (`series`/`items`) + L3 (`collections`) bindings (resolved alongside L2 Plan node `orcaTarget` ancestor inheritance).
  - `runs.json` — Rolling 500-entry run ledger tracking the 7-state FSM (`idle`, `dispatching`, `working`, `waiting_input`, `done`, `error`, `stale`), Herdr pane/tab/workspace IDs, readable tab titles (aligned with Plan card titles), 12h `autoCloseAt` native `herdr tab close` schedules, and latest assistant message previews; polled by a view-scoped zero-idle-CPU adaptive poller (single-pane `herdr agent get` for the active Reader PDF, coalesced `herdr agent list` per environment in Plan view, 0 timers otherwise) with instant wake-up on external `zmind` writes.
  - `sessions.json` — Persisted sticky Herdr agent-pane map (`series:<seriesId>` / `plan:<planId>` / `doc:<itemKey>` ↔ `paneId`/`tabId`/`workspaceId`) so iterative PDF revisions and Plan card updates reuse the exact same Herdr Agent Tab (verified live via `herdr agent get` before `herdr agent prompt`; if missing, creates a new `--no-focus` Herdr Tab, boots `agy` via `pane run`, waits for agent ready, and overwrites the mapping). Immediately deletes the mapping when the linked Plan node transitions to `done` (or standalone doc is confirmed/read), with a 7-day TTL safety-net expiration pruning and `onSessionExpired` / `zotero-mind-orca-session-expired` callbacks.
  - `models-cache.json` — Per-environment model & reasoning-effort catalog cache (30-min TTL, populated from `agy models`) so UI popovers open instantaneously without blocking on remote model probes.
  - `prompts/*.md` — Auto-materialized editable Markdown prompt templates (`pdf-revise.md`, `plan-execute.md`, `pdf-to-code.md`, `pdf-discuss.md`, `pdf-export-feishu.md`).

## Mandatory Engineering Workflow

### 1. Pre-Build & Pre-Install Checks (Required)
- **`make check` MUST pass before every `make build` or `make install`.**
  - `Makefile` enforces `build: setup check` and `install: build stop`, so never bypass `make check`.
  - Before running `make install`, review `git diff` on edited files to make sure no unintended multi-line or duplicate replacements slipped in.
- When modifying `zotero/reader/src/`, remember `zotero/js-build/reader.js` compiles the local reader source via `npx webpack --config-name zotero` (reusing prebuilt `pdf.js` assets). Never revert to downloading the unmodified remote S3 reader zip when local edits exist.

### 2. Build, Install & Runtime Verification
- Run `make install` to:
  1. Execute `make check` (static lint check).
  2. Build production assets (`NODE_ENV=production`, compressed and optimized `omni.ja`, ad-hoc macOS code signing, `source` update channel so official auto-updates do not overwrite local mods).
  3. Gracefully quit any running Zotero process (allowing SQLite WAL to flush cleanly).
  4. Install the resulting bundle to `/Applications/Zotero.app` via `ditto` and relaunch it.
- After significant UI or reader changes, confirm `/Applications/Zotero.app` is running cleanly (e.g., verify `/connector/ping` and check for runtime `JavaScript error:` logs if anything appears blank or broken).

### 3. Timely Commit & Push After Every Verified Modification (Required)
- **After every code change has been built and verified via `make install`, promptly `git add`, `git commit`, and `git push` to `origin/main` (`HelloAnner/mind`).**
- Keep each commit focused with a clear, descriptive commit message so every customization can be tracked or reverted cleanly.
- Never commit build outputs, `node_modules/`, `xulrunner/`, or test PDF fixtures.
