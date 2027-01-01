'use strict';

/**
 * Run with: npm test (from manager/).
 * Taken from chicory-umbrel, server/asset-maker.test.js, at 6e51881.
 *
 * An asset exchange is made in steps, and the app can end at any of them.
 * Whatever it left, the next try ends in one exchange, with the words that its
 * owner was shown if any were shown. Nothing is written for good before the disk
 * has shown that files on it stay what the engine takes them for.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bip39 = require('bip39');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-maker-'));
const data = path.join(root, 'data');
process.env.DATA_DIR = data;
const { ORDINARY, electrum, engine, layOut, watchWrites } = require('../fixtures/stand-in');
const standIn = engine(path.join(root, 'engine'));
/** One that makes such wallets on mainnet too. */
const open = engine(path.join(root, 'engine-open'), { mainnet: true });
process.env.BEIGNET_BIN = standIn.bin;
const { config } = require('../config');
const { WalletManager } = require('../wallet-manager');

const folder = path.join(data, 'asset-exchange');
const marker = path.join(folder, 'making.json');
const list = path.join(data, 'asset-exchange.json');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const folders = () => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => !name.startsWith('making.json')) : []);
const records = () => (fs.existsSync(list) ? read(list) : []);
const refused = (code) => (err) => {
	assert.equal(err.code, code, err.message);
	return true;
};
const input = { network: 'regtest' };
let said = '';

test.before(async (t) => {
	input.electrum = await electrum(t);
	const { write } = process.stdout;
	process.stdout.write = (chunk, ...rest) => {
		if (!/^(wallet|asset exchange) /.test(chunk)) return write.call(process.stdout, chunk, ...rest);
		said += chunk;
		return true;
	};
	t.after(() => { process.stdout.write = write; });
});
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function fresh() {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	said = '';
}
test.beforeEach(() => {
	fresh();
	standIn.says({});
});

/** The app after a start, which runs no daemon. */
function app() {
	const manager = new WalletManager();
	manager.settings.load();
	manager.registry.load();
	const { exchange } = manager;
	exchange.registry.load();
	exchange._start = () => {};
	return exchange;
}

const words = (id) => fs.readFileSync(path.join(folder, id, 'secrets/mnemonic'), 'utf8');
/** What today's wallets have: nothing of it may change here. */
const todays = () => ({ list: fs.readFileSync(path.join(data, 'registry.json'), 'utf8'), folders: fs.readdirSync(path.join(data, 'wallets')) });

/** One exchange, on the list and in its folder, with words that are nowhere else. */
function oneExchange(exchange, id) {
	assert.deepEqual(records().map((rec) => rec.id), [id]);
	assert.deepEqual(fs.readdirSync(data).filter((name) => name.startsWith('.')), []);
	const { mnemonic } = exchange.recoveryPhrase(id);
	assert.ok(bip39.validateMnemonic(mnemonic));
	assert.equal(mnemonic, read(path.join(folder, id, 'engine/.beignet/config.json')).mnemonic);
	assert.equal(said.includes(mnemonic), false, 'the words are in the log');
	return mnemonic;
}

