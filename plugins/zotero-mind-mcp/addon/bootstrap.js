/* global Zotero, Services, APP_SHUTDOWN */

function install() {}
function uninstall() {}

async function startup({ id, version, resourceURI, rootURI }) {
	await Zotero.initializationPromise;
	if (!rootURI) {
		rootURI = resourceURI.spec;
	}
	const scripts = [
		'src/core/ip.js',
		'src/core/auth.js',
		'src/core/sessions.js',
		'src/core/wiki.js',
		'src/core/mcp.js',
		'src/storage.js',
		'src/wiki-store.js',
		'src/tailscale.js',
		'src/tools.js',
		'src/server.js',
		'src/index.js',
	];
	for (const rel of scripts) {
		Services.scriptloader.loadSubScript(`${rootURI}${rel}`);
	}
	if (Zotero.MindMCP) {
		await Zotero.MindMCP.startup({ id, version, rootURI });
	}
}

async function shutdown({ reason }) {
	if (reason === APP_SHUTDOWN) {
		return;
	}
	if (Zotero.MindMCP) {
		await Zotero.MindMCP.shutdown();
		delete Zotero.MindMCP;
	}
}
