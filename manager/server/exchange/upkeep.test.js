'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What keeps an asset exchange up, with the waits made short: a daemon that
 * hangs is started again when its process has ended and not before, a failing
 * module costs no payment, and what can never pass is told from what can.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-upkeep-'));
const data = path.join(root, 'data');
process.env.DATA_DIR = data;
const { ORDINARY, electrum, engine, freePorts, layOut, until } = require('../fixtures/stand-in');
const standIn = engine(path.join(root, 'engine'));
process.env.BEIGNET_BIN = standIn.bin;
const { config } = require('../config');
const { WalletManager } = require('../wallet-manager');
const { filesDigest } = require('./maker');

const MODULE = 'GET /x/assets/info';
const NOT_LOADED = { status: 503, error: { code: 'EXTENSION_UNAVAILABLE', message: 'Extension "assets" failed: attach: no room' } };
const OTHER_DEVICE = 'New opening signatures require the original wallet device';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let endpoint;

test.before(async (t) => {
	endpoint = await electrum(t);
	config.childPortBase = await freePorts(t);
	config.childPortMax = config.childPortBase + 3;
	const { write } = process.stdout;
	process.stdout.write = (chunk, ...rest) => (/^(wallet|asset exchange) /.test(chunk) ? true : write.call(process.stdout, chunk, ...rest));
	t.after(() => { process.stdout.write = write; });
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function app(t, times) {
	const manager = new WalletManager();
	manager.settings.load();
	manager.registry.load();
	const { exchange } = manager;
	exchange.registry.load();
	Object.assign(exchange.times, { watch: 100, answer: 300 }, times);
	t.after(() => manager.shutdown());
	return { manager, exchange };
}

/** An exchange that is ready, in this process. */
async function ready(t, { times, says = {} } = {}) {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	standIn.says(says);
	const { manager, exchange } = app(t, times);
	const { exchange: { id } } = await exchange.make({ network: 'regtest', electrum: endpoint });
	const reaches = (code) => until(() => (exchange.state(id).reason?.code ?? 'ready') === code, code);
	await reaches('ready');
	return { manager, exchange, id, reaches, starts: () => standIn.starts(id), says: (answers) => standIn.says(answers, id) };
}

test('a daemon that hangs is started again, and two never stand at one folder', async (t) => {
	const { manager, exchange, id, reaches, starts, says } = await ready(t, { times: { hangs: 3000 }, says: { deaf: true } });
	manager.killGraceMs = 500;
	says({ [MODULE]: 'silence' });
	await reaches('NOT_ANSWERING');
	await sleep(500);
	assert.equal(starts(), 1, 'it may come back');
	says({});
	await reaches('ready');
	assert.equal(starts(), 1);
	says({ [MODULE]: 'silence' });
	await until(() => starts() === 2, 'a new start');
	says({});
	await reaches('ready');
	assert.equal(standIn.clashes(id), 0);
	assert.equal(exchange.state(id).running, true);
});

test('a process that no signal ends is waited for, without a limit', async (t) => {
	const { manager, exchange, id, reaches, starts, says } = await ready(t, { times: { hangs: 300 } });
	const kill = manager._killProc.bind(manager);
	manager._killProc = async () => {};
	says({ [MODULE]: 'silence' });
	await reaches('NOT_ANSWERING');
	await sleep(2500);
	assert.deepEqual([exchange.state(id).reason.code, starts()], ['NOT_ANSWERING', 1]);
	manager._killProc = kill;
	says({});
	process.kill(exchange._live(id).proc.pid, 'SIGKILL');
	await reaches('ready');
	assert.deepEqual([starts(), standIn.clashes(id)], [2, 0]);
});

test('for its module\'s sake a daemon is not ended while a payment or a splice is under way', async (t) => {
	const { reaches, starts, says } = await ready(t, { times: { retry: [200, 400] } });
	const quiet = { state: 'NORMAL', htlcCount: 0 };
	for (const [what, rows] of Object.entries({
		'a payment': [quiet, { ...quiet, htlcCount: 1 }],
		'a splice': [quiet, { ...quiet, pendingSpliceTxid: 'ab'.repeat(32) }],
		'the state of one': [quiet, { ...quiet, state: 'SPLICING' }],
		'an answer that is no list': {},
		'no answer': 'silence'
	})) {
		says({ [MODULE]: NOT_LOADED, 'GET /channels': rows });
		await reaches('MODULE_FAILED');
		const before = starts();
		await sleep(1500);
		assert.equal(starts(), before, what);
		says({});
		await reaches('ready');
	}
	const before = starts();
	says({ [MODULE]: NOT_LOADED, 'GET /channels': [quiet, { ...quiet, conversion: { phase: 'waiting' } }] });
	await until(() => starts() >= before + 2, 'a switch that waits for the module does not keep it away');
});

test('the wallets come first, for a minute at most', async (t) => {
	const { manager, id, starts } = await ready(t);
	await manager.shutdown();
	const list = path.join(data, 'registry.json');
	fs.writeFileSync(list, JSON.stringify([{ ...JSON.parse(fs.readFileSync(list))[0], running: true }]));
	const next = app(t, { walletsFirst: 1200 });
	next.exchange.resume();
	assert.deepEqual([next.exchange.state(id).reason.code, next.exchange.state(id).reason.retrying], ['STARTING', true]);
	await sleep(700);
	assert.equal(starts(), 1);
	await until(() => next.exchange.state(id).ready, 'a start in spite of a wallet that does not come');
	assert.equal(starts(), 2);
});

test('the owner does not have to wait for the wallets, and a stopped one stays stopped', async (t) => {
	const { manager, exchange, id, starts } = await ready(t);
	await exchange.stop(id);
	await manager.shutdown();
	const next = app(t);
	next.exchange.resume();
	await sleep(500);
	assert.deepEqual([next.exchange.state(id).reason.code, starts()], ['STOPPED', 1]);
	await next.exchange.start(id);
	await until(() => next.exchange.state(id).ready, 'the start');
});

test('the end of the app ends an exchange in every state', async (t) => {
	const { manager, exchange, id, starts, says } = await ready(t, { times: { electrum: 200, retry: [200, 200] } });
	const { pid } = exchange._live(id).proc;
	await manager.shutdown();
	assert.throws(() => process.kill(pid, 0));
	await sleep(1000);
	assert.equal(starts(), 1, 'and nothing starts it again');

	const waiting = app(t, { electrum: 200 });
	waiting.manager._probeElectrum = async () => false;
	waiting.exchange.resume();
	await until(() => waiting.exchange.state(id).reason.code === 'ELECTRUM_UNREACHABLE', 'the wait');
	await waiting.manager.shutdown();
	delete waiting.manager._probeElectrum;
	await sleep(600);
	assert.equal(starts(), 1);

	fs.rmSync(path.join(data, 'asset-exchange.json'));
	standIn.says({ stays: true });
	const making = app(t);
	const made = making.exchange.make({ network: 'regtest', electrum: endpoint });
	made.catch(() => {});
	const inits = standIn.inits().length;
	await until(() => standIn.inits().length > inits, 'init');
	await making.manager.shutdown();
	await assert.rejects(made, { code: 'MAKING_FAILED' });
	says({});
});

test('one whose blocks do not arrive is started again', async (t) => {
	const { reaches, starts, says } = await ready(t, { times: { keep: 100 } });
	says({ 'GET /health': { status: 'ready', electrumConnected: true, blockHeight: 0 } });
	await until(() => starts() === 2, 'a new start');
	says({});
	await reaches('ready');
	await sleep(1000);
	assert.equal(starts(), 2);
});

test('a link that the engine could not open is tried again, with a longer wait each time and not during a payment', async (t) => {
	const { reaches, starts, says } = await ready(t, { times: { keep: 100, retry: [600, 5000], well: 500 } });
	const closed = (state) => ({ 'GET /info': { irohListenError: { state, message: 'no relay' } } });
	says({ ...closed('failed'), 'GET /channels': [{ state: 'NORMAL', htlcCount: 1 }] });
	await sleep(1500);
	assert.equal(starts(), 1, 'a payment is under way');
	says(closed('failed'));
	await until(() => starts() === 2, 'a new start');
	says({});
	await reaches('ready');
	await sleep(300);
	says(closed('failed'));
	await sleep(600);
	assert.equal(starts(), 2, 'the second wait is longer, also when the link was open for a moment');
	await until(() => starts() === 3, 'another start');
	says({});
	await reaches('ready');
	const began = Date.now();
	await sleep(900);
	says(closed('failed'));
	await until(() => starts() === 4, 'another start');
	assert.ok(Date.now() - began < 2200, 'one that stayed open starts with the first wait again');
	await reaches('ready');
	for (const state of ['held', 'fenced']) {
		says(closed(state));
		await sleep(1500);
		assert.equal(starts(), 4, `the engine opens one that is ${state} by itself`);
	}
});

test('a fault that nobody foresaw does not end the app', async (t) => {
	const { exchange, id, starts, says } = await ready(t, { times: { keep: 50, retry: [50, 50] } });
	says({ 'GET /info': { irohListenError: { state: 'failed', message: 'no relay' } }, 'GET /channels': [null] });
	await until(() => standIn.asked(id).filter((line) => line === 'GET /channels').length > 1, 'its channels to be read');
	await sleep(200);
	assert.deepEqual([exchange.state(id).ready, starts()], [true, 1]);
});

test('a wallet that opens a channel during the removal keeps it on the list', async (t) => {
	const { exchange, id, says } = await ready(t);
	const call = exchange.call.bind(exchange);
	exchange.call = async (...asked) => {
		const answer = await call(...asked);
		if (asked[2] === '/x/assets/primary') says({ 'GET /channels': [{ state: 'AWAITING_FUNDING_CREATED' }] });
		return answer;
	};
	await assert.rejects(exchange.remove(id, { name: 'Asset exchange' }), { code: 'EXCHANGE_HAS_CHANNELS', message: /while a wallet has a channel with it\. Close it first, on this page, in the row of that wallet\.$/ });
	assert.equal(exchange.state(id).ready, true);
});

test('a change that takes its time leaves alone what was written down meanwhile, and brings nothing back', async (t) => {
	const { exchange, id, says } = await ready(t);
	let checked = null;
	exchange._checked = (server) => new Promise((resolve) => { checked = () => resolve(server); });
	const edit = (host) => {
		checked = null;
		const done = exchange.edit(id, { electrum: { ...endpoint, host } });
		return until(() => checked, 'the check').then(() => ({ done }));
	};
	const one = { assetId: 'ab'.repeat(32), units: '1', address: 'x', at: 1 };
	const first = await edit('localhost');
	exchange._save(exchange.registry.get(id), { addresses: [one] });
	checked();
	await first.done;
	const { electrum: server, addresses } = exchange.registry.get(id);
	assert.deepEqual([server.host, addresses], ['localhost', [one]]);
	// One that is paid while the next change waits stays off the list.
	await until(() => exchange.state(id).ready, 'its new start');
	const second = await edit('127.0.0.1');
	says({ 'GET /x/assets/primary': { now: 1, stopped: null, assets: [{ assetId: one.assetId, units: { pieces: ['1'] } }], warnings: [], coins: {} } });
	await exchange._behind(id);
	checked();
	await second.done;
	assert.deepEqual(exchange.registry.get(id).addresses, []);
	// And what has been removed is not written down again.
	exchange.registry.removePersisted(id);
	exchange._save({ id }, { wanted: true });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'asset-exchange.json'))), []);
});

