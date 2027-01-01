'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Which beignet the manager is about to spawn. Nothing else in the manager
 * needs the engine version, but the dashboard hides controls for features
 * the bundled engine predates, and the only honest source for that is the
 * package the binary belongs to.
 *
 * BEIGNET_BIN points at dist/cli/cli.js inside the installed package (the
 * image sets it; local dev sets it to a checkout's build), so the package
 * manifest is found by walking up from the binary. A bare `beignet` on
 * PATH gives nothing to walk from, so the version is unknown there.
 */
function engineVersion(bin = process.env.BEIGNET_BIN) {
	if (!bin) return null;
	let dir = path.dirname(path.resolve(bin));
	for (let i = 0; i < 8; i++) {
		const manifest = path.join(dir, 'package.json');
		try {
			const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
			if (parsed && parsed.name === 'beignet' && typeof parsed.version === 'string') {
				return parsed.version;
			}
		} catch (_) {
			/* no manifest here, keep walking */
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

// The Recovery Protocol daemon surface (env vars, /recovery routes, the six
// recovery events) shipped in beignet 0.9.1.
const RECOVERY_MIN_VERSION = [0, 9, 1];

function parseVersion(version) {
	const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function atLeast(version, floor) {
	const v = parseVersion(version);
	if (!v) return false;
	for (let i = 0; i < 3; i++) {
		if (v[i] > floor[i]) return true;
		if (v[i] < floor[i]) return false;
	}
	return true;
}

/** True when the given engine version carries the recovery surface. */
function recoveryAvailable(version) {
	return atLeast(version, RECOVERY_MIN_VERSION);
}

// The routes and the policy field lightning-first wallets consume. Probed
// on the bundled engine's OpenAPI module rather than gated on a version
// number: they landed on the engine's master well before a release carried
// them, and a checkout run through BEIGNET_BIN reports the last released
// version whatever it contains.
const LFBW_ROUTE_MARKERS = ["'/jit/invoice'", "'/direct-funding/send'", 'allowSplice'];
// A fee quote for a just-in-time receive that registers nothing with the
// primary (beignet #687), so the Receive tab can say the price before the
// invoice exists.
const JIT_QUOTE_MARKERS = ['/jit/quote'];
// A direct funding request that lasts as long as it is asked to (beignet
// #1973): what Paykit needs to publish one for a week. A sentence of the
// route's own summary, since the field name alone appears elsewhere.
const PAYKIT_DF_MARKERS = ['expirySecs sets how long the request stays payable'];
// The daemon applying a peer-storage checkpoint by itself on an empty
// database (beignet #690). The env name is a literal in the engine's config
// module, which is the one file certain to carry it.
const RECOVERY_AUTO_APPLY_MARKERS = ['BEIGNET_RECOVERY_AUTO_APPLY'];
// Node-hosted guardians (beignet #699): a wallet serves the reference
// guardian at its Lightning address, and a node's Lightning URI resolves to
// a guardian entry through the daemon. Both routes are literals in the
// OpenAPI module of an engine that carries the feature.
const GUARDIAN_HOSTING_MARKERS = ["'/guardian/status'", "'/recovery/resolve-guardian'"];
// Guardian-set rotation (beignet #701): a wallet moves to a new set with
// the channels running. The route is a literal in the OpenAPI module.
const GUARDIAN_ROTATION_MARKERS = ["'/recovery/rotate-guardians'"];
// FFOR offline receive (beignet #729, #865). The routes are literals in the
// OpenAPI module from 0.15.0 on, but the role switches (BEIGNET_FFOR_SETTLE
// and its siblings) were parsed and dropped until 0.21.4, so a settlement
// peer on 0.15.0 to 0.21.3 would come up with the role silently off. The
// daemon-options module is where 0.21.4 forwards them, so it is probed too.

const FFOR_ROUTE_MARKERS = ["'/ffor/epoch/start'", "'/ffor/recover'"];
const FFOR_ROLE_MARKERS = ['fforSettle'];
// The Tor proxy scoped to .onion peers (beignet #963, engine 0.22.0): a
// Clearnet or Hybrid wallet dials clearnet peers directly and keeps the
// app's Tor for onion peers. The env name is a literal in the config module
// that parses it.
const TOR_PROXY_SCOPE_MARKERS = ['BEIGNET_TOR_PROXY_ONION_ONLY'];
// Electrum TLS certificate verification (beignet #1776, engine 0.31.0). The
// env names are literals in the module that parses them, and daemon-options
// is where the parsed settings reach the node.
const ELECTRUM_TLS_VERIFY_MARKERS = ['BEIGNET_ELECTRUM_TLS_VERIFY', 'BEIGNET_ELECTRUM_TLS_FINGERPRINTS'];

// Host extensions (beignet's docs/EXTENSIONS.md): the daemon loads a module
// the manager names and serves its routes under /x/<id>. The contract's
// version is a literal in the module that defines it, which a release
// without the contract does not ship at all.
const EXTENSION_API_MARKERS = ['beignet-extension-api/1'];
// The two packages the assets host is built on. They are installed beside
// the engine, in the same node_modules, so the adapter resolves the one
// engine copy the daemon runs (docs/ASSETS.md).
const ASSETS_PACKAGES = ['doberge', '@doberge/beignet'];

/** The text of a module beside the daemon binary, or null when absent. */
function siblingModule(bin, file) {
	if (!bin) return null;
	try {
		return fs.readFileSync(path.join(path.dirname(path.resolve(bin)), file), 'utf8');
	} catch (_) {
		return null;
	}
}

function probe(bin, file, markers) {
	const text = siblingModule(bin, file);
	return !!text && markers.every((marker) => text.includes(marker));
}

/** True when the engine behind `bin` serves JIT receive and direct funding. */
function lfbwAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', LFBW_ROUTE_MARKERS);
}

/** True when the engine behind `bin` mints direct funding requests that last up to a week. */
function paykitDirectFundingAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', PAYKIT_DF_MARKERS);
}

/** True when the engine behind `bin` quotes a JIT receive without an intent. */
function jitQuoteAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', JIT_QUOTE_MARKERS);
}

/** True when the engine behind `bin` can apply a peer-storage checkpoint by itself. */
function recoveryAutoApplyAvailable(bin = process.env.BEIGNET_BIN) {
	// The env name is a literal in the config module (it parses it) and in
	// the OpenAPI module (it documents it); either is proof.
	return probe(bin, 'config.js', RECOVERY_AUTO_APPLY_MARKERS) || probe(bin, 'openapi.js', RECOVERY_AUTO_APPLY_MARKERS);
}

/** True when the engine behind `bin` can host a guardian and resolve node URIs. */
function guardianHostingAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', GUARDIAN_HOSTING_MARKERS);
}

/** True when the engine behind `bin` rotates guardian sets (beignet #701). */
function guardianRotationAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', GUARDIAN_ROTATION_MARKERS);
}

