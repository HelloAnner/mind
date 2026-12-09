#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ZOTERO_DIR = path.join(ROOT_DIR, 'zotero');
const READER_DIR = path.join(ZOTERO_DIR, 'reader');

const CRITICAL_RULES = new Set([
	'no-undef',
	'no-dupe-keys',
	'no-dupe-args',
	'no-const-assign',
	'no-unreachable',
	'no-func-assign',
	'no-import-assign',
]);

function getChangedFiles() {
	const out = execFileSync('git', ['status', '--porcelain', '-uall'], {
		cwd: ROOT_DIR,
		encoding: 'utf8',
	});
	const files = [];
	for (const line of out.split('\n')) {
		if (!line.trim()) continue;
		const status = line.slice(0, 2);
		if (status.includes('D')) continue;
		let filePath = line.slice(3).trim();
		if (filePath.includes(' -> ')) {
			filePath = filePath.split(' -> ').pop().trim();
		}
		filePath = filePath.replace(/^"|"$/g, '');
		if (fs.existsSync(path.join(ROOT_DIR, filePath))) {
			files.push(filePath);
		}
	}
	return files;
}

function runEslintJson(cwd, args) {
	try {
		const stdout = execFileSync('npx', ['eslint', '--format', 'json', ...args], {
			cwd,
			encoding: 'utf8',
			maxBuffer: 20 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		return JSON.parse(stdout || '[]');
	}
	catch (err) {
		if (err.stdout) {
			try {
				return JSON.parse(err.stdout);
			}
			catch (_) {}
		}
		console.error(err.stderr || err.message);
		process.exit(1);
	}
}

function printCriticalIssues(results, label) {
	let errorCount = 0;
	for (const fileResult of results) {
		for (const msg of fileResult.messages || []) {
			const isFatalParse = msg.fatal || msg.ruleId === null;
			const isCriticalRule = CRITICAL_RULES.has(msg.ruleId);
			if (isFatalParse || isCriticalRule) {
				errorCount++;
				const rel = path.relative(ROOT_DIR, fileResult.filePath);
				const rule = msg.ruleId || 'syntax-error';
				console.error(`  [ERROR] ${rel}:${msg.line}:${msg.column}  ${msg.message} (${rule})`);
			}
		}
	}
	if (errorCount > 0) {
		console.error(`==> ${label} check failed with ${errorCount} critical error(s).`);
	}
	return errorCount;
}

function main() {
	const checkAll = process.argv.includes('--all');
	const changed = checkAll ? [] : getChangedFiles();

	const readerJsFiles = checkAll
		? ['src/common/reader.js', 'src/common/keyboard-manager.js', 'src/common/components/reader-ui.js', 'src/common/components/toolbar.js', 'src/common/components/sidebar/sidebar.js', 'src/common/components/sidebar/annotations-sidebar.js', 'src/common/components/sidebar/sidebar-resizer.js']
		: changed
			.filter(f => f.startsWith('zotero/reader/src/') && /\.(js|jsx|mjs)$/.test(f))
			.map(f => path.relative(READER_DIR, path.join(ROOT_DIR, f)));

	const zoteroJsFiles = checkAll
		? []
		: changed
			.filter(f => (f.startsWith('zotero/chrome/') || f.startsWith('zotero/js-build/')) && /\.(js|jsx|mjs)$/.test(f))
			.map(f => path.relative(ZOTERO_DIR, path.join(ROOT_DIR, f)));

	if (readerJsFiles.length === 0 && zoteroJsFiles.length === 0) {
		console.log('==> [check] No modified JS/JSX/MJS files to check.');
		return;
	}

	let totalErrors = 0;

	if (readerJsFiles.length > 0) {
		console.log(`==> [check] Checking ${readerJsFiles.length} reader file(s)...`);
		const parserOpts = JSON.stringify({
			requireConfigFile: false,
			babelOptions: { presets: ['@babel/preset-react'] },
		});
		const results = runEslintJson(READER_DIR, [
			'--no-eslintrc',
			'--env', 'es2022,browser',
			'--parser', '@babel/eslint-parser',
			'--parser-options', parserOpts,
			'--rule', 'no-undef: error',
			'--rule', 'no-dupe-keys: error',
			'--rule', 'no-dupe-args: error',
			'--rule', 'no-const-assign: error',
			'--rule', 'no-unreachable: error',
			...readerJsFiles,
		]);
		totalErrors += printCriticalIssues(results, 'reader');
	}

	if (zoteroJsFiles.length > 0) {
		console.log(`==> [check] Checking ${zoteroJsFiles.length} zotero file(s)...`);
		const results = runEslintJson(ZOTERO_DIR, zoteroJsFiles);
		totalErrors += printCriticalIssues(results, 'zotero');
	}

	if (totalErrors > 0) {
		process.exit(1);
	}
	console.log('==> [check] All static checks passed.');
}

main();
