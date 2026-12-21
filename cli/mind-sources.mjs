import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_SOURCES_ROOT = process.env.ZMIND_SOURCES_DIR
	|| path.join(os.homedir(), 'Zotero', 'mind-sources');

export const BUILD_PDF_SCRIPT = path.join(
	os.homedir(),
	'.gemini',
	'skills',
	'print-study-pdf',
	'scripts',
	'build_pdf.py',
);

const ALLOWED_SOURCE_EXTS = new Set([
	'.tex', '.svg', '.sty', '.cls', '.bib', '.bst', '.def', '.cfg',
	'.json', '.csv', '.tsv', '.md', '.txt', '.py', '.sh',
	'.png', '.jpg', '.jpeg', '.webp',
]);

const SKIP_DIR_NAMES = new Set([
	'.git', 'node_modules', '__pycache__', '.cache', 'preview', 'qa',
]);

const SKIP_FILE_NAMES = new Set([
	'.DS_Store', 'Thumbs.db', 'meta.json',
]);

export function getSourcesRoot() {
	return DEFAULT_SOURCES_ROOT;
}

export function getIndexPath() {
	return path.join(getSourcesRoot(), 'index.json');
}

function emptyIndex() {
	return {
		version: 1,
		updatedAt: new Date().toISOString(),
		byKey: {},
		bySeries: {},
		records: {},
	};
}

export function loadSourcesIndex() {
	const indexPath = getIndexPath();
	try {
		if (fs.existsSync(indexPath)) {
			const raw = fs.readFileSync(indexPath, 'utf8');
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') {
				return {
					version: 1,
					updatedAt: parsed.updatedAt || new Date().toISOString(),
					byKey: parsed.byKey && typeof parsed.byKey === 'object' ? parsed.byKey : {},
					bySeries: parsed.bySeries && typeof parsed.bySeries === 'object' ? parsed.bySeries : {},
					records: parsed.records && typeof parsed.records === 'object' ? parsed.records : {},
				};
			}
		}
	}
	catch (_) {
		// Fall back to empty index if unreadable
	}
	return emptyIndex();
}

export function saveSourcesIndex(index) {
	const root = getSourcesRoot();
	fs.mkdirSync(root, { recursive: true });
	index.version = 1;
	index.updatedAt = new Date().toISOString();
	const indexPath = getIndexPath();
	const tmpPath = `${indexPath}.tmp.${process.pid}.${Date.now()}`;
	fs.writeFileSync(tmpPath, JSON.stringify(index, null, 2) + '\n', 'utf8');
	fs.renameSync(tmpPath, indexPath);
}

function sha256File(filePath) {
	try {
		if (!filePath || !fs.existsSync(filePath)) return null;
		const hash = crypto.createHash('sha256');
		hash.update(fs.readFileSync(filePath));
		return hash.digest('hex');
	}
	catch (_) {
		return null;
	}
}

function slugifyTitle(title, fallbackKey) {
	const clean = String(title || '')
		.replace(/\s*\(?\s*v\d+\s*\)?\s*$/i, '')
		.replace(/\.pdf$/i, '')
		.trim();

	// Keep ASCII words + CJK chars, normalize separators to single hyphen
	const slug = clean
		.replace(/[\\/:*?"<>|]+/g, ' ')
		.replace(/[^\p{L}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 48)
		.replace(/-+$/g, '');

	const keySuffix = String(fallbackKey || crypto.randomBytes(3).toString('hex'))
		.replace(/[^A-Za-z0-9]/g, '')
		.toLowerCase()
		.slice(0, 8);

	return slug ? `${slug}-${keySuffix}` : `doc-${keySuffix}`;
}

export function suggestNextVersionTitle(currentTitle, nextVersion) {
	const base = String(currentTitle || 'document').trim();
	const versionTag = `v${nextVersion}`;
	// Replace trailing "(v2)" or " v2" or "-v2"
	if (/\(\s*v\d+\s*\)$/i.test(base)) {
		return base.replace(/\(\s*v\d+\s*\)$/i, `(${versionTag})`);
	}
	if (/([\s_-])v\d+$/i.test(base)) {
		return base.replace(/([\s_-])v\d+$/i, `$1${versionTag}`);
	}
	return `${base} ${versionTag}`;
}

function collectSourceFiles(srcRoot) {
	const collected = [];
	function walk(dir, relPrefix) {
		const entries = fs.readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name.startsWith('.') && entry.name !== '.latexmkrc') continue;
			if (SKIP_FILE_NAMES.has(entry.name)) continue;
			const full = path.join(dir, entry.name);
			const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (SKIP_DIR_NAMES.has(entry.name)) continue;
				walk(full, rel);
			}
			else if (entry.isFile()) {
				const ext = path.extname(entry.name).toLowerCase();
				if (!ALLOWED_SOURCE_EXTS.has(ext)) continue;
				collected.push({ full, rel, ext });
			}
		}
	}
	walk(srcRoot, '');
	collected.sort((a, b) => a.rel.localeCompare(b.rel));
	return collected;
}

