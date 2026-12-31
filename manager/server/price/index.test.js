'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The test behind Settings, "Test price sources": one press asks each exchange
 * once over Tor and says what came of it, and nobody is asked before. And what
 * an offer gets: a look at the price, and a feed.
 */
const test = require('node:test');
const tls = require('node:tls');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPrices } = require('./index');
const { BODY, CERT, TABLE, handClock, sendJson, standInExchange, standInTor } = require('./stand-ins');

tls.setDefaultCACertificates([...tls.getCACertificates('default'), CERT]);

/** The exchanges behind one Tor. `says` maps an id to `[bid, ask]` or to a way of answering. */
async function world(t, says) {
	const clock = handClock();
	const places = {};
	const there = {};
	for (const s of TABLE) {
		const how = says[s.id];
		there[s.id] = await standInExchange(
			typeof how === 'function' ? how : (req, res) => sendJson(res, BODY[s.id]({ bid: how[0], ask: how[1], at: clock.now() - 3000 }))
		);
		places[s.host] = there[s.id].port;
	}
	const tor = await standInTor({ places });
	t.after(async () => {
		await tor.close();
		for (const s of TABLE) await there[s.id].close();
	});
	return { tor, there, clock, prices: createPrices({ torProxy: tor.address, clock, table: TABLE }) };
}
const HONEST = { kraken: ['50000', '50010'], coinbase: ['50020', '50030'], bitfinex: ['50040.5', '50040.55'] };

test('it names who will be asked, and has asked nobody', async (t) => {
	const { prices, tor } = await world(t, HONEST);
	assert.deepEqual(prices.names(), ['Kraken', 'Coinbase', 'Bitfinex']);
	assert.deepEqual(tor.asked, []);
});

test('one press asks each of the three once and says what each answered, and whether they agree', async (t) => {
	const { prices, tor } = await world(t, HONEST);
	const result = await prices.test();
	assert.equal(tor.asked.length, 3);
	for (const s of result.sources) {
		assert.ok(Number.isInteger(s.tookMs) && s.tookMs >= 0, s.id);
		delete s.tookMs;
	}
	assert.deepEqual(result, {
		market: 'usd',
		sources: [
			{ id: 'kraken', name: 'Kraken', price: '50005', ageMs: 0, near: true, error: null },
			{ id: 'coinbase', name: 'Coinbase', price: '50025', ageMs: 3000, near: true, error: null },
			{ id: 'bitfinex', name: 'Bitfinex', price: '50040.525', ageMs: 0, near: true, error: null }
		],
		price: '50025',
		why: null,
		agreePercent: 0.5
	});
	assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'it can be sent as it is');
});

test('it says who is too far off, who failed and why, and that this makes no price', async (t) => {
	const refuses = (req, res) => sendJson(res, 'no', { status: 403 });
	const far = await world(t, { ...HONEST, bitfinex: ['51000', '51010'] });
	const one = await far.prices.test();
	assert.deepEqual([one.price, one.why], ['50025', null]);
	assert.deepEqual(one.sources.map((s) => s.near), [true, true, false]);

	const alone = await world(t, { ...HONEST, coinbase: refuses, bitfinex: refuses });
	const two = await alone.prices.test();
	assert.deepEqual([two.price, two.why], [null, 'few']);
	assert.deepEqual(two.sources.map((s) => s.near), [false, false, false]);
	assert.deepEqual(two.sources[1].error, { code: 'refused', status: 403 });
	assert.deepEqual([two.sources[1].price, two.sources[1].ageMs], [null, null]);

	const apart = await world(t, { ...HONEST, coinbase: refuses, bitfinex: ['51000', '51010'] });
	const three = await apart.prices.test();
	assert.deepEqual([three.price, three.why], [null, 'apart']);
	assert.deepEqual(three.sources.map((s) => s.price), ['50005', null, '51005']);
});

