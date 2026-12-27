'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What each exchange is asked, and when its answer is taken: whole, of the
 * documented form, for the market that was asked, with a bid and an ask that
 * fit together and a time that is neither old nor ahead. And that a price is
 * the same number, digit for digit, from the text of the answer on.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const limits = require('./limits');
const { SOURCES, sourcesFor, parse, readAnswer } = require('./sources');
const { BODY, handClock } = require('./stand-ins');

const source = (id) => SOURCES.find((s) => s.id === id);

/** One answer as `ask` hands it on: asked `took` ms ago, and just arrived. */
function take(id, text, { market = 'usd', took = 1000, held = 0, clock = handClock() } = {}) {
	return readAnswer(source(id), market, parse(text), { askedUp: clock.uptime() - took, held }, clock);
}
const refusal = (code, more = {}) => (e) => {
	assert.equal(e.code, code);
	for (const [key, value] of Object.entries(more)) assert.equal(e[key], value, key);
	return true;
};

test('each exchange is asked the call its documentation names, for dollars and for the two dollar tokens', () => {
	const url = (s, market) => `https://${s.host}${s.path(s.markets[market].ask)}`;
	const calls = Object.fromEntries(SOURCES.map((s) => [s.id, Object.fromEntries(Object.keys(s.markets).map((m) => [m, url(s, m)]))]));
	assert.deepEqual(calls, {
		kraken: {
			usd: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD',
			usdt: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSDT',
			usdc: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSDC'
		},
		coinbase: {
			usd: 'https://api.exchange.coinbase.com/products/BTC-USD/ticker',
			usdt: 'https://api.exchange.coinbase.com/products/BTC-USDT/ticker'
		},
		bitstamp: {
			usd: 'https://www.bitstamp.net/api/v2/ticker/btcusd/',
			usdt: 'https://www.bitstamp.net/api/v2/ticker/btcusdt/',
			usdc: 'https://www.bitstamp.net/api/v2/ticker/btcusdc/'
		},
		bitfinex: {
			usd: 'https://api-pub.bitfinex.com/v2/ticker/tBTCUSD',
			usdt: 'https://api-pub.bitfinex.com/v2/ticker/tBTCUST'
		}
	});
});

test('three are asked, two for USDC, and the one in reserve is not', () => {
	const ids = (market) => sourcesFor(market).map((s) => s.id);
	assert.deepEqual(ids('usd'), ['kraken', 'coinbase', 'bitstamp']);
	assert.deepEqual(ids('usdt'), ['kraken', 'coinbase', 'bitstamp']);
	assert.deepEqual(ids('usdc'), ['kraken', 'bitstamp']);
	assert.throws(() => sourcesFor('eur'), /in eur/);
	const alone = SOURCES.map((s) => ({ ...s, on: s.id !== 'bitstamp' }));
	assert.throws(() => sourcesFor('usdc', alone), /in usdc.*two have to agree/, 'one alone could never make a price');
});

test('a round every 30 seconds stays far inside the limit each exchange states', () => {
	// Requests a minute, from their documentation.
	const stated = { kraken: 60, coinbase: 600, bitstamp: 1000, bitfinex: 90 };
	for (const s of SOURCES) assert.ok((60_000 / limits.ROUND_MS) * 10 <= stated[s.id], s.id);
});

test('a price is read from its text and written back digit for digit', () => {
	for (const text of ['50311.74', '0.00000001', '999999999.99999999', '50267', '0', '100000.5']) {
		assert.equal(decimal.write(decimal.read(text)), text);
	}
	assert.equal(decimal.write(decimal.read('50311.74000')), '50311.74', 'zeros at the end say nothing');
	for (const text of ['', ' 1', '1 ', '-1', '+1', '1e5', '1,000', '50.288,49', '.5', '5.', '007', '0x10', 'NaN', '1234567890', '1.123456789', '١٢٣', null, undefined, 50311, 5n, ['1'], {}]) {
		assert.equal(decimal.read(text), null, `${String(text)} is no price`);
	}
});

test("the middle of bid and ask is exact, from every exchange's answer as documented", () => {
	const clock = handClock();
	const at = clock.now() - 2000;
	const mids = {
		kraken: ['50278.98000', '50297.99000', '50288.485'],
		coinbase: ['50288.98', '50288.99', '50288.985'],
		bitstamp: ['123456789.12345678', '123456789.12345679', '123456789.123456785'],
		bitfinex: ['50267.1', '50287', '50277.05']
	};
	for (const [id, [bid, ask, mid]] of Object.entries(mids)) {
		const answer = take(id, BODY[id]({ bid, ask, at }), { clock });
		assert.equal(decimal.write(answer.mid), mid, id);
	}
});

