'use strict';

const fs = require('fs-extra');
const path = require('path');
const util = require('util');
const exec = util.promisify(require('child_process').exec);
const { getSignatures, writeSignatures, onSuccess, onError } = require('./utils');
const { buildsURL } = require('./config');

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

	// Always build local reader source with webpack (preserves build/zotero/pdf)
	await exec('./node_modules/.bin/webpack --config-name zotero', { cwd: modulePath, maxBuffer: 20 * 1024 * 1024 });

	if (!(await fs.pathExists(pdfMjsPath))) {
		throw new Error('pdf.js build failed to produce output');
	}

	await fs.remove(targetDir);
	await fs.copy(localBuildDir, targetDir);
	signatures['reader'] = { hash: 'local' };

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