test('one whose answer breaks the reading of it does not take the others along', async (t) => {
	const { prices } = await world(t, { ...HONEST, kraken: (req, res) => sendJson(res, '{"error":[{"toString":1}]}') });
	const { price, why, sources } = await prices.test();
	assert.deepEqual(sources.map((s) => s.error && s.error.code), ['unreadable', null, null]);
	assert.deepEqual([price, why], ['50032.7625', null]);
});

test('an answer that grew too old while the others were waited for is not counted, and it says so', async (t) => {
	const w = await world(t, { ...HONEST, bitfinex: (req, res) => {
		// Coinbase spoke at once, of 3 seconds before; Bitfinex takes its time.
		setTimeout(() => {
			w.clock.pass(58_000);
			sendJson(res, BODY.bitfinex({ bid: '50000', ask: '50010' }));
		}, 100);
	} });
	const { price, why, sources } = await w.prices.test();
	assert.deepEqual(sources[1].error, { code: 'old', by: 61_000 });
	assert.deepEqual([sources[1].price, sources[1].near], [null, false]);
	assert.deepEqual([price, why], ['50005', null], 'Kraken and Bitfinex are left, and agree');
});

test('a second press while they are asked joins the first, a later one asks again', async (t) => {
	const { prices, tor } = await world(t, HONEST);
	const [a, b] = await Promise.all([prices.test(), prices.test()]);
	assert.equal(a, b);
	assert.equal(tor.asked.length, 3);
	await prices.test();
	assert.equal(tor.asked.length, 6);
});

test('a look asks each of them once, however often it is taken in half a minute', async (t) => {
	const { prices, tor, clock } = await world(t, HONEST);
	const [one, two] = await Promise.all([prices.look('usd'), prices.look('usd')]);
	assert.deepEqual([one.why, one.mid, one.from], [null, 50025n * 10n ** 10n, ['kraken', 'coinbase', 'bitfinex']]);
	assert.deepEqual([two, tor.asked.length], [one, 3]);
	clock.pass(29_000);
	assert.deepEqual([(await prices.look('usd')).at, tor.asked.length], [one.at, 3]);
	assert.equal((await prices.look('usdt')).why, null);
	assert.equal(tor.asked.length, 6, 'another market is another price');
	clock.pass(1000);
	await prices.look('usd');
	assert.equal(tor.asked.length, 9);
});

test('a look leaves out an exchange that wants a rest, and says that there is no price', async (t) => {
	const refuses = (req, res) => sendJson(res, 'no', { status: 429 });
	const { prices, tor, clock } = await world(t, { ...HONEST, coinbase: refuses, bitfinex: refuses });
	assert.deepEqual(await prices.look('usd'), { why: 'few' });
	const asked = tor.asked.length;
	clock.pass(30_000);
	await prices.look('usd');
	assert.equal(tor.asked.length, asked + 1);
});

test('a feed asks through the same Tor and rests with it, and its exchanges are called by their names', async (t) => {
	const refuses = (req, res) => sendJson(res, 'no', { status: 429 });
	const { prices, tor } = await world(t, { ...HONEST, bitfinex: refuses });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-index-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	await prices.look('usd');
	const feed = prices.feed({ asset: { id: 'a1'.repeat(32), worth: { dollars: '1' }, decimals: 0 }, file: path.join(dir, 'price.json') });
	const release = feed.need();
	t.after(release);
	while (!feed.state().sources[0].price) await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(tor.asked.length, 5, 'the one that wants a rest gets it');
	assert.deepEqual([prices.called(feed.state().sources.map(({ id }) => id)), prices.called(['bitfinex', 'kraken'])], [['Kraken', 'Coinbase', 'Bitfinex'], ['Kraken', 'Bitfinex']]);
});

test('without Tor it says so for each of them', async () => {
	const result = await createPrices({ torProxy: '' }).test();
	assert.deepEqual(result.sources.map((s) => s.error.code), ['no-tor', 'no-tor', 'no-tor']);
	assert.deepEqual([result.price, result.why], [null, 'few']);
});
