'use strict';

const fs = require('fs-extra');
const path = require('path');
const util = require('util');
const exec = util.promisify(require('child_process').exec);
const { getSignatures, writeSignatures, onSuccess, onError } = require('./utils');
const { buildsURL } = require('./config');

async function getZoteroNoteEditor(signatures) {
	const t1 = Date.now();

	const modulePath = path.join(__dirname, '..', 'note-editor');

	let hash = 'a17b7c5fdb78309fc5ffa2408f148cbe7cfdff8e';
	if (await fs.pathExists(path.join(modulePath, '.git'))) {
		try {
			const { stdout } = await exec('git rev-parse HEAD', { cwd: modulePath });
			hash = stdout.trim();
		} catch (e) {}
	}

	if (!('note-editor' in signatures) || signatures['note-editor'].hash !== hash) {
		const targetDir = path.join(__dirname, '..', 'build', 'resource', 'note-editor');
		try {
			const filename = hash + '.zip';
			const tmpDir = path.join(__dirname, '..', 'tmp', 'builds', 'note-editor');
			const url = buildsURL + 'note-editor/' + filename;

			await fs.remove(targetDir);
			await fs.ensureDir(targetDir);
			await fs.ensureDir(tmpDir);

			await exec(
				`cd ${tmpDir}`
				+ ` && (test -f ${filename} || curl -f ${url} -o ${filename})`
				+ ` && unzip ${filename} zotero/* -d ${targetDir}`
			);

			// Move the contents of zotero/ up a level (not in the shell, whose glob
			// handling breaks on Windows paths)
			for (let entry of await fs.readdir(path.join(targetDir, 'zotero'))) {
				await fs.move(path.join(targetDir, 'zotero', entry), path.join(targetDir, entry));
			}
			await fs.remove(path.join(targetDir, 'zotero'));
		}
		catch (e) {
			console.error(e);
			if (!(await fs.pathExists(path.join(modulePath, 'node_modules', '.bin', 'webpack')))) {
				const env = { ...process.env };
				delete env.NODE_ENV;
				delete env.npm_config_allow_scripts;
				delete env.NPM_CONFIG_ALLOW_SCRIPTS;
				env.NPM_CONFIG_USERCONFIG = '/dev/null';
				await exec('npm ci --include=dev', { cwd: modulePath, env });
			}
			await exec('npm run build', { cwd: modulePath });
			await fs.copy(path.join(modulePath, 'build', 'zotero'), targetDir);
		}
		signatures['note-editor'] = { hash };
	}
	
	const t2 = Date.now();

	return {
		action: 'note-editor',
		count: 1,
		totalCount: 1,
		processingTime: t2 - t1
	};
}

module.exports = getZoteroNoteEditor;

if (require.main === module) {
	(async () => {
		try {
			const signatures = await getSignatures();
			onSuccess(await getZoteroNoteEditor(signatures));
			await writeSignatures(signatures);
		}
		catch (err) {
			process.exitCode = 1;
			global.isError = true;
			onError(err);
		}
	})();
}