function detectTexMetadata(texPath) {
	let language = 'zh';
	let layout = 'study';
	try {
		const text = fs.readFileSync(texPath, 'utf8').slice(0, 4000);
		const pkgMatch = text.match(/\\usepackage(?:\[([^\]]*)\])?\{print-study\}/);
		if (pkgMatch && pkgMatch[1]) {
			const opts = pkgMatch[1].split(',').map(s => s.trim().toLowerCase());
			if (opts.includes('en')) language = 'en';
			for (const candidate of ['study', 'compact', 'margin', 'twocol']) {
				if (opts.includes(candidate)) {
					layout = candidate;
					break;
				}
			}
		}
	}
	catch (_) {}
	return { language, layout };
}

function resolveMainTexRel(collected, explicitTexPath, srcRoot) {
	if (explicitTexPath) {
		const absExplicit = path.resolve(explicitTexPath);
		const rel = path.relative(srcRoot, absExplicit).split(path.sep).join('/');
		if (!rel.startsWith('..') && fs.existsSync(absExplicit)) {
			return rel;
		}
	}
	const texFiles = collected.filter(f => f.ext === '.tex');
	if (!texFiles.length) return null;
	// Prefer top-level main.tex / monograph.tex / single top-level .tex
	const topLevel = texFiles.filter(f => !f.rel.includes('/'));
	const pool = topLevel.length ? topLevel : texFiles;
	const preferred = pool.find(f => /^(main|monograph|index|paper|report)\.tex$/i.test(path.basename(f.rel)));
	return (preferred || pool[0]).rel;
}

function registerRecordKeys(index, record) {
	for (const k of [record.itemKey, record.attachmentKey, record.parentItemKey]) {
		if (k) {
			index.byKey[k] = record.recordId;
		}
	}
	if (!Array.isArray(index.bySeries[record.seriesId])) {
		index.bySeries[record.seriesId] = [];
	}
	if (!index.bySeries[record.seriesId].includes(record.recordId)) {
		index.bySeries[record.seriesId].push(record.recordId);
	}
}

export function hydrateSourceRecord(record, index = null) {
	if (!record) return null;
	const root = getSourcesRoot();
	const absSourceDir = path.join(root, record.sourceDir);
	const absMainTex = record.mainTex ? path.join(absSourceDir, record.mainTex) : null;
	const absSvgFiles = (record.svgFiles || []).map(f => path.join(absSourceDir, f));
	const exists = fs.existsSync(absSourceDir);

	let seriesVersions = [];
	let latestVersion = record.version || 1;
	if (index && record.seriesId && Array.isArray(index.bySeries[record.seriesId])) {
		seriesVersions = index.bySeries[record.seriesId]
			.map(rid => index.records[rid])
			.filter(Boolean)
			.sort((a, b) => (a.version || 1) - (b.version || 1))
			.map(r => ({
				recordId: r.recordId,
				version: r.version,
				versionLabel: r.versionLabel,
				itemKey: r.itemKey,
				attachmentKey: r.attachmentKey || null,
				title: r.title,
				createdAt: r.createdAt,
			}));
		if (seriesVersions.length) {
			latestVersion = Math.max(latestVersion, ...seriesVersions.map(v => v.version || 1));
		}
	}

	const nextVersion = latestVersion + 1;
	const suggestedNextTitle = suggestNextVersionTitle(record.title, nextVersion);

	return {
		...record,
		exists,
		absSourceDir,
		absMainTex,
		absSvgFiles,
		svgCount: (record.svgFiles || []).length,
		seriesVersions,
		latestVersion,
		nextVersion,
		nextVersionLabel: `v${nextVersion}`,
		suggestedNextTitle,
	};
}