/** True when the engine behind `bin` serves FFOR offline receive and honours its role switches. */
function fforAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'openapi.js', FFOR_ROUTE_MARKERS) && probe(bin, 'daemon-options.js', FFOR_ROLE_MARKERS);
}


/** Inspect implemented routes and engine methods, not documentation alone. */
function concurrentOfflineReceiveAvailable(bin = process.env.BEIGNET_BIN) {
	return fforAvailable(bin)
		&& probe(bin, 'daemon.js', ["'POST /ffor/sync'", "'POST /ffor/epoch/close'"])
		&& probe(bin, 'beignet-node.js', ['fforConcurrentNegotiated(', 'fforSync(', 'reservedInboundSats', 'concurrentVersion'])
		&& probe(bin, 'config.js', ['BEIGNET_FFOR_CONCURRENT', 'BEIGNET_FFOR_SETTLE_CONCURRENT']);
}


/** True when the engine behind `bin` can keep the Tor proxy for onion peers only. */
function torProxyScopeAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'config.js', TOR_PROXY_SCOPE_MARKERS);
}

/** True when the engine behind `bin` verifies Electrum TLS certificates on request. */
function electrumTlsVerifyAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'electrum-tls-config.js', ELECTRUM_TLS_VERIFY_MARKERS) && probe(bin, 'daemon-options.js', ['electrumTlsVerify', 'electrumTlsFingerprints']);
}

function offlineReceiveAvailable(bin = process.env.BEIGNET_BIN) {
	return (
		probe(bin, 'openapi.js', ["'/receive/status'", "'/receive/quote'", "'/receive/invoice'"]) &&
		probe(bin, 'config.js', ['BEIGNET_FFOR_RECEIVE_FUNDING'])
	);
}
/** Require the configuration, listener and connection-string surface together. */
function irohAvailable(bin = process.env.BEIGNET_BIN) {
	return probe(bin, 'config.js', ['BEIGNET_IROH'])
		&& probe(bin, 'iroh-config.js', ['BEIGNET_IROH_RELAYS'])
		&& probe(bin, 'beignet-node.js', ['listenIroh(', 'irohUri']);
}

/**
 * True when the engine behind `bin` can keep its Iroh endpoint on the relay
 * (beignet #1982, engine 0.39.0): the setting, and the mode /info reports
 * once an endpoint is bound that way.
 */
function irohRelayOnlyAvailable(bin = process.env.BEIGNET_BIN) {
	return irohAvailable(bin)
		&& probe(bin, 'config.js', ['BEIGNET_IROH_RELAY_ONLY'])
		&& probe(bin, 'beignet-node.js', ['irohRelayOnlyMode']);
}

