function install() {}
function uninstall() {}

async function startup({ id, version, resourceURI, rootURI }) {
	await Zotero.initializationPromise;
	if (!rootURI) {
		rootURI = resourceURI.spec;
	}
	Services.scriptloader.loadSubScript(`${rootURI}src/bridge.js`);
	if (Zotero.MindBridge) {
		await Zotero.MindBridge.startup({ id, version, rootURI });
	}
}

function shutdown({ reason }) {
	if (reason === APP_SHUTDOWN) {
		return;
	}
	if (Zotero.MindBridge) {
		Zotero.MindBridge.shutdown();
		delete Zotero.MindBridge;
	}
}