/**
 * Look up a source record by Zotero itemKey, attachmentKey, parentItemKey, recordId, or seriesId.
 */
export function findSourceRecord(ref, index = null) {
	const idx = index || loadSourcesIndex();
	if (!ref) return null;
	const key = String(ref).trim();
	if (!key) return null;

	// 1. Direct recordId
	if (idx.records[key]) {
		return hydrateSourceRecord(idx.records[key], idx);
	}
	// 2. Zotero key lookup (itemKey / attachmentKey / parentItemKey)
	const mappedId = idx.byKey[key];
	if (mappedId && idx.records[mappedId]) {
		return hydrateSourceRecord(idx.records[mappedId], idx);
	}
	// 3. Series ID lookup -> return latest version in that series
	const seriesIds = idx.bySeries[key];
	if (Array.isArray(seriesIds) && seriesIds.length) {
		const latest = seriesIds
			.map(rid => idx.records[rid])
			.filter(Boolean)
			.sort((a, b) => (b.version || 1) - (a.version || 1))[0];
		if (latest) {
			return hydrateSourceRecord(latest, idx);
		}
	}
	return null;
}

/**
 * Find source record matching any of several Zotero keys (e.g. item.key, attachment.key, parentKey).
 */
export function findSourceByAnyKey(keys = []) {
	const idx = loadSourcesIndex();
	for (const k of keys) {
		if (!k) continue;
		const hit = findSourceRecord(k, idx);
		if (hit) return hit;
	}
	return null;
}

/**
 * Archive native LaTeX & SVG source files into ~/Zotero/mind-sources/<seriesId>/vN/
 * and register the Zotero itemKey/attachmentKey in index.json.
 */
