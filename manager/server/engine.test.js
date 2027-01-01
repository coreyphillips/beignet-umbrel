'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The dashboard hides channel backup controls when the bundled engine
 * predates the feature; the version comes from the package the daemon
 * binary belongs to, found by walking up from BEIGNET_BIN.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { engineVersion, recoveryAvailable, lfbwAvailable, jitQuoteAvailable, recoveryAutoApplyAvailable,
	guardianHostingAvailable,
	guardianRotationAvailable,
	fforAvailable
} = require('./engine');

function fakeInstall(version) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-engine-'));
	const pkg = path.join(root, 'node_modules', 'beignet');
	fs.mkdirSync(path.join(pkg, 'dist', 'cli'), { recursive: true });
	fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'beignet', version }));
	// A nested manifest that is not beignet's must not be mistaken for it.
	fs.writeFileSync(path.join(pkg, 'dist', 'package.json'), JSON.stringify({ type: 'commonjs' }));
	fs.writeFileSync(path.join(pkg, 'dist', 'cli', 'cli.js'), '');
	return { root, bin: path.join(pkg, 'dist', 'cli', 'cli.js') };
}

test('the version is read from the package the binary belongs to', () => {
	const { root, bin } = fakeInstall('0.9.2');
	try {
		assert.equal(engineVersion(bin), '0.9.2');
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test('no binary, or a binary outside any beignet package, is an unknown version', () => {
	assert.equal(engineVersion(undefined), null);
	assert.equal(engineVersion(''), null);
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-engine-'));
	try {
		fs.writeFileSync(path.join(root, 'beignet'), '');
		assert.equal(engineVersion(path.join(root, 'beignet')), null);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test('recovery needs 0.9.1 or later', () => {
	assert.equal(recoveryAvailable('0.9.0'), false);
	assert.equal(recoveryAvailable('0.9.1'), true);
	assert.equal(recoveryAvailable('0.9.2'), true);
	assert.equal(recoveryAvailable('0.10.0'), true);
	assert.equal(recoveryAvailable('1.0.0'), true);
	assert.equal(recoveryAvailable(null), false);
	assert.equal(recoveryAvailable('garbage'), false);
});

// Lightning-first wallets need routes the engine gained after its last
// release; the only honest source is the OpenAPI module beside the binary.
test('lightning-first support is probed on the engine, not its version', () => {
	const { root, bin } = fakeInstall('0.9.3');
	try {
		assert.equal(lfbwAvailable(bin), false, 'no openapi module at all');
		const openapi = path.join(path.dirname(bin), 'openapi.js');
		fs.writeFileSync(openapi, "paths: { '/invoice/create': {}, '/jit/invoice': {} }");
		assert.equal(lfbwAvailable(bin), false, 'JIT alone is not the whole surface');
		fs.writeFileSync(
			openapi,
			"paths: { '/jit/invoice': {}, '/direct-funding/send': {} }, allowSplice: 'boolean?'"
		);
		assert.equal(lfbwAvailable(bin), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(lfbwAvailable(undefined), false);
});

test('the JIT quote and the automatic checkpoint restore are probed the same way', () => {
	const { root, bin } = fakeInstall('0.10.0');
	try {
		const openapi = path.join(path.dirname(bin), 'openapi.js');
		fs.writeFileSync(openapi, "paths: { '/jit/invoice': {}, '/jit/status': {} }");
		assert.equal(jitQuoteAvailable(bin), false, '0.10.0 has status and invoice, no quote');
		fs.writeFileSync(openapi, "paths: { '/jit/invoice': {}, '/jit/status': {}, '/jit/quote': {} }");
		assert.equal(jitQuoteAvailable(bin), true);

		assert.equal(recoveryAutoApplyAvailable(bin), false, 'no config module at all');
		const config = path.join(path.dirname(bin), 'config.js');
		fs.writeFileSync(config, "env.BEIGNET_RECOVERY_MODE; env.BEIGNET_RECOVERY_GUARDIANS;");
		assert.equal(recoveryAutoApplyAvailable(bin), false);
		fs.writeFileSync(config, "env.BEIGNET_RECOVERY_MODE; env.BEIGNET_RECOVERY_AUTO_APPLY;");
		assert.equal(recoveryAutoApplyAvailable(bin), true);
		fs.writeFileSync(config, "env.BEIGNET_RECOVERY_MODE;");
		fs.writeFileSync(openapi, "description: 'BEIGNET_RECOVERY_AUTO_APPLY applies the newest capsule'");
		assert.equal(recoveryAutoApplyAvailable(bin), true, 'the OpenAPI module documenting the env is proof too');
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(jitQuoteAvailable(undefined), false);
	assert.equal(recoveryAutoApplyAvailable(undefined), false);
});

test('guardian hosting is probed on the OpenAPI module (beignet #699)', () => {
	const { root, bin } = fakeInstall('0.11.0');
	try {
		assert.equal(guardianHostingAvailable(bin), false, 'no openapi module at all');
		const openapi = path.join(path.dirname(bin), 'openapi.js');
		fs.writeFileSync(openapi, "paths: { '/recovery/status': {}, '/guardian/status': {} }");
		assert.equal(guardianHostingAvailable(bin), false, 'the status route alone is not the whole surface');
		fs.writeFileSync(openapi, "paths: { '/guardian/status': {}, '/recovery/resolve-guardian': {} }");
		assert.equal(guardianHostingAvailable(bin), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(guardianHostingAvailable(undefined), false);
});

test('guardian rotation is probed on the OpenAPI module (beignet #701)', () => {
	const { root, bin } = fakeInstall('0.12.0');
	try {
		const openapi = path.join(path.dirname(bin), 'openapi.js');
		fs.writeFileSync(openapi, "paths: { '/guardian/status': {}, '/recovery/resolve-guardian': {} }");
		assert.equal(guardianRotationAvailable(bin), false, '0.12.0 hosts guardians but cannot rotate');
		fs.writeFileSync(openapi, "paths: { '/recovery/resolve-guardian': {}, '/recovery/rotate-guardians': {} }");
		assert.equal(guardianRotationAvailable(bin), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(guardianRotationAvailable(undefined), false);
});

test('FFOR needs the routes and the role wiring, which arrived in different releases (beignet #865)', () => {
	const { root, bin } = fakeInstall('0.21.3');
	try {
		const dir = path.dirname(bin);
		assert.equal(fforAvailable(bin), false, 'no openapi module at all');
		fs.writeFileSync(path.join(dir, 'openapi.js'), "paths: { '/ffor/epoch/start': {}, '/ffor/recover': {} }");
		assert.equal(fforAvailable(bin), false, '0.15.0 to 0.21.3: the routes exist but the role env is dropped');
		fs.writeFileSync(path.join(dir, 'daemon-options.js'), 'fforSettle: config.fforSettle,');
		assert.equal(fforAvailable(bin), true);
		fs.writeFileSync(path.join(dir, 'openapi.js'), "paths: { '/ffor/epoch/start': {} }");
		assert.equal(fforAvailable(bin), false, 'the start route alone is not the whole surface');
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(fforAvailable(undefined), false);
});

test('automatic receive capability needs all daemon routes and funding configuration', () => {
	const { offlineReceiveAvailable } = require('./engine');
	const { root, bin } = fakeInstall('0.21.8');
	const dir = path.dirname(bin);
	try {
		fs.writeFileSync(path.join(dir, 'openapi.js'), "'/receive/status' '/receive/quote' '/receive/invoice'");
		assert.equal(offlineReceiveAvailable(bin), false);
		fs.writeFileSync(path.join(dir, 'config.js'), 'BEIGNET_FFOR_RECEIVE_FUNDING');
		assert.equal(offlineReceiveAvailable(bin), true);
		fs.writeFileSync(path.join(dir, 'openapi.js'), "'/receive/status'");
		assert.equal(offlineReceiveAvailable(bin), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test('the onion-only Tor proxy scope is read off the config module that parses it (beignet #963)', () => {
	const { torProxyScopeAvailable } = require('./engine');
	const { root, bin } = fakeInstall('0.22.0');
	const dir = path.dirname(bin);
	try {
		assert.equal(torProxyScopeAvailable(bin), false, 'no config module at all');
		fs.writeFileSync(path.join(dir, 'config.js'), 'torProxy: process.env.BEIGNET_TOR_PROXY');
		assert.equal(torProxyScopeAvailable(bin), false, '0.21.x parses the proxy but not the scope');
		fs.writeFileSync(path.join(dir, 'config.js'), "process.env.BEIGNET_TOR_PROXY_ONION_ONLY === 'true'");
		assert.equal(torProxyScopeAvailable(bin), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(torProxyScopeAvailable(undefined), false);
});

test('Iroh requires implemented listener and configuration support', () => {
	const { irohAvailable } = require('./engine');
	const { root, bin } = fakeInstall('0.26.0');
	try {
		assert.equal(irohAvailable(bin), false);
		fs.writeFileSync(path.join(path.dirname(bin), 'config.js'), 'BEIGNET_IROH');
		fs.writeFileSync(path.join(path.dirname(bin), 'iroh-config.js'), 'BEIGNET_IROH_RELAYS');
		assert.equal(irohAvailable(bin), false);
		fs.writeFileSync(path.join(path.dirname(bin), 'beignet-node.js'), 'listenIroh( irohUri');
		assert.equal(irohAvailable(bin), true);
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Iroh relay-only needs Iroh, the setting and the mode /info reports (beignet #1982)', () => {
	const { irohAvailable, irohRelayOnlyAvailable } = require('./engine');
	const { root, bin } = fakeInstall('0.39.0');
	const dir = path.dirname(bin);
	try {
		assert.equal(irohRelayOnlyAvailable(bin), false);
		// The setting without an Iroh listener to apply it to is not support.
		fs.writeFileSync(path.join(dir, 'config.js'), 'BEIGNET_IROH BEIGNET_IROH_RELAY_ONLY');
		fs.writeFileSync(path.join(dir, 'beignet-node.js'), 'irohRelayOnlyMode');
		assert.equal(irohRelayOnlyAvailable(bin), false);
		// An engine with Iroh and no relay-only switch (0.38.x).
		fs.writeFileSync(path.join(dir, 'config.js'), 'BEIGNET_IROH');
		fs.writeFileSync(path.join(dir, 'iroh-config.js'), 'BEIGNET_IROH_RELAYS');
		fs.writeFileSync(path.join(dir, 'beignet-node.js'), 'listenIroh( irohUri');
		assert.equal(irohAvailable(bin), true);
		assert.equal(irohRelayOnlyAvailable(bin), false);
		fs.writeFileSync(path.join(dir, 'config.js'), 'BEIGNET_IROH BEIGNET_IROH_RELAY_ONLY');
		assert.equal(irohRelayOnlyAvailable(bin), false);
		fs.writeFileSync(path.join(dir, 'beignet-node.js'), 'listenIroh( irohUri irohRelayOnlyMode');
		assert.equal(irohRelayOnlyAvailable(bin), true);
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
	assert.equal(irohRelayOnlyAvailable(undefined), false);
});

test('Electrum certificate verification needs the env parser and the option wiring (beignet #1776)', () => {
	const { electrumTlsVerifyAvailable } = require('./engine');
	const { root, bin } = fakeInstall('0.31.0');
	const dir = path.dirname(bin);
	try {
		assert.equal(electrumTlsVerifyAvailable(bin), false, '0.30.2 has neither module');
		fs.writeFileSync(path.join(dir, 'electrum-tls-config.js'), 'process.env.BEIGNET_ELECTRUM_TLS_VERIFY process.env.BEIGNET_ELECTRUM_TLS_FINGERPRINTS');
		assert.equal(electrumTlsVerifyAvailable(bin), false, 'parsed but never handed to the node');
		fs.writeFileSync(path.join(dir, 'daemon-options.js'), 'electrumTlsVerify: config.electrumTlsVerify, electrumTlsFingerprints: config.electrumTlsFingerprints,');
		assert.equal(electrumTlsVerifyAvailable(bin), true);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(electrumTlsVerifyAvailable(undefined), false);
});

// Taproot Assets (docs/ASSETS.md): the engine's host extension contract, and
// the two packages the assets host is built on, installed beside the engine.
function assetsInstall({ contract = true, loader = true, packages = ['doberge', '@doberge/beignet'], lightning = false } = {}) {
	const install = fakeInstall('0.42.0');
	const cli = path.join(install.root, 'node_modules', 'beignet', 'dist', 'cli');
	if (contract) {
		fs.writeFileSync(
			path.join(cli, 'extension.js'),
			`exports.EXTENSION_API = 'beignet-extension-api/1';${lightning ? ' /* auxiliaryChannels */' : ''}`
		);
	}
	fs.writeFileSync(path.join(cli, 'cli.js'), loader ? 'process.env.BEIGNET_EXTENSIONS' : '');
	for (const name of packages) {
		const dir = path.join(install.root, 'node_modules', ...name.split('/'));
		fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
		fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '0.0.1' }));
		if (lightning && name === '@doberge/beignet') fs.writeFileSync(path.join(dir, 'dist', 'lightning.js'), '');
	}
	return install;
}

test('assets need the extension contract in the engine and both packages installed beside it', () => {
	const { extensionsAvailable, assetsAvailable, assetsModulesDir, enginePackageDir } = require('./engine');
	const cases = [
		[{}, true, true],
		[{ contract: false }, false, false],
		[{ loader: false }, false, false],
		[{ packages: ['doberge'] }, true, false],
		[{ packages: ['@doberge/beignet'] }, true, false],
		[{ packages: [] }, true, false]
	];
	for (const [options, extensions, available] of cases) {
		const { root, bin } = assetsInstall(options);
		try {
			assert.equal(extensionsAvailable(bin), extensions, JSON.stringify(options));
			assert.equal(assetsAvailable(bin), available, JSON.stringify(options));
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	}
	const { root, bin } = assetsInstall();
	try {
		const real = fs.realpathSync(root);
		assert.equal(enginePackageDir(bin), path.join(real, 'node_modules', 'beignet'));
		assert.equal(assetsModulesDir(bin), path.join(real, 'node_modules'));
		// A link to the binary is followed to the package it belongs to.
		const link = path.join(root, 'beignet');
		fs.symlinkSync(bin, link);
		assert.equal(assetsModulesDir(link), path.join(real, 'node_modules'));
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
	assert.equal(assetsAvailable(undefined), false);
	assert.equal(assetsModulesDir(''), null);
});

test('an engine run from a bare checkout has no packages beside it, so no assets', () => {
	const { assetsAvailable, assetsModulesDir } = require('./engine');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-engine-'));
	try {
		const cli = path.join(root, 'beignet', 'dist', 'cli');
		fs.mkdirSync(cli, { recursive: true });
		fs.writeFileSync(path.join(root, 'beignet', 'package.json'), JSON.stringify({ name: 'beignet', version: '0.42.0' }));
		fs.writeFileSync(path.join(cli, 'extension.js'), "'beignet-extension-api/1'");
		fs.writeFileSync(path.join(cli, 'cli.js'), 'BEIGNET_EXTENSIONS');
		assert.equal(assetsModulesDir(path.join(cli, 'cli.js')), null);
		assert.equal(assetsAvailable(path.join(cli, 'cli.js')), false);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});

test('asset channels need the Lightning half of both the engine contract and the adapter', () => {
	const { assetChannelsAvailable } = require('./engine');
	const onChain = assetsInstall();
	const both = assetsInstall({ lightning: true });
	try {
		assert.equal(assetChannelsAvailable(onChain.bin), false);
		assert.equal(assetChannelsAvailable(both.bin), true);
		// The adapter's entry alone is not enough.
		fs.writeFileSync(path.join(onChain.root, 'node_modules', '@doberge', 'beignet', 'dist', 'lightning.js'), '');
		assert.equal(assetChannelsAvailable(onChain.bin), false);
		// Nor is the engine's half alone.
		fs.rmSync(path.join(both.root, 'node_modules', '@doberge', 'beignet', 'dist', 'lightning.js'));
		assert.equal(assetChannelsAvailable(both.bin), false);
	} finally {
		fs.rmSync(onChain.root, { recursive: true, force: true });
		fs.rmSync(both.root, { recursive: true, force: true });
	}
	assert.equal(assetChannelsAvailable(undefined), false);
});

test('only an engine that names it in its own list makes asset wallets on mainnet', () => {
	const { assetWalletsOnMainnet } = require('./engine');
	const NAME = 'mainnetFinalWallets:v1';
	const says = (api) => `exports.AUXILIARY_CHANNELS_API = ${JSON.stringify(api)};`;
	for (const [what, text, makes] of [
		['no file', null, false],
		['one that does not load', `throw new Error('${NAME}');`, false],
		['one from before there was a list', `// ${NAME}`, false],
		['one whose list is something else', says({ version: 1, surfaces: NAME }), false],
		['one that names it beside the list', `// ${NAME}\n` + says({ version: 1, surfaces: ['assetClose:v1'], declared: [NAME] }), false],
		['another version of it', says({ version: 1, surfaces: ['mainnetFinalWallets:v2'] }), false],
		['one that names it', says({ version: 1, surfaces: ['assetClose:v1', NAME] }), true]
	]) {
		const { root, bin } = fakeInstall('0.48.0');
		const file = path.join(path.dirname(bin), '../lightning/channel/auxiliary-api.js');
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (text !== null) fs.writeFileSync(file, text);
		try {
			assert.equal(assetWalletsOnMainnet(bin), makes, what);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	}
	assert.equal(assetWalletsOnMainnet(undefined), false);
});
