'use strict';

(function (root) {
	const ns = (root.ZoteroMindMCPCore = root.ZoteroMindMCPCore || {});

	const DEFAULT_SCHEMA_MD = `# Zotero Mind — LLM Wiki Schema

This wiki is a **compiled knowledge base** maintained by LLMs on top of the user's Zotero library (raw sources).

> Principle: RAG re-derives knowledge on every query. A compiled wiki derives it once at ingest and keeps it current, linked, and contradiction-checked.

## Directory Layout

- \`SCHEMA.md\` — This operating contract (read when starting ingest or lint workflows).
- \`index.md\` — Content-oriented catalog of every wiki page with one-line summaries. **Always read \`index.md\` first on query.**
- \`log.md\` — Append-only chronological ledger of \`ingest\`, \`query\`, \`update\`, and \`lint\` operations.
- \`sources/\` — One compiled summary page per Zotero item/document (must include \`zotero_key\` in YAML frontmatter).
- \`concepts/\` — Core concepts, frameworks, mental models, and recurring ideas synthesized across multiple sources.
- \`entities/\` — People, organizations, projects, systems, tools, and products.
- \`syntheses/\` — High-level comparisons, memos, research answers, and cross-document insights.

## Page Conventions

Every page under \`sources/\`, \`concepts/\`, \`entities/\`, or \`syntheses/\` should start with YAML frontmatter:

\`\`\`yaml
---
title: Page Title
category: concept # source | concept | entity | synthesis
zotero_key: ABCD1234 # required for sources/ pages
tags: [tag1, tag2]
updated: 2026-12-15
---
\`\`\`

Use \`[[folder/page-slug]]\` or \`[[page-slug]]\` wikilinks to cross-reference related pages.

## Core Loops

1. **Query**: Call \`wiki_read_index\` first -> locate relevant pages via \`wiki_search\` / \`wiki_read_page\` -> only drop down to raw Zotero fulltext (\`get_item_text\`) when exact original wording or uncompiled sources are needed -> optionally file valuable synthesis answers back into \`syntheses/\`.
2. **Ingest**: Call \`wiki_list_uncompiled\` (or pick a Zotero \`key\`) -> read raw metadata, annotations, notes, and fulltext (\`get_item\`, \`list_annotations\`, \`list_notes\`, \`get_item_text\`) -> write \`sources/<slug>.md\` with \`zotero_key\` -> update/create related \`concepts/\` and \`entities/\` pages with \`[[wikilinks]]\` -> flag contradictions -> update \`index.md\` and append \`log.md\`.
3. **Lint**: Call \`wiki_lint\` periodically to find broken \`[[wikilinks]]\`, orphan pages, unindexed pages, and stale entries.
`;

	const DEFAULT_INDEX_MD = `# Mind Wiki Index

> Master catalog of compiled knowledge pages. Read this first before searching raw Zotero documents.

## Sources

<!-- sources:start -->
<!-- sources:end -->

## Concepts

<!-- concepts:start -->
<!-- concepts:end -->

## Entities

<!-- entities:start -->
<!-- entities:end -->

## Syntheses

<!-- syntheses:start -->
<!-- syntheses:end -->
`;

	const DEFAULT_LOG_MD = `# Mind Wiki Log

> Chronological append-only ledger of wiki ingest, query, update, and lint operations.

`;

	const ALLOWED_CATEGORIES = ['sources', 'concepts', 'entities', 'syntheses'];

	/**
	 * Validate and normalize a relative wiki path (blocks path traversal & non-markdown files).
	 */
	function normalizeRelativePath(rawPath) {
		if (!rawPath || typeof rawPath !== 'string') {
			throw new Error('Wiki page path is required.');
		}
		let p = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
		if (!p || p.includes('\0')) {
			throw new Error(`Invalid wiki path: "${rawPath}"`);
		}
		const parts = p.split('/').filter(Boolean);
		if (parts.length === 0) {
			throw new Error(`Invalid wiki path: "${rawPath}"`);
		}
		for (const seg of parts) {
			if (seg === '.' || seg === '..' || /[<>:"|?*]/.test(seg)) {
				throw new Error(`Unsafe wiki path segment "${seg}" in "${rawPath}"`);
			}
		}
		let normalized = parts.join('/');
		if (!normalized.toLowerCase().endsWith('.md')) {
			normalized += '.md';
		}
		return normalized;
	}

	function inferCategory(relPath) {
		const lower = String(relPath || '').toLowerCase();
		if (lower === 'index.md' || lower === 'log.md' || lower === 'schema.md') {
			return 'meta';
		}
		const first = lower.split('/')[0];
		if (ALLOWED_CATEGORIES.includes(first)) {
			return first;
		}
		return 'other';
	}

	/**
	 * Lightweight YAML frontmatter parser supporting scalars, inline arrays [a, b], and simple bullet arrays.
	 */
	function parseFrontmatter(content) {
		const text = String(content || '');
		const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
		if (!m) {
			return { frontmatter: {}, body: text };
		}
		const rawYaml = m[1];
		const body = text.slice(m[0].length);
		const fm = {};
		let currentListKey = null;

		for (const rawLine of rawYaml.split(/\r?\n/)) {
			const line = rawLine.trimEnd();
			if (!line.trim() || line.trim().startsWith('#')) continue;

			const bullet = line.match(/^\s*-\s+(.*)$/);
			if (bullet && currentListKey) {
				if (!Array.isArray(fm[currentListKey])) fm[currentListKey] = [];
				fm[currentListKey].push(stripQuotes(bullet[1].trim()));
				continue;
			}

			const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
			if (!kv) {
				currentListKey = null;
				continue;
			}
			const key = kv[1];
			let val = kv[2].trim();
			// Strip trailing inline comments outside quotes
			if (!val.startsWith('"') && !val.startsWith("'")) {
				const hashIdx = val.indexOf(' #');
				if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
			}

			if (val === '') {
				fm[key] = [];
				currentListKey = key;
			}
			else if (val.startsWith('[') && val.endsWith(']')) {
				const inner = val.slice(1, -1).trim();
				fm[key] = inner
					? inner.split(',').map(s => stripQuotes(s.trim())).filter(Boolean)
					: [];
				currentListKey = null;
			}
			else if (val === 'true' || val === 'false') {
				fm[key] = val === 'true';
				currentListKey = null;
			}
			else {
				fm[key] = stripQuotes(val);
				currentListKey = null;
			}
		}

		return { frontmatter: fm, body };
	}

	function stripQuotes(s) {
		if (!s) return '';
		if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
			return s.slice(1, -1);
		}
		return s;
	}

	function extractTitle(content, relPath) {
		const { frontmatter, body } = parseFrontmatter(content);
		if (frontmatter.title && typeof frontmatter.title === 'string') {
			return frontmatter.title.trim();
		}
		const h1 = body.match(/^#\s+(.+)$/m);
		if (h1 && h1[1]) {
			return h1[1].trim();
		}
		const base = String(relPath || '').split('/').pop() || relPath;
		return base.replace(/\.md$/i, '');
	}

	function extractSummary(content) {
		const { frontmatter, body } = parseFrontmatter(content);
		if (frontmatter.summary && typeof frontmatter.summary === 'string') {
			return frontmatter.summary.trim();
		}
		for (const rawLine of body.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line) continue;
			if (line.startsWith('#') || line.startsWith('>') || line.startsWith('```') || line.startsWith('---')) continue;
			return line.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target).slice(0, 160);
		}
		return '';
	}

	/**
	 * Extract unique [[wikilink]] targets (normalized without aliases or #anchors).
	 */
	function extractWikilinks(content) {
		const text = String(content || '');
		const links = new Set();
		const regex = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
		let m;
		while ((m = regex.exec(text)) !== null) {
			const target = m[1].trim().replace(/\\/g, '/').replace(/^\/+/, '');
			if (target) {
				links.add(target);
			}
		}
		return [...links];
	}

	/**
	 * Resolve a [[wikilink]] target against the set of known relative wiki paths.
	 */
	function resolveWikilinkTarget(target, allPathsSet, basenameMap) {
		const clean = String(target || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
		if (!clean) return null;
		const withExt = clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`;
		if (allPathsSet.has(withExt)) return withExt;
		const lower = withExt.toLowerCase();
		for (const p of allPathsSet) {
			if (p.toLowerCase() === lower) return p;
		}
		const baseKey = clean.replace(/\.md$/i, '').split('/').pop().toLowerCase();
		const byBase = basenameMap.get(baseKey);
		if (byBase && byBase.length > 0) {
			return byBase[0];
		}
		return null;
	}

	function buildPageGraph(pages) {
		const allPathsSet = new Set(pages.map(p => p.path));
		const basenameMap = new Map();
		for (const p of pages) {
			const stem = p.path.replace(/\.md$/i, '').split('/').pop().toLowerCase();
			if (!basenameMap.has(stem)) basenameMap.set(stem, []);
			basenameMap.get(stem).push(p.path);
		}

		const backlinks = new Map();
		const brokenLinks = [];
		for (const p of pages) {
			backlinks.set(p.path, []);
		}

		for (const p of pages) {
			if (p.category === 'meta') {
				p.resolvedLinks = [];
				continue;
			}
			const resolvedTargets = [];
			for (const rawTarget of p.links || []) {
				const resolved = resolveWikilinkTarget(rawTarget, allPathsSet, basenameMap);
				if (resolved) {
					resolvedTargets.push(resolved);
					if (resolved !== p.path) {
						backlinks.get(resolved)?.push(p.path);
					}
				}
				else {
					brokenLinks.push({ from: p.path, target: rawTarget });
				}
			}
			p.resolvedLinks = resolvedTargets;
		}

		for (const p of pages) {
			p.backlinks = [...new Set(backlinks.get(p.path) || [])];
		}

		return { brokenLinks, allPathsSet, basenameMap };
	}

	/**
	 * Upsert or remove a page entry inside index.md under its category section.
	 */
	function upsertIndexEntry(indexMd, { relPath, title, summary = '' }) {
		const category = inferCategory(relPath);
		if (!ALLOWED_CATEGORIES.includes(category)) {
			return indexMd;
		}

		let content = String(indexMd || DEFAULT_INDEX_MD);
		const slugNoExt = relPath.replace(/\.md$/i, '');
		const entryLine = `- [[${slugNoExt}|${title}]]${summary ? ` — ${summary}` : ''}`;

		// Remove any existing bullet referencing this path (with or without .md / alias)
		const escapedSlug = slugNoExt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const lineRegex = new RegExp(`^-\\s+\\[\\[${escapedSlug}(?:\\.md)?(?:\\|[^\\]]*)?\\]\\].*$\\r?\\n?`, 'gm');
		content = content.replace(lineRegex, '');

		const startMarker = `<!-- ${category}:start -->`;
		const endMarker = `<!-- ${category}:end -->`;
		const startIdx = content.indexOf(startMarker);
		const endIdx = content.indexOf(endMarker);

		if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
			const before = content.slice(0, endIdx);
			const after = content.slice(endIdx);
			const needsNewline = before.length > 0 && !before.endsWith('\n');
			return `${before}${needsNewline ? '\n' : ''}${entryLine}\n${after}`;
		}

		// Fallback: append at bottom
		const needsNewline = content.length > 0 && !content.endsWith('\n');
		return `${content}${needsNewline ? '\n' : ''}${entryLine}\n`;
	}

	function removeIndexEntry(indexMd, relPath) {
		const slugNoExt = String(relPath || '').replace(/\.md$/i, '');
		const escapedSlug = slugNoExt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const lineRegex = new RegExp(`^-\\s+\\[\\[${escapedSlug}(?:\\.md)?(?:\\|[^\\]]*)?\\]\\].*$\\r?\\n?`, 'gm');
		return String(indexMd || '').replace(lineRegex, '');
	}

	function formatLogEntry({ action = 'update', title = '', details = '', pagesTouched = [], timestamp = null } = {}) {
		const d = timestamp ? new Date(timestamp) : new Date();
		const pad = n => String(n).padStart(2, '0');
		const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
		const lines = [`## [${stamp}] ${action} | ${title || action}`];
		if (details) {
			lines.push(String(details).trim());
		}
		if (Array.isArray(pagesTouched) && pagesTouched.length > 0) {
			const refs = pagesTouched.map(p => `[[${String(p).replace(/\.md$/i, '')}]]`).join(', ');
			lines.push(`- Pages: ${refs}`);
		}
		return lines.join('\n') + '\n\n';
	}

	function searchPages(pages, { query = '', category = null, tag = null, limit = 20 } = {}) {
		const q = String(query || '').trim().toLowerCase();
		const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
		const maxResults = Math.max(1, Math.min(100, Number(limit) || 20));
		const scored = [];

		for (const p of pages) {
			if (category && p.category !== category) continue;
			if (tag) {
				const tags = Array.isArray(p.frontmatter?.tags) ? p.frontmatter.tags.map(t => String(t).toLowerCase()) : [];
				if (!tags.includes(String(tag).toLowerCase())) continue;
			}
			if (tokens.length === 0) {
				scored.push({ page: p, score: 1, snippets: [p.summary].filter(Boolean) });
				continue;
			}

			const titleLower = (p.title || '').toLowerCase();
			const pathLower = (p.path || '').toLowerCase();
			const tagsLower = Array.isArray(p.frontmatter?.tags) ? p.frontmatter.tags.join(' ').toLowerCase() : '';
			const contentLower = (p.content || '').toLowerCase();

			let score = 0;
			let matchedTokens = 0;
			for (const tok of tokens) {
				let hit = false;
				if (titleLower.includes(tok)) {
					score += 10;
					hit = true;
				}
				if (pathLower.includes(tok)) {
					score += 6;
					hit = true;
				}
				if (tagsLower.includes(tok)) {
					score += 5;
					hit = true;
				}
				if (contentLower.includes(tok)) {
					score += 2;
					hit = true;
				}
				if (hit) matchedTokens++;
			}

			if (matchedTokens === 0) continue;
			if (matchedTokens === tokens.length) score += 8;

			// Extract matching line snippets
			const snippets = [];
			const lines = String(p.content || '').split(/\r?\n/);
			for (let i = 0; i < lines.length && snippets.length < 3; i++) {
				const l = lines[i].trim();
				if (!l || l === '---') continue;
				const ll = l.toLowerCase();
				if (tokens.some(t => ll.includes(t))) {
					snippets.push(`L${i + 1}: ${l.slice(0, 180)}`);
				}
			}

			scored.push({ page: p, score, snippets });
		}

		scored.sort((a, b) => b.score - a.score || (b.page.mtimeMs || 0) - (a.page.mtimeMs || 0));
		return scored.slice(0, maxResults).map(({ page, score, snippets }) => ({
			path: page.path,
			title: page.title,
			category: page.category,
			zoteroKey: page.frontmatter?.zotero_key || null,
			tags: Array.isArray(page.frontmatter?.tags) ? page.frontmatter.tags : [],
			summary: page.summary,
			score,
			snippets,
		}));
	}

	function lintPages(pages, indexMd, knownZoteroKeys = null) {
		const { brokenLinks, allPathsSet } = buildPageGraph(pages);
		const indexLinks = new Set(
			extractWikilinks(indexMd).map(t => (t.toLowerCase().endsWith('.md') ? t : `${t}.md`).toLowerCase())
		);

		const unindexedPages = [];
		const orphanPages = [];
		const missingZoteroKeyInSources = [];
		const staleZoteroKeys = [];

		for (const p of pages) {
			if (p.category === 'meta') continue;
			if (!indexLinks.has(p.path.toLowerCase())) {
				unindexedPages.push(p.path);
			}
			if ((p.backlinks || []).length === 0) {
				orphanPages.push(p.path);
			}
			if (p.category === 'sources') {
				const zk = p.frontmatter?.zotero_key;
				if (!zk) {
					missingZoteroKeyInSources.push(p.path);
				}
				else if (knownZoteroKeys && !knownZoteroKeys.has(String(zk))) {
					staleZoteroKeys.push({ path: p.path, zoteroKey: String(zk) });
				}
			}
		}

		const staleIndexEntries = [];
		const allLower = new Set([...allPathsSet].map(x => x.toLowerCase()));
		for (const idxLink of indexLinks) {
			if (!allLower.has(idxLink)) {
				staleIndexEntries.push(idxLink);
			}
		}

		return {
			totalPages: pages.length,
			contentPages: pages.filter(p => p.category !== 'meta').length,
			brokenLinks,
			unindexedPages,
			orphanPages,
			staleIndexEntries,
			missingZoteroKeyInSources,
			staleZoteroKeys,
			healthy: brokenLinks.length === 0 && unindexedPages.length === 0 && staleIndexEntries.length === 0,
		};
	}

	const api = {
		DEFAULT_SCHEMA_MD,
		DEFAULT_INDEX_MD,
		DEFAULT_LOG_MD,
		ALLOWED_CATEGORIES,
		normalizeRelativePath,
		inferCategory,
		parseFrontmatter,
		extractTitle,
		extractSummary,
		extractWikilinks,
		buildPageGraph,
		upsertIndexEntry,
		removeIndexEntry,
		formatLogEntry,
		searchPages,
		lintPages,
	};

	ns.wiki = api;
	if (typeof module !== 'undefined' && module.exports) {
		module.exports = api;
	}
})(typeof globalThis !== 'undefined' ? globalThis : this);
