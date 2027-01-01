'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What is different for an asset exchange where its module limits how much may
 * be at stake, as it does on mainnet: it sells to the wallets that its owner
 * has named and to no others, and only an asset that it may sell. Nothing of
 * that stands in the way of a wallet that comes back, and where nothing is
 * limited, nothing of it is there.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-rules-'));
process.env.DATA_DIR = path.join(root, 'data');
const { ASSET, COINS, FORM, ID, OTHER, UNIT, bench } = require('../fixtures/offer-bench');
const { LIMITS } = require('../fixtures/stand-in-trade');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const [ANNA, BEN, EXCHANGE] = ['aa', 'bb', 'ee'].map((two) => '02' + two.repeat(32));
const WALLETS = '/x/assets/primary/wallets';
const DAY_MS = 86400000;
const lists = ({ log }) => log.filter(({ route }) => route === WALLETS).map(({ body }) => body.wallets);
const offers = ({ log }) => log.filter(({ route }) => route.endsWith('/offers')).length;
const refuses = (code, message) => (err) => {
	assert.equal(err.code, code, err.message);
	assert.equal(err.message, message);
	return true;
};
const row = (channelId, peerPubkey, more) => ({ channelId, peerPubkey, state: 'NORMAL', capacitySats: 1000000, localBalanceSats: 20000, remoteBalanceSats: 980000, ...more });
const pieces = ['5000000', '5000001'];

/** An exchange that the network limits, with an offer. Its own ID is that of its daemon. */
async function limited({ named = [ANNA], ...options } = {}) {
	const at = bench({ limited: true, state: { named }, ...options });
	at.world.daemon['GET /info'] = () => ({ nodeId: EXCHANGE });
	await at.press();
	await at.module.ask();
	return at;
}

// ── The wallets that it sells to ──

test('it sells to nobody before a wallet is named, says so once, and buys back all the same', async () => {
	// The module has no list, or an empty one.
	for (const named of [null, []]) {
		const at = await limited({ named });
		const { trading, named: list, warnings, limits } = await at.look();
		assert.deepEqual([trading, list, limits], [{ state: 'buys', why: 'unnamed' }, [], LIMITS]);
		assert.deepEqual(warnings.filter(({ code }) => code === 'WALLET_NOT_NAMED').map(({ message, press, first }) => [message, press, first]),
			[['None yet, so no wallet can change to an asset.', 'named', false]]);
		assert.deepEqual([at.quote('out', 100, { peer: ANNA }), !!at.quote('in', 100, { peer: ANNA }).id], ['WALLET_NOT_NAMED', true]);
		await at.exchange.named.add(ID, { wallet: ANNA, name: 'Anna' });
		const then = await at.look();
		assert.deepEqual([then.trading, then.named], [{ state: 'trades' }, [{ nodeId: ANNA, name: 'Anna' }]]);
		assert.ok(!then.warnings.some(({ code }) => code === 'WALLET_NOT_NAMED'));
		assert.deepEqual([!!at.quote('out', 100, { peer: ANNA }).id, at.quote('out', 100, { peer: BEN })], [true, 'WALLET_NOT_NAMED']);
	}
	const none = bench({ limited: true });
	assert.ok((await none.look()).warnings.some(({ press }) => press === 'named'), 'it is one of the things to do, also before there is an offer');
});

