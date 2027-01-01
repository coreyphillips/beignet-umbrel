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
const { handClock } = require('../price/stand-ins');
const { writeRate } = require('../price/file');
const { typePrice } = require('../price/typed');
const { beignetExtension, LOADER, libraryThere, priceFrom } = require('./loader');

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

const ID = 'a1'.repeat(32);
/** A price in a file, as the app hands it over. */
function handed(name) {
	const clock = handClock();
	const file = path.join(root, name + '.json');
	const write = (more) => writeRate(file, { asset: ID, rate: '10000000.5', price: '100000', market: 'usd', from: ['kraken'], typed: null, at: clock.now(), up: clock.uptime(), ...more }, clock);
	return { clock, file, write, price: priceFrom(file, clock) };
}

test('the module gets the price from the file that is named to it, and from nothing else', async () => {
	const file = path.join(root, 'named.json');
	const { price, ...options } = load({ EXCHANGE_PRICE_FILE: file }).options;
	assert.deepEqual(options, { role: 'primary' });
	assert.equal(await price(ID), null, 'no file is no price');
	const { systemClock } = require('../price/clock');
	writeRate(file, { asset: ID, rate: '5', price: null, market: null, from: [], typed: null, at: Date.now() - 1000, up: systemClock.uptime() - 1000 }, systemClock);
	const said = await price(ID);
	assert.deepEqual(Object.keys(said), ['rate', 'time'], 'the module takes nothing more');
	assert.equal(said.rate, 5);
	assert.ok(Math.abs(Date.now() - 1000 - said.time) < 500);
});

test('a price that is old, of another asset, half there or from before a restart is none', async () => {
	const { clock, file, write, price } = handed('refused');
	write();
	assert.deepEqual(await price(ID), { rate: 10000000.5, time: clock.now() });
	assert.equal(await price('b2'.repeat(32)), null);
	clock.pass(120_000);
	assert.deepEqual(await price(ID), { rate: 10000000.5, time: clock.now() - 120_000 }, 'how old it is, the module knows too');
	clock.pass(1000);
	assert.equal(await price(ID), null);
	write();
	clock.set(-60_000);
	assert.equal(await price(ID), null, 'its time has not come');
	write();
	fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 40));
	assert.equal(await price(ID), null);
	write();
	clock.reboot(5000);
	assert.equal(await price(ID), null);
	fs.rmSync(file);
	assert.equal(await price(ID), null);
});

test('after a typed price there is none once, so that the module forgets it', async () => {
	const { clock, write, price } = handed('typed');
	const typed = typePrice('90000', clock);
	const said = async () => (await price(ID))?.rate ?? null;
	write({ rate: '10', typed, from: [] });
	assert.deepEqual([await said(), await said()], [10, 10]);
	write({ rate: '11' });
	assert.deepEqual([await said(), await said()], [null, 11], 'the exchanges again');
	write({ rate: '12', typed, from: [] });
	assert.equal(await said(), 12);
	clock.pass(24 * 3600_000);
	write({ rate: '12', typed, from: [] });
	assert.equal(await said(), null, 'it is over');
	write({ rate: '13' });
	assert.equal(await said(), 13, 'and was forgotten with that');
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
	// The price comes from files of the app that it loads, too.
	for (const folder of ['exchange', 'price']) assert.match(docker, new RegExp(`^RUN chmod -R go-w .*/app/server/${folder}\\b`, 'm'));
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
	for (const route of ['GET /info', 'GET /primary', 'POST /primary/coins', 'POST /primary/address', 'POST /primary/offers', 'POST /primary/wallets', 'POST /primary/stop', 'POST /primary/resume', 'GET /close', 'POST /close']) assert.ok(known.includes(route), route);
});

test('the module runs in the engine that the image installs', { skip: !PREFIX && 'set ASSETS_ENGINE_PREFIX', timeout: 180000 }, () => {
	const check = spawnSync(process.execPath, [path.join(__dirname, '../../../scripts/check-exchange-module.mjs'), path.resolve(PREFIX), LOADER], { encoding: 'utf8' });
	assert.equal(check.status, 0, check.stdout + check.stderr);
});
