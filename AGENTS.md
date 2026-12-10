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