test('a number in an answer is never read as a floating point number', () => {
	// As a double this is 90071992.54740994.
	const [bid, ask] = ['90071992.54740993', '90071992.54740993'];
	assert.equal(decimal.write(take('bitfinex', BODY.bitfinex({ bid, ask })).mid), '90071992.54740993');
	assert.deepEqual(parse('{"a":[1.10,{"b":2.0}],"c":null}'), { a: ['1.10', { b: '2.0' }], c: null });
});

test('an answer is as old as its own time says, or as long ago as it was asked for', () => {
	const clock = handClock();
	const prices = { bid: '50000', ask: '50010' };
	const age = (id, at, took) => {
		const a = take(id, BODY[id]({ ...prices, at }), { clock, took });
		assert.equal(clock.now() - a.at, clock.uptime() - a.up, 'the same age by both clocks');
		return clock.now() - a.at;
	};
	assert.equal(age('kraken', 0, 1400), 1400, 'Kraken gives no time');
	assert.equal(age('bitfinex', 0, 1400), 1400, 'nor does Bitfinex');
	assert.equal(age('coinbase', clock.now() - 7300, 1400), 7300);
	assert.equal(age('bitstamp', clock.now() - 7000, 1400), 7000);
	// A little ahead is the two clocks, not the future.
	assert.equal(age('coinbase', clock.now() + 4000, 1400), 0);
	// What a cache on the way says of it counts too.
	assert.equal(clock.now() - take('kraken', BODY.kraken(prices), { clock, took: 1000, held: 25_000 }).at, 26_000);
});

test('a time is old after 60 seconds and ahead after 5, to the millisecond', () => {
	const clock = handClock();
	const prices = { bid: '50000', ask: '50010' };
	const at = (ms) => take('coinbase', BODY.coinbase({ ...prices, at: clock.now() + ms }), { clock });
	assert.ok(at(-60_000));
	assert.throws(() => at(-60_001), refusal('old', { by: 60_001 }));
	assert.ok(at(5000));
	assert.throws(() => at(5001), refusal('ahead', { by: 5001 }));
	assert.throws(() => take('kraken', BODY.kraken(prices), { clock, took: 60_001 }), refusal('old', { by: 60_001 }));
	assert.throws(() => take('kraken', BODY.kraken(prices), { clock, took: 1000, held: 59_001 }), refusal('old', { by: 60_001 }));
	const stamp = (ms) => take('bitstamp', BODY.bitstamp({ ...prices, at: clock.now() + ms }), { clock });
	assert.ok(stamp(-60_000));
	assert.throws(() => stamp(-61_000), refusal('old', { by: 61_000 }));
});

test('a time that is missing or of another form is refused, not taken for now', () => {
	const clock = handClock();
	const change = (id, edit) => {
		const body = JSON.parse(BODY[id]({ bid: '50000', ask: '50010', at: clock.now() }));
		edit(body);
		return () => take(id, JSON.stringify(body), { clock });
	};
	for (const time of [undefined, null, '', 'now', '2026-12-27', '2026-12-27 18:00:00', String(clock.now()), clock.now(), '2026-12-27T18:00:00+09:00', '2026-13-41T18:00:00Z']) {
		assert.throws(change('coinbase', (b) => (b.time = time)), refusal('unreadable'), `Coinbase, ${time}`);
	}
	for (const timestamp of [undefined, null, '', 'now', String(clock.now()), '1798394400.5', '-1']) {
		assert.throws(change('bitstamp', (b) => (b.timestamp = timestamp)), refusal('unreadable'), `Bitstamp, ${timestamp}`);
	}
	// Microseconds, as Coinbase writes them, are its form.
	assert.ok(change('coinbase', (b) => (b.time = '2026-12-27T17:59:58.123456Z'))());
});

test('bid and ask have to fit together: over zero, not crossed, at most 1% apart', () => {
	const at = handClock().now();
	const both = (bid, ask) => {
		for (const id of ['kraken', 'coinbase', 'bitstamp', 'bitfinex']) take(id, BODY[id]({ bid, ask, at }));
	};
	both('50000', '50000');
	both('50000', '50500');
	for (const [bid, ask] of [
		['50000', '50500.01'],
		['50000.01', '50000'],
		['0', '50000'],
		['0', '0'],
		['0.00', '0.00']
	]) {
		for (const id of ['kraken', 'coinbase', 'bitstamp', 'bitfinex']) {
			assert.throws(() => take(id, BODY[id]({ bid, ask, at })), refusal('bad-prices'), `${id}: ${bid} and ${ask}`);
		}
	}
});