test('a wallet is named by its ID or by its link, and the module gets the whole list each time', async () => {
	const at = await limited({ named: null });
	const { named } = at.exchange;
	await named.add(ID, { wallet: `  ${ANNA.toUpperCase()} `, name: ' Anna ' });
	const answer = await named.add(ID, { wallet: `${BEN}@iroh:${'ab'.repeat(32)}?relay=https%3A%2F%2Frelay.example%2F`, name: 'Ben' });
	assert.deepEqual(lists(at), [[ANNA], [ANNA, BEN]]);
	assert.deepEqual(answer.named, [{ nodeId: ANNA, name: 'Anna' }, { nodeId: BEN, name: 'Ben' }]);
	assert.deepEqual(at.written().names, { [ANNA]: 'Anna', [BEN]: 'Ben' });
	// Another name is nothing that the module has to know.
	assert.deepEqual((await named.add(ID, { wallet: ANNA, name: 'The phone of Anna' })).named[0], { nodeId: ANNA, name: 'The phone of Anna' });
	assert.equal(lists(at).length, 2);
	// What another program has put on it stays.
	at.state.named = [BEN, '03' + '77'.repeat(32)];
	await named.add(ID, { wallet: ANNA, name: 'Anna' });
	assert.deepEqual(lists(at).at(-1), [BEN, '03' + '77'.repeat(32), ANNA]);
	assert.deepEqual((await at.look()).named[1], { nodeId: '03' + '77'.repeat(32), name: null });
	// Two presses at the same time are two wallets.
	at.state.named = null;
	await Promise.all([ANNA, BEN].map((wallet) => named.add(ID, { wallet, name: 'x' })));
	assert.deepEqual(at.state.named, [ANNA, BEN]);
	at.restart();
	assert.deepEqual((await at.look()).named, [{ nodeId: ANNA, name: 'x' }, { nodeId: BEN, name: 'x' }], 'after a restart as before');
});

test('one that is taken off the list keeps its name and its way back', async () => {
	const at = await limited({ state: { named: [ANNA, BEN], stock: { [ASSET]: { unit: UNIT, pieces, wallets: [{ channelId: 'c-anna', peer: ANNA, units: '29700', own: '9900' }] } } } });
	Object.assign(at.world, { channels: [row('c-anna', ANNA, { auxiliary: true }), row('c-ben', BEN)], peers: [{ pubkey: BEN, state: 'ready' }, { pubkey: '02' + '99'.repeat(32), state: 'ready' }] });
	const { named } = at.exchange;
	await named.add(ID, { wallet: ANNA, name: 'Anna' });
	const { wallets, named: list } = await named.drop(ID, ANNA);
	assert.deepEqual([lists(at), list], [[[BEN]], [{ nodeId: BEN, name: null }]]);
	assert.deepEqual(wallets.map(({ nodeId, name, named: on }) => [nodeId, name, on]), [[ANNA, 'Anna', false], [BEN, null, true], ['02' + '99'.repeat(32), null, false]]);
	assert.deepEqual([at.quote('out', 100, { peer: ANNA }), !!at.quote('in', 29700, { peer: ANNA }).id], ['WALLET_NOT_NAMED', true]);
	await named.drop(ID, ANNA);
	assert.deepEqual(at.state.named, [BEN], 'and nobody else with it');
});

test('what a wallet has on its side is told of a channel in bitcoin, and not where the exchange does not know it', async () => {
	const at = await limited({ named: [ANNA, BEN] });
	at.world.channels = [row('c-anna', ANNA), row('c-ben', BEN, { state: 'ERRORED', localDataLoss: true, localBalanceSats: 0, remoteBalanceSats: 0 })];
	const { wallets } = await at.look();
	assert.deepEqual(wallets.map(({ channels: [one] }) => one.theirSats), [980000, undefined]);
});