test('an exchange is a record without secrets, a folder for its owner only, and words that are shown on request', async () => {
	const before = todays();
	const exchange = app();
	const answer = await exchange.make(input);
	const { id } = answer.exchange;
	assert.equal(answer.made, true);
	assert.equal(answer.exchange.phrasePending, true);
	const mnemonic = oneExchange(exchange, id);
	assert.equal(JSON.stringify(answer).includes(mnemonic), false);
	const [record] = records();
	const { files, createdAt, electrum: server, ...rest } = record;
	assert.deepEqual(rest, { id, name: 'Asset exchange', network: 'regtest', port: config.childPortMax, wanted: true, phrasePending: true });
	assert.deepEqual(server, { host: '127.0.0.1', port: input.electrum.port, tls: false });
	assert.equal(JSON.stringify(record).includes(mnemonic.split(' ').slice(0, 2).join(' ')), false);
	const base = path.join(folder, id);
	for (const dir of ['..', '', 'engine', 'data', 'secrets']) assert.equal(fs.statSync(path.join(base, dir)).mode & 0o777, 0o700, dir);
	for (const file of ['mnemonic', 'api_token']) assert.equal(fs.statSync(path.join(base, 'secrets', file)).mode & 0o777, 0o600, file);
	assert.equal(fs.statSync(list).mode & 0o777, 0o600);
	const [{ args, env }] = standIn.inits();
	assert.deepEqual(args, ['--network', 'regtest', '--asset-conversion']);
	delete env.__CF_USER_TEXT_ENCODING;
	assert.deepEqual(Object.keys(env).sort(), ['BEIGNET_API_TOKEN', 'BEIGNET_DATA_DIR', 'HOME', 'PATH']);
	assert.deepEqual(todays(), before);
	assert.deepEqual(await app().make(input), { exchange: await app().look(id), made: false }, 'one for a network');
	assert.equal((await app().phraseSaved(id)).phrasePending, false);
	assert.equal(records()[0].phrasePending, false);
});

test('stopped at any write, the next try ends in one exchange', async () => {
	let stops = 0;
	for (let at = 1; ; at++) {
		fresh();
		const before = todays();
		let writes = 0;
		// Nothing after the stop reaches the disk, as if the app had been killed there.
		const undo = watchWrites((n) => {
			writes = n;
			if (n >= at) throw new Error('killed');
		});
		const first = await app().make(input).then(({ exchange }) => exchange.id, (err) => err).finally(undo);
		if (writes < at) break;
		stops++;
		const listed = records().map((rec) => rec.id);
		const [left] = folders();
		const shown = listed.length ? app().recoveryPhrase(listed[0]).mnemonic : null;
		const next = app();
		const { exchange, made } = await next.make(input);
		assert.equal(made, !shown, `write ${at}`);
		const mnemonic = oneExchange(next, exchange.id);
		if (typeof first === 'string') assert.equal(exchange.id, first);
		if (shown) assert.equal(mnemonic, shown);
		if (left) assert.equal(exchange.id, left);
		assert.deepEqual(folders(), [exchange.id], `write ${at} left a second folder`);
		if (!shown) assert.equal(fs.existsSync(marker), false, `write ${at}`);
		assert.deepEqual(todays(), before, `write ${at} changed today's wallets`);
	}
	assert.ok(stops > 30, `only ${stops} writes were watched`);
});

test('a folder that was once remembered is forgotten with its exchange, so that the next one is another', async () => {
	const exchange = app();
	const { exchange: { id } } = await exchange.make(input);
	fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
	exchange._live(id).reason = { code: 'CANNOT_START_HERE' };
	await exchange.remove(id, { name: 'Asset exchange' });
	assert.equal(fs.existsSync(marker), false);
	const next = await exchange.make(input);
	assert.equal(next.made, true);
	assert.notEqual(next.exchange.id, id);
	assert.notEqual(words(next.exchange.id), words(id));
});

test('two requests at once are one making', async () => {
	const exchange = app();
	const [a, b] = await Promise.all([exchange.make(input), exchange.make(input)]);
	assert.deepEqual(b, a);
	assert.equal(folders().length, 1);
	assert.equal(exchange.making.size, 0);
});

