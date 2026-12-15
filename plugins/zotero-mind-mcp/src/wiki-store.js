/* global Zotero, IOUtils, PathUtils */
'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPModules = root.ZoteroMindMCPModules || {});

	class WikiStore {
		constructor() {
			this.wikiDir = null;
			this._cache = null; // In-memory page list cache invalidated on write/delete or TTL
			this._cacheAt = 0;
		}

		async init(customDir = null) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			const resolvedDir = (customDir && String(customDir).trim())
				? String(customDir).trim()
				: PathUtils.join(Zotero.DataDirectory.dir, 'mind-wiki');

			this.wikiDir = resolvedDir;
			this._cache = null;

			await IOUtils.makeDirectory(this.wikiDir, { ignoreExisting: true, createAncestors: true });
			for (const sub of wikiCore.ALLOWED_CATEGORIES) {
				await IOUtils.makeDirectory(PathUtils.join(this.wikiDir, sub), { ignoreExisting: true, createAncestors: true });
			}

			// Seed living SCHEMA.md, index.md, log.md only if missing (never overwrite user/LLM edits)
			const seeds = [
				['SCHEMA.md', wikiCore.DEFAULT_SCHEMA_MD],
				['index.md', wikiCore.DEFAULT_INDEX_MD],
				['log.md', wikiCore.DEFAULT_LOG_MD],
			];
			for (const [name, content] of seeds) {
				const fullPath = PathUtils.join(this.wikiDir, name);
				if (!(await IOUtils.exists(fullPath))) {
					await IOUtils.writeUTF8(fullPath, content);
				}
			}
		}

		invalidateCache() {
			this._cache = null;
			this._cacheAt = 0;
		}

		_resolveDiskPath(relPath) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			const normalized = wikiCore.normalizeRelativePath(relPath);
			const parts = normalized.split('/');
			return {
				relPath: normalized,
				fullPath: PathUtils.join(this.wikiDir, ...parts),
			};
		}

		async _walkMarkdownFiles(dirPath, prefix, out) {
			let children = [];
			try {
				children = await IOUtils.getChildren(dirPath);
			}
			catch (_) {
				return;
			}
			for (const childPath of children) {
				const name = PathUtils.filename(childPath);
				if (!name || name.startsWith('.')) continue;
				let stat;
				try {
					stat = await IOUtils.stat(childPath);
				}
				catch (_) {
					continue;
				}
				const rel = prefix ? `${prefix}/${name}` : name;
				if (stat.type === 'directory') {
					await this._walkMarkdownFiles(childPath, rel, out);
				}
				else if (stat.type === 'regular' && name.toLowerCase().endsWith('.md')) {
					out.push({
						relPath: rel,
						fullPath: childPath,
						size: stat.size || 0,
						mtimeMs: stat.lastModified || 0,
					});
				}
			}
		}

		async loadAllPages({ forceRefresh = false } = {}) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			if (!forceRefresh && this._cache && (Date.now() - this._cacheAt) < 3000) {
				return this._cache;
			}

			const entries = [];
			await this._walkMarkdownFiles(this.wikiDir, '', entries);
			entries.sort((a, b) => a.relPath.localeCompare(b.relPath));

			const pages = [];
			for (const e of entries) {
				try {
					const content = await IOUtils.readUTF8(e.fullPath);
					const { frontmatter } = wikiCore.parseFrontmatter(content);
					pages.push({
						path: e.relPath,
						category: wikiCore.inferCategory(e.relPath),
						title: wikiCore.extractTitle(content, e.relPath),
						summary: wikiCore.extractSummary(content),
						frontmatter,
						links: wikiCore.extractWikilinks(content),
						content,
						size: e.size,
						mtimeMs: e.mtimeMs,
					});
				}
				catch (_) {}
			}

			wikiCore.buildPageGraph(pages);
			this._cache = pages;
			this._cacheAt = Date.now();
			return pages;
		}

		async readRawFile(relPath) {
			const { relPath: norm, fullPath } = this._resolveDiskPath(relPath);
			if (!(await IOUtils.exists(fullPath))) {
				return null;
			}
			const content = await IOUtils.readUTF8(fullPath);
			return { path: norm, content };
		}

		async readPage(relPath) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			const { relPath: norm } = this._resolveDiskPath(relPath);
			const pages = await this.loadAllPages();
			const page = pages.find(p => p.path === norm) || pages.find(p => p.path.toLowerCase() === norm.toLowerCase());
			if (!page) {
				throw new Error(`Wiki page not found: ${norm}`);
			}
			return {
				ok: true,
				path: page.path,
				title: page.title,
				category: page.category,
				frontmatter: page.frontmatter,
				links: page.links,
				backlinks: page.backlinks,
				size: page.size,
				mtimeMs: page.mtimeMs,
				content: page.content,
			};
		}

		async writePage({ path: rawPath, content, summary = '', autoUpdateIndex = true, logAction = 'update', logDetails = '' }) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			if (typeof content !== 'string') {
				throw new Error('content (string) is required.');
			}
			const { relPath, fullPath } = this._resolveDiskPath(rawPath);
			const existed = await IOUtils.exists(fullPath);
			const parentDir = PathUtils.parent(fullPath);
			if (parentDir) {
				await IOUtils.makeDirectory(parentDir, { ignoreExisting: true, createAncestors: true });
			}

			const tmpPath = `${fullPath}.tmp`;
			await IOUtils.writeUTF8(tmpPath, content);
			await IOUtils.move(tmpPath, fullPath);

			const title = wikiCore.extractTitle(content, relPath);
			const pageSummary = summary || wikiCore.extractSummary(content);
			const category = wikiCore.inferCategory(relPath);

			if (autoUpdateIndex && wikiCore.ALLOWED_CATEGORIES.includes(category)) {
				const idxPath = PathUtils.join(this.wikiDir, 'index.md');
				const currentIdx = (await IOUtils.exists(idxPath))
					? await IOUtils.readUTF8(idxPath)
					: wikiCore.DEFAULT_INDEX_MD;
				const nextIdx = wikiCore.upsertIndexEntry(currentIdx, { relPath, title, summary: pageSummary });
				const idxTmp = `${idxPath}.tmp`;
				await IOUtils.writeUTF8(idxTmp, nextIdx);
				await IOUtils.move(idxTmp, idxPath);
			}

			if (logAction && relPath.toLowerCase() !== 'log.md') {
				await this.appendLog({
					action: logAction === 'auto' ? (existed ? 'update' : 'create') : logAction,
					title: `${existed ? 'Updated' : 'Created'} ${relPath}`,
					details: logDetails || pageSummary,
					pagesTouched: [relPath],
				});
			}

			this.invalidateCache();
			return {
				ok: true,
				path: relPath,
				title,
				category,
				created: !existed,
				bytes: content.length,
			};
		}

		async appendLog({ action = 'update', title = '', details = '', pagesTouched = [] } = {}) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			const logPath = PathUtils.join(this.wikiDir, 'log.md');
			const current = (await IOUtils.exists(logPath))
				? await IOUtils.readUTF8(logPath)
				: wikiCore.DEFAULT_LOG_MD;
			const entry = wikiCore.formatLogEntry({ action, title, details, pagesTouched });
			const next = current.endsWith('\n') ? `${current}${entry}` : `${current}\n${entry}`;
			const tmpPath = `${logPath}.tmp`;
			await IOUtils.writeUTF8(tmpPath, next);
			await IOUtils.move(tmpPath, logPath);
			this.invalidateCache();
			return { ok: true, appended: entry.trim() };
		}

		async deletePage(relPath, { updateIndex = true } = {}) {
			const wikiCore = root.ZoteroMindMCPCore.wiki;
			const { relPath: norm, fullPath } = this._resolveDiskPath(relPath);
			if (['index.md', 'log.md', 'schema.md'].includes(norm.toLowerCase())) {
				throw new Error(`Cannot delete core wiki meta file: ${norm}`);
			}
			if (!(await IOUtils.exists(fullPath))) {
				throw new Error(`Wiki page not found: ${norm}`);
			}
			await IOUtils.remove(fullPath);

			if (updateIndex) {
				const idxPath = PathUtils.join(this.wikiDir, 'index.md');
				if (await IOUtils.exists(idxPath)) {
					const currentIdx = await IOUtils.readUTF8(idxPath);
					const nextIdx = wikiCore.removeIndexEntry(currentIdx, norm);
					const idxTmp = `${idxPath}.tmp`;
					await IOUtils.writeUTF8(idxTmp, nextIdx);
					await IOUtils.move(idxTmp, idxPath);
				}
			}

			await this.appendLog({
				action: 'delete',
				title: `Deleted ${norm}`,
				pagesTouched: [norm],
			});

			this.invalidateCache();
			return { ok: true, deleted: norm };
		}

		async getStatusSummary() {
			const pages = await this.loadAllPages();
			const counts = { sources: 0, concepts: 0, entities: 0, syntheses: 0, other: 0 };
			const compiledZoteroKeys = new Set();

			for (const p of pages) {
				if (p.category === 'meta') continue;
				if (counts[p.category] !== undefined) counts[p.category]++;
				else counts.other++;
				if (p.frontmatter?.zotero_key) {
					compiledZoteroKeys.add(String(p.frontmatter.zotero_key));
				}
			}

			const contentPages = pages.filter(p => p.category !== 'meta').length;
			return {
				wikiDir: this.wikiDir,
				totalFiles: pages.length,
				contentPages,
				counts,
				compiledSourcesCount: compiledZoteroKeys.size,
				compiledZoteroKeys: [...compiledZoteroKeys],
			};
		}
	}

	ns.wikiStore = { WikiStore };
})(globalThis);