test('what is no wallet, has no name or meets no list changes nothing', async () => {
	const at = await limited();
	const { named } = at.exchange;
	const NO_ID = 'That is no ID of a wallet. It has 66 characters and begins with 02 or 03. A link works too.';
	for (const wallet of [undefined, null, '', ANNA.slice(1), ANNA + 'a', '04' + 'aa'.repeat(32), 'aa'.repeat(32), `iroh:${ANNA}`, `${ANNA.slice(0, 65)}g`, 5, [ANNA], { a: 1 }])
		await assert.rejects(async () => named.add(ID, { wallet, name: 'Anna' }), refuses('BAD_WALLET', NO_ID), String(wallet));
	for (const name of [undefined, null, '', '   ', 'a'.repeat(41), 7])
		await assert.rejects(async () => named.add(ID, { wallet: BEN, name }), refuses('BAD_NAME', 'Give it a name of up to 40 characters.'), String(name));
	await assert.rejects(named.add(ID, { wallet: EXCHANGE, name: 'Me' }), refuses('OWN_WALLET', 'That is the ID of this exchange. Use the one that the wallet\'s own app shows.'));
	const unread = refuses('LIST_UNREAD', 'Nothing was changed: the list cannot be read now. Try again in a minute.');
	for (const how of ['silent', (body, own) => ({ ...own(), named: undefined })]) {
		at.world.daemon['GET /x/assets/primary'] = how;
		await assert.rejects(named.add(ID, { wallet: BEN, name: 'Ben' }), unread);
		await assert.rejects(named.drop(ID, ANNA), unread, 'else everybody would be taken off with it');
	}
	delete at.world.daemon['GET /x/assets/primary'];
	assert.deepEqual(lists(at), []);
	at.world.daemon['POST ' + WALLETS] = () => ({ error: { code: 'WALLET_ERROR', message: 'The store is busy' } });
	await assert.rejects(named.add(ID, { wallet: BEN, name: 'Ben' }), refuses('LIST_REFUSED', 'The list was not changed. The reason: The store is busy.'));
	at.world.daemon['POST ' + WALLETS] = 'silent';
	for (const act of [() => named.add(ID, { wallet: BEN, name: 'Ben' }), () => named.drop(ID, ANNA)])
		await assert.rejects(act(), refuses('NO_ANSWER', 'The exchange did not answer, so it is not known whether the list was changed. Look at this page again in a minute.'));
	assert.deepEqual([at.state.named, at.written().names], [[ANNA], undefined]);
	delete at.world.daemon['POST ' + WALLETS];
	assert.equal((await named.add(ID, { wallet: BEN, name: '\u{1F355}'.repeat(40) })).named.length, 2, 'a character is one, however it is written');
});

test('while its server gives nothing to check a block with it sells none, and buys back all the same', async () => {
	const at = await limited();
	for (const code of ['CHAIN_NO_ANSWER', 'CHAIN_SILENT']) {
		assert.deepEqual((await at.look()).trading, { state: 'trades' });
		at.world.info.failing = [{ step: 'blocks', code, since: 1 }];
		const { trading, warnings } = await at.look();
		assert.deepEqual([trading, warnings.filter(({ press }) => press === 'server').map((one) => one.code)], [{ state: 'buys' }, [code]], 'why stands below it');
		at.world.info.failing = [{ step: 'payouts', code: 'WALLET_ERROR', since: 1 }];
	}
});

test('where nothing is limited there is no list, and nothing of it is said', async () => {
	const at = bench();
	await at.press();
	await at.module.ask();
	Object.assign(at.world, { channels: [row('c-ben', BEN)], peers: [] });
	at.world.info.failing = [{ step: 'blocks', code: 'CHAIN_NO_ANSWER', since: 1 }];
	const { trading, limits, named, wallets: [ben], warnings } = await at.look();
	assert.deepEqual([trading, limits, named], [{ state: 'trades' }, null, null]);
	assert.deepEqual([Object.keys(ben), Object.keys(ben.channels[0])], [['nodeId', 'connected', 'channel', 'seenAt', 'channels'], ['channelId', 'sats', 'closing', 'asset']]);
	assert.deepEqual(warnings.filter(({ code }) => /NAMED|CHAIN/.test(code)), []);
	// A list that somebody has set by hand counts all the same, and is shown.
	at.state.named = [ANNA];
	const set = await at.look();
	assert.deepEqual([set.named, set.wallets[0].named], [[{ nodeId: ANNA, name: null }], false]);
	at.state.named = [];
	assert.deepEqual((await at.look()).trading, { state: 'buys', why: 'unnamed' });
});

test('of each wallet that could change it is told what it has on its side', async () => {
	const at = await limited();
	Object.assign(at.world, { channels: [row('c-ben', BEN, { remoteBalanceSats: 110000 })], peers: [] });
	assert.deepEqual((await at.look()).wallets[0].channels, [{ channelId: 'c-ben', sats: 1000000, closing: false, asset: null, theirSats: 110000 }]);
});

// ── The asset that it sells ──

const EURX = { unit: { ...UNIT, ticker: 'EURX' }, pieces, wallets: [], taken: false };
const USDX = { unit: UNIT, pieces, wallets: [] };

