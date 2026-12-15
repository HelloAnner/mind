#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PLUGINS_DIR = path.join(ROOT_DIR, 'plugins');
const SIGNATURES_FILE = path.join(PLUGINS_DIR, '.signatures.json');

const IGNORED_DIRS = new Set(['node_modules', 'build', '.scaffold', '.git', '.vscode', 'dist']);

function collectFileMetadata(rootDir, relPath, out) {
	const fullPath = path.join(rootDir, relPath);
	let stat;
	try {
		stat = fs.statSync(fullPath);
	}
	catch (_) {
		return;
	}
	if (stat.isDirectory()) {
		const entries = fs.readdirSync(fullPath).sort();
		for (const entry of entries) {
			if (IGNORED_DIRS.has(entry) || entry === '.DS_Store') {
				continue;
			}
			collectFileMetadata(rootDir, path.join(relPath, entry), out);
		}
	}
	else if (stat.isFile()) {
		out.push(`${relPath}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
	}
}

function computePluginSourceHash(pluginDir) {
	const watchTargets = [
		'src',
		'addon',
		'build.mjs',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
		'zotero-plugin.config.ts',
		'zotero-plugin.config.js',
	];
	const metadata = [];
	for (const target of watchTargets) {
		collectFileMetadata(pluginDir, target, metadata);
	}
	return crypto.createHash('sha1').update(metadata.join('\n')).digest('hex');
}

function sha1File(filePath) {
	const buf = fs.readFileSync(filePath);
	return crypto.createHash('sha1').update(buf).digest('hex');
}

function readSignatures() {
	try {
		return JSON.parse(fs.readFileSync(SIGNATURES_FILE, 'utf8'));
	}
	catch (_) {
		return {};
	}
}

function writeSignatures(signatures) {
	fs.writeFileSync(SIGNATURES_FILE, JSON.stringify(signatures, null, 2) + '\n', 'utf8');
}

function cleanNpmEnv() {
	const env = { ...process.env };
	delete env.NODE_ENV;
	delete env.npm_config_allow_scripts;
	delete env.NPM_CONFIG_ALLOW_SCRIPTS;
	env.NPM_CONFIG_USERCONFIG = '/dev/null';
	return env;
}

function findBuiltXpi(pluginDir) {
	const candidates = [
		path.join(pluginDir, 'build'),
		path.join(pluginDir, '.scaffold', 'build'),
	];
	for (const dir of candidates) {
		if (!fs.existsSync(dir)) continue;
		const xpis = fs.readdirSync(dir)
			.filter(f => f.endsWith('.xpi'))
			.map(f => path.join(dir, f))
			.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
		if (xpis.length > 0) {
			return xpis[0];
		}
	}
	return null;
}

function resolveAddonMetadata(pluginDir, pkg) {
	let addonID = pkg.config?.addonID || null;
	let version = pkg.version || '0.0.0';
	const builtManifestPath = path.join(pluginDir, 'build', 'addon', 'manifest.json');
	if (fs.existsSync(builtManifestPath)) {
		try {
			const manifest = JSON.parse(fs.readFileSync(builtManifestPath, 'utf8'));
			addonID = manifest.applications?.zotero?.id || addonID;
			version = manifest.version || version;
		}
		catch (_) {}
	}
	return { addonID, version };
}

function discoverPlugins() {
	if (!fs.existsSync(PLUGINS_DIR)) {
		return [];
	}
	return fs.readdirSync(PLUGINS_DIR)
		.sort()
		.map(name => path.join(PLUGINS_DIR, name))
		.filter(dir => {
			if (!fs.statSync(dir).isDirectory()) return false;
			const pkgPath = path.join(dir, 'package.json');
			if (!fs.existsSync(pkgPath)) return false;
			try {
				const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
				if (pkg.config?.disabled) {
					console.log(`==> [plugins] ${path.basename(dir)} is marked disabled, skipping.`);
					return false;
				}
			}
			catch (_) {}
			return true;
		});
}

function buildAllPlugins({ force = false } = {}) {
	const pluginDirs = discoverPlugins();
	if (pluginDirs.length === 0) {
		console.log('==> [plugins] No local plugins found under plugins/.');
		return [];
	}

	const signatures = readSignatures();
	const results = [];

	for (const pluginDir of pluginDirs) {
		const name = path.basename(pluginDir);
		const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
		const sourceHash = computePluginSourceHash(pluginDir);
		const prevSig = signatures[name];
		let xpiPath = findBuiltXpi(pluginDir);

		const t1 = Date.now();
		let rebuilt = false;

		if (!force && prevSig && prevSig.sourceHash === sourceHash && xpiPath && fs.existsSync(xpiPath)) {
			const { addonID, version } = resolveAddonMetadata(pluginDir, pkg);
			console.log(`==> [plugins] ${name} (${version}) up-to-date, skipping build [${Date.now() - t1}ms]`);
			results.push({ name, pluginDir, xpiPath, addonID, version, rebuilt: false });
			continue;
		}

		// Install dependencies if missing and the plugin declares any
		const hasDeps = (pkg.dependencies && Object.keys(pkg.dependencies).length > 0)
			|| (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0);
		if (hasDeps && !fs.existsSync(path.join(pluginDir, 'node_modules'))) {
			console.log(`==> [plugins] Installing dependencies for ${name}...`);
			const hasLockfile = fs.existsSync(path.join(pluginDir, 'package-lock.json'));
			const npmArgs = hasLockfile ? ['ci', '--include=dev'] : ['install', '--include=dev'];
			execFileSync('npm', npmArgs, {
				cwd: pluginDir,
				env: cleanNpmEnv(),
				stdio: 'inherit',
			});
		}

		console.log(`==> [plugins] Building ${name}...`);
		execFileSync('npm', ['run', 'build'], {
			cwd: pluginDir,
			env: { ...process.env, NODE_ENV: 'production' },
			stdio: 'inherit',
		});
		rebuilt = true;

		xpiPath = findBuiltXpi(pluginDir);
		if (!xpiPath) {
			throw new Error(`Plugin "${name}" build succeeded but no .xpi was produced in build/.`);
		}

		const { addonID, version } = resolveAddonMetadata(pluginDir, pkg);
		if (!addonID) {
			throw new Error(`Could not determine addonID for plugin "${name}".`);
		}

		signatures[name] = {
			sourceHash,
			addonID,
			version,
			xpiPath: path.relative(ROOT_DIR, xpiPath),
		};
		console.log(`==> [plugins] Built ${name} (${addonID} v${version}) [${Date.now() - t1}ms]`);
		results.push({ name, pluginDir, xpiPath, addonID, version, rebuilt });
	}

	writeSignatures(signatures);
	return results;
}

function stagePluginsIntoApp(plugins, appPath) {
	if (!plugins.length) return;
	const distExtDir = path.join(appPath, 'Contents', 'Resources', 'distribution', 'extensions');
	fs.mkdirSync(distExtDir, { recursive: true });
	for (const plugin of plugins) {
		const dest = path.join(distExtDir, `${plugin.addonID}.xpi`);
		fs.copyFileSync(plugin.xpiPath, dest);
		console.log(`==> [plugins] Staged ${plugin.addonID}.xpi -> ${path.relative(ROOT_DIR, dest)}`);
	}
}

function findZoteroProfileDirs() {
	const baseDir = path.join(os.homedir(), 'Library', 'Application Support', 'Zotero');
	const profilesIni = path.join(baseDir, 'profiles.ini');
	const profileDirs = new Set();

	if (fs.existsSync(profilesIni)) {
		const content = fs.readFileSync(profilesIni, 'utf8');
		let currentPath = null;
		let isRelative = true;

		const flush = () => {
			if (currentPath) {
				const resolved = isRelative ? path.join(baseDir, currentPath) : currentPath;
				if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
					profileDirs.add(resolved);
				}
			}
			currentPath = null;
			isRelative = true;
		};

		for (const rawLine of content.split('\n')) {
			const line = rawLine.trim();
			if (line.startsWith('[')) {
				flush();
			}
			else if (line.startsWith('Path=')) {
				currentPath = line.slice(5).trim();
			}
			else if (line.startsWith('IsRelative=')) {
				isRelative = line.slice(11).trim() !== '0';
			}
		}
		flush();
	}

	if (profileDirs.size === 0) {
		const profilesRoot = path.join(baseDir, 'Profiles');
		if (fs.existsSync(profilesRoot)) {
			for (const entry of fs.readdirSync(profilesRoot)) {
				const full = path.join(profilesRoot, entry);
				if (fs.statSync(full).isDirectory()) {
					profileDirs.add(full);
				}
			}
		}
	}

	return [...profileDirs];
}

function syncPluginsToProfiles(plugins) {
	if (!plugins.length) return;
	const profileDirs = findZoteroProfileDirs();
	if (profileDirs.length === 0) {
		console.log('==> [plugins] No existing Zotero profile found; distribution/extensions will install plugins on first launch.');
		return;
	}

	for (const profileDir of profileDirs) {
		const extDir = path.join(profileDir, 'extensions');
		fs.mkdirSync(extDir, { recursive: true });
		let profileChanged = false;

		for (const plugin of plugins) {
			const targetXpi = path.join(extDir, `${plugin.addonID}.xpi`);
			const existed = fs.existsSync(targetXpi);

			if (existed) {
				const srcHash = sha1File(plugin.xpiPath);
				const dstHash = sha1File(targetXpi);
				if (srcHash === dstHash) {
					console.log(`==> [plugins] ${plugin.addonID}.xpi in ${path.basename(profileDir)} is already up-to-date.`);
					continue;
				}
			}

			const tmpXpi = `${targetXpi}.tmp.${process.pid}`;
			fs.copyFileSync(plugin.xpiPath, tmpXpi);
			fs.renameSync(tmpXpi, targetXpi);
			profileChanged = true;
			console.log(`==> [plugins] ${existed ? 'Updated' : 'Installed'} ${plugin.addonID}.xpi in profile ${path.basename(profileDir)} (v${plugin.version})`);
		}

		if (profileChanged) {
			// Clear Gecko's addon startup cache so new/updated XPIs are loaded cleanly on next launch
			const startupCache = path.join(profileDir, 'addonStartup.json.lz4');
			if (fs.existsSync(startupCache)) {
				fs.unlinkSync(startupCache);
				console.log(`==> [plugins] Cleared addonStartup.json.lz4 in ${path.basename(profileDir)} to load updated plugin(s).`);
			}
		}
	}
}

function main() {
	const args = process.argv.slice(2);
	const force = args.includes('--force');
	const install = args.includes('--install');
	const stageIdx = args.indexOf('--stage');
	const stageApp = stageIdx !== -1 ? args[stageIdx + 1] : null;

	const plugins = buildAllPlugins({ force });

	if (stageApp) {
		stagePluginsIntoApp(plugins, path.resolve(ROOT_DIR, stageApp));
	}
	if (install) {
		syncPluginsToProfiles(plugins);
	}
}

main();