test('an engine that says no leaves an exchange to go on with, once', async () => {
	standIn.says({ init: 'disk full' });
	await assert.rejects(app().make(input), (err) => refused('MAKING_FAILED')(err) && /disk full/.test(err.message));
	const { regtest: id } = read(marker);
	standIn.says({});
	assert.equal((await app().make(input)).exchange.id, id);

	fresh();
	standIn.says({ init: 'no' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [first] = folders();
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	standIn.says({});
	const { exchange } = await app().make(input);
	assert.notEqual(exchange.id, first, 'nobody saw the words of the first one');
	assert.ok(fs.existsSync(path.join(folder, first)), 'and no program removes its folder');
	assert.equal(records().length, 1);
});

test('a refusal that is cut short is one too', async () => {
	standIn.says({ init: 'disk full', cut: 40 });
	await assert.rejects(app().make(input), (err) => refused('MAKING_FAILED')(err) && /the engine refused/.test(err.message));
	const [id] = folders();
	standIn.says({});
	assert.equal((await app().make(input)).exchange.id, id);
});

test('what the engine leaves is read back: another kind, and words that are in use, are no exchange', async () => {
	const settings = (id) => path.join(folder, id, 'engine/.beignet/config.json');
	standIn.says({ init: 'later' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [id] = folders();
	const good = { mnemonic: bip39.generateMnemonic(), dataDir: path.join(folder, id, 'data'), network: 'regtest',
		finalTaprootWallet: true, assetConversion: true };
	standIn.says({});
	for (const [what, wrong] of Object.entries({
		'cut short': JSON.stringify(good).slice(0, 60),
		'broken where the parser would quote the words': `{"mnemonic":${'zoo '.repeat(11)}wrong}`,
		'no object': 'null',
		'no words': JSON.stringify({ ...good, mnemonic: undefined }),
		'words of a wallet here': JSON.stringify({ ...good, mnemonic: ORDINARY.words }),
		'another network': JSON.stringify({ ...good, network: 'mainnet' }),
		'another folder': JSON.stringify({ ...good, dataDir: data }),
		'no conversion': JSON.stringify({ ...good, assetConversion: false })
	})) {
		fs.mkdirSync(path.dirname(settings(id)), { recursive: true });
		fs.writeFileSync(settings(id), wrong);
		fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
		await assert.rejects(app().make(input), (err) => {
			for (const word of ['legal winner', good.mnemonic.slice(0, 12), 'zoo']) assert.equal(err.message.includes(word), false, what);
			return refused('MAKING_FAILED')(err);
		}, what);
		assert.deepEqual(records(), [], what);
	}
	assert.equal(said.includes(good.mnemonic.slice(0, 12)), false);
});

test('a lock that the engine would respect for ever does not end the making', async () => {
	standIn.says({ init: 'later' });
	await assert.rejects(app().make(input), refused('MAKING_FAILED'));
	const [id] = folders();
	const lock = path.join(folder, id, 'engine/.beignet/config.json.init-lock');
	const leave = (holder) => {
		fs.mkdirSync(path.dirname(lock), { recursive: true });
		fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: os.hostname(), createdAt: Date.now(), ...holder }));
	};
	standIn.says({});
	leave({});
	await assert.rejects(app().make(input), refused('MAKING_BUSY'));
	assert.deepEqual(read(marker), { regtest: id }, 'and it is not given up');
	for (const stale of [{ hostname: 'another-container' }, { createdAt: Date.now() - 3600000 }]) {
		leave(stale);
		assert.equal((await app().make(input)).exchange.id, id);
		assert.equal(fs.existsSync(lock), false);
		fs.rmSync(list);
		fs.writeFileSync(marker, JSON.stringify({ regtest: id }));
	}
});

test('a disk whose files do not stay the same is refused, and nothing is left on it', async (t) => {
	const { linkSync, statSync } = fs;
	t.after(() => Object.assign(fs, { linkSync, statSync }));
	const looks = (change) => {
		fs.statSync = (file, options) => {
			const stat = statSync(file, options);
			return String(file).includes('.asset-exchange-check') ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, change(stat, file)) : stat;
		};
	};
	const disks = {
		'no birth time': () => looks(() => ({ birthtimeNs: 0n })),
		'a birth time that is the last change': () => looks((stat) => ({ birthtimeNs: stat.ctimeNs })),
		'no date of a change': () => looks(() => ({ ctimeNs: 1n })),
		'no inode': () => looks(() => ({ ino: 0n })),
		'a link that is another file': () => looks((stat, file) => (file.endsWith('-link') ? { ino: stat.ino + 1n } : {})),
		'no links': () => { fs.linkSync = () => { throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' }); }; }
	};
	const before = fs.readdirSync(data).sort();
	const inits = standIn.inits().length;
	for (const [what, breaks] of Object.entries(disks)) {
		Object.assign(fs, { linkSync, statSync });
		breaks();
		await assert.rejects(app().make(input), refused('DISK_UNSUPPORTED'), what);
		assert.deepEqual(fs.readdirSync(data).sort(), before, what);
		assert.equal(standIn.inits().length, inits, what);
	}
	Object.assign(fs, { linkSync, statSync });
	fs.writeFileSync(path.join(data, '.asset-exchange-check-regtest'), 'left by an app that was killed');
	const { exchange } = await app().make(input);
	oneExchange(app(), exchange.id);
});

test('what stands in the way is said before anything is written', async (t) => {
	const wrongChain = await electrum(t, { chain: 'mainnet' });
	const gone = await electrum(t);
	await gone.close();
	const { childPortMax } = config;
	const away = path.join(root, 'library-away');
	const cases = [
		['REGISTRY_UNREADABLE', {}, () => fs.writeFileSync(list, '[')],
		['REGISTRY_UNREADABLE', {}, () => fs.writeFileSync(path.join(data, 'registry.json'), '[')],
		['EXCHANGE_UNAVAILABLE', {}, () => fs.renameSync(standIn.library, away)],
		['EXCHANGE_UNAVAILABLE', { network: 'mainnet' }],
		['EXCHANGE_UNAVAILABLE', { network: 'toString' }],
		['EXCHANGE_UNAVAILABLE', { network: undefined }],
		['NO_ELECTRUM', { electrum: undefined }],
		['BAD_ELECTRUM', { electrum: { host: 'x', port: 0 } }],
		['ELECTRUM_WRONG_CHAIN', { electrum: wrongChain }],
		['ELECTRUM_UNREACHABLE', { electrum: gone }],
		['NO_PORT', {}, () => { config.childPortMax = config.childPortBase; }]
	];
	t.mock.method(console, 'error', () => {});
	for (const [code, change, prepare = () => {}] of cases) {
		fresh();
		prepare();
		const before = fs.readdirSync(data).sort();
		await assert.rejects(app().make({ ...input, ...change }), refused(code), code);
		assert.deepEqual(fs.readdirSync(data).filter((name) => !name.includes('.corrupt-')).sort(), before, code);
		if (fs.existsSync(away)) fs.renameSync(away, standIn.library);
		config.childPortMax = childPortMax;
	}
});

test('one can be made on mainnet where the engine names that, and it is told so in the words that it asks for', async (t) => {
	const { MAKES_ON } = require('./maker');
	assert.deepEqual(Object.keys(MAKES_ON), ['regtest', 'mainnet'], 'the table of networks is the only place that knows where');
	assert.deepEqual(app().networks(), ['regtest']);
	process.env.BEIGNET_BIN = open.bin;
	t.after(() => { process.env.BEIGNET_BIN = standIn.bin; });
	const exchange = app();
	assert.deepEqual(exchange.networks(), ['regtest', 'mainnet']);
	const { exchange: { id } } = await exchange.make({ network: 'mainnet', electrum: await electrum(t, { chain: 'mainnet' }) });
	const [{ args, env }] = open.inits();
	assert.deepEqual(args, ['--network', 'mainnet', '--asset-conversion', '--accept-device-bound']);
	delete env.__CF_USER_TEXT_ENCODING;
	assert.deepEqual(Object.keys(env).sort(), ['BEIGNET_API_TOKEN', 'BEIGNET_DATA_DIR', 'HOME', 'PATH'], 'and nothing else of it goes another way');
	assert.deepEqual([env.HOME, env.BEIGNET_DATA_DIR], ['engine', 'data'].map((dir) => path.join(folder, id, dir)));
	oneExchange(exchange, id);
	assert.equal(records()[0].network, 'mainnet');
	assert.equal(exchange.environment(records()[0]).BEIGNET_NETWORK, 'mainnet');
	const other = await exchange.make(input);
	assert.deepEqual(open.inits()[1].args, ['--network', 'regtest', '--asset-conversion'], 'regtest is told what it was told before');
	assert.equal(other.made, true, 'and one on another network is another exchange');
	assert.deepEqual(records().map(({ port }) => port), [config.childPortMax, config.childPortMax - 1]);
	assert.notEqual(other.exchange.id, id);
});