test('an asset that it may not sell is refused at the press, and what was on offer goes on at once', async () => {
	const at = await limited({ state: { named: [ANNA], stock: { [ASSET]: USDX, [OTHER]: EURX } } });
	const before = at.written();
	await assert.rejects(at.press({ assetId: OTHER, most: '600000' }),
		refuses('ASSET_NOT_TAKEN', 'This exchange cannot sell "EURX": only an asset that was issued since December 2, 2026 and cannot be re-issued. The offer was not changed.'));
	assert.deepEqual(at.written(), before);
	assert.deepEqual(at.state.offers.map(({ assetId }) => assetId), [ASSET]);
	await at.module.ask();
	assert.deepEqual((await at.look()).trading, { state: 'trades' });
	assert.ok(at.quote('out', 100, { peer: ANNA }).id);
	await at.round();
	await at.beat();
	assert.deepEqual([at.own.feed.asset.id, at.own.refused, (await at.look()).trading], [ASSET, null, { state: 'trades' }]);
	// The next press is one on the offer that stands there.
	assert.equal((await at.press({ most: '600000' })).offer.mostSats, 600000);

	// Without one before it there is none after it either.
	const first = bench({ limited: true, state: { named: [ANNA], stock: { [ASSET]: USDX, [OTHER]: EURX } } });
	await assert.rejects(first.press({ assetId: OTHER }), refuses('ASSET_NOT_TAKEN', 'This exchange cannot sell "EURX": only an asset that was issued since December 2, 2026 and cannot be re-issued. Nothing is offered.'));
	await first.beat();
	const { trading, offer } = await first.look();
	assert.deepEqual([trading, offer, first.own.feed, first.state.offers, fs.existsSync(first.file)], [{ state: 'none' }, null, null, [], false]);
	await first.press();
	await first.module.ask();
	assert.deepEqual((await first.look()).trading, { state: 'trades' });
	// A module that is only slow is told again, as before.
	const slow = await limited();
	slow.world.daemon['POST /x/assets/primary/offers'] = (body, own) => (slow.record.offer.mostSats === 600000 ? { error: { code: 'WALLET_ERROR', message: 'the store is busy' } } : own(body));
	await slow.press({ most: '600000' });
	assert.equal(slow.record.offer.mostSats, 600000);
});

test('one that stands there and may not be sold is bought back, and "Stop selling" keeps that so', async () => {
	const at = await limited({ state: { named: [ANNA], stock: { [ASSET]: { ...USDX } } } });
	at.state.stock[ASSET].taken = false;
	const { trading, warnings } = await at.look();
	assert.deepEqual(trading, { state: 'buys' });
	assert.deepEqual(warnings.filter(({ code }) => code === 'ASSET_NOT_TAKEN').map(({ message, press }) => [message, press]), [[
		'"USDX" is not sold: this exchange can sell only an asset that was issued since December 2, 2026 and cannot be re-issued. Press "Stop selling", so that it goes on buying it back.', undefined]]);
	const told = offers(at);
	await at.round();
	await at.beat();
	assert.equal(offers(at), told, 'nobody presses that for the owner');
	await at.offer.selling(ID, { selling: false });
	// A price that moves has the module told its limits anew, and it takes those of an offer that sells nothing.
	const before = offers(at);
	for (const price of ['97000', '94000']) await at.minutes(6, price);
	assert.ok(offers(at) > before);
	const then = await at.look();
	assert.deepEqual([then.trading, !!at.quote('in', 100).id, then.warnings.filter(({ code }) => /TAKEN/.test(code))], [{ state: 'buys' }, true, []]);
});