/** The directory of the beignet package `bin` belongs to, or null. */
function enginePackageDir(bin = process.env.BEIGNET_BIN) {
	if (!bin) return null;
	let dir;
	try {
		// The image's `beignet` is a link into the package; walk from the file.
		dir = path.dirname(fs.realpathSync(path.resolve(bin)));
	} catch (_) {
		return null;
	}
	for (let i = 0; i < 8; i++) {
		try {
			const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
			if (parsed && parsed.name === 'beignet') return dir;
		} catch (_) {
			/* no manifest here, keep walking */
		}
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return null;
}

/**
 * The node_modules directory the engine is installed in, when the packages
 * the assets host needs are installed there with it. Null otherwise: a bare
 * checkout run through BEIGNET_BIN has no such directory, and an install
 * that carries only the engine has no assets.
 */
function assetsModulesDir(bin = process.env.BEIGNET_BIN) {
	const pkg = enginePackageDir(bin);
	if (!pkg) return null;
	const modules = path.dirname(pkg);
	if (path.basename(modules) !== 'node_modules') return null;
	for (const name of ASSETS_PACKAGES) {
		if (!fs.existsSync(path.join(modules, ...name.split('/'), 'package.json'))) return null;
	}
	return modules;
}

/** True when the engine behind `bin` loads host extensions. */
function extensionsAvailable(bin = process.env.BEIGNET_BIN) {
	// The contract, and the start command that reads the list of modules.
	return probe(bin, 'extension.js', EXTENSION_API_MARKERS) && probe(bin, 'cli.js', ['BEIGNET_EXTENSIONS']);
}

/** True when the engine behind `bin` can run the assets host: the contract, and the packages beside it. */
function assetsAvailable(bin = process.env.BEIGNET_BIN) {
	return extensionsAvailable(bin) && assetsModulesDir(bin) !== null;
}

/**
 * True when the engine and the bundled library can carry assets in
 * Lightning channels. Both halves have to say so: the engine's contract
 * hands an extension the node, and the adapter ships its Lightning entry.
 */
function assetChannelsAvailable(bin = process.env.BEIGNET_BIN) {
	const modules = assetsModulesDir(bin);
	if (!modules || !extensionsAvailable(bin)) return false;
	if (!probe(bin, 'extension.js', ['auxiliaryChannels'])) return false;
	return fs.existsSync(path.join(modules, '@doberge', 'beignet', 'dist', 'lightning.js'));
}

/**
 * True when the engine can run an asset exchange: it makes wallets that switch
 * a channel to an asset, holds their link to a relay, loads a host extension,
 * and refuses by itself one that holds units while nothing attached can run
 * them (coreyphillips/beignet#2403).
 */
function assetExchangeAvailable(bin = process.env.BEIGNET_BIN) {
	return irohRelayOnlyAvailable(bin)
		&& extensionsAvailable(bin)
		&& probe(bin, 'cli.js', ['--asset-conversion'])
		&& probe(bin, '../lightning/channel/auxiliary-api.js', ['finalProviderRequired']);
}

/**
 * True when the engine makes and runs a wallet that switches a channel to an
 * asset on mainnet. It names that in its own list, which is loaded and not
 * searched for the name: a comment or a type would do for a search.
 */
function assetWalletsOnMainnet(bin = process.env.BEIGNET_BIN) {
	try {
		const { surfaces } = require(path.resolve(path.dirname(bin), '../lightning/channel/auxiliary-api.js')).AUXILIARY_CHANNELS_API;
		return Array.isArray(surfaces) && surfaces.includes('mainnetFinalWallets:v1');
	} catch (_) {
		return false;
	}
}

module.exports = {
	assetExchangeAvailable,
	assetWalletsOnMainnet,
	extensionsAvailable,
	assetsAvailable,
	assetChannelsAvailable,
	assetsModulesDir,
	enginePackageDir,
	EXTENSION_API_MARKERS,
	ASSETS_PACKAGES,
	irohAvailable,
	irohRelayOnlyAvailable,
	concurrentOfflineReceiveAvailable,

	offlineReceiveAvailable,
	torProxyScopeAvailable,
	electrumTlsVerifyAvailable,
	engineVersion,
	fforAvailable,
	recoveryAvailable,
	lfbwAvailable,
	jitQuoteAvailable,
	paykitDirectFundingAvailable,
	recoveryAutoApplyAvailable,
	guardianHostingAvailable,
	guardianRotationAvailable,
	RECOVERY_MIN_VERSION,
	PAYKIT_DF_MARKERS,
	LFBW_ROUTE_MARKERS,
	JIT_QUOTE_MARKERS,
	RECOVERY_AUTO_APPLY_MARKERS,
	GUARDIAN_HOSTING_MARKERS,
	GUARDIAN_ROTATION_MARKERS,
	FFOR_ROUTE_MARKERS,

	FFOR_ROLE_MARKERS,
	TOR_PROXY_SCOPE_MARKERS,
	ELECTRUM_TLS_VERIFY_MARKERS
};
