'use strict';

/**
 * Run with: npm test (from manager/).
 * Taken from chicory-umbrel, server/asset-wallets.test.js, at 6e51881, and changed.
 *
 * An asset exchange over its whole life, through the routes of the app's real
 * server: it is ready only while its module says so, says why when it is not,
 * tries again what can pass and not what cannot, and leaves the list only when
 * it holds nothing or can never start here again.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ORDINARY, box, electrum, until } = require('../fixtures/stand-in');
const { chain: chainOf, locked, ours, transaction } = require('../fixtures/stand-in-chain');
const { LIMITS } = require('../fixtures/stand-in-trade');

const PEER = '02' + '11'.repeat(32);
const MODULE = 'GET /x/assets/info';
const NOT_LOADED = { status: 503, error: { code: 'EXTENSION_UNAVAILABLE', message: 'Extension "assets" failed: attach: no room' } };
const NO_MODULE_HERE = 'This wallet has 1 asset channel and no extension attached to it can run them, so it was not started and nothing was changed.';
const OTHER_DEVICE = 'New opening signatures require the original wallet device';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const code = (answer) => [answer.status, answer.body.error?.code];

/** An app with one exchange that is ready. */
async function ready(t, options) {
	const own = await (await box(t, options)).run();
	const { body } = await own.make();
	assert.equal(body.ok, true, JSON.stringify(body));
	const { id } = body.result.exchange;
	await own.reaches(id, 'ready');
	return {
		...own, own, id,
		says: (answers) => own.standIn.says(answers, id),
		look: async () => (await own.ask('GET', '/' + id)).body.result,
		restart: async () => {
			await own.app.stop();
			await own.run();
		}
	};
}