test('an answer for another market is refused where the exchange names it', () => {
	const prices = { bid: '50000', ask: '50010', at: handClock().now() };
	assert.throws(() => take('kraken', BODY.kraken({ ...prices, market: 'XXBTZEUR' })), refusal('wrong-market'));
	assert.throws(() => take('kraken', BODY.kraken({ ...prices, market: 'XBTUSDT' })), refusal('wrong-market'), 'the token is not the dollar');
	assert.throws(() => take('kraken', BODY.kraken(prices), { market: 'usdt' }), refusal('wrong-market'), 'nor the dollar the token');
	assert.ok(take('kraken', BODY.kraken({ ...prices, market: 'XBTUSDT' }), { market: 'usdt' }));
	const two = JSON.parse(BODY.kraken(prices));
	two.result.XXBTZEUR = two.result.XXBTZUSD;
	assert.throws(() => take('kraken', JSON.stringify(two)), refusal('wrong-market'), 'two markets are not the one asked for');
	const future = JSON.parse(BODY.bitstamp(prices));
	future.market_type = 'PERPETUAL';
	assert.throws(() => take('bitstamp', JSON.stringify(future)), refusal('wrong-market'));
	delete future.market_type;
	assert.ok(take('bitstamp', JSON.stringify(future)));
});

test('anything else than the documented form is refused', () => {
	const at = handClock().now();
	const texts = [
		'null',
		'[]',
		'{}',
		'"50000"',
		'50000',
		'true',
		'{"error":[]}',
		'{"error":["EGeneral:Internal error"],"result":{}}',
		'{"error":[],"result":null}',
		'{"message":"NotFound"}',
		'["error",10020,"symbol: invalid"]',
		'{"bid":null,"ask":null}',
		`{"bid":["50000"],"ask":["50010"],"timestamp":"${Math.floor(at / 1000)}"}`,
		`{"bid":"50,000","ask":"50,010","timestamp":"${Math.floor(at / 1000)}","time":"${new Date(at).toISOString()}"}`,
		`{"bid":"5e4","ask":"5e4","timestamp":"${Math.floor(at / 1000)}","time":"${new Date(at).toISOString()}"}`,
		'[5e4,1,5e4,1]',
		'"5,5"',
		'{"0":"50000","2":"50010"}',
		'{"error":[],"result":{"XXBTZUSD":{"a":"50010","b":"50000"}}}',
		'{"error":"","result":{"XXBTZUSD":{"a":["50010"],"b":["50000"]}}}'
	];
	for (const id of ['kraken', 'coinbase', 'bitstamp', 'bitfinex']) {
		for (const text of texts) {
			assert.throws(() => take(id, text), (e) => e.code === 'unreadable' || e.code === 'wrong-market', `${id}: ${text}`);
		}
	}
});

test('"too many requests" is understood in each exchange\'s own words, with the time it names', () => {
	const now = Date.UTC(2026, 11, 27, 18);
	const busy = (id, text) => source(id).busy(parse(text), now);
	assert.deepEqual(busy('kraken', '{"error":["EAPI:Rate limit exceeded"]}'), { wait: 0 });
	assert.deepEqual(busy('kraken', '{"error":["EGeneral:Too many requests"]}'), { wait: 0 });
	assert.deepEqual(busy('kraken', `{"error":["EService: Throttled: ${now / 1000 + 90}"]}`), { wait: 90_000 });
	assert.equal(busy('kraken', '{"error":["EGeneral:Invalid arguments"]}'), null);
	assert.equal(busy('kraken', BODY.kraken({ bid: '1', ask: '1' })), null);
	assert.deepEqual(busy('bitstamp', '{"status":"error","reason":"Request rate limit exceeded","code":"400.002"}'), { wait: 0 });
	assert.equal(busy('bitstamp', '{"status":"error","reason":"Market not found.","code":"404.007"}'), null);
	assert.deepEqual(busy('bitfinex', '{"error":"ERR_RATE_LIMIT"}'), { wait: 0 });
	assert.equal(busy('bitfinex', '["error",10020,"symbol: invalid"]'), null);
	assert.equal(busy('coinbase', '{"message":"NotFound"}'), null);
	for (const s of SOURCES) for (const text of ['null', '[]', '{}', '7', '"x"', '{"error":7}', '{"error":[null,7]}']) assert.equal(s.busy(parse(text), now), null, `${s.id}: ${text}`);
});