export function archivePdfSource({
	sourceDir,
	texFile = null,
	itemKey,
	attachmentKey = null,
	parentItemKey = null,
	title = '',
	collections = [],
	tags = [],
	pdfPath = null,
	basedOn = null,
	note = '',
}) {
	if (!itemKey) {
		throw new Error('itemKey is required to archive PDF source.');
	}

	let resolvedSrcDir = sourceDir ? path.resolve(sourceDir) : null;
	let resolvedTex = texFile ? path.resolve(texFile) : null;
	if (!resolvedSrcDir && resolvedTex) {
		resolvedSrcDir = path.dirname(resolvedTex);
	}
	if (!resolvedSrcDir || !fs.existsSync(resolvedSrcDir)) {
		throw new Error(`Source directory does not exist: ${resolvedSrcDir || '(empty)'}`);
	}
	if (!fs.statSync(resolvedSrcDir).isDirectory()) {
		throw new Error(`--source-dir must be a directory: ${resolvedSrcDir}`);
	}

	const collected = collectSourceFiles(resolvedSrcDir);
	if (!collected.length) {
		throw new Error(`No LaTeX/SVG source files found in ${resolvedSrcDir}`);
	}

	const mainTex = resolveMainTexRel(collected, resolvedTex, resolvedSrcDir);
	if (!mainTex) {
		throw new Error(`No .tex file found in ${resolvedSrcDir}. Pass --tex <file.tex> if needed.`);
	}

	const index = loadSourcesIndex();

	// Determine seriesId & version number (never overwrite previous version!)
	let seriesId;
	let version = 1;
	let basedOnRecordId = null;
	let basedOnKey = null;

	if (basedOn) {
		const prev = findSourceRecord(basedOn, index);
		if (prev) {
			seriesId = prev.seriesId;
			version = prev.latestVersion + 1;
			basedOnRecordId = prev.recordId;
			basedOnKey = prev.itemKey;
		}
		else {
			basedOnKey = String(basedOn).trim();
		}
	}

	// If re-attaching to an existing exact itemKey, update its version directory in place only if same itemKey
	const existingForItem = findSourceRecord(itemKey, index);
	if (!basedOn && existingForItem && (existingForItem.itemKey === itemKey || existingForItem.attachmentKey === itemKey)) {
		seriesId = existingForItem.seriesId;
		version = existingForItem.version;
		basedOnRecordId = existingForItem.basedOnRecordId || null;
		basedOnKey = existingForItem.basedOnKey || null;
	}

	if (!seriesId) {
		seriesId = slugifyTitle(title || path.basename(mainTex, '.tex'), itemKey);
		const existingSeries = index.bySeries[seriesId];
		if (Array.isArray(existingSeries) && existingSeries.length) {
			const maxV = Math.max(...existingSeries.map(rid => index.records[rid]?.version || 1));
			version = maxV + 1;
		}
	}

	const versionLabel = `v${version}`;
	const relSourceDir = `${seriesId}/${versionLabel}`;
	const destDir = path.join(getSourcesRoot(), seriesId, versionLabel);

	// Copy files cleanly (avoid copying onto self if user pointed directly into mind-sources)
	const sameDir = path.resolve(resolvedSrcDir) === path.resolve(destDir);
	fs.mkdirSync(destDir, { recursive: true });
	if (!sameDir) {
		for (const f of collected) {
			const target = path.join(destDir, ...f.rel.split('/'));
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.copyFileSync(f.full, target);
		}
	}

	const { language, layout } = detectTexMetadata(path.join(destDir, ...mainTex.split('/')));
	const svgFiles = collected.filter(f => f.ext === '.svg').map(f => f.rel);
	const allFiles = collected.map(f => f.rel);
	const nowIso = new Date().toISOString();

	const recordId = relSourceDir;
	const record = {
		recordId,
		seriesId,
		version,
		versionLabel,
		itemKey,
		attachmentKey: attachmentKey || itemKey,
		parentItemKey: parentItemKey || null,
		basedOnKey,
		basedOnRecordId,
		title: title || path.basename(mainTex, '.tex'),
		collections: Array.isArray(collections) ? collections : [],
		tags: Array.isArray(tags) ? tags : [],
		pdfPath: pdfPath || null,
		pdfSha256: sha256File(pdfPath),
		sourceDir: relSourceDir,
		mainTex,
		svgFiles,
		allFiles,
		language,
		layout,
		buildScript: BUILD_PDF_SCRIPT,
		note: String(note || '').trim(),
		createdAt: existingForItem?.recordId === recordId ? (existingForItem.createdAt || nowIso) : nowIso,
		updatedAt: nowIso,
	};

	fs.writeFileSync(path.join(destDir, 'meta.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');

	index.records[recordId] = record;
	registerRecordKeys(index, record);
	saveSourcesIndex(index);

	return hydrateSourceRecord(record, index);
}

/**
 * List archived PDF sources (newest first), optionally filtered by query or seriesId.
 */
export function listSourceRecords({ query = '', series = '', limit = 50 } = {}) {
	const index = loadSourcesIndex();
	const q = String(query || '').trim().toLowerCase();
	const seriesFilter = String(series || '').trim();

	let items = Object.values(index.records)
		.filter(Boolean)
		.map(r => hydrateSourceRecord(r, index));

	if (seriesFilter) {
		items = items.filter(r => r.seriesId === seriesFilter);
	}
	if (q) {
		items = items.filter((r) => {
			return (
				(r.title && r.title.toLowerCase().includes(q))
				|| (r.seriesId && r.seriesId.toLowerCase().includes(q))
				|| (r.itemKey && r.itemKey.toLowerCase().includes(q))
				|| (r.attachmentKey && r.attachmentKey.toLowerCase().includes(q))
				|| (r.collections || []).some(c => c.toLowerCase().includes(q))
			);
		});
	}

	items.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
	const total = items.length;
	if (limit > 0 && items.length > limit) {
		items = items.slice(0, limit);
	}
	return {
		sourcesRoot: getSourcesRoot(),
		indexPath: getIndexPath(),
		total,
		count: items.length,
		sources: items,
	};
}

/**
 * Fork an archived PDF's native LaTeX & SVG sources into an editable working directory
 * and return exact build & re-import commands for the next version (v2/v3/...).
 */
export function forkSourceToWorkDir(ref, { outDir = null } = {}) {
	const index = loadSourcesIndex();
	const source = findSourceRecord(ref, index);
	if (!source) {
		throw new Error(`No archived LaTeX/SVG source found for "${ref}". Run "zmind source list" to see tracked PDFs.`);
	}
	if (!source.exists) {
		throw new Error(`Archived source directory is missing on disk: ${source.absSourceDir}`);
	}

	const nextLabel = source.nextVersionLabel;
	const targetDir = outDir
		? path.resolve(outDir)
		: path.join(os.tmpdir(), `print-study-rev-${source.seriesId}-${nextLabel}`);

	fs.mkdirSync(targetDir, { recursive: true });
	for (const rel of (source.allFiles || [])) {
		const srcFile = path.join(source.absSourceDir, ...rel.split('/'));
		if (!fs.existsSync(srcFile)) continue;
		const dstFile = path.join(targetDir, ...rel.split('/'));
		fs.mkdirSync(path.dirname(dstFile), { recursive: true });
		fs.copyFileSync(srcFile, dstFile);
	}

	const workMainTex = path.join(targetDir, ...source.mainTex.split('/'));
	const workSvgFiles = (source.svgFiles || []).map(f => path.join(targetDir, ...f.split('/')));
	const safePdfName = `${source.suggestedNextTitle.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.pdf`;
	const outputPdfPath = path.join(targetDir, safePdfName);
	const previewDir = path.join(targetDir, 'qa-preview');
	const targetCollection = (source.collections && source.collections[0]) || '';

	const buildCmd = `python3 ${JSON.stringify(source.buildScript || BUILD_PDF_SCRIPT)} ${JSON.stringify(workMainTex)} -o ${JSON.stringify(outputPdfPath)} --preview-dir ${JSON.stringify(previewDir)}`;
	const importParts = [
		'zmind item import',
		JSON.stringify(outputPdfPath),
		targetCollection ? `--collection ${JSON.stringify(targetCollection)}` : '',
		`--title ${JSON.stringify(source.suggestedNextTitle)}`,
		`--source-dir ${JSON.stringify(targetDir)}`,
		`--based-on ${JSON.stringify(source.itemKey)}`,
	].filter(Boolean);

	return {
		source,
		workDir: targetDir,
		mainTexPath: workMainTex,
		svgFiles: workSvgFiles,
		nextVersion: source.nextVersion,
		nextVersionLabel: nextLabel,
		suggestedTitle: source.suggestedNextTitle,
		targetCollection: targetCollection || null,
		outputPdfPath,
		previewDir,
		commands: {
			compile: buildCmd,
			import: importParts.join(' '),
		},
	};
}

export function removeSourceRecord(ref, { deleteFiles = false } = {}) {
	const index = loadSourcesIndex();
	const source = findSourceRecord(ref, index);
	if (!source) {
		throw new Error(`No archived source found for "${ref}".`);
	}

	delete index.records[source.recordId];
	for (const [k, rid] of Object.entries(index.byKey)) {
		if (rid === source.recordId) {
			delete index.byKey[k];
		}
	}
	if (Array.isArray(index.bySeries[source.seriesId])) {
		index.bySeries[source.seriesId] = index.bySeries[source.seriesId].filter(rid => rid !== source.recordId);
		if (index.bySeries[source.seriesId].length === 0) {
			delete index.bySeries[source.seriesId];
		}
	}
	saveSourcesIndex(index);

	let filesDeleted = false;
	if (deleteFiles && source.absSourceDir && fs.existsSync(source.absSourceDir)) {
		fs.rmSync(source.absSourceDir, { recursive: true, force: true });
		filesDeleted = true;
	}

	return {
		removedRecordId: source.recordId,
		itemKey: source.itemKey,
		absSourceDir: source.absSourceDir,
		filesDeleted,
	};
}
