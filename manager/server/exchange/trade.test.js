'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * An asset exchange that trades, as a person meets it: the page's own requests,
 * the app and its daemon as processes of their own, three exchanges behind a
 * Tor, and the price on its way by the real file and the real loader. The rules
 * themselves are held to in offer.test.js, where time is in the test's hand.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { termsOf } = require('./amounts');
const { SPENDING, code, withExchange } = require('../fixtures/exchange-box');
const { until } = require('../fixtures/stand-in');
const { WALLETS } = require('../fixtures/stand-in-trade');
const { BODY, TABLE, sendJson, standInExchange, standInTor } = require('../price/stand-ins');

const ASSET = 'a1'.repeat(32);
const UNIT = { name: 'A dollar', ticker: 'USDX', decimals: 2, source: 'issuer' };
const FORM = { assetId: ASSET, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '200000', most: '400000' };
const ROUND = 150;

/** An app whose exchange has bitcoin and units for a wallet, and three exchanges that say what `says` has for them. */
async function ready(t, { greedy = false } = {}) {
	const tor = await standInTor();
	t.after(tor.close);
	const says = { kraken: '100000', coinbase: '100000', bitfinex: '100000' };
	for (const { id, host } of TABLE) {
		const one = await standInExchange((req, res) => (says[id] ? sendJson(res, BODY[id]({ bid: says[id], ask: says[id], at: Date.now() })) : res.destroy()));
		t.after(one.close);
		tor.places[host] = one.port;
	}
	const app = await withExchange(t, { ids: [SPENDING], prices: { ROUND_MS: ROUND, HOLD_MS: 1500, PAUSE_MS: 100, LONGEST_PAUSE_MS: 200 }, env: { TOR_PROXY_IP: '127.0.0.1', TOR_PROXY_PORT: String(tor.port) } });
	const { own, world, id, ask } = app;
	const wallets = async (body) => (await (await fetch(`http://127.0.0.1:${own.records()[0].port}${WALLETS.split(' ')[1]}`, { method: 'POST', body: JSON.stringify(body) })).json()).result;
	world.change((now) => { now.coins[id] = Array.from({ length: 9 }, (_, i) => ({ txid: String(i).repeat(64), vout: 0, valueSats: 200000, height: 90, frozen: false })); });
	assert.equal((await ask('POST', '/wallets', { wallets: 1, sats: 200000 })).status, 200);
	await wallets({ stock: { [ASSET]: { unit: UNIT, pieces: ['50000', '50001'], wallets: [] } }, greedy });
	Object.assign(app, {
		tor, says, wallets,
		record: () => own.records()[0],
		module: () => app.module.last = app.daemon('GET', '/x/assets/primary'),
		daemon: async (method, route) => (await (await fetch(`http://127.0.0.1:${own.records()[0].port}${route}`, { method })).json()).result,
		state: async () => (await app.look()).trading.state,
		reach: (state) => until(async () => (await app.state()) === state, state).catch(async (err) => { throw new Error(`${err.message}, and it is ${JSON.stringify(await app.look())}`); }),
		/** The press on the form, with what it shows. */
		press: async (form = {}, more = {}) => {
			const given = { ...FORM, ...form };
			const { body: { result } } = await ask('POST', '/offer/numbers', given);
			return ask('PUT', '/offer', { ...given, shown: { units: result.numbers?.units, revision: result.revision }, ...more });
		},
		price: async (dollars) => ask('PUT', '/offer/price', { dollars, sure: true, revision: app.record().offer.revision })
	});
	return app;
}

