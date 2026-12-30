'use strict';

/**
 * Run with: npm test (from manager/). What the engine loads into an asset
 * exchange's daemon. With ASSETS_ENGINE_PREFIX it is asked of the packages
 * that the image installs too.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { hostProblem } = require('../assets');
const { beignetExtension, LOADER, libraryThere } = require('./loader');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-loader-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LIBRARY = '@doberge/beignet';
/** A folder of packages whose library gives back what it was given. */
function modules(name, attach = '() => "attached"', entry = './extension') {
	const dir = path.join(root, name, 'node_modules');
	const library = path.join(dir, LIBRARY);
	fs.mkdirSync(library, { recursive: true });
	fs.writeFileSync(path.join(library, 'package.json'), JSON.stringify({ name: LIBRARY, exports: { [entry]: './built.js' } }));
	fs.writeFileSync(path.join(library, 'built.js'), `exports.createAssetExtension = (options) => ({ id: 'assets', routes: [1], options, attach: ${attach} });`);
	return dir;
}
const SERVER = { courier: 'universerpc://proofs.example:1', rest: 'https://proofs.example' };
const load = (env, network = 'regtest') => beignetExtension({ network, env: { EXCHANGE_MODULES: modules('plain'), ...env } });

test('it is a primary with neither a price nor a backup', () => {
	const extension = load({ EXCHANGE_PROOF_SERVER: JSON.stringify(SERVER) });
	assert.deepEqual([extension.id, extension.routes], ['assets', [1]]);
	const { fetch, ...options } = extension.options;
	assert.deepEqual(options, { role: 'primary', courier: { address: SERVER.courier, endpoint: SERVER.rest } });
	assert.equal(typeof fetch, 'function');
	assert.deepEqual(load({}).options, { role: 'primary' }, 'without a proof server the module makes no addresses');
});

test('its proof server is asked over Tor and never in another way, but on regtest', async (t) => {
	const server = http.createServer((req, res) => res.end('{"here":true}')).listen(0, '127.0.0.1');
	await new Promise((resolve) => server.on('listening', resolve));
	t.after(() => server.close());
	const local = `http://127.0.0.1:${server.address().port}`;
	const ask = (network, env) => load({ EXCHANGE_PROOF_SERVER: JSON.stringify({ ...SERVER, rest: local }), ...env }, network).options.fetch;
	assert.deepEqual(await (await ask('regtest', {})(local)).json(), { here: true });
	await assert.rejects(ask('mainnet', {})('https://proofs.example/x'), { code: 'TOR_UNAVAILABLE' });
	await assert.rejects(ask('mainnet', { BEIGNET_TOR_PROXY: '127.0.0.1:9' })('https://proofs.example/x'), /over Tor/);
	await assert.rejects(ask('mainnet', { BEIGNET_TOR_PROXY: '127.0.0.1:9' })(local), { code: 'INSECURE_URL' });
});

test('the code of a refusal stands before its sentence, which is all that the engine passes on', async () => {
	const throwing = (thrown) => load({ EXCHANGE_MODULES: modules('throws', `() => { throw ${thrown}; }`) + '' });
	const refused = throwing("Object.assign(new Error('It cannot.'), { extensionCode: 'ENGINE_UNSUPPORTED' })");
	await assert.rejects(async () => refused.attach({}), { message: 'ENGINE_UNSUPPORTED: It cannot.' });
	assert.equal(await load({}).attach({}), 'attached');
});

test('anything else that it throws stays as it is', async () => {
	const plain = load({ EXCHANGE_MODULES: modules('plainly', "() => { throw new Error('no room'); }") });
	await assert.rejects(async () => plain.attach({}), { message: 'no room' });
});

test('whether the library is there is asked of its entry', () => {
	assert.equal(libraryThere(modules('plain')), true);
	assert.equal(libraryThere(modules('older', undefined, './lightning')), false);
	assert.equal(libraryThere(path.join(root, 'nothing')), false);
	assert.equal(libraryThere(null), false);
});

test('the engine accepts the file, and the image keeps it so', () => {
	assert.equal(hostProblem(LOADER), null);
	assert.equal(LOADER, path.join(__dirname, 'loader.js'));
	const docker = fs.readFileSync(path.join(__dirname, '../../../docker/Dockerfile'), 'utf8');
	assert.match(docker, /^RUN chmod -R go-w .*\/app\/server\/exchange\b/m);
});

test('no other file of the exchange names the library', () => {
	const others = fs.readdirSync(__dirname).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js') && name !== 'loader.js');
	assert.ok(others.length > 4);
	for (const name of others) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, name), 'utf8'), /doberge/, name);
	assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../../scripts/check-exchange-module.mjs'), 'utf8'), /doberge/);
});

const PREFIX = process.env.ASSETS_ENGINE_PREFIX;
test('the real library takes these options', { skip: !PREFIX && 'set ASSETS_ENGINE_PREFIX' }, () => {
	const env = { EXCHANGE_MODULES: path.resolve(PREFIX, 'node_modules'), EXCHANGE_PROOF_SERVER: JSON.stringify(SERVER) };
	assert.equal(libraryThere(env.EXCHANGE_MODULES), true);
	const { id, api, routes } = beignetExtension({ network: 'regtest', env });
	assert.deepEqual([id, api], ['assets', 1]);
	const known = routes.map(({ method, path: route }) => `${method} ${route}`);
	for (const route of ['GET /info', 'GET /primary', 'POST /primary/coins', 'POST /primary/address']) assert.ok(known.includes(route), route);
});

test('the module runs in the engine that the image installs', { skip: !PREFIX && 'set ASSETS_ENGINE_PREFIX', timeout: 180000 }, () => {
	const check = spawnSync(process.execPath, [path.join(__dirname, '../../../scripts/check-exchange-module.mjs'), path.resolve(PREFIX), LOADER], { encoding: 'utf8' });
	assert.equal(check.status, 0, check.stdout + check.stderr);
});