test('no address takes units of an asset that it could never sell, and the owner sees which those are', async () => {
	const at = await limited();
	const from = ({ height = LIMITS.mintedSince.height, timestamp = LIMITS.mintedSince.time, groupKey = null } = {}) =>
		({ assetId: OTHER, name: 'EURX', type: 'normal', decimalDisplay: 2, balance: { onchain: '5000' }, groupKey, genesis: { outpoint: null, height, timestamp } });
	const { manager, stock } = at.exchange;
	manager.registry.list = () => [{ id: 'w', name: 'Hub', network: 'regtest' }];
	manager.runtimeState = () => ({ healthy: true });
	at.world.daemon['POST /x/assets/primary/address'] = () => ({ address: 'tapbc1' + at.log.length });
	const wanted = { assetId: OTHER, units: '30000', pieces: 1 };
	const OLD = '"EURX" was issued before December 2, 2026, so this exchange cannot sell it. Choose another one.';
	for (const [asset, problem] of [[from(), null], [from({ height: null, timestamp: null }), null], [from({ groupKey: '02' + 'cc'.repeat(32) }), '"EURX" can be re-issued, so this exchange cannot sell it. Choose another one.'],
		[from({ height: LIMITS.mintedSince.height - 1 }), OLD], [from({ timestamp: LIMITS.mintedSince.time - 1000 }), OLD]]) {
		at.world.daemon['GET /x/assets/balances'] = () => ({ assets: [asset] });
		assert.deepEqual((await stock.held(ID)).assets, [{ assetId: OTHER, name: 'EURX', decimals: 2, units: '5000', wallets: ['Hub'], problem }]);
		at.exchange._save({ id: ID }, { addresses: [], assets: [] });
		if (problem) await assert.rejects(stock.unitAddresses(ID, wanted), refuses('ASSET_NOT_TAKEN', problem));
		else await stock.unitAddresses(ID, wanted);
		assert.equal(at.written().addresses.length, problem ? 0 : 1);
	}
	// What no wallet here knows cannot be told.
	at.world.daemon['GET /x/assets/balances'] = () => ({ assets: [] });
	assert.equal((await stock.unitAddresses(ID, wanted)).stock.waiting.length, 1);
	// Where nothing is limited, it is an asset like any other.
	at.world.info.limits = null;
	at.world.daemon['GET /x/assets/balances'] = () => ({ assets: [from({ groupKey: '02' + 'cc'.repeat(32) })] });
	assert.deepEqual((await stock.held(ID)).assets, [{ assetId: OTHER, name: 'EURX', decimals: 2, units: '5000', wallets: ['Hub'] }]);
	await stock.unitAddresses(ID, { ...wanted, units: '40000' });
});

// ── How large a wallet is ──

test('the largest wallet and the bitcoin for it go by what the network allows', async () => {
	const at = bench({ limited: true, state: { named: [ANNA], stock: { [ASSET]: { ...USDX, pieces: ['200000', '200001'] } } } });
	const keep = (sats) => at.exchange.stock.keepFor(ID, { wallets: 2, sats });
	for (const sats of [99999, 1000001]) assert.throws(() => keep(sats), refuses('BAD_WALLETS', 'It can keep bitcoin for 1 to 10 wallets, with channels from 100,000 to 1,000,000 sats.'));
	at.world.coins = { ...COINS, keep: { ...COINS.keep, sats: 1000000 } };
	const { form } = await at.look();
	assert.deepEqual([form.largest, form.most, form.earn], ['1000000', '2000000', '1']);
	const { problem } = await at.offer.numbers(ID, { ...FORM, largest: '1000001', most: '3000000' });
	assert.deepEqual([problem.code, problem.message], ['BAD_LARGEST', 'The largest wallet can have from 100,000 to 1,000,000 sats.']);
	await at.press({ largest: '1000000', most: '2000000' });
	assert.equal(at.record.offer.largestSats, 1000000);
});

