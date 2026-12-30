#!/usr/bin/env node
'use strict';

/**
 * Checks an engine prefix: the directory the daemon is installed in, with the
 * Taproot Assets packages beside it (docs/ASSETS.md).
 *
 *   node scripts/check-engine-prefix.js <prefix> [--require-assets]
 *
 * The image build runs it on /opt/beignet, and scripts/engine-prefix.sh runs
 * it on a prefix made for development. It fails unless:
 *
 *   - the prefix holds exactly one copy of the engine, and no second copy of
 *     the library or of a package whose objects they hand each other (ONE_COPY below);
 *   - the engine's native SQLite module loads;
 *   - doberge and @doberge/beignet are installed at the top of the prefix,
 *     load, and resolve that one engine copy;
 *   - the adapter's peer range admits the engine installed.
 *
 * It prints what it found, and whether the engine carries the host extension
 * contract. An engine that predates the contract is not a failure: the app
 * runs on it with assets off. Pass --require-assets to make it one.
 */
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const fail = (message) => {
	console.error(`check-engine-prefix: ${message}`);
	process.exit(1);
};

const args = process.argv.slice(2);
const requireAssets = args.includes('--require-assets');
const prefixArg = args.find((arg) => !arg.startsWith('--'));
if (!prefixArg) fail('usage: node scripts/check-engine-prefix.js <prefix> [--require-assets]');

let modules;
try {
	modules = fs.realpathSync(path.join(path.resolve(prefixArg), 'node_modules'));
} catch (_) {
	fail(`${prefixArg} has no node_modules`);
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * The packages a second copy of which breaks assets while everything still
 * loads, each with what it breaks. The engine and the library hand each other
 * values made with these. A second copy of a package that is only functions,
 * such as @noble/hashes, does no harm and is not looked for.
 */
const ONE_COPY = {
	beignet: 'the assets adapter takes values from the engine it is given at run time',
	doberge: 'its errors are told by class, and its locks live in the module',
	'@doberge/beignet': 'its refusals are told by class, and its entry points share what they keep in the module',
	'bitcoinjs-lib': 'transactions are told by class, and the curve library is set once for the module',
	bip32: 'the engine makes the keys that the adapter signs with',
	'@bitcoinerlab/secp256k1': 'the curve library is compared by identity'
};

/** Where every installed package of ONE_COPY is, by the name in its manifest: { name: [directories] }. */
function copiesUnder(nodeModules, found = {}) {
	const visit = (dir) => {
		try {
			const { name } = readJson(path.join(dir, 'package.json'));
			if (Object.hasOwn(ONE_COPY, name)) (found[name] ||= []).push(dir);
		} catch (_) {
			/* not a package */
		}
		const nested = path.join(dir, 'node_modules');
		if (fs.existsSync(nested)) copiesUnder(nested, found);
	};
	for (const entry of fs.readdirSync(nodeModules, { withFileTypes: true })) {
		if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
		const full = path.join(nodeModules, entry.name);
		if (entry.name.startsWith('@')) {
			for (const scoped of fs.readdirSync(full, { withFileTypes: true })) {
				if (scoped.isDirectory()) visit(path.join(full, scoped.name));
			}
		} else {
			visit(full);
		}
	}
	return found;
}

const copies = copiesUnder(modules);
const engineDir = path.join(modules, 'beignet');
const engines = copies.beignet || [];
if (engines.length !== 1 || engines[0] !== engineDir) {
	fail(`expected one engine at ${engineDir}, found ${engines.length ? engines.join(', ') : 'none'}`);
}
for (const [name, dirs] of Object.entries(copies)) {
	if (dirs.length > 1) fail(`expected one copy of ${name}, found ${dirs.length} (${dirs.join(', ')}): ${ONE_COPY[name]}`);
}
const engine = readJson(path.join(engineDir, 'package.json'));

try {
	const Database = createRequire(path.join(engineDir, 'package.json'))('better-sqlite3');
	new Database(':memory:').prepare('select 1').get();
} catch (err) {
	fail(`the engine's SQLite module does not load (${err.message})`);
}

/** Compare dotted versions; enough for the plain ranges the adapter uses. */
function cmp(a, b) {
	const pa = String(a).split('-')[0].split('.').map(Number);
	const pb = String(b).split('-')[0].split('.').map(Number);
	for (let i = 0; i < 3; i++) {
		if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
	}
	return 0;
}
function satisfies(version, range) {
	return String(range)
		.trim()
		.split(/\s+/)
		.every((part) => {
			const m = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(part);
			if (!m) fail(`the adapter's engine range "${range}" is not one this check can read`);
			const c = cmp(version, m[2]);
			return { '>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0, '=': c === 0, undefined: c === 0 }[m[1]];
		});
}

const fromPrefix = createRequire(path.join(modules, 'noop.js'));
const tap = {};
for (const name of ['doberge', '@doberge/beignet']) {
	const dir = path.join(modules, ...name.split('/'));
	if (!fs.existsSync(path.join(dir, 'package.json'))) {
		if (requireAssets) fail(`${name} is not installed in ${modules}`);
		continue;
	}
	const manifest = readJson(path.join(dir, 'package.json'));
	let loaded;
	try {
		loaded = fromPrefix(name);
	} catch (err) {
		fail(`${name} does not load (${err.message})`);
	}
	tap[name] = { version: manifest.version, commit: typeof loaded.buildInfo === 'function' ? (loaded.buildInfo() || {}).commit || null : null, manifest, dir };
}

const adapter = tap['@doberge/beignet'];
if (adapter) {
	if (!tap.doberge) fail('@doberge/beignet is installed without doberge');
	const range = (adapter.manifest.peerDependencies || {}).beignet;
	if (!range) fail('@doberge/beignet names no engine range');
	if (!satisfies(engine.version, range)) {
		fail(`@doberge/beignet needs beignet ${range} and the prefix holds ${engine.version}. Vendor a doberge build for this engine (scripts/vendor-doberge.sh).`);
	}
	// The adapter must find the one engine copy, not one of its own.
	const seen = fs.realpathSync(path.dirname(createRequire(path.join(adapter.dir, 'package.json')).resolve('beignet/package.json')));
	if (seen !== engineDir) fail(`@doberge/beignet resolves the engine at ${seen}, not ${engineDir}`);
}

let contract = false;
try {
	contract = fs.readFileSync(path.join(engineDir, 'dist', 'cli', 'extension.js'), 'utf8').includes('beignet-extension-api/1');
} catch (_) {
	/* an engine that predates the contract */
}
if (requireAssets && !(contract && adapter)) {
	fail(`this prefix cannot run assets: ${contract ? 'the packages are missing' : `beignet ${engine.version} has no host extension contract`}`);
}

console.log(`engine: beignet ${engine.version}, one copy, SQLite loads`);
for (const [name, info] of Object.entries(tap)) console.log(`${name}: ${info.version}${info.commit ? ` at ${info.commit}` : ''}`);
console.log(
	contract && adapter
		? 'assets: available on this prefix'
		: `assets: off on this prefix (${!adapter ? 'doberge is not installed' : `beignet ${engine.version} predates the host extension contract`})`
);
