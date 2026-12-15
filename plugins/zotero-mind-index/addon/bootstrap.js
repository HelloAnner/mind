/* global Zotero, Services, APP_SHUTDOWN */

function install() {}
function uninstall() {}

async function startup({ id, version, resourceURI, rootURI }) {
	await Zotero.initializationPromise;
	if (!rootURI) {
		rootURI = resourceURI.spec;
	}
	const scripts = [
		'src/core/hash.js',
		'src/core/registry.js',
		'src/core/tokenizer.js',
		'src/core/chunker.js',
		'src/core/bm25.js',
		'src/core/vector.js',
		'src/core/hybrid.js',
		'src/core/queue.js',
		'src/storage.js',
		'src/embedder.js',
		'src/extractor.js',
		'src/server.js',
		'src/index.js',
	];
	for (const rel of scripts) {
		Services.scriptloader.loadSubScript(`${rootURI}${rel}`);
	}
	if (Zotero.MindIndex) {
		await Zotero.MindIndex.startup({ id, version, rootURI });
	}
}

async function shutdown({ reason }) {
	if (reason === APP_SHUTDOWN) {
		return;
	}
	if (Zotero.MindIndex) {
		await Zotero.MindIndex.shutdown();
		delete Zotero.MindIndex;
	}
}
