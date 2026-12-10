#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const buildDir = path.join(__dirname, 'build');
const addonOutDir = path.join(buildDir, 'addon');
const xpiPath = path.join(buildDir, 'zotero-mind-bridge.xpi');

fs.rmSync(buildDir, { recursive: true, force: true });
fs.mkdirSync(path.join(addonOutDir, 'src'), { recursive: true });

// Copy addon/ files with template variable substitution on manifest.json
const addonSrcDir = path.join(__dirname, 'addon');
for (const entry of fs.readdirSync(addonSrcDir)) {
	const src = path.join(addonSrcDir, entry);
	const dst = path.join(addonOutDir, entry);
	if (entry === 'manifest.json') {
		let content = fs.readFileSync(src, 'utf8');
		content = content
			.replaceAll('__addonName__', pkg.config.addonName)
			.replaceAll('__addonID__', pkg.config.addonID)
			.replaceAll('__buildVersion__', pkg.version)
			.replaceAll('__description__', pkg.description)
			.replaceAll('__author__', pkg.author);
		fs.writeFileSync(dst, content, 'utf8');
	}
	else {
		fs.cpSync(src, dst, { recursive: true });
	}
}

// Copy src/ files
fs.cpSync(path.join(__dirname, 'src'), path.join(addonOutDir, 'src'), { recursive: true });

// Package XPI
execFileSync('zip', ['-qr', xpiPath, '.'], { cwd: addonOutDir, stdio: 'inherit' });
console.log(`Built ${path.relative(__dirname, xpiPath)} (v${pkg.version})`);