test('while nobody looks at the page it sees who is there and which addresses were paid, and of an idle one it asks no more than before', async (t) => {
	const { exchange, id, says } = await ready(t, { times: { keep: 50 } });
	const asked = () => new Set(standIn.asked(id));
	await until(() => standIn.asked(id).filter((line) => line === 'GET /health').length > 3, 'some rounds');
	assert.deepEqual([...asked()].sort(), ['GET /health', 'GET /info', 'GET /x/assets/info']);
	const assetId = 'ab'.repeat(32);
	exchange._save({ id }, { addresses: ['1', '2'].map((units) => ({ assetId, units, address: units, at: 1 })) });
	says({ 'GET /x/assets/primary': { now: 1, stopped: null, assets: [{ assetId, units: { pieces: ['1'] } }], warnings: [], coins: {} } });
	await until(() => exchange.registry.get(id).addresses.length === 1, 'the paid one to go');
	// A wallet with a channel, which goes away and comes back.
	const peer = '02' + 'cd'.repeat(32);
	exchange._save({ id }, { addresses: [], offer: { version: 0, assetId } });
	const channels = [{ channelId: 'c', peerPubkey: peer, state: 'NORMAL', capacitySats: 200000 }];
	says({ 'GET /channels': channels, 'GET /peers': [{ pubkey: peer, state: 'ready' }] });
	await until(() => exchange.registry.get(id).seen?.[peer], 'the wallet');
	const there = Date.now();
	says({ 'GET /channels': channels, 'GET /peers': [] });
	await until(() => exchange.registry.get(id).seen[peer] >= there - 1000 && !exchange.wallets.known.get(id).here.size, 'it to be gone');
	exchange._save({ id }, { offer: null });
	const last = exchange.registry.get(id).seen[peer];
	await sleep(300);
	assert.equal(exchange.registry.get(id).seen[peer], last, 'it is looked at because it was there, and is not said to be there now');
	says({});
	await until(() => !Object.keys(exchange.registry.get(id).seen).length, 'its channel to be over');
	const before = standIn.asked(id).filter((line) => line === 'GET /peers').length;
	await sleep(300);
	assert.equal(standIn.asked(id).filter((line) => line === 'GET /peers').length, before, 'and then nobody is asked any more');
});