test('a wallet whose channel is larger than one change can be for changes all the same, and only the most a day keeps one back', async () => {
	// What the module holds against the offer is all that a whole channel buys, at 0.099 units for a sat.
	const buys = (sats) => Math.floor(sats * 0.099);
	const opened = async (largest, widest) => {
		const at = bench({ limited: true, state: { named: [ANNA], widest, stock: { [ASSET]: { unit: UNIT, pieces: ['200000', '200001'], wallets: [] } } } });
		at.world.coins = { ...COINS, keep: { ...COINS.keep, sats: 1000000 } };
		await at.press({ largest: String(largest), most: '2000000' });
		await at.module.ask();
		return at;
	};
	const told = async (at) => (await at.look()).warnings.filter(({ side }) => side).map(({ code, message, press, raise }) => [code, message, press, raise?.mostSats ?? null]);
	const at = await opened(1000000, 1300000);
	assert.deepEqual([(await at.look()).trading, await told(at)], [{ state: 'trades' }, []]);
	assert.ok(at.quote('out', buys(1300000), { peer: ANNA, livesMs: 0 }).id);
	// A price that moves, a new day and an offer that an earlier version told it: each time it is told the day again.
	await at.minutes(6, '94000');
	at.clock.pass(DAY_MS);
	await at.round();
	at.state.offers = [{ ...at.state.offers[0], maxUnitsOut: '108900' }];
	await at.round();
	const posted = at.log.filter(({ offers: all }) => all?.length).map(({ offers: [one] }) => [one.maxUnitsOut, one.dailyUnits.out]);
	assert.ok(posted.length >= 4, JSON.stringify(posted));
	for (const [most, day] of posted) assert.equal(most, day);
	assert.deepEqual([at.state.offers[0].maxUnitsOut, (await at.look()).trading], [at.state.offers[0].dailyUnits.out, { state: 'trades' }]);

	// A channel that is larger than the day can never change by it. The raise that is offered ends that, and the day that is nearly over with it.
	const wide = await opened(1000000, 2500000);
	const TOO_LARGE = ['LIMIT_LOW', 'A wallet behind it has a channel that is too large to change to "USDX" while the most a day is 2,000,000 sats.', 'raise'];
	assert.deepEqual(await told(wide), [[...TOO_LARGE, 2750000]]);
	assert.equal(wide.quote('out', buys(2500000), { peer: ANNA }), 'LIMIT');
	wide.take(wide.quote('out', buys(1500000), { peer: ANNA }));
	const { warnings } = await wide.look();
	const [near, tooLarge] = warnings.filter(({ side }) => side);
	assert.deepEqual([near.code, near.raise, [tooLarge.code, tooLarge.message, tooLarge.press]], ['CAP_SHORT', tooLarge.raise, TOO_LARGE]);
	assert.equal(near.raise.mostSats, 4250000);
	await wide.offer.raise(ID, near.raise);
	await wide.module.ask();
	assert.deepEqual(await told(wide), []);
	assert.ok(wide.quote('out', buys(2500000), { peer: ANNA }).id);

	// With a smaller largest wallet that is the bound, as where nothing is limited.
	const small = await opened(900000, 1300000);
	assert.deepEqual(await told(small), [['LIMIT_LOW', 'A wallet behind it has a channel that is too large to change to "USDX": the largest wallet is 900,000 sats.', 'offer', null]]);
	assert.equal(small.quote('out', buys(1300000), { peer: ANNA }), 'LIMIT');
});

test('without a word on its bitcoin yet the form begins with one percent and a wallet of a million sats, twice a day', async () => {
	const at = bench();
	at.world.coins = { ...COINS, keep: null };
	assert.deepEqual((await at.look()).form, { assetId: null, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '1000000', most: '2000000' });
});

// ── A close by force ──

test('a close by force costs the estimate, and up to so much more if blocks cost more by then', async () => {
	const stock = { [ASSET]: { unit: UNIT, pieces, wallets: [{ channelId: 'c-anna', peer: ANNA, units: '29700', own: '9900' }] } };
	const at = await limited({ state: { named: [ANNA], stock } });
	const rows = (htlcCount) => [row('c-anna', ANNA, { auxiliary: true, localBalanceSats: 120000, htlcCount }), row('c-ben', BEN, { localBalanceSats: 120005, htlcCount })];
	const force = async (channelId, htlcCount = 0) => {
		at.world.channels = rows(htlcCount);
		const { feeSats, mostMoreSats } = (await at.exchange.wallets.closing(ID, channelId)).force;
		return [feeSats, mostMoreSats];
	};
	at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'PEER_UNREACHABLE' });
	at.world.daemon['GET /fees/estimates'] = () => ({ normal: 3 });
	// The engine claims units at 1 sat/vB above its estimate, because it signs that only once.
	assert.deepEqual([await force('c-anna'), await force('c-ben')], [[588, 25000], [378, 12000]]);
	assert.deepEqual([await force('c-anna', 2), await force('c-anna', 99), await force('c-ben', 2)], [[588, 55000], [588, 265000], [378, 12000]], 'more for each payment that is open beside units');
	at.world.daemon['GET /fees/estimates'] = () => ({ normal: 20.5 });
	assert.deepEqual([await force('c-anna'), await force('c-ben')], [[3161, 25000], [2583, 12000]]);
	at.world.daemon['GET /fees/estimates'] = 'silent';
	assert.deepEqual(await force('c-ben'), [null, 12000]);
	at.world.info.limits = null;
	assert.ok(!('mostMoreSats' in (await at.exchange.wallets.closing(ID, 'c-ben')).force), 'without those rules it costs what it did');
});

