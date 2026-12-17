.PHONY: help setup check check-all build build-fast build-plugins install-cli install install-fast open stop dev watch clean

ZOTERO_DIR  := zotero
APP_NAME    := Zotero.app
STAGE_APP   := $(ZOTERO_DIR)/app/staging/$(APP_NAME)
INSTALL_DIR := /Applications
INSTALL_APP := $(INSTALL_DIR)/$(APP_NAME)
CHANNEL     := source

help:
	@echo "Available targets:"
	@echo "  make install      - Run static check, production build Zotero.app, incrementally install to /Applications, and relaunch"
	@echo "  make install-fast - Fast local iteration build (-q, skips network fetches & omni.ja -9 compression), install, and relaunch"
	@echo "  make check        - Run static ESLint checks (syntax/no-undef) on modified JS/JSX files"
	@echo "  make check-all    - Run static ESLint checks on core modified reader files"
	@echo "  make build        - Run static check and production build Zotero.app + local plugins into $(STAGE_APP)"
	@echo "  make build-fast   - Run static check and fast local build Zotero.app + local plugins into $(STAGE_APP)"
	@echo "  make build-plugins - Incrementally build all local plugins under plugins/"
	@echo "  make install-cli  - Symlink cli/zmind.mjs to ~/bin/zmind"
	@echo "  make open     - Launch $(INSTALL_APP)"
	@echo "  make stop     - Gracefully stop running Zotero instances"
	@echo "  make dev      - Fast incremental dev build & run from staging"
	@echo "  make watch    - Watch JS/SCSS changes in $(ZOTERO_DIR)"
	@echo "  make clean    - Clean build and staging directories"

setup:
	@if [ ! -d "$(ZOTERO_DIR)/node_modules" ]; then \
		echo "==> Installing npm dependencies..."; \
		cd "$(ZOTERO_DIR)" && npm install; \
	fi
	@if [ ! -d "$(ZOTERO_DIR)/app/xulrunner" ]; then \
		echo "==> Fetching macOS Gecko runtime..."; \
		cd "$(ZOTERO_DIR)" && app/scripts/fetch_xulrunner -p m; \
	fi

check: setup
	@node scripts/check.mjs

check-all: setup
	@node scripts/check.mjs --all

build-plugins:
	@node scripts/build-plugins.mjs

install-cli:
	@mkdir -p "$(HOME)/bin"
	@chmod +x "$(CURDIR)/cli/zmind.mjs"
	@ln -sf "$(CURDIR)/cli/zmind.mjs" "$(HOME)/bin/zmind"
	@echo "==> Installed CLI: $(HOME)/bin/zmind -> $(CURDIR)/cli/zmind.mjs"

build: setup check
	@echo "==> [1/5] Building JS/SCSS/submodules (production)..."
	cd "$(ZOTERO_DIR)" && NODE_ENV=production NODE_OPTIONS=--openssl-legacy-provider node js-build/build.js
	@echo "==> [2/5] Cleaning stale symlinks in build/..."
	@if [ -d "$(ZOTERO_DIR)/build" ]; then \
		find -L "$(ZOTERO_DIR)/build" -type l -delete; \
	fi
	@echo "==> [3/5] Assembling production $(APP_NAME) (compressed + optimized omni.ja)..."
	@set -euo pipefail; \
	HASH=$$(git rev-parse --short HEAD 2>/dev/null || echo "7371c34"); \
	BUILD_DIR=$$(mktemp -d); \
	trap 'rm -rf "$$BUILD_DIR"' EXIT; \
	ROOT_ABS=$$(cd "$(ZOTERO_DIR)" && pwd); \
	"$$ROOT_ABS/app/scripts/prepare_build" -s "$$ROOT_ABS/build" -o "$$BUILD_DIR" -c "$(CHANNEL)" -m "$$HASH"; \
	"$$ROOT_ABS/app/build.sh" -d "$$BUILD_DIR" -p m -c "$(CHANNEL)" -s; \
	echo "==> [4/5] Building & staging local plugins into $(APP_NAME)..."; \
	node scripts/build-plugins.mjs --stage "$(STAGE_APP)"; \
	echo "==> [5/5] Ad-hoc signing $(APP_NAME) for macOS..."; \
	"$$ROOT_ABS/app/scripts/codesign_local" "$$ROOT_ABS/app/staging/$(APP_NAME)"
	@echo "==> Production build ready: $(STAGE_APP)"