test('the asset exchange', { concurrency: 8 }, async (t) => {
	t.test('made, its words confirmed, shown, stopped, started again and removed', async (t) => {
		const { own, id, standIn, ask, state, look, reaches, remove, folder, says } = await ready(t);
		const { app } = own;
		const running = await state(id);
		assert.deepEqual(Object.keys(running), ['id', 'name', 'network', 'electrum', 'phrasePending', 'createdAt', 'wanted', 'running', 'ready', 'reason']);
		assert.deepEqual([running.name, running.running, running.reason], ['Asset exchange', true, null]);
		assert.deepEqual((await ask('GET')).body.result, { networks: ['regtest'], exchanges: [running] });
		assert.deepEqual((await app.call('GET', '/api/wallets')).body.result.map((w) => w.id), [ORDINARY.id]);
		assert.deepEqual(own.wallets().map((rec) => rec.id), [ORDINARY.id]);

		says({ 'GET /peers': [{ pubkey: PEER, state: 'ready' }] });
		const before = await look();
		const { phrasePending, ...unsaid } = Object.fromEntries(Object.entries(before).filter(([key]) => !(key in running) || key === 'phrasePending'));
		assert.deepEqual([phrasePending, new Set(Object.values(unsaid))], [true, new Set([null])], 'nothing before its words');
		const { mnemonic } = (await ask('POST', `/${id}/recovery-phrase`)).body.result;
		assert.equal(mnemonic, fs.readFileSync(path.join(folder(id), 'secrets/mnemonic'), 'utf8'));
		const saved = (await ask('POST', `/${id}/phrase-saved`)).body.result;
		const after = await look();
		assert.equal(after.phrasePending, false);
		assert.deepEqual(Object.keys(after), [...Object.keys(running), 'trading', 'offer', 'form', 'price', 'today', 'link', 'linkProblem', 'limits', 'named', 'wallets', 'warnings', 'stock', 'channel', 'sending']);
		assert.deepEqual([after.limits, after.named], [null, null], 'where nothing is limited, it sells to everybody');
		assert.deepEqual(saved, after, 'the page shows what an act answers as it shows a look');
		assert.deepEqual((await own.make()).body.result, { exchange: after, made: false });
		assert.deepEqual((await ask('PATCH', '/' + id, { electrum: own.endpoint })).body.result, after);
		assert.match(after.link, /^02[0-9a-f]{64}@iroh:[0-9a-f]{64}\?relay=https%3A%2F%2F/);
		assert.deepEqual([after.wallets, after.warnings.map(({ code: said }) => said)], [[{ nodeId: PEER, connected: true, channel: false, seenAt: null, channels: [] }], ['NO_NETWORK_CHANNEL', 'NO_UNITS']]);

		const told = ({ wanted, running, ready, reason }) => ({ wanted, running, ready, code: reason.code, retrying: reason.retrying });
		const stopped = (await ask('POST', `/${id}/stop`)).body.result;
		assert.deepEqual(told(stopped), { wanted: false, running: false, ready: false, code: 'STOPPED', retrying: false });
		assert.deepEqual([stopped.link, stopped.wallets], [null, null]);
		assert.deepEqual(stopped, await look());
		await sleep(300);
		assert.equal(standIn.starts(id), 1);
		const [started] = await Promise.all([ask('POST', `/${id}/start`), ask('POST', `/${id}/start`)]);
		assert.deepEqual(Object.keys(started.body.result), Object.keys(after));
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 2);

		assert.deepEqual(code(await remove(id, {})), [400, 'NAME_MISMATCH']);
		assert.deepEqual((await remove(id)).body, { ok: true, result: { deleted: true } });
		assert.deepEqual(code(await ask('GET', '/' + id)), [404, 'NOT_FOUND']);
		assert.deepEqual(own.records(), []);
		assert.equal(fs.readFileSync(path.join(folder(id), 'secrets/mnemonic'), 'utf8'), mnemonic, 'its folder stays');
		const again = (await own.make()).body.result;
		assert.equal(again.made, true);
		assert.deepEqual(Object.keys(again.exchange), Object.keys(after));
		assert.notEqual(again.exchange.id, id);
		await reaches(again.exchange.id, 'ready');
		await app.stop();
		assert.equal(app.output().includes(mnemonic), false);
		assert.equal(spawnSync('pgrep', ['-f', own.standIn.root]).status, 1, 'the end of the app ends its daemons');
	});

	t.test('its daemon is told what is on one list, whatever else is set in the app or on its record', async (t) => {
		// Everything that the app can tell a wallet's daemon, from its own environment.
		const source = ['wallet-manager.js', 'recovery.js', 'lfbw.js', 'network-mode.js', 'assets.js', 'electrum-tls.js', 'engine.js', 'config.js']
			.map((file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')).join('\n');
		const every = Object.fromEntries([...new Set(source.match(/\b(BEIGNET|ASSETS|CHICORY)_[A-Z0-9_]+\b/g))]
			.filter((name) => !['BEIGNET_BIN', 'BEIGNET_TRUST_ALL', 'BEIGNET_LOG_LEVEL'].includes(name)).map((name) => [name, 'x']));
		assert.ok(Object.keys(every).length > 40, 'the names were not found');
		const own = await ready(t, { env: { ...every, TOR_PROXY_IP: '10.21.21.11', TOR_PROXY_PORT: '9050' } });
		const { id, standIn, data, endpoint } = own;
		const listed = () => {
			const { PATH, __CF_USER_TEXT_ENCODING, ...environment } = standIn.environment(id);
			return environment;
		};
		const base = own.folder(id);
		const expected = {
			HOME: path.join(base, 'engine'),
			BEIGNET_DATA_DIR: path.join(base, 'data'),
			BEIGNET_API_TOKEN: fs.readFileSync(path.join(base, 'secrets/api_token'), 'utf8'),
			BEIGNET_NETWORK: 'regtest',
			BEIGNET_DAEMON_HOST: '127.0.0.1',
			BEIGNET_DAEMON_PORT: String(own.port + 3),
			BEIGNET_ELECTRUM_HOST: endpoint.host,
			BEIGNET_ELECTRUM_PORT: String(endpoint.port),
			BEIGNET_ELECTRUM_TLS: 'false',
			BEIGNET_LOG_LEVEL: 'info',
			BEIGNET_IROH: 'true',
			BEIGNET_IROH_RELAY_ONLY: 'true',
			BEIGNET_IROH_DISCOVERY: 'true',
			BEIGNET_TOR_PROXY: '10.21.21.11:9050',
			BEIGNET_EXTENSIONS: path.join(__dirname, 'loader.js'),
			EXCHANGE_MODULES: fs.realpathSync(standIn.modules),
			EXCHANGE_PRICE_FILE: path.join(base, 'price.json'),
			EXCHANGE_PROOF_SERVER: JSON.stringify({ courier: 'x', rest: 'x', ca: 'x' })
		};
		assert.deepEqual(listed(), expected);
		await own.own.app.stop();
		const [record] = own.records();
		fs.writeFileSync(path.join(data, 'asset-exchange.json'), JSON.stringify([{ ...record, networkMode: 'clearnet', announce: true, publicHost: 'example.org',
			onchainOnly: true, iroh: { enabled: true, relayOnly: false }, recovery: { mode: 'quorum', guardians: ['x@y'], autoApply: true }, guardianServe: true,
			liquidityProvider: true, jit: { enabled: true }, swaps: { reverse: true }, ffor: { settle: true }, paykit: { enabled: true }, assets: { enabled: true },
			routing: { feePpm: 5 }, lfbw: { enabled: true, mode: 'external', primaryUri: PEER + '@127.0.0.1:9735', trusted: true } }]));
		fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ defaultNetwork: 'regtest', recoveryGuardians: ['x@y'] }));
		await own.own.run();
		await own.reaches(id, 'ready');
		assert.deepEqual(listed(), expected);
	});

	t.test('until the module says that it runs, it is not ready and is asked nothing else', async (t) => {
		const { own, id, standIn, says, state, reaches } = await ready(t);
		await own.app.stop();
		says({ [MODULE]: { role: 'primary', ready: false, reason: 'ASSETS_STARTING' } });
		const before = standIn.asked(id).length;
		await own.run();
		await reaches(id, 'STARTING');
		await sleep(1000);
		const waiting = await state(id);
		assert.deepEqual([waiting.running, waiting.ready, waiting.reason.code], [true, false, 'STARTING']);
		for (const change of [own.remove(id), own.ask('POST', `/${id}/stop`)]) assert.deepEqual(code(await change), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual([...new Set(standIn.asked(id).slice(before))], [MODULE]);
		says({ [MODULE]: { role: 'wallet', ready: true } });
		await sleep(600);
		assert.equal((await state(id)).ready, false, 'a module of another role is not this one');
		says({});
		await reaches(id, 'ready');
	});

	t.test('a module that does not attach is tried again, and its daemon runs on', async (t) => {
		const { id, standIn, says, state, reaches, reasons, restart } = await ready(t);
		says({ [MODULE]: NOT_LOADED });
		await restart();
		const failed = await reaches(id, 'MODULE_FAILED');
		assert.deepEqual([failed.running, failed.ready, failed.reason.retrying], [true, false, true]);
		assert.match(failed.reason.message, /The app keeps trying to start it\. The reason: no room\.$/);
		await until(() => standIn.starts(id) >= 4, 'two more starts');
		assert.deepEqual(await reasons(id, sleep(1000)), ['MODULE_FAILED'], 'not that it is starting');
		assert.equal((await state(id)).reason.retrying, true);
		says({});
		await reaches(id, 'ready');
	});

	t.test('on mainnet, with an engine that makes one there, it is made, runs and says what the network limits', async (t) => {
		const own = await (await box(t, { mainnet: true, server: { chain: 'mainnet' } })).run();
		const { ask, standIn, reaches, endpoint } = own;
		assert.deepEqual((await ask('GET')).body.result, { networks: ['regtest', 'mainnet'], exchanges: [] });
		const { body } = await own.make({ network: 'mainnet' });
		assert.equal(body.ok, true, JSON.stringify(body));
		const { id } = body.result.exchange;
		await reaches(id, 'ready');
		assert.deepEqual(standIn.inits().map(({ args }) => args), [['--network', 'mainnet', '--asset-conversion', '--accept-device-bound']]);
		const { BEIGNET_NETWORK: network, BEIGNET_IROH_RELAY_ONLY: relayOnly } = standIn.environment(id);
		assert.deepEqual([network, relayOnly], ['mainnet', 'true']);
		assert.equal((await ask('GET', '/' + id)).body.result.limits, null, 'nothing before its words');
		await ask('POST', `/${id}/recovery-phrase`);
		const { limits, named, link } = (await ask('POST', `/${id}/phrase-saved`)).body.result;
		assert.deepEqual([limits, named], [LIMITS, []]);
		assert.match(link, /^02/);
		assert.deepEqual(code(await ask('PATCH', '/' + id, { electrum: { ...endpoint, host: 'localhost' } })), [200, undefined]);

		// An older image: the engine does not run one there, and the app does not make one.
		await own.app.stop();
		const surfaces = path.join(standIn.modules, 'beignet/dist/lightning/channel/auxiliary-api.js');
		fs.writeFileSync(surfaces, fs.readFileSync(surfaces, 'utf8').replace(/,"mainnetFinalWallets:v1"/, ''));
		standIn.says({ start: 'Final wallet requires regtest, encrypted local SQLite and full database backup' });
		await own.run();
		const shut = await reaches(id, 'WRONG_NETWORK');
		assert.deepEqual([shut.reason.message, shut.reason.retrying, shut.wanted],
			['This version of the app cannot run it on this network. Update the app soon: until it runs, nobody watches its channels.', false, true]);
		assert.deepEqual((await ask('GET')).body.result.networks, ['regtest']);
	});

	t.test('without the module\'s files it runs on, and says that it cannot trade', async (t) => {
		const { own, id, standIn, says, reaches, ask } = await ready(t);
		await own.app.stop();
		fs.rmSync(standIn.library, { recursive: true });
		await own.run();
		const without = await reaches(id, 'MODULE_MISSING');
		await until(async () => (await own.state(id)).running, 'its daemon');
		assert.deepEqual([without.ready, without.reason.retrying, standIn.starts(id)], [false, false, 2]);
		assert.equal(standIn.environment(id).BEIGNET_EXTENSIONS, undefined);
		assert.deepEqual((await ask('GET')).body.result.networks, []);
		assert.equal((await ask('POST', `/${id}/recovery-phrase`)).status, 200);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'CHANNELS_UNKNOWN']);
		await own.app.stop();
		says({ start: NO_MODULE_HERE });
		await own.run();
		await until(() => standIn.starts(id) === 3, 'a start');
		await sleep(2500);
		const refused = await reaches(id, 'MODULE_MISSING');
		assert.deepEqual([refused.running, refused.reason.message, refused.reason.retrying, standIn.starts(id)], [false, without.reason.message, false, 3]);
		assert.equal((await ask('POST', `/${id}/start`)).body.result.reason.code, 'STARTING', 'the owner sees that a start is tried');
		await until(() => standIn.starts(id) === 4, 'a start');
		await reaches(id, 'MODULE_MISSING');
	});

	for (const [what, answers] of Object.entries({
		'and its daemon runs': { [MODULE]: { status: 503, error: { code: 'EXTENSION_UNAVAILABLE',
			message: 'Extension "assets" failed: attach: ENGINE_UNSUPPORTED: This version of Beignet lacks what the assets need: Beignet 0.1 lacks x.' } } },
		'and its daemon does not start, because it holds units': {
			start: NO_MODULE_HERE + ' Extension "assets" failed: attach: ENGINE_UNSUPPORTED: This version of Beignet lacks what the assets need: Beignet 0.1 lacks x..' }
	})) t.test('a module that says it cannot run here is not tried again, ' + what, async (t) => {
		const { id, standIn, says, restart, reaches, state } = await ready(t);
		says(answers);
		await restart();
		const refused = await reaches(id, 'MODULE_REFUSED');
		assert.equal(refused.reason.retrying, false);
		assert.match(refused.reason.message, /The reason: This version of Beignet lacks what the assets need: Beignet 0\.1 lacks x\.$/);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2);
		assert.equal((await state(id)).running, !answers.start);
		says({});
		await restart();
		await reaches(id, 'ready');
	});

	t.test('a module that does not load is tried again, and heals', async (t) => {
		const { id, says, reaches, restart } = await ready(t);
		// The engine may refuse a start and not end (coreyphillips/beignet#2408).
		says({ start: 'Extension /app/server/exchange/loader.js: could not be loaded (broken)', stays: true });
		await restart();
		const failed = await reaches(id, 'MODULE_FAILED');
		assert.deepEqual([failed.running, failed.reason.retrying], [false, true]);
		assert.match(failed.reason.message, /could not be loaded/);
		says({});
		await reaches(id, 'ready');
	});

	t.test('a module whose own start keeps failing says so, and its daemon is left alone', async (t) => {
		const { id, says, standIn, reaches } = await ready(t);
		const info = { role: 'primary', ready: false, reason: 'ASSETS_STARTING', failing: [{ step: 'start', code: 'WALLET_ERROR', since: 1 }] };
		says({ [MODULE]: info });
		const failed = await reaches(id, 'MODULE_FAILED');
		assert.deepEqual([failed.running, failed.reason.retrying], [true, true]);
		assert.match(failed.reason.message, /The reason: WALLET_ERROR\.$/);
		says({ [MODULE]: { ...info, failing: [{ ...info.failing[0], step: 'another' }] } });
		await reaches(id, 'STARTING');
		says({});
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 1);
	});

	t.test('a module that stops, a daemon that hangs and one that ends are not ready at once', async (t) => {
		const { id, says, reaches, look } = await ready(t);
		says({ [MODULE]: 'silence' });
		assert.equal((await reaches(id, 'NOT_ANSWERING')).running, false);
		says({});
		await reaches(id, 'ready');
		says({ [MODULE]: 'exit' });
		assert.equal((await reaches(id, 'START_FAILED')).running, false);
		assert.deepEqual([(await look()).link, (await look()).wallets], [null, null]);
		says({});
		await reaches(id, 'ready');
		says({ [MODULE]: NOT_LOADED });
		assert.equal((await reaches(id, 'MODULE_FAILED')).ready, false);
		says({ [MODULE]: { role: 'primary', ready: false, failing: [null, 'x'] } });
		assert.equal((await reaches(id, 'STARTING')).ready, false, 'an answer in another shape does not end the app');
	});

	t.test('it waits for an Electrum server that is away', async (t) => {
		const { own, id, endpoint, close, open, reaches, reasons, standIn, remove, ask } = await ready(t);
		await own.app.stop();
		await close();
		await own.run();
		const waiting = await reaches(id, 'ELECTRUM_UNREACHABLE');
		assert.deepEqual([waiting.running, waiting.reason.retrying, standIn.starts(id)], [false, true, 1]);
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'CHANNELS_UNKNOWN'], 'nobody can say that it has no channel');
		assert.deepEqual(await reasons(id, sleep(6000)), ['ELECTRUM_UNREACHABLE'], 'also while it asks again');
		await open(endpoint.port);
		await reaches(id, 'ready');
	});

	t.test('its Electrum server can be changed, for one that answers and is on its chain', async (t) => {
		const { own, id, endpoint, close, standIn, says, ask, state, reaches, records } = await ready(t);
		const edit = (body) => ask('PATCH', '/' + id, body);
		const [before] = records();
		const wrong = await electrum(t, { chain: 'mainnet' });
		const gone = await electrum(t);
		await gone.close();
		for (const [server, refusal] of [[wrong, [400, 'ELECTRUM_WRONG_CHAIN']], [gone, [409, 'ELECTRUM_UNREACHABLE']], [{ host: '' }, [400, 'BAD_ELECTRUM']]]) {
			const { host, port } = server;
			assert.deepEqual(code(await edit({ electrum: { host, port } })), refusal);
		}
		for (const body of [{}, { network: 'mainnet' }, { wanted: false }, { electrum: endpoint, name: 'x' }])
			assert.deepEqual(code(await edit(body)), [400, 'BAD_EDIT'], JSON.stringify(body));
		assert.equal((await edit({ electrum: endpoint })).body.result.ready, true, 'the same server changes nothing');
		assert.deepEqual(records(), [before]);
		assert.equal(standIn.starts(id), 1);

		const { host, port } = await electrum(t);
		says({ 'GET /channels': [{ state: 'NORMAL', peerPubkey: PEER }] });
		await close();
		assert.deepEqual((await edit({ electrum: { host, port } })).body.result.electrum, { host, port, tls: false });
		await reaches(id, 'ready');
		assert.equal(standIn.environment(id).BEIGNET_ELECTRUM_PORT, String(port));
		assert.deepEqual(records(), [{ ...before, electrum: { host, port, tls: false } }]);
		assert.equal((await state(id)).electrum.port, port);
	});

	t.test('while its daemon ends, it is not ready and says why', async (t) => {
		const { id, says, ask, reasons } = await ready(t);
		says({ ending: 700 });
		const stopped = ask('POST', `/${id}/stop`);
		assert.deepEqual((await reasons(id, stopped)).filter((reason) => reason !== 'ready'), ['STOPPED']);
		assert.equal((await stopped).status, 200);
	});

	t.test('it starts when the wallets that should run are well', async (t) => {
		const own = await box(t);
		const [ordinary] = own.wallets();
		fs.writeFileSync(path.join(own.data, 'registry.json'), JSON.stringify([{ ...ordinary, port: own.port, electrum: own.endpoint, running: true }]));
		await own.run();
		const { id } = (await own.make()).body.result.exchange;
		await own.reaches(id, 'ready');
		await own.app.stop();
		own.standIn.says({ 'GET /health': 'silence', ending: 4000 }, ORDINARY.id);
		await own.run();
		await until(() => own.standIn.asked(ORDINARY.id).length && own.standIn.starts(ORDINARY.id) === 2, 'the wallet');
		await sleep(1500);
		assert.match((await own.reaches(id, 'STARTING')).reason.message, /your wallets start first/);
		assert.equal(own.standIn.starts(id), 1);
		own.standIn.says({ ending: 4000 }, ORDINARY.id);
		await own.reaches(id, 'ready');
		assert.equal(own.standIn.starts(id), 2);
		const ended = own.app.stop();
		assert.equal((await own.reaches(id, 'STARTING')).running, false, 'and at the end it is ready no longer than its own daemon runs');
		await ended;
	});

	t.test('stopping and removal wait until every channel is over', async (t) => {
		const chain = chainOf();
		const { id, says, remove, ask, state, standIn } = await ready(t, { server: { blocks: chain } });
		const funding = transaction([{ txid: chain.deposit(200000), vout: 0 }], [[locked('channel'), 100000]]);
		chain.send(funding);
		const close = transaction([{ txid: funding.getId(), vout: 0 }], [[ours('back'), 20000], [locked('wallet'), 79000]]);
		const row = { peerPubkey: PEER, state: 'CLOSED', localBalanceSats: 20000, htlcCount: 0, fundingTxid: funding.getId(), fundingOutputIndex: 0 };
		const no = { status: 500, error: { code: 'X', message: 'x' } };
		const both = async (answers, expected, what) => {
			says({ 'GET /transactions': [{ txid: close.getId() }], ...answers });
			assert.deepEqual(code(await remove(id)), [409, expected], what);
			assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, expected], what);
		};
		for (const state of ['NORMAL', 'AWAITING_FUNDING_CONFIRMED', 'SPLICING', 'SHUTTING_DOWN', 'NEGOTIATING_CLOSING', 'AWAITING_REESTABLISH', 'ERRORED'])
			await both({ 'GET /channels': [row, { ...row, state }] }, 'EXCHANGE_HAS_CHANNELS', state);
		// The row of that wallet says that only it can close the channel, so nobody is sent there to close it.
		for (const [localDataLoss, adds] of [[true, ' Of one it has an older copy, and only its wallet can close that.'], [undefined, '']]) {
			says({ 'GET /channels': [row, { ...row, state: 'ERRORED', localDataLoss }] });
			for (const answer of [await remove(id), await ask('POST', `/${id}/stop`)])
				assert.ok(answer.body.error.message.endsWith(`Close it first, on this page, in the row of that wallet.${adds}`), answer.body.error.message);
		}
		await both({ 'GET /channels': no }, 'CHANNELS_UNKNOWN', 'no answer');
		await both({ 'GET /channels': {} }, 'CHANNELS_UNKNOWN', 'no list');
		await both({ 'GET /channels': [{ ...row, fundingTxid: 'ab'.repeat(32) }] }, 'CHANNELS_UNKNOWN', 'a channel that the chain does not know');
		await both({ 'GET /channels': [row] }, 'CHANNEL_CLOSING', 'nothing on the chain has ended it');
		chain.send(close);
		chain.mine(5);
		await both({ 'GET /channels': [row] }, 'CHANNEL_CLOSING', 'five blocks');
		chain.mine();
		await both({ 'GET /channels': [row], 'GET /transactions': [] }, 'CHANNEL_CLOSING', 'our part is not in the wallet');
		await both({ 'GET /channels': [{ ...row, htlcCount: 1 }] }, 'PAYMENT_LATE', 'a payment was on its way');
		assert.equal((await state(id)).ready, true);
		assert.equal(standIn.starts(id), 1);
		// What an asset channel holds in bitcoin stays with its units and never comes into the wallet.
		says({ 'GET /channels': [{ ...row, auxiliary: true }], 'GET /transactions': [] });
		assert.equal((await ask('POST', `/${id}/stop`)).body.result.wanted, false);
	});

	t.test('removal waits until nothing is left', async (t) => {
		const { own, id, says, remove, state, restart, reaches, standIn } = await ready(t);
		const primary = { assets: [], coins: {}, warnings: [] };
		const still = { units: '0', sats: 0 };
		const units = (held, underWay = { out: still, in: still }) => ({ 'GET /x/assets/primary': { ...primary, assets: [{ assetId: 'aa', units: { inChannels: '0', coming: '0', onChain: '0', free: '0', ...held }, underWay }] } });
		const no = { status: 500, error: { code: 'X', message: 'x' } };
		const none = { onchain: 0, lightning: 0, total: 0, unsettledSats: 0, splicingSats: 0, assetChannelSats: 0, assetChannelClosingSats: 0 };
		for (const [expected, answers] of [
			['CHANNELS_UNKNOWN', { 'GET /channels': no }],
			['HOLDINGS_UNKNOWN', { 'POST /wallet/refresh': no }],
			['HOLDINGS_UNKNOWN', { 'GET /balance': no }],
			['HOLDINGS_UNKNOWN', { 'GET /balance': {} }],
			['HOLDINGS_UNKNOWN', { 'GET /balance': { ...none, onchain: null } }],
			['HOLDINGS_UNKNOWN', { 'GET /balance': { ...none, assetChannelClosingSats: null } }],
			['HOLDINGS_UNKNOWN', { 'GET /balance': { ...none, unknownBalanceChannels: 1 } }],
			['HOLDINGS_UNKNOWN', { 'GET /info': no }],
			['HOLDINGS_UNKNOWN', { 'GET /info': {} }],
			['HOLDINGS_UNKNOWN', { 'GET /info': { pendingCloseBalanceSats: null } }],
			['HOLDINGS_UNKNOWN', { 'GET /x/assets/primary': no }],
			['HOLDINGS_UNKNOWN', { 'GET /x/assets/primary': { ...primary, assets: null } }],
			['HOLDINGS_UNKNOWN', { 'GET /x/assets/primary': { ...primary, warnings: [{ code: 'RECORDS_UNREADABLE', assetId: null }] } }],
			['HOLDINGS_UNKNOWN', units({ onChain: null, reason: 'X' })],
			['HOLDINGS_UNKNOWN', units({ inChannels: undefined })],
			['HOLDINGS_UNKNOWN', units({}, null)],
			['EXCHANGE_HAS_MONEY', { 'GET /balance': { ...none, onchain: 1000 } }],
			['EXCHANGE_HAS_MONEY', { 'GET /balance': { ...none, unsettledSats: 1000 } }],
			['EXCHANGE_HAS_MONEY', { 'GET /balance': { ...none, assetChannelClosingSats: 1000 } }],
			['EXCHANGE_HAS_MONEY', { 'GET /balance': { ...none, onchain: 500, splicingSats: 500 } }],
			['EXCHANGE_HAS_MONEY', { 'GET /info': { pendingCloseBalanceSats: 1000 } }],
			['EXCHANGE_HAS_MONEY', units({ inChannels: '1' })],
			['EXCHANGE_HAS_MONEY', units({ coming: '1' })],
			['EXCHANGE_HAS_MONEY', units({ onChain: '1' })],
			['EXCHANGE_HAS_MONEY', units({}, { out: { units: '1', sats: 1 }, in: still })],
			['EXCHANGE_HAS_MONEY', units({}, { out: still, in: { units: '1', sats: 1 } })]
		]) {
			says(answers);
			assert.deepEqual(code(await remove(id)), [409, expected], JSON.stringify(answers));
		}
		assert.equal((await state(id)).ready, true);
		says({ [MODULE]: NOT_LOADED });
		await restart();
		await reaches(id, 'MODULE_FAILED');
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		says({ ...units({}), 'GET /balance': { ...none, onchain: 999, total: 999 } });
		await reaches(id, 'ready');
		const asked = standIn.asked(id).length;
		assert.equal((await remove(id)).status, 200);
		const all = standIn.asked(id).slice(asked);
		const last = all.filter((line) => ![MODULE, 'GET /health', 'GET /info'].includes(line));
		assert.deepEqual(last, ['GET /channels', 'POST /wallet/refresh', 'GET /balance', 'GET /x/assets/primary', 'GET /channels'], 'the chain is read before the coins');
		assert.ok(all.slice(all.indexOf('POST /wallet/refresh'), all.indexOf('GET /balance')).includes('GET /info'), 'and what is on its way before what is there');
		assert.deepEqual(own.records(), []);
	});

	t.test('bitcoin that comes back from a channel of which it had an older copy is waited for', async (t) => {
		const chain = chainOf();
		const { id, says, remove } = await ready(t, { server: { blocks: chain } });
		const funding = transaction([{ txid: chain.deposit(200000), vout: 0 }], [[locked('channel'), 100000]]);
		chain.send(funding);
		const close = transaction([{ txid: funding.getId(), vout: 0 }], [[locked('the exchange'), 60000], [locked('wallet'), 39000]]);
		chain.send(close);
		chain.mine(6);
		// The engine never knew what of it was its own, so the row goes on saying 0. What the close has for it stands in GET /info alone.
		const row = { peerPubkey: PEER, state: 'FORCE_CLOSED', localBalanceSats: 0, htlcCount: 0, localDataLoss: true, fundingTxid: funding.getId(), fundingOutputIndex: 0 };
		const comes = (sats) => says({ 'GET /channels': [row], 'GET /transactions': [], 'GET /info': { pendingCloseBalanceSats: sats } });
		comes(60000);
		assert.deepEqual(code(await remove(id)), [409, 'EXCHANGE_HAS_MONEY']);
		comes(0);
		assert.equal((await remove(id)).status, 200);
	});

	t.test('a change that does not reach the disk is none', async (t) => {
		const { own, id, data, ask, state, remove, standIn } = await ready(t);
		const other = await electrum(t);
		const inTheWay = path.join(data, 'asset-exchange.json.tmp');
		fs.mkdirSync(inTheWay);
		const before = await state(id);
		for (const change of [() => ask('PATCH', '/' + id, { electrum: { host: other.host, port: other.port } }), () => ask('POST', `/${id}/phrase-saved`),
			() => ask('POST', `/${id}/stop`), () => remove(id)]) {
			assert.equal((await change()).status, 500);
			assert.deepEqual(await state(id), before);
		}
		assert.equal(standIn.starts(id), 1);
		fs.rmdirSync(inTheWay);
		assert.equal((await remove(id)).status, 200);
		assert.deepEqual(own.records(), []);
	});

	t.test('one whose files are copies is not tried again, and can be removed', async (t) => {
		const { own, id, says, standIn, state, reaches, ask, remove, folder } = await ready(t);
		await own.app.stop();
		const files = path.join(folder(id), 'data');
		fs.cpSync(files, files + '-copy', { recursive: true });
		fs.rmSync(files, { recursive: true });
		fs.renameSync(files + '-copy', files);
		says({ start: OTHER_DEVICE, 'GET /channels': [{ state: 'NORMAL' }] });
		await own.run();
		const lost = await reaches(id, 'CANNOT_START_HERE');
		assert.deepEqual([lost.wanted, lost.running, lost.reason.retrying], [true, false, false]);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2);
		assert.equal((await ask('POST', `/${id}/recovery-phrase`)).status, 200, 'its words can still be read');
		await ask('POST', `/${id}/start`);
		await reaches(id, 'CANNOT_START_HERE');
		assert.equal(standIn.starts(id), 3, 'the owner can ask once more');
		assert.equal((await ask('POST', `/${id}/stop`)).status, 200);
		assert.equal((await state(id)).reason.code, 'CANNOT_START_HERE');
		assert.deepEqual(code(await remove(id, { name: 'asset exchange' })), [400, 'NAME_MISMATCH']);
		assert.equal((await remove(id)).status, 200);
		assert.ok(fs.existsSync(files), 'its folder stays');
	});

	t.test('one that the engine does not run on this network is not tried again, and stays on the list', async (t) => {
		const { own, id, says, standIn, reaches, restart, ask, remove } = await ready(t);
		says({ start: 'Final wallet binding does not match' });
		await restart();
		const refused = await reaches(id, 'WRONG_NETWORK');
		assert.deepEqual([refused.wanted, refused.running, refused.reason.retrying], [true, false, false]);
		await sleep(2500);
		assert.equal(standIn.starts(id), 2);
		assert.deepEqual(code(await ask('POST', `/${id}/stop`)), [409, 'CHANNELS_UNKNOWN']);
		assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN']);
		assert.equal(own.records()[0].wanted, true);
		says({});
		await restart();
		await reaches(id, 'ready');
	});

	t.test('the same sentence about its own files, a lock and a full disk are tried again', async (t) => {
		const { id, says, standIn, state, reaches, restart, remove } = await ready(t);
		says({ start: [undefined, OTHER_DEVICE, 'Another beignet instance (pid 7 on x) is already using this wallet', 'ENOSPC: no space left on device'] });
		await restart();
		for (const starts of [2, 3, 4]) {
			const failed = await reaches(id, 'START_FAILED');
			assert.equal(failed.reason.retrying, true);
			assert.deepEqual(code(await remove(id)), [409, 'CHANNELS_UNKNOWN'], 'it may still have a channel');
			if (starts === 4) break;
			while (standIn.starts(id) <= starts) await sleep(50);
		}
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 5);
		assert.equal((await state(id)).reason, null);
	});

	t.test('after a container that was killed, a lock and a process number that are left do not stop it', async (t) => {
		const { own, id, folder, reaches, standIn } = await ready(t);
		await own.app.stop();
		fs.writeFileSync(path.join(folder(id), 'data/regtest.lock'), JSON.stringify({ pid: process.pid, hostname: 'another-container' }));
		fs.writeFileSync(path.join(folder(id), 'engine/.beignet/daemon.pid'), String(process.pid));
		await own.run();
		await reaches(id, 'ready');
		assert.equal(standIn.starts(id), 2);
		assert.equal(fs.existsSync(path.join(folder(id), 'engine/.beignet/daemon.pid')), false);
	});

	t.test('when an older app gave its port to a wallet, it takes another one and the wallet keeps it', async (t) => {
		const { own, id, data, port, reaches, records, wallets, standIn } = await ready(t);
		await own.app.stop();
		const [ordinary] = wallets();
		const other = { ...ordinary, port: port + 3 };
		fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify([other]));
		const [before] = records();
		assert.equal(before.port, port + 3);
		await own.run();
		await reaches(id, 'ready');
		assert.equal(standIn.environment(id).BEIGNET_DAEMON_PORT, String(port + 2));
		assert.deepEqual(records(), [{ ...before, port: port + 2 }]);
		assert.deepEqual(wallets(), [other]);
	});

	t.test('a list that cannot be read is said, and nothing is written over it', async (t) => {
		const { own, data, id, ask, make, standIn } = await ready(t);
		await own.app.stop();
		const file = path.join(data, 'asset-exchange.json');
		fs.writeFileSync(file, '[{');
		await own.run();
		for (const asked of [ask('GET'), make(), ask('GET', '/' + id), ask('POST', `/${id}/recovery-phrase`)])
			assert.deepEqual(code(await asked), [409, 'REGISTRY_UNREADABLE']);
		assert.equal(fs.readFileSync(file, 'utf8'), '[{');
		assert.equal(standIn.starts(id), 1);
		const { status, registry, exchange } = (await own.app.call('GET', '/api/health')).body.result;
		assert.deepEqual([status, registry, typeof exchange.error], ['degraded', null, 'string']);
		assert.deepEqual((await own.app.call('GET', '/api/wallets')).body.result.map((w) => w.id), [ORDINARY.id]);
	});
});