// What a closing transaction was signed at, what blocks cost now, and what the claim and what goes to that transaction come to, for a channel with units and for one without.
const SIGNED_LOW = [[1, 4, 735 + 1394, 504 + 1394], [2, 8, 1323 + 2788, 1008 + 2788], [10, 20, 3087 + 5760, 2520 + 5760]];
/** An exchange with a channel of each kind, and what its page says that a close by force costs. */
async function forced() {
	const at = await limited({ state: { named: [ANNA], stock: { [ASSET]: { unit: UNIT, pieces, wallets: [{ channelId: 'c-anna', peer: ANNA, units: '29700', own: '9900' }] } } } });
	at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'PEER_UNREACHABLE' });
	return { at, costs: async (signed, today, more) => {
		at.world.channels = [row('c-anna', ANNA, { auxiliary: true, localBalanceSats: 120000, feeratePerKw: 250 * signed, htlcCount: 0, ...more }), row('c-ben', BEN, { localBalanceSats: 1000000, feeratePerKw: 250 * signed, htlcCount: 0, ...more })];
		at.world.daemon['GET /fees/estimates'] = () => ({ normal: today });
		return Promise.all(['c-anna', 'c-ben'].map(async (channelId) => (await at.exchange.wallets.closing(ID, channelId)).force.feeSats));
	} };
}

test('where a closing transaction was signed below what blocks cost now, its cost has what the exchange adds to it at once', async () => {
	const { at, costs } = await forced();
	for (const [signed, today, ...both] of SIGNED_LOW) assert.deepEqual(await costs(signed, today), both, `${signed} and ${today}`);
	// The engine adds nothing before blocks cost half as much again.
	assert.deepEqual([await costs(2, 2.9), await costs(2, 3)], [[574, 366], [588 + 743, 378 + 743]]);
	assert.deepEqual(await costs(2, 8, { htlcCount: 2 }), [1323 + 3304, 1008 + 3304], 'a closing transaction is larger with each payment that is open');
	assert.deepEqual(await costs(2, 300, { localBalanceSats: 120005 }), [44247 + 25000, 37800 + 12000], 'and never more than it may');
	assert.deepEqual(await costs(2, undefined), [null, null]);
	at.world.info.limits = null;
	assert.deepEqual(await costs(2, 8), [147 * 12, 126 * 12], 'without those rules it costs what it did');
});

const PREFIX = process.env.ASSETS_ENGINE_PREFIX;
const ofEngine = (file) => path.resolve(PREFIX ?? '', 'node_modules/beignet/dist/lightning', file);
test('the engine that the image installs adds so much', { skip: !PREFIX ? 'set ASSETS_ENGINE_PREFIX' : !fs.existsSync(ofEngine('chain/exit-child-price.js')) && 'this engine adds nothing' }, async () => {
	const { EXIT_CHILD_VBYTES, exitChildPrice } = require(ofEngine('chain/exit-child-price.js'));
	const { calculateCommitmentFee } = require(ofEngine('channel/commitment-builder.js'));
	const { costs } = await forced();
	for (const htlcCount of [0, 2])
		for (const [signed, today] of [...SIGNED_LOW, [2, 2.9], [2, 3], [5, 7]]) {
			const [vsize, fee] = [calculateCommitmentFee(1000, htlcCount, true, true) / 4n, calculateCommitmentFee(250 * signed, htlcCount, true, true)].map(Number);
			const added = ['left', null].map((units) => {
				const { target, most } = exitChildPrice({ worth: { rest: 1000000, ...(units && { left: 25000 + 15000 * htlcCount }) }, commitment: { fee, vsize }, children: [], current: fee / vsize, tip: 100, vsize: EXIT_CHILD_VBYTES, rate: 1.5 * today, live: today });
				return target === undefined ? 0 : Math.min(Math.ceil(target * (vsize + EXIT_CHILD_VBYTES)) - fee, most(EXIT_CHILD_VBYTES));
			});
			assert.deepEqual(await costs(signed, today, { htlcCount }), [Math.ceil(147 * (today + 1)) + added[0], Math.ceil(126 * today) + added[1]], `${signed} and ${today}, with ${htlcCount} payments`);
		}
});

