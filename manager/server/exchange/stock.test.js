'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What comes into an asset exchange: for how many wallets its bitcoin has to be
 * enough, where bitcoin and units are sent to, and what it says that it is
 * short of. The module that counts and keeps all of it is a stand-in
 * (fixtures/stand-in-stock.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { HUB, SMALL, SPENDING, code, withExchange } = require('../fixtures/exchange-box');
const { chain: chainOf, locked, numbered, ours, transaction } = require('../fixtures/stand-in-chain');
const { until } = require('../fixtures/stand-in');
const { splitIn } = require('../fixtures/stand-in-stock');

const ID = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const WISH = { wallets: 2, sats: 200000 };
const NEEDS = 311234;
const PRIMARY = 'GET /x/assets/primary';

/** What the module answers, with this in the place of its own. */
const primary = ({ coins, ...more } = {}) => ({
	[PRIMARY]: { now: 1, stopped: null, assets: [], warnings: [], ...more,
		coins: { free: { count: 0, sats: 0 }, kept: { count: 0, sats: 0 }, unconfirmed: { count: 0, sats: 0 }, keep: null, ...coins } }
});
const asset = (pieces, more) => ({ assetId: ID, unit: { shortId: ID.slice(0, 8), name: 'Bit A', ticker: 'BITA', decimals: 2 },
	units: { inChannels: '0', coming: '0', onChain: String(pieces.reduce((sum, units) => sum + BigInt(units), 0n)), pieces, histories: pieces.map(() => 1) }, underWay: null, ...more });
const keep = (more) => ({ ...WISH, satPerVbyte: 10, needsSats: NEEDS, missingSats: 0, enoughFor: 2, split: null, reason: null, lastDay: { splits: 0, feeSats: 0 }, ...more });
const presses = ({ warnings }) => warnings.filter(({ press }) => press).map(({ code: said, press }) => [said, press]);

test('the stock of the asset exchange', { concurrency: 4 }, async (t) => {
	t.test('the owner says for how many wallets, and the module keeps that and says the numbers', async (t) => {
		const { own, id, world, ask, look, cut, again } = await withExchange(t, { ids: [SPENDING] });
		const bitcoin = async () => (await look()).stock.bitcoin;
		assert.deepEqual(await bitcoin(), { freeSats: 0, comingSats: 0, closingSats: 0, underUnits: { count: 0, sats: 0 }, keeps: true, keep: null });
		for (const wrong of [{ wallets: 0 }, { wallets: 11 }, { wallets: 1.5 }, { wallets: '2' }, { sats: 99999 }, { sats: 1000000001 }, { sats: '200000' }, { sats: null }])
			assert.deepEqual(code(await ask('POST', '/wallets', { ...WISH, ...wrong })), [400, 'BAD_WALLETS'], JSON.stringify(wrong));
		assert.equal(own.standIn.asked(id).includes('POST /x/assets/primary/coins'), false);

		const { status, body } = await ask('POST', '/wallets', WISH);
		assert.equal(status, 200, JSON.stringify(body));
		assert.deepEqual(body.result.stock.bitcoin, { freeSats: 0, comingSats: 0, closingSats: 0, underUnits: { count: 0, sats: 0 }, keeps: true, keep: { ...keep({ missingSats: NEEDS, enoughFor: 0, reason: 'COINS_SHORT' }), waits: null } });
		assert.equal(body.result.warnings.find(({ press }) => press === 'bitcoin').message, "Bitcoin for 0 of 2 wallets. Add 311,234 sats in one payment, at today's fees.");
		assert.doesNotMatch(JSON.stringify(own.records()), /200000/, 'the app keeps no copy of it');

		await cut();
		await again();
		assert.deepEqual([(await bitcoin()).keep.wallets, (await bitcoin()).keep.sats], [2, 200000]);
	});

	t.test('from the first payment to the last block of the split, it says what is there and asks for nothing that is not missing', async (t) => {
		const { id, world, ask, look } = await withExchange(t, { ids: [SPENDING] });
		const put = (height, ...all) => world.change((now) => { now.coins[id] = all.map((valueSats, i) => ({ txid: String(i).repeat(64), vout: 0, valueSats, height, frozen: false })); });
		const now = async () => {
			const { stock: { bitcoin: { freeSats, comingSats, keep: kept } }, warnings } = await look();
			return [freeSats, comingSats, kept?.missingSats, kept?.enoughFor, kept?.reason, kept?.split?.confirmations,
				...warnings.filter(({ code: said }) => /BITCOIN|COIN/.test(said)).map(({ code: said, press }) => `${said} ${press}`)];
		};
		assert.deepEqual(await now(), [0, 0, ...Array(4).fill(undefined)], 'the row says to say for how many wallets, and that comes first');
		put(90, 320000);
		assert.deepEqual(await now(), [320000, 0, ...Array(4).fill(undefined)], 'more bitcoin would not end what the module warns of');
		put(90);
		await ask('POST', '/wallets', WISH);
		assert.deepEqual(await now(), [0, 0, NEEDS, 0, 'COINS_SHORT', undefined, 'BITCOIN_MISSING bitcoin']);
		put(0, 200000);
		assert.deepEqual(await now(), [0, 200000, 158767, 0, 'COINS_UNCONFIRMED', undefined, 'BITCOIN_MISSING bitcoin']);
		assert.equal((await look()).warnings.find(({ press }) => press === 'bitcoin').message, "Bitcoin for 0 of 2 wallets. Add 158,767 sats in one payment, at today's fees.");
		put(90, ...Array(6).fill(60000));
		assert.deepEqual(await now(), [360000, 0, 218924, 0, 'COINS_SHORT', undefined, 'BITCOIN_MISSING bitcoin'], 'coins are never joined');
		put(0, NEEDS);
		assert.deepEqual(await now(), [0, NEEDS, 0, 0, 'COINS_UNCONFIRMED', undefined]);
		assert.equal((await look()).stock.bitcoin.keep.waits, 'The bitcoin that came in waits for its block. After that it is split into coins of the right size.');
		world.mine(1);
		assert.deepEqual(await now(), [NEEDS, 0, 0, 0, null, undefined]);
		splitIn(world, id, WISH);
		assert.deepEqual(await now(), [0, NEEDS - 3580, 0, 2, null, 0, 'SPARE_COINS_LOW undefined'], 'a switch can use its coins, and the claim of a payment cannot');
		world.mine(1);
		assert.deepEqual(await now(), [NEEDS - 3580, 0, 0, 2, null, 1]);
		world.mine(5);
		assert.deepEqual(await now(), [NEEDS - 3580, 0, 0, 2, null, undefined]);
		assert.deepEqual((await look()).stock.bitcoin.keep.lastDay, { splits: 1, feeSats: 3580 });
	});

	t.test('what the module says of its coins is said, and what nobody knows is not', async (t) => {
		const { ask, look, says } = await withExchange(t, { ids: [SPENDING] });
		const seen = async (coins, more) => {
			says(primary({ coins, ...more }));
			const { stock, warnings } = await look();
			return { ...stock.bitcoin, said: warnings.filter(({ press }) => press === 'bitcoin').map(({ message }) => message) };
		};
		const split = { txid: ID, feeSats: 3580, at: 1, confirmations: 0, needed: 6 };
		const waits = {
			COINS_SHORT: null,
			SPLIT_AFTER_PAYMENT: 'Payments need the small coins now. New ones are made after that.',
			SPLIT_AFTER_SWITCH: 'A wallet is switching its channel, or may do so now. After that, the bitcoin is split into coins of the right size.',
			SPLIT_FEES_HIGH: 'Fees are high now. Once they fall, the bitcoin is split into coins of the right size.',
			SPLIT_DAY_LIMIT: 'The bitcoin was split as often as it may be in 24 hours, or that has cost as much as it may. After that it goes on.',
			PRIMARY_STOPPED: 'It does not trade now, and until it does again its bitcoin is not split.',
			RECORDS_UNREADABLE: 'Some of its records cannot be read, so its bitcoin is not split.',
			ASSETS_STARTING: 'It is still starting.',
			SOMETHING_NEW: 'It waits for something that this version of the app has no words for: SOMETHING_NEW.'
		};
		for (const [reason, said] of Object.entries(waits)) assert.equal((await seen({ keep: keep({ reason }) })).keep.waits, said, reason);

		assert.deepEqual((await seen({ keep: keep({ split }) })).keep.split, split);
		const starting = { satPerVbyte: null, needsSats: null, missingSats: null, enoughFor: null, reason: 'ASSETS_STARTING', lastDay: null };
		assert.deepEqual(await seen({ keep: keep(starting) }), { freeSats: 0, comingSats: 0, closingSats: 0, underUnits: null, keeps: true, keep: { ...keep(starting), waits: 'It is still starting.' }, said: [] });

		assert.deepEqual((await seen({ keep: keep({ missingSats: 5, enoughFor: null }) })).said, ["It takes more bitcoin. Add 5 sats in one payment, at today's fees."]);
		assert.deepEqual((await seen({ keep: { ...keep({ missingSats: 5, enoughFor: 0 }), wallets: 1 } })).said, ["Bitcoin for 0 of 1 wallet. Add 5 sats in one payment, at today's fees."]);
		assert.deepEqual((await seen({ keep: keep({ missingSats: null, enoughFor: null }) })).said, [], 'what is not known is not short');
		assert.deepEqual(await seen({ free: null, unconfirmed: null }), { freeSats: null, comingSats: null, closingSats: 0, underUnits: null, keeps: true, keep: null, said: [] });

		assert.deepEqual((await seen({ withUnits: { count: 2, sats: 190000 } })).underUnits, { count: 2, sats: 190000 });

		const { keep: gone, ...older } = primary()[PRIMARY].coins;
		says({ [PRIMARY]: { ...primary()[PRIMARY], coins: older, warnings: [{ code: 'SPARE_COINS_LOW', has: 0, needs: 4 }] }, 'POST /x/assets/primary/coins': { status: 404, error: { code: 'NOT_FOUND', message: 'No route' } } });
		const { stock, warnings } = await look();
		assert.deepEqual([stock.bitcoin.keeps, stock.bitcoin.keep, stock.bitcoin.freeSats, gone], [false, null, 0, null], 'an older library under the page');
		assert.deepEqual(presses({ warnings })[0], ['SPARE_COINS_LOW', 'bitcoin'], 'where a payment into it is one such coin more');
		const refused = await ask('POST', '/wallets', WISH);
		assert.deepEqual([...code(refused), refused.body.error.message], [409, 'NOT_FOUND', 'That was not saved. No route.']);

		says({ [PRIMARY]: 'silence' });
		const unread = await look();
		assert.deepEqual([unread.stock, presses(unread)], [null, [['NO_NETWORK_CHANNEL', 'channel']]]);
	});

	t.test('bitcoin goes to one address until that was paid, and then to the next', async (t) => {
		const { id, own, world, ask, says } = await withExchange(t, { ids: [SPENDING] });
		const address = async () => (await ask('POST', '/bitcoin-address')).body.result.address;
		const first = await address();
		assert.match(first, /^bcrt1q/);
		assert.equal(await address(), first);
		world.change((now) => { now.coins[id] = [{ txid: ID, vout: 0, valueSats: 1000, height: 0, frozen: false }]; });
		assert.notEqual(await address(), first);
		assert.doesNotMatch(JSON.stringify(own.records()), /bcrt1q/);
		says({ 'POST /address/new': 'silence' });
		const { body } = await ask('POST', '/bitcoin-address');
		assert.equal(body.error.message, 'There is no address now. The exchange did not answer. Try again in a minute.');
	});

	t.test('units go to one address for each piece, and their amounts tell which was paid', async (t) => {
		const { id, own, ask, look, says, cut, again } = await withExchange(t, { ids: [SPENDING] });
		const make = (more) => ask('POST', '/unit-addresses', { assetId: ID, units: '30000', pieces: 3, ...more });
		const waiting = async () => (await look()).stock.waiting.map(({ units }) => units);
		const { result } = (await make()).body;
		assert.deepEqual(result.stock.waiting.map(({ assetId, units }) => [assetId, units]), [[ID, '30000'], [ID, '30001'], [ID, '30002']]);
		assert.equal(new Set(result.stock.waiting.map(({ address }) => address)).size, 3);
		assert.deepEqual(own.records()[0].addresses, result.stock.waiting, 'they are written down');
		assert.deepEqual(result.stock.units, [{ assetId: ID, name: null, decimals: null, asked: true, pieces: [], worn: 0, coming: '0', onChain: '0', inChannels: '0' }]);

		says(primary({ assets: [asset(['30001', '7'])] }));
		assert.deepEqual(await waiting(), ['30000', '30002'], 'its piece is there');
		says(primary({ assets: [asset(['7'])] }));
		assert.deepEqual(await waiting(), ['30000', '30002'], 'and it does not come back when that is gone');
		says(primary({ assets: [asset(['30003', '7'])] }));
		await make({ pieces: 2 });
		assert.deepEqual(await waiting(), ['30000', '30002', '30001', '30004'], 'none has the amount of another, or of a piece that is there');
		await make({ assetId: OTHER, units: '30000', pieces: 1 });
		assert.deepEqual((await look()).stock.waiting.at(-1).units, '30000', 'another asset has amounts of its own');
		await cut();
		await again();
		assert.equal((await waiting()).length, 5);

		const [{ address }] = (await look()).stock.waiting;
		await ask('DELETE', '/unit-addresses/' + address);
		assert.deepEqual(await waiting(), ['30002', '30001', '30004', '30000']);
		const full = await make({ pieces: 17 });
		assert.deepEqual([...code(full), full.body.error.message], [409, 'TOO_MANY_ADDRESSES', 'Only 20 addresses can wait for units at a time, and 4 do. Use those, or take them off the list.']);
		assert.equal((await make({ pieces: 16 })).status, 200);
		assert.deepEqual([(await waiting()).length, code(await make({ pieces: 1 }))], [20, [409, 'TOO_MANY_ADDRESSES']]);
		assert.equal(own.standIn.asked(id).filter((line) => line === 'POST /x/assets/primary/address').length, 3 + 2 + 1 + 16);
	});

	t.test('there is no address for what cannot be told apart, or is no asset in units', async (t) => {
		const { id, own, ask, look, says } = await withExchange(t, { ids: [HUB] });
		const make = (more) => ask('POST', '/unit-addresses', { assetId: ID, units: '30000', pieces: 2, ...more });
		for (const wrong of [{ assetId: ID.slice(1) }, { assetId: ID.toUpperCase() }, { assetId: undefined }, { units: 30000 }, { units: '0' }, { units: '-1' }, { units: '1.5' }, { units: '1'.repeat(20) }, { pieces: 0 }, { pieces: 21 }, { pieces: '2' }])
			assert.deepEqual(code(await make(wrong)), [400, 'BAD_UNITS'], JSON.stringify(wrong));
		for (const unread of ['silence', { ...primary()[PRIMARY], assets: undefined }, primary({ assets: [asset(['1'], { units: { pieces: null } })] })[PRIMARY]]) {
			says({ [PRIMARY]: unread });
			assert.deepEqual(code(await make()), [409, 'UNITS_UNREAD']);
		}
		says({});
		says({ 'GET /x/assets/balances': { assets: [{ assetId: ID, name: 'One of one', type: 'collectible', decimalDisplay: null, balance: { onchain: '1' } }] } }, HUB);
		assert.deepEqual(code(await make()), [409, 'COLLECTIBLE']);
		says({}, HUB);
		says({ 'POST /x/assets/primary/address': { status: 502, error: { code: 'COURIER_UNREACHABLE', message: 'The proof server does not answer' } } });
		const refused = await make();
		assert.deepEqual([...code(refused), refused.body.error.message], [409, 'COURIER_UNREACHABLE', 'There is no address now. The proof server does not answer.']);
		assert.equal(own.records()[0].addresses, undefined);
		assert.deepEqual((await look()).stock.units, []);
		assert.equal(own.standIn.asked(id).filter((line) => line === 'POST /x/assets/primary/address').length, 1);
	});

	t.test('what the wallets here hold can be chosen from, and an asset keeps the name that it has there', async (t) => {
		const { own, ask, look, says } = await withExchange(t, { ids: [HUB, SMALL, SPENDING] });
		const row = (assetId, onchain, more) => ({ key: assetId, assetId, groupKey: null, name: 'Bit A', type: 'normal', decimalDisplay: 2, balance: { total: onchain, onchain }, ...more });
		says({ 'GET /x/assets/balances': { assets: [row(ID, '100000'), row(OTHER, '1', { type: 'collectible', decimalDisplay: null }), row('ef'.repeat(32), '0')] } }, HUB);
		says({ 'GET /x/assets/balances': { assets: [row(ID, '5')] } }, SMALL);
		says({ 'GET /x/assets/balances': { status: 404, error: { code: 'NOT_FOUND', message: 'No route' } } }, SPENDING);
		const before = own.standIn.asked(HUB).filter((line) => line.includes('balances')).length;
		await look();
		assert.equal(own.standIn.asked(HUB).filter((line) => line.includes('balances')).length, before, 'a look at the exchange asks no wallet');
		assert.deepEqual((await ask('GET', '/assets')).body.result, { assets: [{ assetId: ID, name: 'Bit A', decimals: 2, units: '100005', wallets: ['Hub', 'Small'] }] });
		await ask('POST', '/unit-addresses', { assetId: ID, units: '30000', pieces: 1 });
		const [here] = (await look()).stock.units;
		assert.deepEqual([here.name, here.decimals], ['Bit A', 2]);
		says(primary({ assets: [asset(['30000'])] }));
		assert.equal((await look()).stock.units[0].name, 'BITA', 'the module knows it better once its units are there');
		says({ 'GET /x/assets/balances': 'silence' }, HUB);
		says({ 'GET /x/assets/balances': 'silence' }, SMALL);
		assert.deepEqual((await ask('GET', '/assets')).body.result, { assets: [] });
	});

	t.test('what came without having been asked for stands apart, and pieces that no switch can take do not count', async (t) => {
		const { ask, look, says } = await withExchange(t, { ids: [SPENDING] });
		await ask('POST', '/unit-addresses', { assetId: ID, units: '30000', pieces: 1 });
		const stranger = asset(['500'], { assetId: OTHER, unit: { name: null, ticker: null, decimals: null } });
		const gone = asset([], { assetId: 'ef'.repeat(32) });
		says(primary({ assets: [asset(['30000', '9', '8'], { units: { ...asset(['30017']).units, pieces: ['30000', '9', '8'], histories: [99, 100, 3] } }), stranger, gone], coins: { keep: keep() } }));
		const { stock, warnings } = await look();
		assert.deepEqual(stock.units.map(({ assetId, asked, pieces, worn, onChain }) => [assetId, asked, pieces, worn, onChain]), [[ID, true, ['30000', '8'], 1, '30017'], [OTHER, false, ['500'], 0, '500']]);
		assert.deepEqual(warnings.filter(({ press }) => press === 'units').map(({ message }) => message), ['It has 2 of the 3 pieces of "BITA" that it takes: one for each wallet, and one to spare.']);
		says(primary({ assets: [asset(['1', '2', '3']), stranger], coins: { keep: keep() } }));
		assert.deepEqual(presses(await look()), [['NO_NETWORK_CHANNEL', 'channel']]);
		says(primary({ assets: [asset([], { units: { ...asset([]).units, pieces: null, onChain: null, histories: null } })], coins: { keep: keep() } }));
		assert.deepEqual([(await look()).stock.units[0].pieces, presses(await look())], [null, [['NO_NETWORK_CHANNEL', 'channel']]], 'unknown is not none');
	});

	t.test('bitcoin on its way back from a close is told until the wallet has it, and no longer', async (t) => {
		const chain = chainOf();
		const { own, id, look, says, cut, again } = await withExchange(t, { ids: [SPENDING], server: { blocks: chain } });
		const back = async () => (await look()).stock.bitcoin.closingSats;
		const funding = transaction([{ txid: chain.deposit(200000), vout: 0 }], [[locked('channel'), 100000]]);
		chain.send(funding);
		const commitment = numbered(transaction([{ txid: funding.getId(), vout: 0 }], [[locked('ours'), 60000], [locked('wallet'), 39000]]));
		const claim = transaction([{ txid: commitment.getId(), vout: 0 }], [[ours('home'), 59000]]);
		const row = (state, more) => ({ channelId: 'ca'.repeat(32), peerPubkey: '02' + '44'.repeat(32), state, capacitySats: 100000, localBalanceSats: 60000, remoteBalanceSats: 40000, htlcCount: 0,
			fundingTxid: funding.getId(), fundingOutputIndex: 0, ...more });
		// The engine goes on counting a channel that can switch after a close by force, for good.
		const tell = (rows, ...has) => says({ 'GET /channels': rows, 'GET /transactions': has.map((tx) => ({ txid: tx.getId() })), 'GET /info': { pendingCloseBalanceSats: 60000 } });
		const looks = async () => {
			const asked = () => own.standIn.asked(id).filter((line) => line.startsWith('GET /transactions')).length;
			const end = asked() + 2;
			await until(async () => (await look()) && asked() >= end, 'the chain to be asked again');
			return back();
		};

		for (const [state, sats] of [['NORMAL', 0], ['SHUTTING_DOWN', 60000], ['NEGOTIATING_CLOSING', 60000], ['CLOSED', 0], ['ERRORED', 0]]) {
			tell([row(state)]);
			assert.equal(await back(), sats, state);
		}
		// Of those with units the engine says how much has not been claimed yet, and nothing once it lies under them in the wallet.
		const rows = [row('AWAITING_REESTABLISH', { preReestablishState: 'SHUTTING_DOWN' }), row('SHUTTING_DOWN', { auxiliary: true }), row('FORCE_CLOSED', { auxiliary: true })];
		for (const [balance, sats] of [[{ onchain: 0 }, 60000], [{ onchain: 0, assetChannelClosingSats: 188305 }, 248305], ['silence', null]]) {
			says({ 'GET /channels': rows, 'GET /balance': balance });
			assert.equal(await back(), sats, JSON.stringify(balance));
		}

		tell([row('FORCE_CLOSED')]);
		assert.equal(await looks(), 60000, 'before its transaction is seen');
		chain.send(commitment);
		assert.equal(await looks(), 60000);
		chain.mine(144);
		chain.send(claim);
		assert.equal(await looks(), 60000, 'the wallet has not seen it');
		tell([row('FORCE_CLOSED')], claim);
		await until(async () => (await back()) === 0, 'the end of it');
		await cut();
		await again();
		for (let i = 0; i < 5; i++) assert.equal(await back(), 0, 'an old one does not come back');
		await until(() => own.standIn.asked(id).filter((line) => line.startsWith('GET /transactions')).length, 'the chain');
		assert.equal(await back(), 0);
	});

	t.test('before the words are confirmed, and while it is not ready, there is no address and no wish', async (t) => {
		const { id, own, ask, says, look, cut, again } = await withExchange(t, { ids: [SPENDING] });
		const all = [['POST', '/wallets', WISH], ['POST', '/bitcoin-address'], ['GET', '/assets'], ['POST', '/unit-addresses', { assetId: ID, units: '1', pieces: 1 }]];
		says({ 'GET /x/assets/info': { role: 'primary', ready: false } });
		await own.reaches(id, 'STARTING');
		for (const [method, route, body] of all) assert.deepEqual(code(await ask(method, route, body)), [409, 'NOT_READY'], route);
		await cut();
		fs.writeFileSync(path.join(own.data, 'asset-exchange.json'), JSON.stringify([{ ...own.records()[0], phrasePending: true }]));
		says({});
		await again();
		for (const [method, route, body] of all) assert.deepEqual(code(await ask(method, route, body)), [409, 'PHRASE_PENDING'], route);
		const { stock, channel } = await look();
		assert.deepEqual([stock, channel], [null, null]);
		assert.deepEqual(own.standIn.asked(id).filter((line) => line.startsWith('POST')), []);
	});

	t.test('it is not removed while units may be on their way to it', async (t) => {
		const { id, own, ask, look, says } = await withExchange(t, { ids: [SPENDING] });
		await ask('POST', '/unit-addresses', { assetId: ID, units: '30000', pieces: 2 });
		const awaited = await own.remove(id);
		assert.deepEqual([...code(awaited), awaited.body.error.message], [409, 'UNITS_AWAITED',
			'The asset exchange cannot be removed now: 2 addresses for units wait for a payment, and units that were sent to one would be lost. If nobody will pay them, take them off the list first, under "Add units".']);
		const [{ address }] = (await look()).stock.waiting;
		says(primary({ assets: [asset(['30001'])] }));
		assert.equal((await look()).stock.waiting.length, 1);
		says({});
		assert.match((await own.remove(id)).body.error.message, /now: an address for units waits for a payment, and units that were sent to it would be lost\. If nobody will pay it, take it off the list first, under "Add units"\.$/);
		await ask('DELETE', '/unit-addresses/' + address);
		assert.equal((await own.remove(id)).status, 200);
	});
});