test('on an engine that runs units without the module, none is made and none is started', async (t) => {
	const { manager, id, starts } = await ready(t);
	await manager.shutdown();
	const old = engine(path.join(root, 'old-engine'), { refuses: false });
	process.env.BEIGNET_BIN = old.bin;
	t.after(() => { process.env.BEIGNET_BIN = standIn.bin; });
	const { exchange } = app(t);
	assert.deepEqual(exchange.networks(), []);
	exchange.resume();
	await until(() => exchange.state(id).reason.code === 'MODULE_MISSING', 'its reason');
	await sleep(500);
	assert.deepEqual([exchange.state(id).reason.retrying, starts(), old.starts(id)], [false, 1, 0]);
});

test('a process number tells a lock that is left from one that is held', async (t) => {
	const { manager, exchange, id } = await ready(t);
	const { pid } = exchange._live(id).proc;
	assert.equal(manager._pidIsOfAnother(ORDINARY.id, pid, '/nowhere'), true, 'a wallet does not take the exchange for its own daemon');
	assert.equal(manager._pidIsOfAnother(id, pid, '/nowhere'), false);
	manager.runtimeState(ORDINARY.id).proc = { pid: 4194000 };
	assert.equal(manager._pidIsOfAnother(id, 4194000, '/nowhere'), true);
	manager.runtime.delete(ORDINARY.id);
	assert.equal(manager._pidIsOfAnother(id, 4194000, '/nowhere'), false);
	assert.equal(manager.runtime.has(id), false, 'and it is no wallet of the table');
});