build-fast: setup check
	@echo "==> [1/5] Building JS/SCSS/submodules (incremental)..."
	cd "$(ZOTERO_DIR)" && NODE_ENV=production NODE_OPTIONS=--openssl-legacy-provider node js-build/build.js
	@echo "==> [2/5] Cleaning stale symlinks in build/..."
	@if [ -d "$(ZOTERO_DIR)/build" ]; then \
		find -L "$(ZOTERO_DIR)/build" -type l -delete; \
	fi
	@echo "==> [3/5] Assembling fast local $(APP_NAME) (uncompressed omni.ja, offline)..."
	@set -euo pipefail; \
	HASH=$$(git rev-parse --short HEAD 2>/dev/null || echo "7371c34"); \
	BUILD_DIR=$$(mktemp -d); \
	trap 'rm -rf "$$BUILD_DIR"' EXIT; \
	ROOT_ABS=$$(cd "$(ZOTERO_DIR)" && pwd); \
	"$$ROOT_ABS/app/scripts/prepare_build" -s "$$ROOT_ABS/build" -o "$$BUILD_DIR" -c "$(CHANNEL)" -m "$$HASH"; \
	"$$ROOT_ABS/app/build.sh" -d "$$BUILD_DIR" -p m -c "$(CHANNEL)" -s -q; \
	echo "==> [4/5] Building & staging local plugins into $(APP_NAME)..."; \
	node scripts/build-plugins.mjs --stage "$(STAGE_APP)"; \
	echo "==> [5/5] Ad-hoc signing $(APP_NAME) for macOS..."; \
	"$$ROOT_ABS/app/scripts/codesign_local" "$$ROOT_ABS/app/staging/$(APP_NAME)"
	@echo "==> Fast build ready: $(STAGE_APP)"

stop:
	@if pgrep -f "Zotero.app/Contents/MacOS/zotero" >/dev/null 2>&1; then \
		echo "==> Gracefully stopping running Zotero..."; \
		osascript -e 'tell application id "org.zotero.zotero-source" to quit' >/dev/null 2>&1 || true; \
		osascript -e 'tell application id "org.zotero.zotero" to quit' >/dev/null 2>&1 || true; \
		pkill -TERM -f "Zotero.app/Contents/MacOS/zotero" >/dev/null 2>&1 || true; \
		for i in 1 2 3 4 5 6 7 8 9 10; do \
			if ! pgrep -f "Zotero.app/Contents/MacOS/zotero" >/dev/null 2>&1; then \
				break; \
			fi; \
			sleep 1; \
		done; \
		if pgrep -f "Zotero.app/Contents/MacOS/zotero" >/dev/null 2>&1; then \
			echo "==> Force stopping lingering Zotero process..."; \
			pkill -KILL -f "Zotero.app/Contents/MacOS/zotero" >/dev/null 2>&1 || true; \
			sleep 1; \
		fi; \
	fi

open:
	@echo "==> Launching $(INSTALL_APP)..."
	open -a "$(INSTALL_APP)"

install: build stop
	@echo "==> Installing $(STAGE_APP) -> $(INSTALL_APP) (incremental sync)..."
	@if [ -d "$(INSTALL_APP)" ]; then \
		rsync -a --delete "$(STAGE_APP)/" "$(INSTALL_APP)/"; \
	else \
		ditto "$(STAGE_APP)" "$(INSTALL_APP)"; \
	fi
	@touch "$(INSTALL_APP)"
	@echo "==> Syncing local plugins into Zotero profile..."
	@node scripts/build-plugins.mjs --install
	@$(MAKE) --no-print-directory install-cli
	@echo "==> Launching $(INSTALL_APP)..."
	open -a "$(INSTALL_APP)"
	@echo "==> Done! Installed and launched $(INSTALL_APP)"

install-fast: build-fast stop
	@echo "==> Installing $(STAGE_APP) -> $(INSTALL_APP) (incremental sync)..."
	@if [ -d "$(INSTALL_APP)" ]; then \
		rsync -a --delete "$(STAGE_APP)/" "$(INSTALL_APP)/"; \
	else \
		ditto "$(STAGE_APP)" "$(INSTALL_APP)"; \
	fi
	@touch "$(INSTALL_APP)"
	@echo "==> Syncing local plugins into Zotero profile..."
	@node scripts/build-plugins.mjs --install
	@$(MAKE) --no-print-directory install-cli
	@echo "==> Launching $(INSTALL_APP)..."
	open -a "$(INSTALL_APP)"
	@echo "==> Done! Fast-installed and launched $(INSTALL_APP)"

dev:
	cd "$(ZOTERO_DIR)" && app/scripts/build_and_run

watch:
	cd "$(ZOTERO_DIR)" && npm start

clean:
	cd "$(ZOTERO_DIR)" && npm run clean
	rm -rf "$(ZOTERO_DIR)/app/staging" "$(ZOTERO_DIR)/app/tmp" plugins/*/build plugins/.signatures.json