test('why two cannot close a channel now has words, also for what only the chain can end', async () => {
	const at = await limited();
	at.world.channels = [row('c-anna', ANNA, { auxiliary: true, state: 'SHUTTING_DOWN' })];
	for (const [code, why] of Object.entries({
		CHAIN_NO_ANSWER: 'Its Electrum server does not answer, or gives too little to check a block.',
		CHAIN_SILENT: 'The newest block from its Electrum server is more than a day old.',
		EXIT_COIN_SHORT: 'It waits for bitcoin to pay its fee. Add some to the exchange.',
		EXIT_FEES_HIGH: 'Blocks cost much now, and it waits until they cost less.'
	})) {
		at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: code, close: null });
		assert.equal((await at.exchange.wallets.closing(ID, 'c-anna')).together.why, why);
		at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'CHANNEL_CLOSING', close: { reason: code } });
		assert.equal((await at.exchange.wallets.closing(ID, 'c-anna')).together.why, `The two are closing it together already. ${why}`);
	}
});

test('a closed channel that waits for a coin or for lower fees says so, and how much to add', async () => {
	const at = await limited();
	const closed = (more) => row('c-anna', ANNA, { state: 'FORCE_CLOSED', localBalanceSats: 50000, htlcCount: 0, ...more });
	const seen = async (...channels) => {
		at.world.channels = channels;
		const { warnings, stock } = await at.look();
		return [warnings.filter(({ code }) => code === 'EXIT_COIN_SHORT').map(({ message, press, first }) => [message, press, first]), stock.bitcoin.closingWaits ?? false];
	};
	const exit = (waitsFor) => ({ exit: { waitsFor, since: 1 } });
	const ONE = (add) => [[`A channel that was closed by force waits for bitcoin to pay its fee. Add about ${add} sats.`, 'bitcoin', true]];
	assert.deepEqual(await seen(closed(exit('coin'))), [ONE('5,000'), false]);
	for (const waitsFor of ['fee', 'package']) assert.deepEqual(await seen(closed(exit(waitsFor))), [[], true], waitsFor);
	for (const waitsFor of ['block', 'server', 'peer']) assert.deepEqual(await seen(closed(exit(waitsFor))), [[], false], waitsFor);
	// Once a block has the close, its outputs say what they wait for.
	const outputs = (...words) => ({ closeStatus: { outputs: words.map((waitsFor) => ({ kind: 'balance', waitsFor })) } });
	assert.deepEqual([await seen(closed(outputs('time', 'coin'))), await seen(closed(outputs('depth', 'fee'))), await seen(closed(outputs('time')))], [[ONE('5,000'), false], [[], true], [[], false]]);
	// By the estimate of now, more for each payment that is open, and for each such channel.
	at.world.coins = { ...COINS, keep: { ...COINS.keep, satPerVbyte: 20 } };
	assert.deepEqual(await seen(closed({ ...exit('coin'), htlcCount: 2 })), [ONE('16,000'), false]);
	assert.deepEqual((await seen(closed(exit('coin')), { ...closed(exit('coin')), channelId: 'c-2' }))[0], [['2 channels that were closed by force wait for bitcoin to pay their fees. Add about 27,000 sats.', 'bitcoin', true]]);
	at.world.info.limits = null;
	assert.deepEqual(await seen(closed(exit('coin'))), [[], false]);
});