test('what lasts is told from what passes', async (t) => {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	const folder = path.join(data, 'asset-exchange/w');
	const p = { base: folder, data: path.join(folder, 'data') };
	fs.mkdirSync(p.data, { recursive: true });
	for (const end of ['', '.opening-signer']) fs.writeFileSync(path.join(p.data, 'regtest.db' + end), '');
	const rec = { id: 'w', name: 'Asset exchange', network: 'regtest', port: 3999, wanted: true, electrum: endpoint, files: filesDigest(p, 'regtest') };
	const make = () => {
		fs.writeFileSync(path.join(data, 'asset-exchange.json'), JSON.stringify([rec]));
		const { exchange } = app(t);
		exchange._again = (id, live, ms) => { exchange.waits = ms; };
		const live = exchange._live('w');
		return { exchange, live, fails: async (said) => {
			exchange.waits = null;
			await exchange._failed(rec, live, said);
			return [live.reason.code, exchange.waits];
		} };
	};

	await t.test('a passing fault is tried again without end, five minutes apart at most', async () => {
		const { fails, live } = make();
		const waits = [];
		for (let i = 0; i < 12; i++) waits.push(await fails('the engine did not say why'));
		assert.deepEqual(waits, [2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300, 300].map((s) => ['START_FAILED', s * 1000]));
		assert.equal(live.reason.retrying, true);
		assert.deepEqual(await fails('Extension /app/server/exchange/loader.js: could not be loaded (x)'), ['MODULE_FAILED', 2000], 'another kind counts anew');
	});

	await t.test('another network is not tried again, on whichever network it is', async () => {
		for (const said of ['Final wallet requires regtest, encrypted local SQLite and full database backup',
			'Final wallet requires regtest, signet or testnet3, encrypted local SQLite and full database backup',
			'Expected the enrolled signet final wallet identity', 'This final wallet generation requires mainnet', 'Final wallet binding does not match'])
			assert.deepEqual(await make().fails(said), ['WRONG_NETWORK', null], said);
	});

	await t.test('nor is a module that says so itself', async () => {
		for (const code of ['ENGINE_UNSUPPORTED', 'NETWORK_UNSUPPORTED', 'OLDER_RECORDS', 'WALLET_UNSUPPORTED']) {
			const { fails, live } = make();
			assert.deepEqual(await fails(`Extension "assets" failed: attach: ${code}: It cannot.`), ['MODULE_REFUSED', null], code);
			assert.deepEqual([live.reason.retrying, live.reason.message], [false, 'The part that trades assets cannot run here. The reason: It cannot.']);
		}
	});

	await t.test('the refusal of its own files is for good only when it stays and the disk works', async (t) => {
		const { exchange, fails } = make();
		for (const ms of [2000, 4000, 8000, 16000]) assert.deepEqual(await fails(OTHER_DEVICE), ['START_FAILED', ms]);
		const link = t.mock.method(fs, 'linkSync', () => { throw new Error('no space left on device'); });
		assert.deepEqual(await fails(OTHER_DEVICE), ['START_FAILED', 32000]);
		link.mock.restore();
		assert.deepEqual((await fails(OTHER_DEVICE))[0], 'CANNOT_START_HERE');
		assert.deepEqual(fs.readdirSync(p.data).sort(), ['regtest.db', 'regtest.db.opening-signer']);
		assert.equal(exchange.state('w').reason.retrying, false);
		const other = make();
		for (let i = 0; i < 4; i++) await other.fails(OTHER_DEVICE);
		assert.deepEqual(await other.fails('something else'), ['START_FAILED', 32000]);
	});

	await t.test('a signer that is gone is for good, one that cannot be looked at is not', async (t) => {
		const { statSync } = fs;
		const stat = t.mock.method(fs, 'statSync', (file, ...rest) => {
			if (String(file).endsWith('.opening-signer')) throw Object.assign(new Error('io'), { code: 'EIO' });
			return statSync(file, ...rest);
		});
		assert.deepEqual(await make().fails(OTHER_DEVICE), ['START_FAILED', 2000]);
		stat.mock.restore();
		fs.rmSync(path.join(p.data, 'regtest.db.opening-signer'));
		assert.deepEqual((await make().fails(OTHER_DEVICE))[0], 'CANNOT_START_HERE');
	});
});
