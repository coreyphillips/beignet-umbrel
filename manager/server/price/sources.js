'use strict';

/**
 * The exchanges asked what bitcoin is worth, and when an answer of theirs is
 * taken. This table is the only place that knows them.
 *
 *   markets   by the money the price is in: what to `ask` for and, where the
 *             answer names its market, the `key` it names.
 *   read      the answer's `bid` and `ask` as text, and `at`, its own time in
 *             milliseconds. Left out where the answer has none: then it is as
 *             old as the question.
 *   busy      whether an answer says "too many requests" in the exchange's own
 *             words.
 *
 * Their limits, as documented: Kraken one request a second, Coinbase 10 a
 * second, Bitfinex 90 a minute.
 */
const decimal = require('./decimal');
const { AHEAD_MS, ANSWER_LIVES_MS, SPREAD_THOUSANDTHS } = require('./limits');

/** Why an exchange gave no price: a `code`, and what belongs to it. */
class Refusal extends Error {
	constructor(code, more = {}) {
		super(code);
		this.code = code;
		Object.assign(this, more);
	}
}

// An item of a list, and of nothing else: a text has a first character too.
const item = (list, n) => (Array.isArray(list) ? list[n] : undefined);

const SOURCES = [
	{
		id: 'kraken',
		name: 'Kraken',
		host: 'api.kraken.com',
		path: (market) => `/0/public/Ticker?pair=${market}`,
		markets: { usd: { ask: 'XBTUSD', key: 'XXBTZUSD' }, usdt: { ask: 'XBTUSDT', key: 'XBTUSDT' } },
		read({ error, result }, { key }) {
			if (!Array.isArray(error) || error.length || !Object.keys(result).length) throw new Refusal('unreadable');
			if (Object.keys(result).join() !== key) throw new Refusal('wrong-market');
			return { bid: item(result[key].b, 0), ask: item(result[key].a, 0) };
		},
		busy: (answer) => Array.isArray(answer?.error) && answer.error.some((e) => typeof e === 'string' && /rate limit|too many|throttled/i.test(e))
	},
	{
		id: 'coinbase',
		name: 'Coinbase',
		host: 'api.exchange.coinbase.com',
		path: (market) => `/products/${market}/ticker`,
		markets: { usd: { ask: 'BTC-USD' }, usdt: { ask: 'BTC-USDT' } },
		// Its time is the last trade's, so bid and ask are as new or newer.
		read: ({ bid, ask, time }) => ({ bid, ask, at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(time) ? Date.parse(time) : NaN }),
		busy: () => false
	},
	{
		id: 'bitfinex',
		name: 'Bitfinex',
		host: 'api-pub.bitfinex.com',
		path: (market) => `/v2/ticker/${market}`,
		markets: { usd: { ask: 'tBTCUSD' }, usdt: { ask: 'tBTCUST' } },
		read: (answer) => ({ bid: item(answer, 0), ask: item(answer, 2) }),
		busy: (answer) => answer?.error === 'ERR_RATE_LIMIT'
	}
];

/** The exchanges to ask for the price in `market`: 'usd' or 'usdt'. */
function sourcesFor(market, table = SOURCES) {
	const found = table.filter((s) => Object.hasOwn(s.markets, market));
	if (found.length < 2) throw new Error(`Fewer than two exchanges have a market of bitcoin in ${market}, and two have to agree.`);
	return found;
}

/** JSON with every number left as the text it was, so none is read as a floating point number. */
const parse = (text) => JSON.parse(text, (key, value, { source }) => (typeof value === 'number' ? source : value));

/**
 * The price in an answer, `{ mid, at, up }`: the middle of bid and ask, and the
 * moment it was true by both clocks. Throws a Refusal for an answer that is not
 * whole, not of the documented form, for another market, with a bid and an ask
 * that do not fit, too old, or ahead of our clock. `askedUp` is the uptime when
 * it was asked for, `held` how long a cache on the way says it kept it.
 */
function readAnswer(source, market, answer, { askedUp, held = 0 }, clock) {
	let said;
	try {
		said = source.read(answer, source.markets[market]);
	} catch (e) {
		throw e instanceof Refusal ? e : new Refusal('unreadable');
	}
	const bid = decimal.read(said.bid);
	const ask = decimal.read(said.ask);
	if (bid === null || ask === null || Number.isNaN(said.at)) throw new Refusal('unreadable');
	if (bid === 0n || ask < bid || (ask - bid) * 1000n > bid * SPREAD_THOUSANDTHS) throw new Refusal('bad-prices');
	const [now, up] = [clock.now(), clock.uptime()];
	const age = said.at === undefined ? up - askedUp + held : now - said.at;
	if (age < -AHEAD_MS) throw new Refusal('ahead', { by: -age });
	if (age > ANSWER_LIVES_MS) throw new Refusal('old', { by: age });
	const past = Math.max(0, age);
	return { mid: (bid + ask) / 2n, at: now - past, up: up - past };
}

module.exports = { SOURCES, sourcesFor, parse, readAnswer, Refusal };
