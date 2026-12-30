/**
 * Run with: npm test (from manager/).
 *
 * scripts/check-engine-prefix.js, which the image build and the development
 * prefix both end with. The engine and the Taproot Assets library hand each
 * other values and tell them apart by class or by identity, so two copies of
 * a package they share break the assets while every package still loads. The
 * check has to refuse such a prefix, wherever npm put the second copy.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CHECK = path.join(__dirname, '..', '..', 'scripts', 'check-engine-prefix.js');
const LIBRARY = ['doberge', '@doberge/beignet'];
const SHARED = ['bitcoinjs-lib', 'bip32', '@bitcoinerlab/secp256k1'];
const SQLITE = 'module.exports = class { prepare() { return { get() {} }; } };';

/** A prefix of packages that do nothing, each at `node_modules/<name>`, or wherever `at` puts it. */
function prefix(t, extra = []) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-prefix-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const add = (name, at = [name], code = '', manifest = {}) => {
		const dir = path.join(root, ...at.flatMap((step) => ['node_modules', ...step.split('/')]));
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.2.3', main: 'index.js', ...manifest }));
		fs.writeFileSync(path.join(dir, 'index.js'), code);
	};
	add('beignet');
	add('better-sqlite3', undefined, SQLITE);
	add('doberge');
	add('@doberge/beignet', undefined, '', { peerDependencies: { beignet: '>=1.2.0 <1.3.0' } });
	for (const name of [...SHARED, '@noble/hashes']) add(name);
	for (const [name, ...at] of extra) add(name, [...at, name]);
	return root;
}
const check = (root) => {
	const run = spawnSync(process.execPath, [CHECK, root], { encoding: 'utf8' });
	return { status: run.status, said: run.stdout + run.stderr };
};

test('a prefix with one copy of each package passes, and says so', (t) => {
	const { status, said } = check(prefix(t));
	assert.equal(status, 0, said);
	assert.match(said, /^engine: beignet 1\.2\.3, one copy, SQLite loads$/m);
	assert.match(said, /^doberge: 1\.2\.3$/m);
});

test('a second copy of the engine, of the library or of what they share is refused, wherever it is', (t) => {
	for (const name of ['beignet', ...LIBRARY, ...SHARED]) {
		for (const at of [['@doberge/beignet'], ['bip32', '@noble/hashes']]) {
			const { status, said } = check(prefix(t, [[name, ...at]]));
			assert.equal(status, 1, `${name} under ${at.join(' and ')} was let through: ${said}`);
			assert.match(said, name === 'beignet' ? /expected one engine at/ : new RegExp(`expected one copy of ${name}, found 2`));
		}
	}
});

test('an engine outside the range that the adapter names is refused', (t) => {
	const root = prefix(t);
	const manifest = path.join(root, 'node_modules/@doberge/beignet/package.json');
	fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), peerDependencies: { beignet: '>=2.0.0 <3.0.0' } }));
	const { status, said } = check(root);
	assert.equal(status, 1, said);
	assert.match(said, /@doberge\/beignet needs beignet >=2\.0\.0 <3\.0\.0 and the prefix holds 1\.2\.3/);
});

test('two copies of a package that is only functions are no fault', (t) => {
	const { status, said } = check(prefix(t, [['@noble/hashes', 'bitcoinjs-lib']]));
	assert.equal(status, 0, said);
});