test('from the form to a trade, and from both stops back again', async (t) => {
	const { ask, daemon, look, press, price, reach, record, says, tor, wallets, cut, again } = await ready(t);
	assert.equal(tor.asked.length, 0, 'nobody is asked before somebody types something');
	const typed = await until(async () => {
		const { result } = (await ask('POST', '/offer/numbers', FORM)).body;
		return !result.problem && result;
	}, 'the numbers of the form');
	assert.deepEqual([typed.numbers.units, typed.risks.wrongSats, typed.risks.hardSats, typed.price.dollars], ['19800', 40000, 440000, '100000']);
	assert.equal((await press()).status, 200);
	await reach('trades');
	const [{ offer }] = (await daemon('GET', '/x/assets/primary')).assets;
	assert.deepEqual(offer, termsOf(record().offer));

	// What a wallet gets for its bitcoin is the price of the three less a hundredth, to the last digit that a number has.
	const sold = await wallets({ quote: ['out', '19800'] });
	assert.equal(sold.rate, 10000000 * 0.99);
	assert.equal((await wallets({ take: sold.id })).sats, 200000);
	const { today } = await look();
	assert.deepEqual([today.out.usedSats, today.out.leftSats, today.in.usedSats], [200000, 200000, 0]);

	const quotes = () => wallets({ quote: ['in', '1'] });
	says.kraken = '61000';
	await until(async () => (await look()).price.sources.find(({ name }) => name === 'Kraken').price === '61000', 'the one that lies');
	assert.equal((await quotes()).price.rate, 10000000, 'one that lies changes nothing');
	says.coinbase = '61000';
	await until(async () => (await quotes()) === 'PRICE_MISSING', 'no price while two of them jump together');
	assert.equal((await look()).price.why, 'waits');
	Object.assign(says, { kraken: '100000', bitfinex: '130000' });
	await until(async () => (await look()).price.why === 'apart', 'the three to disagree');
	assert.match((await look()).warnings[0].message, /^No price since \{\{\d+\}\}: the exchanges do not agree: Kraken says 100,000, Coinbase says 61,000 and Bitfinex says 130,000\. No wallet can trade, pay or change back\.$/);
	assert.equal(await quotes(), 'PRICE_MISSING');

	assert.equal((await price('99000.50')).status, 200);
	await until(async () => (await quotes()).price?.rate === 9900050, 'the price that was typed');
	assert.deepEqual([(await look()).price.typed, (await look()).trading.state], [true, 'trades']);
	Object.assign(says, { coinbase: '100000', bitfinex: '100000' });
	assert.equal((await price(null)).status, 200);
	await until(async () => (await quotes()).price?.rate === 10000000, 'the price of the exchanges');

	// Both stops, also over the end of the app and of its daemon.
	assert.equal((await ask('POST', '/offer/selling', { selling: false })).status, 200);
	await reach('buys');
	assert.deepEqual([await wallets({ quote: ['out', '1'] }), (await quotes()).units], ['LIMIT', '1']);
	assert.equal((await ask('POST', '/trading/stop')).body.result.trading.state, 'stopped');
	assert.equal(await quotes(), 'PRIMARY_STOPPED');
	await cut();
	await again();
	await reach('stopped');
	assert.equal(await quotes(), 'PRIMARY_STOPPED');
	assert.equal((await ask('POST', '/trading/start')).status, 200);
	await reach('buys');
	assert.equal(await wallets({ quote: ['out', '1'] }), 'LIMIT', 'the other stop still holds');
	assert.equal((await ask('POST', '/offer/selling', { selling: true })).status, 200);
	await reach('trades');
	assert.deepEqual(code(await ask('POST', '/offer/selling', { selling: 'no' })), [400, 'BAD_SELLING']);
	assert.deepEqual(code(await ask('PUT', '/offer', { ...FORM, earn: '0,5' })), [409, 'BAD_EARN']);
});

