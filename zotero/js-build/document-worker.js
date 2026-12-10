'use strict';

const fs = require('fs-extra');
const path = require('path');
const util = require('util');
const exec = util.promisify(require('child_process').exec);
const { getSignatures, writeSignatures, onSuccess, onError } = require('./utils');
const { buildsURL } = require('./config');

const sharedAssetDirs = ['cmaps', 'standard_fonts'];
const requiredFiles = ['worker.js', 'metadata.json', 'structured-document-text.js'];

async function getDocumentWorker(signatures) {
	const t1 = Date.now();

	const modulePath = path.join(__dirname, '..', 'document-worker');
	const targetDir = path.join(__dirname, '..', 'build', 'resource', 'document-worker');

	let hash = 'a8bab24c82a41435f125a17a4865951b74518117';
	if (await fs.pathExists(path.join(modulePath, '.git'))) {
		try {
			const { stdout } = await exec('git rev-parse HEAD', { cwd: modulePath });
			hash = stdout.trim();
		} catch (e) {}
	}

	if (!('document-worker' in signatures)
			|| signatures['document-worker'].hash !== hash
			|| !(await isBuildReady(targetDir))) {
		try {
			const filename = hash + '.zip';
			const tmpDir = path.join(__dirname, '..', 'tmp', 'builds', 'document-worker');
			const url = buildsURL + 'document-worker/' + filename;

			await fs.remove(targetDir);
			await fs.ensureDir(targetDir);
			await fs.ensureDir(tmpDir);

			// Skip the shared asset directories, which are served from the
			// reader build instead (see the cleanup loop below)
			await exec(
				`cd ${tmpDir}`
				+ ` && (test -f ${filename} || curl -f ${url} -o ${filename})`
				+ ` && unzip -o ${filename} -d ${targetDir} -x ${sharedAssetDirs.map(dir => `'${dir}/*'`).join(' ')}`
			);
			let missingFiles = await getMissingFiles(targetDir);
			if (missingFiles.length) {
				throw new Error(`Downloaded document-worker build is missing ${missingFiles.join(', ')}`);
			}
		}
		catch (e) {
			console.error(e);
			if (!(await fs.pathExists(path.join(modulePath, 'node_modules')))) {
				const env = { ...process.env };
				delete env.NODE_ENV;
				delete env.npm_config_allow_scripts;
				delete env.NPM_CONFIG_ALLOW_SCRIPTS;
				env.NPM_CONFIG_USERCONFIG = '/dev/null';
				await exec('npm ci --include=dev', { cwd: modulePath, env });
			}
			await exec('npm run build', { cwd: modulePath });
			await fs.copy(path.join(modulePath, 'build'), targetDir);
			let missingFiles = await getMissingFiles(targetDir);
			if (missingFiles.length) {
				throw new Error(`Local document-worker build is missing ${missingFiles.join(', ')}`);
			}
		}
		signatures['document-worker'] = { hash };
	}

	for (let dir of sharedAssetDirs) {
		await fs.remove(path.join(targetDir, dir));
	}

	const t2 = Date.now();

	return {
		action: 'document-worker',
		count: 1,
		totalCount: 1,
		processingTime: t2 - t1
	};
}

async function isBuildReady(targetDir) {
	return !(await getMissingFiles(targetDir)).length;
}

async function getMissingFiles(targetDir) {
	let missingFiles = [];
	for (let file of requiredFiles) {
		if (!(await fs.pathExists(path.join(targetDir, file)))) {
			missingFiles.push(file);
		}
	}
	return missingFiles;
}

module.exports = getDocumentWorker;

if (require.main === module) {
	(async () => {
		try {
			const signatures = await getSignatures();
			onSuccess(await getDocumentWorker(signatures));
			await writeSignatures(signatures);
		}
		catch (err) {
			process.exitCode = 1;
			global.isError = true;
			onError(err);
		}
	})();
}
