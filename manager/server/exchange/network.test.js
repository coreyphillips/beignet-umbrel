'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The channel that leads from an asset exchange to the network, which is the
 * one thing of an exchange that spends the money of a wallet: one press opens
 * one channel for what was shown and moves half of it over once, whatever ends,
 * restarts or does not answer in between. The nodes are stand-ins that share a
 * world (fixtures/stand-in-lightning.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { nodeIdOf, until } = require('../fixtures/stand-in');
const { choose } = require('../fixtures/stand-in-lightning');
const { chain: chainOf } = require('../fixtures/stand-in-chain');
const { AWAY, HUB, PHONE, PHONE_PRIMARY, SMALL, SPENDING, WALLETS, code, withExchange } = require('../fixtures/exchange-box');

const SATS = 800000;
const HALF = SATS / 2;
// One coin at 5 sat/vB, and the change that is too small to be one.
const FEE = 875;
const COINS = { [HUB]: [2000000, 50000, { valueSats: 900000, frozen: true }, { valueSats: 700000, height: 0 }], [SMALL]: [300000, 200000], [SPENDING]: [5000000] };
const HAD = 3650000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const total = (coins) => coins.reduce((sum, { valueSats }) => sum + valueSats, 0);

/** An app with these wallets, and what the page does with the channel. */
async function ready(t, { ids, server } = {}) {
	const app = await withExchange(t, { ids, server, coins: COINS });
	const { own, world, ask } = app;
	const at = '/network-channel';
	Object.assign(app, {
		channel: async () => (await app.look())?.channel,
		offers: async (sats = SATS) => (await ask('GET', `${at}?sats=${sats}`)).body.result,
		/** The press, with what the page shows for this wallet. */
		press: async (change = {}, wallet = HUB) => {
			const { satsPerVbyte, feeSats } = (await app.offers()).wallets.find((one) => one.id === wallet);
			return ask('POST', at, { walletId: wallet, sats: SATS, satsPerVbyte, feeSats, ...change });
		},
		even: (body) => ask('POST', at + '/even', body),
		closing: () => ask('GET', at + '/closing'),
		close: (body) => ask('POST', at + '/close', body),
		record: () => own.records()[0].channel,
		reach: (what, holds, ms) => until(async () => {
			const now = await app.channel();
			return now && holds(now) && now;
		}, what, ms).catch((err) => { throw new Error(err.message + ', and it is ' + JSON.stringify(app.record())); }),
		/** Both have signed. */
		opened: () => app.reach('an opening', ({ state, txid }) => state === 'opening' && txid),
		moved: () => app.reach('half on the other side', ({ state, half, here }) => state === 'open' && !half && here === HALF),
		/** Nothing was opened or paid twice, and no sat is gone but the fee that was shown. */
		counts: ({ channels = 1, paid = 1 } = {}) => {
			const now = world.read();
			const open = now.channels.filter(({ over }) => !over);
			assert.deepEqual([open.length, now.paid.length], [channels, paid], JSON.stringify(now));
			const fees = now.channels.reduce((sum, { feeSats }) => sum + (feeSats ?? 0), 0);
			assert.equal(total(now.coins[HUB]) + open.reduce((sum, { sats }) => sum + sats, 0) + fees, HAD);
			assert.deepEqual(now.channels.map(({ feeSats }) => feeSats), Array(now.channels.length).fill(FEE), 'the fee that was shown');
			assert.deepEqual([now.coins[SMALL], now.coins[SPENDING]].map(total), [500000, 5000000], 'no other wallet paid');
		}
	});
	return app;
}

/** What a wallet's daemon was asked that is no plain look. */
const acts = (own, wallet) => own.standIn.asked(wallet).filter((line) => !line.startsWith('GET ') && !line.startsWith('POST /address/'));

test('what an opening costs is what the engine takes', () => {
	const { priceOf } = require('./network');
	const coin = (valueSats, more) => ({ valueSats, height: 1, frozen: false, address: 'bcrt1qx', ...more });
	const many = [coin(300000), coin(700000), coin(4000), coin(350000), coin(90000, { frozen: true }), coin(80000, { height: 0 }), coin(9000000, { address: '2Mx' })];
	const usable = many.slice(0, -1);
	for (const rate of [1, 5, 40]) for (const sats of [100000, 699000, 699500, 699125, 800000, 1349000, 1351000, 1353600, 2000000]) {
		assert.equal(priceOf(many, sats, rate).feeSats, choose(usable, sats, rate)?.feeSats ?? null, `${sats} at ${rate}`);
	}
	assert.deepEqual(priceOf(many, SATS, 5), { freeSats: 1354000, heldSats: 9170000, mostSats: 1351925, feeSats: 1275 });
	assert.equal(priceOf(many, 1351925, 5).feeSats, 2075, 'the most that it says can be opened');
	assert.equal(priceOf(many, 1351926, 5).feeSats, null);
	assert.deepEqual(priceOf([], SATS, 5), { freeSats: 0, heldSats: 0, mostSats: 0, feeSats: null });
});

const PREFIX = process.env.ASSETS_ENGINE_PREFIX;
test('the engine that the image installs takes these coins and this fee', { skip: !PREFIX && 'set ASSETS_ENGINE_PREFIX' }, async () => {
	const { priceOf } = require('./network');
	const engine = (file) => require(path.resolve(PREFIX, 'node_modules/beignet/dist/lightning', file));
	const { dualFundingContributionWeight, spliceFeeSats } = engine('channel/splice-weight.js');
	for (const coins of [1, 2, 7]) for (const rate of [1, 5, 40]) {
		const only = Array.from({ length: coins }, () => ({ valueSats: 1000000, height: 1, frozen: false, address: 'bcrt1qx' }));
		assert.equal(priceOf(only, coins * 1000000 - 100000, rate).feeSats, Number(spliceFeeSats(dualFundingContributionWeight(coins, true), rate * 250)));
	}
	const { WalletFundingProvider } = engine('wallet/wallet-funding-provider.js');
	const address = 'bcrt1q6rz28mcfaxtmd6v789l9rrlrusdprr9pz3cppk';
	const listed = [[300000, 5], [700000, 5], [350000, 9], [900000, 0], [800000, 5]].map(([value, height], i) => ({ value, height, address, tx_hash: String(i).repeat(64), tx_pos: 0, index: 0, path: 'x' }));
	const asked = [];
	const provider = new WalletFundingProvider({
		network: 'regtest', listUtxos: () => listed, isUtxoFrozen: (txid) => txid.startsWith('4'), getPrivateKey: () => '', getChangeAddress: async () => ({}),
		electrum: { getTransactions: async ({ txHashes }) => { asked.push(...txHashes.map(({ tx_hash }) => Number(tx_hash[0]))); throw new Error('chosen'); } }
	});
	await assert.rejects(provider.selectDualFundingInputs(1000000n, 1250, true));
	assert.deepEqual(asked.sort(), [1, 2], 'confirmed ones that nobody holds, the largest first');
});

test('the channel to the network', { concurrency: 4 }, async (t) => {
	t.test('one press opens it for what was shown and moves half of it over, and nobody else is asked for anything', async (t) => {
		const { own, id: exchange, look, channel, offers, press, opened, moved, record, counts, world } = await ready(t);
		const before = fs.readFileSync(path.join(own.data, 'registry.json'), 'utf8');
		const asked = Object.fromEntries(Object.keys(WALLETS).map((wallet) => [wallet, own.standIn.asked(wallet).length]));
		const first = await look();
		assert.deepEqual([first.channel.state, first.channel.note], ['none', null]);
		assert.deepEqual(first.warnings.find((one) => one.press === 'channel').message, 'No channel leads from it to the network, so the wallets behind it can pay only each other.');
		const hub = (await offers()).wallets.find((one) => one.id === HUB);
		assert.deepEqual(hub, { id: HUB, name: 'Hub', provider: true, freeSats: 2050000, heldSats: 1600000, mostSats: 2048725, satsPerVbyte: 5, feeSats: FEE, keepsSats: 2050000 - SATS - FEE, problem: null });

		const pressed = await press();
		assert.equal(pressed.status, 200, JSON.stringify(pressed.body));
		// On a busy machine the answer to the press can come before its channels could be read.
		assert.match(pressed.body.result.channel.state, /^(asked|opening|unknown)$/);
		const opening = await opened();
		assert.deepEqual([opening.wallet, opening.sats, opening.here, opening.there, opening.half], ['Hub', SATS, 0, SATS, { state: 'due', sats: HALF, to: 'exchange' }]);
		assert.match(opening.txid, /^[0-9a-f]{64}$/);
		assert.equal((await look()).warnings.some((one) => ['even', 'channel'].includes(one.press)), false, 'what is on its way is nothing to press for');
		world.mine();
		const open = await moved();
		assert.deepEqual([open.there, open.even, open.note], [HALF, null, null]);
		counts();
		assert.equal(record().half.state, 'moved');
		assert.deepEqual((await look()).wallets, [], 'it is no wallet behind it');

		assert.deepEqual(acts(own, HUB), ['POST /channel/open', 'POST /invoice/pay-safe']);
		// The app itself asks each wallet for its health, its events, its log and its epochs, at any time.
		for (const wallet of [SMALL, SPENDING, PHONE]) assert.deepEqual(own.standIn.asked(wallet).slice(asked[wallet]).filter((line) => !/^GET \/(health|info|events|logs|ffor\/epochs|utxos|fees\/estimates)/.test(line)), [], WALLETS[wallet].name);
		assert.equal(own.standIn.starts(AWAY), 0);
		assert.equal(fs.readFileSync(path.join(own.data, 'registry.json'), 'utf8'), before, 'the records of the wallets');
		const quiet = [HUB, exchange].map((wallet) => own.standIn.asked(wallet).length);
		await sleep(500);
		assert.deepEqual([...new Set(own.standIn.asked(exchange).slice(quiet[1]))], ['GET /x/assets/info'], 'at rest nothing more is asked of the exchange');
		assert.deepEqual(own.standIn.asked(HUB).slice(quiet[0]).filter((line) => /^\w+ \/(peer|channel|utxos|fees|payment|invoice)/.test(line)), [], 'and nothing of the wallet');
		assert.deepEqual([(await channel()).state, world.read().opened], ['open', 1]);
	});

	t.test('each wallet that can open it is named, with what it would pay and keep, or why it cannot', async (t) => {
		const { own, id: exchange, offers } = await ready(t);
		const { sats, halfSats, wallets } = await offers();
		assert.deepEqual([sats, halfSats, wallets.map(({ name }) => name)], [SATS, HALF, ['Hub', 'Small', 'Away']]);
		const [, small, away] = wallets;
		assert.deepEqual([small.freeSats, small.mostSats, small.feeSats, small.keepsSats], [500000, 498725, null, null]);
		assert.equal(small.problem, 'It has 500,000 sats free. So it can give 498,725 sats at the most.');
		assert.deepEqual([away.freeSats, away.feeSats, away.problem], [null, null, 'It does not run.']);
		const [hub, fits] = (await offers(498725)).wallets;
		assert.deepEqual([fits.feeSats, fits.keepsSats, fits.problem], [1275, 0, null]);
		assert.equal(hub.feeSats, FEE);
		assert.equal((await offers(3000000)).wallets[0].problem, 'It has 2,050,000 sats free, and 1,600,000 more that cannot be used now, because something else holds them or they wait for a block. So it can give 2,048,725 sats at the most.');
		own.standIn.says({ 'GET /utxos': 'silence' }, HUB);
		own.standIn.says({ 'GET /fees/estimates': {} }, SMALL);
		assert.deepEqual((await offers()).wallets.map(({ problem }) => problem), ['What it has cannot be read now.', 'What it has cannot be read now.', 'It does not run.']);
		for (const wrong of ['', 'x', '99999', '1.5']) assert.deepEqual(code(await own.ask('GET', `/${exchange}/network-channel?sats=${wrong}`)), [400, 'BAD_CHANNEL']);
	});

	t.test('it opens for what was shown or not at all', async (t) => {
		const { own, press, world, record, channel, says } = await ready(t);
		const refused = async (change, wallet, expected, message) => {
			const answer = await press(change, wallet);
			assert.deepEqual(code(answer), expected, JSON.stringify(answer.body));
			if (message) assert.equal(answer.body.error.message, 'The channel was not opened, and nothing was paid. ' + message);
			assert.deepEqual([record(), world.read().opened], [undefined, 0]);
		};
		says({ 'POST /peer/connect': { status: 502, error: { code: 'CONNECT_FAILED', message: 'no' } } });
		await refused({}, HUB, [409, 'NOT_CONNECTED'], 'The two nodes do not reach each other now. Try again in a minute.');
		says({});
		for (const wrong of [{ sats: 99999 }, { sats: '800000' }, { feeSats: null }, { satsPerVbyte: 0 }, { satsPerVbyte: 1.5 }]) await refused(wrong, HUB, [400, 'BAD_CHANNEL']);
		for (const walletId of [SPENDING, PHONE, 'x', undefined]) await refused({ walletId }, HUB, [404, 'NOT_FOUND']);
		await refused({}, SMALL, [400, 'BAD_CHANNEL']);
		await refused({ satsPerVbyte: 5, feeSats: 1275 }, SMALL, [409, 'WALLET_CANNOT_PAY'], 'Small: It has 500,000 sats free. So it can give 498,725 sats at the most.');
		await refused({ satsPerVbyte: 5, feeSats: 1275 }, AWAY, [409, 'WALLET_UNREAD']);
		await refused({ feeSats: FEE - 1 }, HUB, [409, 'DEARER'], 'It costs more now than was shown: 875 sats, at 5 sat/vB.');
		world.change((now) => { now.rate = 6; });
		await refused({ satsPerVbyte: 5, feeSats: FEE }, HUB, [409, 'DEARER'], 'It costs more now than was shown: 1,050 sats, at 6 sat/vB.');
		world.change((now) => { now.rate = 5; now.coins[HUB] = [600000, 600000].map((valueSats, i) => ({ txid: String(i).repeat(64), vout: 0, valueSats, height: 1, frozen: false })); });
		await refused({ satsPerVbyte: 5, feeSats: FEE }, HUB, [409, 'DEARER'], 'It costs more now than was shown: 1,275 sats, at 5 sat/vB.');
		assert.equal((await channel()).note, null);
		assert.deepEqual(acts(own, HUB), []);
	});

	t.test('fees that have fallen since change nothing', async (t) => {
		const { press, world, moved, opened, counts } = await ready(t);
		world.change((now) => { now.rate = 1; });
		assert.equal((await press({ satsPerVbyte: 5, feeSats: FEE })).status, 200);
		await opened();
		world.mine();
		await moved();
		counts();
	});

	t.test('before its words are confirmed and while it is not ready, nothing is opened', async (t) => {
		const { own, id: exchange, says, press, cut, again } = await ready(t);
		const body = { walletId: HUB, sats: SATS, satsPerVbyte: 5, feeSats: FEE };
		assert.equal((await press({ walletId: 'x' })).status, 404);
		says({ 'GET /x/assets/info': { role: 'primary', ready: false } });
		await own.reaches(exchange, 'STARTING');
		assert.deepEqual(code(await own.ask('POST', `/${exchange}/network-channel`, body)), [409, 'NOT_READY']);
		await cut();
		const [record] = own.records();
		fs.writeFileSync(path.join(own.data, 'asset-exchange.json'), JSON.stringify([{ ...record, phrasePending: true }]));
		says({});
		await again();
		for (const [method, route, given] of [['POST', '', body], ['GET', '?sats=800000'], ['POST', '/even', { sats: 1, to: 'wallet' }], ['GET', '/closing'], ['POST', '/close', {}]])
			assert.deepEqual(code(await own.ask(method, `/${exchange}/network-channel${route}`, given)), [409, 'PHRASE_PENDING'], route);
		assert.deepEqual(acts(own, HUB), []);
	});

	t.test('however often it is pressed, and by how many windows, it is one channel', async (t) => {
		const { press, opened, moved, world, counts, own, id: exchange } = await ready(t);
		const answers = await Promise.all([press(), press(), press()]);
		assert.deepEqual(answers.map(({ status }) => status), [200, 200, 200]);
		await press();
		await opened();
		assert.equal((await press({ satsPerVbyte: 5, feeSats: 9000, sats: 200000 })).body.result.channel.sats, SATS, 'the answer is the one that is there');
		world.mine();
		await moved();
		await own.ask('POST', `/${exchange}/network-channel`, { walletId: SMALL, sats: 200000, satsPerVbyte: 5, feeSats: 9000 });
		await sleep(300);
		counts();
		assert.equal(world.read().opened, 1);
	});

	t.test('one that the owner opened by hand is taken for it, and no second one is opened', async (t) => {
		const { own, world, look, press, ask, says, node, id: exchange } = await ready(t);
		world.change((now) => { now.channels.push({ n: 9, from: nodeIdOf('Small'), to: node, sats: 300000, ours: 290000, txid: 'ab'.repeat(32), at: 1 }); now.links.push(Object.fromEntries([nodeIdOf('Small'), node].map((one) => [one, now.nodes[one].pid]))); });
		const seen = await look();
		assert.deepEqual([seen.channel.state, seen.channel.wallet, seen.channel.sats, seen.wallets], ['open', 'Small', 300000, []]);
		assert.deepEqual(seen.channel.even, { sats: 140000, to: 'exchange' });
		assert.equal((await press({ satsPerVbyte: 5, feeSats: FEE })).status, 200);
		says({ 'GET /channels': [] });
		const late = await ask('POST', '/network-channel', { walletId: SMALL, sats: 100000, satsPerVbyte: 5, feeSats: 5000 });
		assert.deepEqual(code(late), [409, 'CHANNEL_THERE'], 'which the wallet lists before the exchange does');
		says({});
		assert.equal(world.read().opened, 0);
		assert.equal((await own.ask('POST', `/${exchange}/network-channel/even`, { sats: 140000, to: 'exchange' })).status, 200);
		await until(() => world.read().paid.length === 1, 'the payment');
		assert.deepEqual(world.rows(node).map((row) => row.localBalanceSats), [150000]);
	});

	t.test('a channel in an asset with one of these wallets is not taken for it, and keeps none away', async (t) => {
		const { own, world, look, press, node, opened, reach, record, ask } = await ready(t);
		const hub = nodeIdOf('Hub');
		world.change((now) => {
			now.channels.push({ n: 9, from: hub, to: node, sats: 100000, ours: 60000, txid: 'ab'.repeat(32), at: 1, auxiliary: true });
			now.links.push(Object.fromEntries([hub, node].map((one) => [one, now.nodes[one].pid])));
		});
		const before = await look();
		assert.deepEqual([before.channel.state, before.wallets.map(({ nodeId, channel }) => [nodeId, channel])], ['none', [[hub, true]]]);
		assert.deepEqual(code(await ask('GET', '/network-channel/closing')), [409, 'NO_CHANNEL']);

		own.standIn.says({ 'POST /channel/open': { status: 400, error: { code: 'INVALID_PARAMS', message: 'too large' } } }, HUB);
		assert.deepEqual(code(await press()), [409, 'NOT_OPENED'], 'it does not stand for one that was refused');
		own.standIn.says({ openTakes: 400 }, HUB);
		assert.equal((await press()).status, 200);
		world.change((now) => { for (const coin of now.coins[HUB]) coin.frozen = true; });
		await reach('the opening to be forgotten', ({ state, note }) => state === 'none' && note === 'NOT_OPENED');
		await until(() => record().half === null, 'the end of all looks after it');
		own.standIn.says({}, HUB);
		world.change((now) => { now.coins[HUB][0].frozen = false; });
		assert.equal((await press()).status, 200);
		await opened();
		world.mine();
		await reach('half on the other side', ({ state, half, here }) => state === 'open' && !half && here === HALF);
		const { channels, paid } = world.read();
		assert.deepEqual([channels.map(({ sats, ours }) => [sats, ours]), paid.length], [[[100000, 60000], [SATS, HALF]], 1], 'its half goes over it, and nothing over the other');
	});

	t.test('an opening that the wallet refuses, or cannot pay for after all, is none', async (t) => {
		const { own, press, record, channel, world, reach, counts, opened, moved } = await ready(t);
		own.standIn.says({ 'POST /channel/open': { status: 400, error: { code: 'INVALID_PARAMS', message: 'fundingSatoshis is too large' } } }, HUB);
		const refused = await press();
		assert.deepEqual(code(refused), [409, 'NOT_OPENED']);
		assert.equal(refused.body.error.message, 'The channel was not opened, and nothing was paid. Hub says: fundingSatoshis is too large.');
		assert.deepEqual([record().asked, (await channel()).state, (await channel()).note], [false, 'none', 'NOT_OPENED']);
		await until(() => record().half === null, 'the end of all looks after it');
		own.standIn.says({ openTakes: 400 }, HUB);
		assert.equal((await press()).status, 200);
		world.change((now) => { for (const coin of now.coins[HUB]) coin.frozen = true; });
		await reach('the opening to be forgotten', ({ state, note }) => state === 'none' && note === 'NOT_OPENED');
		counts({ channels: 0, paid: 0 });
		own.standIn.says({}, HUB);
		world.change((now) => { now.coins[HUB][0].frozen = false; });
		await press();
		await opened();
		world.mine();
		await moved();
		assert.equal((await channel()).note, null);
	});

	// At each of these the power goes, or an answer is lost. Whatever that leaves: one channel with its half moved, or none and nothing paid.
	const settle = async (app) => {
		const end = await until(async () => {
			app.world.mine(1);
			const now = await app.channel();
			const none = now?.state === 'none' && (now.note === 'NOT_OPENED' || !app.record());
			return (none || (now?.state === 'open' && !now.half && now.here === HALF)) && { none };
		}, 'an end', 20000).catch((err) => { throw new Error(err.message + ', and it is ' + JSON.stringify(app.record())); });
		await sleep(200);
		app.counts(end.none ? { channels: 0, paid: 0 } : {});
		return end;
	};
	/** After an end without a channel, the press is there again and does what it says. */
	const andAgain = async (app, end) => {
		if (!end.none) return;
		assert.equal((await app.press()).status, 200);
		assert.equal((await settle(app)).none, false);
	};
	/** Each of them with an app of its own, a few at a time. */
	const lanes = (t, cases, run) => Promise.all([0, 1].map(async (lane) => {
		for (const [name, given] of cases.filter((_, i) => i % 2 === lane)) await t.test(name, async (t) => run(await ready(t, { ids: [HUB] }), given));
	}));
	const named = (cases) => cases.map((one) => [JSON.stringify(one), one]);

	t.test('the power goes at every write and at every question', async (t) => {
		const seen = new Set();
		const saves = [1, 2, 3, 4, 5].map((save) => ({ save }));
		const asks = ['POST /peer/connect', 'POST /channel/open', 'POST /invoice/create', 'GET /payment', 'POST /invoice/pay-safe'].map((ask) => ({ ask }));
		await lanes(t, named([...saves, ...asks].flatMap((stop) => [stop, { ...stop, after: true }])), async (app, stop) => {
			await app.cut();
			await app.again(stop);
			await until(async () => {
				await app.press().catch(() => {});
				app.world.mine(1);
				return !(await fetch(app.own.app.origin + '/api/health').catch(() => null));
			}, 'the app to end');
			await app.cut();
			const left = app.record();
			await app.again();
			const end = await settle(app);
			seen.add(!left ? 'nothing' : left.asked ? 'asked' : left.half.state);
			await andAgain(app, end);
		});
		assert.deepEqual([...seen].sort(), ['asked', 'due', 'moved', 'nothing'], 'each state that a stop can leave');
	});

	t.test('an answer that is lost, by a daemon that did it or did not, and lived or ended', async (t) => {
		const routes = ['POST /channel/open', 'POST /invoice/pay-safe', 'POST /invoice/create'];
		const ways = ['silence', 'exit', { after: 'silence' }, { after: 'exit' }];
		await lanes(t, named(routes.flatMap((route) => ways.map((said) => ({ [route]: said })))), async (app, said) => {
			const [route] = Object.keys(said);
			const who = route === 'POST /invoice/create' ? app.id : HUB;
			app.says(said, who);
			const pressed = app.press();
			await until(() => {
				app.world.mine(1);
				return app.own.standIn.asked(who).includes(route);
			}, route);
			await pressed;
			app.says({}, who);
			await app.own.reaches(app.id, 'ready');
			const end = await settle(app);
			assert.ok(!end.none || route === 'POST /channel/open');
			await andAgain(app, end);
		});
	});

	t.test('the app itself stops or restarts the wallet that opens it', async (t) => {
		const restart = async (app) => {
			const { status, body } = await app.own.app.call('PATCH', '/api/wallets/' + HUB, { name: 'Hub' });
			assert.equal(status, 200, JSON.stringify(body));
		};
		const back = (app) => until(async () => (await app.wallets()).find((one) => one.id === HUB).healthy, 'the wallet');
		await lanes(t, Object.entries({
			'before anything is signed': async (app) => {
				app.says({ openTakes: 60000 }, HUB);
				await app.press();
				await sleep(1000);
				assert.equal(app.record().asked, true, 'for as long as the two negotiate, nothing is known');
				await restart(app);
				app.says({}, HUB);
				await back(app);
				const end = await settle(app);
				assert.deepEqual([end.none, (await app.channel()).note], [true, 'NOT_OPENED']);
				await andAgain(app, end);
			},
			'while its transaction waits for a block': async (app) => {
				await app.press();
				await app.opened();
				await restart(app);
				await back(app);
				await settle(app);
			},
			'while half is on its way': async (app) => {
				app.says({ pay: 'slow' }, HUB);
				await app.press();
				await app.opened();
				app.world.mine();
				await until(() => app.record().half.tries === 1, 'the payment');
				await restart(app);
				app.says({}, HUB);
				await back(app);
				await settle(app);
			},
			'and it stays stopped for a while': async (app) => {
				await app.press();
				await app.opened();
				await app.own.app.call('POST', `/api/wallets/${HUB}/stop`);
				app.world.mine();
				const away = await app.channel();
				assert.deepEqual([away.state, away.runs, away.half.state], ['away', false, 'due']);
				await sleep(400);
				assert.equal(app.record().half.state, 'due');
				await app.own.app.call('POST', `/api/wallets/${HUB}/start`);
				await back(app);
				await settle(app);
			}
		}), (app, run) => run(app));
	});

	t.test('what is known while the wallet does not run is said, and it decides nothing', async (t) => {
		const { own, id: exchange, press, record, channel, reach, wallets } = await ready(t);
		own.standIn.says({ 'POST /channel/open': { after: 'exit' }, start: [undefined, undefined, 'not now', 'not now', 'not now', 'not now'] }, HUB);
		await press();
		await sleep(1200);
		const now = await channel();
		assert.deepEqual([now.state, now.runs, record().asked], ['asked', false, true], 'nobody can say that it was not opened');
		assert.equal((await own.ask('POST', `/${exchange}/stop`)).body.error.message, 'The asset exchange cannot be turned off now: its channel to the network is being opened. Try again once Hub runs: only that wallet knows what came of it.');
		assert.equal((await press({ satsPerVbyte: 5, feeSats: FEE })).status, 200);
		own.standIn.says({}, HUB);
		await until(async () => (await wallets()).find((one) => one.id === HUB).healthy, 'the wallet', 60000);
		await reach('an end', ({ state, note }) => state === 'opening' || note === 'NOT_OPENED');
	});

	t.test('an opening that only the wallet has written down before everything ended comes to an end', async (t) => {
		const app = await ready(t, { ids: [HUB] });
		const { own, id: exchange, node, world, press, record, channel, cut, again } = app;
		own.standIn.says({ openTakes: 60000 }, HUB);
		await press();
		await cut();
		const signed = { channelId: 'ef'.repeat(32), peerPubkey: node, state: 'AWAITING_REESTABLISH', preReestablishState: 'AWAITING_TX_SIGNATURES', localBalanceSats: SATS, remoteBalanceSats: 0,
			capacitySats: SATS, isOpener: true, htlcCount: 0, htlcUsable: false };
		own.standIn.says({ 'GET /channels': [signed] }, HUB);
		await again();
		assert.deepEqual([record().asked, (await channel()).state], [true, 'asked']);
		await until(() => world.read().links.some((link) => node in link), 'the two to meet, which only the exchange can bring about');
		assert.equal(own.standIn.asked(exchange).includes('POST /peer/connect'), true);
		own.standIn.says({}, HUB);
		const end = await settle(app);
		assert.equal(end.none, true, 'the exchange does not know that one');
		await andAgain(app, end);
	});

	t.test('one that its wallet has closed before the app looked was opened all the same', async (t) => {
		const { own, press, world, says, reach, record } = await ready(t, { ids: [HUB] });
		own.standIn.says({ openTakes: 300 }, HUB);
		await press();
		says({ 'GET /channels': 'silence' });
		await until(() => world.read().channels[0]?.txid, 'the opening');
		world.change((now) => { now.channels[0].over = 'CLOSED'; });
		says({});
		assert.equal((await reach('an end', ({ state }) => state === 'none')).note, 'CLOSED', 'the wallet has paid for it');
		assert.equal(record().half, null);
		world.mine(1);
		await press();
		world.change((now) => { for (const coin of now.coins[HUB]) coin.frozen = true; });
		await reach('the next one to be none', ({ state, note }) => state === 'none' && note === 'NOT_OPENED');
	});

	t.test('what has not moved is told only while it matters', async (t) => {
		const { own, press, opened, world, channel, reach } = await ready(t, { ids: [HUB] });
		const change = (more) => world.change((now) => Object.assign(now.channels[0], more));
		own.standIn.says({ pay: 'fails' }, HUB);
		await press();
		await opened();
		assert.deepEqual((await channel()).half, { state: 'due', sats: HALF, to: 'exchange' });
		for (const [over, state] of [['SHUTTING_DOWN', 'closing'], ['NEGOTIATING_CLOSING', 'closing'], ['ERRORED', 'broken']]) {
			change({ over });
			const now = await channel();
			assert.deepEqual([now.state, now.half], [state, null], 'nothing goes over a channel that ends');
		}
		change({ over: null });
		world.mine();
		await reach('it to give up', ({ half }) => half?.state === 'stuck');
		change({ ours: 500000 });
		assert.equal((await channel()).half, null, 'payments of others have evened it out');
		change({ ours: 700000 });
		assert.deepEqual((await channel()).half, { state: 'stuck', sats: HALF, to: 'exchange' });
		change({ over: 'SHUTTING_DOWN' });
		assert.equal((await channel()).half, null);
	});

	t.test('half that does not go over is tried three times, and then the owner is asked', async (t) => {
		const { own, press, opened, world, reach, look, even, moved, counts, record } = await ready(t);
		own.standIn.says({ pay: 'fails' }, HUB);
		await press();
		await opened();
		world.mine();
		const stuck = await reach('it to give up', ({ half }) => half?.state === 'stuck');
		assert.deepEqual([stuck.here, stuck.even, stuck.half], [0, { sats: HALF, to: 'exchange' }, { state: 'stuck', sats: HALF, to: 'exchange' }]);
		await sleep(300);
		assert.equal(world.read().tries.length, 3);
		assert.equal(new Set(world.read().tries).size, 1, 'the same invoice each time');
		const warning = (await look()).warnings.find((one) => one.press === 'even');
		assert.equal(warning.message, 'Payments out will soon fail: only 0 of 800,000 sats of its channel to the network are on its side.');
		own.standIn.says({}, HUB);
		await sleep(300);
		assert.equal(world.read().paid.length, 0, 'never by itself');
		assert.equal((await even({ sats: HALF, to: 'exchange' })).body.result.channel.here, HALF);
		await moved();
		counts();
		assert.equal(record().half.state, 'moved');
	});

	t.test('half that finds no way for three days waits for the owner', async (t) => {
		const { own, press, opened, world, reach, again, cut, id: exchange } = await ready(t);
		await press();
		await opened();
		await cut();
		const [record] = own.records();
		record.channel.half.until = Date.now() - 1;
		fs.writeFileSync(path.join(own.data, 'asset-exchange.json'), JSON.stringify([record]));
		await again();
		await reach('it to give up', ({ state, half }) => state === 'opening' && half?.state === 'stuck');
		world.mine();
		await reach('the channel', ({ state }) => state === 'open');
		await sleep(300);
		const { paid, invoices } = world.read();
		assert.deepEqual([own.records()[0].channel.half.state, paid.length, invoices.length], ['stuck', 0, 0]);
		assert.equal(own.records()[0].id, exchange);
	});

	t.test('evening it out moves what was shown, in either direction, while that still evens it', async (t) => {
		const { own, press, opened, moved, world, channel, look, even, node, id: exchange, says } = await ready(t);
		await press();
		await opened();
		world.mine();
		await moved();
		const tilt = (ours) => world.change((now) => { now.channels[0].ours = ours; });
		assert.deepEqual(code(await even({ sats: 1000, to: 'exchange' })), [409, 'CHANGED'], 'an even one is left alone');
		tilt(600000);
		assert.equal((await channel()).even, null, 'a quarter on one side is enough');
		tilt(600001);
		assert.deepEqual((await channel()).even, { sats: 200001, to: 'exchange' });
		tilt(100000);
		const low = await look();
		assert.deepEqual(low.channel.even, { sats: 300000, to: 'wallet' });
		assert.equal(low.warnings.find((one) => one.press === 'even').message, 'Payments to the wallets behind it will soon fail: only 100,000 of 800,000 sats of its channel to the network are on the other side.');
		for (const wrong of [{ sats: 300000, to: 'exchange' }, { sats: 0, to: 'wallet' }, { sats: 600000, to: 'wallet' }, { sats: 1000, to: 'wallet' }, { sats: '300000', to: 'wallet' }, {}])
			assert.deepEqual(code(await even(wrong)), [409, 'CHANGED'], JSON.stringify(wrong));
		assert.equal(world.read().paid.length, 1);
		const both = await Promise.all([even({ sats: 300000, to: 'wallet' }), even({ sats: 300000, to: 'wallet' })]);
		assert.deepEqual(both.map((answer) => answer.body.result?.channel.here ?? answer.body.error.code), [HALF, 'CHANGED']);
		assert.deepEqual([world.rows(node)[0].localBalanceSats, world.read().paid.length], [HALF, 2]);
		assert.deepEqual(acts(own, HUB), ['POST /channel/open', 'POST /invoice/pay-safe', 'POST /invoice/create'], 'the exchange paid that one');
		tilt(100000);
		says({ pay: 'slow' });
		assert.deepEqual((await even({ sats: 300000, to: 'wallet' })).body.result.channel.half, { state: 'asked', sats: 300000, to: 'wallet' });
		assert.equal((await channel()).even, null, 'one at a time');
		assert.equal((await even({ sats: 300000, to: 'wallet' })).status, 200);
		assert.equal(world.read().tries.length, 3);
		says({});
		await moved();
		await own.app.call('POST', `/api/wallets/${HUB}/stop`);
		tilt(100000);
		assert.deepEqual(code(await even({ sats: 300000, to: 'wallet' })), [409, 'CHANNEL_AWAY']);
		assert.equal((await channel()).state, 'away');
		assert.equal(own.records()[0].id, exchange);
	});

	t.test('while it is there, the exchange is neither stopped nor removed, and once closed the page says so', async (t) => {
		const chain = chainOf();
		const { own, id: exchange, press, opened, world, moved, closing, close, look, says } = await ready(t, { server: { blocks: chain } });
		const both = async (expected, message) => {
			for (const [what, ask] of [['turned off', () => own.ask('POST', `/${exchange}/stop`)], ['removed', () => own.remove(exchange)]]) {
				const answer = await ask();
				assert.deepEqual(code(answer), [409, expected], JSON.stringify(answer.body));
				assert.equal(answer.body.error.message, message(what));
			}
		};
		own.standIn.says({ openTakes: 800, 'GET /channels': [] }, HUB);
		says({ 'GET /channels': [] });
		await press();
		await both('CHANNEL_OPENING', (what) => `The asset exchange cannot be ${what} now: its channel to the network is being opened. Try again in two minutes.`);
		own.standIn.says({}, HUB);
		says({});
		await opened();
		const there = (what) => `The asset exchange cannot be ${what} while its channel to the network is there.`;
		await both('NETWORK_CHANNEL_OPEN', (what) => there(what) + ' That one has to be closed first. Its row on this page says how it stands.');
		assert.deepEqual(code(await closing()), [409, 'CLOSE_UNAVAILABLE']);
		world.mine();
		await moved();
		await both('NETWORK_CHANNEL_OPEN', (what) => there(what) + ' Close that one first, on this page.');
		world.change((now) => { now.channels.push({ n: 7, from: PHONE_PRIMARY, to: now.channels[0].to, sats: 200000, ours: 1, txid: 'cd'.repeat(32), at: 1 }); });
		const wallets = await own.ask('POST', `/${exchange}/stop`);
		assert.deepEqual(code(wallets), [409, 'EXCHANGE_HAS_CHANNELS'], 'the wallets behind it come first');
		world.change((now) => { now.channels.pop(); });

		const { channelId, ...quote } = (await closing()).body.result;
		assert.deepEqual(quote, { feeSats: 760, paidBy: 'wallet', exchangeSats: HALF, walletSats: HALF - 760 }, 'the wallet has opened it, so it pays');
		own.standIn.says({ closeFee: 900 }, HUB);
		assert.deepEqual((await closing()).body.result, { channelId, feeSats: 900, paidBy: 'wallet', exchangeSats: HALF, walletSats: HALF - 900 }, 'by what it knows of the fees itself');
		assert.deepEqual(code(await close({ channelId, ...quote })), [409, 'DEARER']);
		own.standIn.says({ 'POST /channel/close-quote': { status: 409, error: { code: 'CLOSE_UNAVAILABLE', message: 'Cannot close cooperatively: the peer is away' } } }, HUB);
		const none = await closing();
		assert.deepEqual([code(none), none.body.error.message], [[409, 'CLOSE_UNAVAILABLE'], 'It cannot be closed now. The reason: Cannot close cooperatively: the peer is away.']);
		own.standIn.says({}, HUB);
		says({ simpleClose: true });
		const other = (await closing()).body.result;
		assert.deepEqual(other, { channelId, feeSats: 760, paidBy: 'exchange', exchangeSats: HALF - 760, walletSats: HALF });
		for (const wrong of [{ feeSats: 759 }, { feeSats: undefined }, { channelId: 'ab'.repeat(32) }, { paidBy: 'wallet' }]) assert.deepEqual(code(await close({ ...other, ...wrong })), [409, 'DEARER'], JSON.stringify(wrong));
		says({});
		assert.deepEqual(code(await close(other)), [409, 'DEARER'], 'who pays has changed');
		assert.equal((await look()).channel.state, 'open');
		const closed = (await close({ channelId, ...quote })).body.result;
		assert.deepEqual([closed.channel.state, closed.channel.note], ['none', 'CLOSED']);
		assert.deepEqual(code(await closing()), [409, 'NO_CHANNEL']);
		assert.deepEqual(code(await own.ask('POST', `/${exchange}/stop`)), [409, 'CHANNELS_UNKNOWN'], 'its end has to be on the chain first, as for every channel');
		assert.equal((await press()).status, 200, 'and there can be another one');
		await opened();
	});

	t.test('half that waits moves all the same when the channel could not be closed', async (t) => {
		const { press, opened, moved, reach, world, closing, close, record, says } = await ready(t, { ids: [HUB] });
		says({ 'POST /invoice/create': { status: 500, error: { code: 'INVOICE_FAILED', message: 'no' } }, 'POST /channel/close': { status: 500, error: { code: 'CLOSE_FAILED', message: 'peer disconnected' } } });
		await press();
		await opened();
		world.mine();
		await reach('the channel', ({ state }) => state === 'open');
		const refused = await close((await closing()).body.result);
		assert.deepEqual([...code(refused), refused.body.error.message], [409, 'NOT_CLOSED', 'The channel was not closed. The reason: peer disconnected.']);
		assert.equal(record().half?.state, 'due');
		says({});
		await moved();
	});

	t.test('closing waits for a payment that is on its way, and ends one that has not begun', async (t) => {
		const { own, press, opened, world, closing, close, record } = await ready(t);
		own.standIn.says({ pay: 'slow' }, HUB);
		await press();
		await opened();
		world.mine();
		await until(() => record().half.tries === 1, 'the payment');
		assert.deepEqual(code(await close((await closing()).body.result)), [409, 'PAYMENT_UNDER_WAY']);
		own.standIn.says({}, HUB);
		await until(() => record().half.state === 'moved', 'the payment');
		assert.equal((await close((await closing()).body.result)).status, 200);
	});
});