test('whatever is pressed, the power can go at every write and at every question', { concurrency: 3 }, async (t) => {
	// Wallets take all that they can get, all the time.
	const PRESSES = {
		'the first offer': { press: ({ press }) => press(), first: true },
		'another offer': { press: ({ press, record }) => press({ most: String((record().offer.mostSats % 100000) + 500000 + (record().offer.revision % 2) * 1000) }), changes: ({ offer }) => offer.revision },
		'a typed price': { press: ({ price, record }) => price(record().offer.typed ? null : '100100'), changes: ({ offer }) => !!offer.typed },
		'stop selling': { press: ({ ask }) => ask('POST', '/offer/selling', { selling: false }), changes: ({ offer }) => offer.selling, back: ({ ask }) => ask('POST', '/offer/selling', { selling: true }), asks: 'offers' },
		'stop everything': { press: ({ ask }) => ask('POST', '/trading/stop'), changes: ({ stoppedAt }) => !!stoppedAt, back: ({ ask }) => ask('POST', '/trading/start'), asks: 'stop' },
		'start again': { press: ({ ask }) => ask('POST', '/trading/start'), changes: ({ stoppedAt }) => !!stoppedAt, back: ({ ask }) => ask('POST', '/trading/stop'), asks: 'resume' }
	};
	const MOST = 502000;
	for (const [name, { press, first, changes, back, asks = 'offers' }] of Object.entries(PRESSES)) {
		t.test(name, async (t) => {
			const app = await ready(t, { greedy: true });
			const { cut, again, record, daemon, look } = app;
			await until(async () => !(await app.ask('POST', '/offer/numbers', FORM)).body.result.problem, 'a price');
			if (!first) assert.equal((await app.press()).status, 200);
			/** What the module holds and what the record says are the same, and so is what the page says. */
			const settled = () => until(async () => {
				const { offer, stoppedAt } = record();
				const [{ stopped, assets }, { trading }] = [await daemon('GET', '/x/assets/primary'), await look()];
				const held = assets.filter((one) => one.offer).map((one) => one.offer);
				if (!isDeepStrictEqual(held, offer ? [termsOf(offer)] : []) || (stoppedAt && stopped === null)) return false;
				// Wallets that take all they can get use up either side now and then.
				const says = stopped !== null ? ['stopped'] : !offer ? ['none'] : offer.selling ? ['trades', 'sells', 'buys', 'used-up'] : ['buys', 'used-up'];
				return says.includes(trading.state) && trading.state;
			}, 'both sides to agree').catch(async (err) => { throw new Error(`${err.message}: ${JSON.stringify([record(), await look(), await daemon('GET', '/x/assets/primary')])}`); });
			await settled();
			if (name === 'start again') await back(app);
			const ends = [{ save: 1 }, { save: 2 }, { ask: `POST /x/assets/primary/${asks}` }].flatMap((stop) => [stop, { ...stop, after: true }]);
			for (const stop of ends) {
				const at = `${name} ${JSON.stringify(stop)}`;
				await cut();
				await again(stop).catch(() => {});
				const before = changes?.(record());
				// An app that has ended at its start is one more way to end.
				const said = await press(app).catch(() => null);
				await cut();
				await again();
				const now = await settled();
				if (said?.status === 200 && changes) assert.notEqual(changes(record()), before, `${at}: what was answered is so`);
				if (said?.status === 200 && name === 'stop everything') assert.equal(now, 'stopped', at);
				if (back && changes(record()) !== before) {
					assert.equal((await back(app)).status, 200, at);
					await settled();
				}
				if (first && !record().offer) continue;
			}
			// Whatever ended when: nobody has sold or bought more in a day than what was typed.
			const { trades } = JSON.parse(require('node:fs').readFileSync(require('node:path').join(app.own.standIn.root, 'notes', app.id, 'trade.json'), 'utf8'));
			assert.ok(trades.length > 1, 'and there was something to take');
			for (const side of ['out', 'in']) {
				const days = Map.groupBy(trades.filter((one) => one.side === side), ({ day }) => day);
				for (const [day, all] of days) assert.ok(all.reduce((sum, { sats }) => sum + sats, 0) <= MOST + 1, `${name}, ${side}, ${day}: ${all.reduce((sum, { sats }) => sum + sats, 0)}`);
			}
		});
	}
});
