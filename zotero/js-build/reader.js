'use strict';

const crypto = require('crypto');
const fs = require('fs-extra');
const path = require('path');
const util = require('util');
const exec = util.promisify(require('child_process').exec);
const { getSignatures, writeSignatures, onSuccess, onError } = require('./utils');
const { buildsURL } = require('./config');

async function collectFileMetadata(rootDir, relPath, out) {
	const fullPath = path.join(rootDir, relPath);
	let stat;
	try {
		stat = await fs.stat(fullPath);
	}
	catch (_) {
		return;
	}
	if (stat.isDirectory()) {
		const entries = (await fs.readdir(fullPath)).sort();
		for (const entry of entries) {
			if (entry === 'node_modules' || entry === '.git' || entry === '.DS_Store') {
				continue;
			}
			await collectFileMetadata(rootDir, path.join(relPath, entry), out);
		}
	}
	else if (stat.isFile()) {
		out.push(`${relPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
	}
}

async function computeReaderSourceHash(modulePath) {
	const watchTargets = [
		'src',
		'res',
		'structured-document-text/src',
		'pdfjs/pdf.js/src/display/blender',
		'pdfjs/viewer.css',
		'webpack.config.js',
		'package.json',
		'index.reader.html',
		'index.read-aloud-first-run.html',
		'index.read-aloud-voices.html',
	];
	const metadata = [];
	for (const target of watchTargets) {
		await collectFileMetadata(modulePath, target, metadata);
	}
	return crypto.createHash('sha1').update(metadata.join('\n')).digest('hex');
}

async function hasCompleteReaderOutput(dir) {
	const requiredFiles = [
		path.join(dir, 'reader.js'),
		path.join(dir, 'reader.css'),
		path.join(dir, 'reader.html'),
		path.join(dir, 'pdf', 'build', 'pdf.mjs'),
	];
	for (const file of requiredFiles) {
		if (!(await fs.pathExists(file))) {
			return false;
		}
	}
	return true;
}

async function syncReaderBuildToTarget(localBuildDir, targetDir) {
	await fs.ensureDir(targetDir);
	const localPdfMjs = path.join(localBuildDir, 'pdf', 'build', 'pdf.mjs');
	const targetPdfMjs = path.join(targetDir, 'pdf', 'build', 'pdf.mjs');
	let skipPdfCopy = false;
	if ((await fs.pathExists(localPdfMjs)) && (await fs.pathExists(targetPdfMjs))) {
		const [srcStat, dstStat] = await Promise.all([fs.stat(localPdfMjs), fs.stat(targetPdfMjs)]);
		skipPdfCopy = srcStat.size === dstStat.size && Math.trunc(srcStat.mtimeMs) === Math.trunc(dstStat.mtimeMs);
	}

	const entries = await fs.readdir(localBuildDir);
	const expectedNames = new Set(entries);

	// Remove stale top-level entries in targetDir (preserving pdf/ when intact)
	for (const existing of await fs.readdir(targetDir)) {
		if (!expectedNames.has(existing)) {
			await fs.remove(path.join(targetDir, existing));
		}
	}

	for (const entry of entries) {
		if (entry === 'pdf' && skipPdfCopy) {
			continue;
		}
		const src = path.join(localBuildDir, entry);
		const dest = path.join(targetDir, entry);
		await fs.copy(src, dest, { overwrite: true, preserveTimestamps: true });
	}
}

async function getReader(signatures) {
	const t1 = Date.now();

	const modulePath = path.join(__dirname, '..', 'reader');
	const targetDir = path.join(__dirname, '..', 'build', 'resource', 'reader');
	const localBuildDir = path.join(modulePath, 'build', 'zotero');
	const localPdfDir = path.join(localBuildDir, 'pdf');
	const pdfMjsPath = path.join(localPdfDir, 'build', 'pdf.mjs');

	let hash = '09af7187f0b219cec3e32f5fec56f77269a44b67';
	if (await fs.pathExists(path.join(modulePath, '.git'))) {
		try {
			const { stdout } = await exec('git rev-parse HEAD', { cwd: modulePath });
			hash = stdout.trim();
		} catch (e) {}
	}

	const sourceHash = await computeReaderSourceHash(modulePath);
	if (
		signatures['reader']
		&& signatures['reader'].sourceHash === sourceHash
		&& (await hasCompleteReaderOutput(targetDir))
	) {
		return {
			action: 'reader',
			count: 0,
			totalCount: 1,
			processingTime: Date.now() - t1
		};
	}

	// Ensure prebuilt pdf.js assets exist inside reader/build/zotero/pdf
	if (!(await fs.pathExists(pdfMjsPath))) {
		const existingTargetPdf = path.join(targetDir, 'pdf');
		if (await fs.pathExists(path.join(existingTargetPdf, 'build', 'pdf.mjs'))) {
			await fs.ensureDir(localBuildDir);
			await fs.copy(existingTargetPdf, localPdfDir);
		}
		else {
			try {
				const filename = hash + '.zip';
				const tmpDir = path.join(__dirname, '..', 'tmp', 'builds', 'reader');
				const url = buildsURL + 'reader/' + filename;
				await fs.ensureDir(tmpDir);
				await fs.ensureDir(localBuildDir);
				await exec(
					`cd ${tmpDir}`
					+ ` && (test -f ${filename} || curl -f ${url} -o ${filename})`
					+ ` && unzip -o ${filename} 'zotero/pdf/*' -d ${tmpDir}/extracted`
				);
				await fs.copy(path.join(tmpDir, 'extracted', 'zotero', 'pdf'), localPdfDir);
				await fs.remove(path.join(tmpDir, 'extracted'));
			}
			catch (e) {
				await exec('PDFJS_CONFIG=zotero bash pdfjs/build', { cwd: modulePath });
			}
		}
	}

	if (!(await fs.pathExists(path.join(modulePath, 'node_modules', '.bin', 'webpack')))) {
		const env = { ...process.env };
		delete env.NODE_ENV;
		delete env.npm_config_allow_scripts;
		delete env.NPM_CONFIG_ALLOW_SCRIPTS;
		env.NPM_CONFIG_USERCONFIG = '/dev/null';
		await exec('npm ci --include=dev', { cwd: modulePath, env });
	}

	// Build local reader source with webpack (uses persistent filesystem cache; preserves build/zotero/pdf)
	await exec('./node_modules/.bin/webpack --config-name zotero', { cwd: modulePath, maxBuffer: 20 * 1024 * 1024 });

	if (!(await fs.pathExists(pdfMjsPath))) {
		throw new Error('pdf.js build failed to produce output');
	}

	await syncReaderBuildToTarget(localBuildDir, targetDir);
	signatures['reader'] = { hash: 'local', sourceHash };

	const t2 = Date.now();

	return {
		action: 'reader',
		count: 1,
		totalCount: 1,
		processingTime: t2 - t1
	};
}

module.exports = getReader;

if (require.main === module) {
	(async () => {
		try {
			const signatures = await getSignatures();
			onSuccess(await getReader(signatures));
			await writeSignatures(signatures);
		}
		catch (err) {
			process.exitCode = 1;
			global.isError = true;
			onError(err);
		}
	})();
}
