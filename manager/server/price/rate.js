'use strict';

/**
 * What one bitcoin is worth in an asset: how many of the asset's smallest units
 * it buys. That is the rate the wallet host quotes by (ts-tap, docs/beignet.md,
 * "units per BTC").
 *
 * `worth` says what one whole unit is worth, in one of three ways:
 *   { dollars: '1' }    a number of dollars, by the price in the dollar market
 *   { token: 'usdt' }   what that token trades at, by the price in its own market
 *   { sats: '100' }     a number of sats, which needs no price
 */
const decimal = require('./decimal');

const SATS_PER_BTC = 100_000_000n;
const ONE = decimal.read('1');
const TOKENS = ['usdt', 'usdc'];
// The finest scale the host prices at.
const PLACES = 18;
// The least rate that still has 12 sure digits there: a millionth of a unit.
const FINE = 10n ** 12n;

/** The market that prices such an asset: 'usd', 'usdt' or 'usdc', or null when none is needed. */
function marketOf(worth) {
	const [kind, ...more] = Object.keys(worth || {});
	if (kind === 'dollars' && !more.length) return 'usd';
	if (kind === 'sats' && !more.length) return null;
	if (kind === 'token' && !more.length && TOKENS.includes(worth.token)) return worth.token;
	throw new Error('An asset is worth a number of dollars, a dollar token, or a number of sats.');
}

/**
 * The rate, as exact text: `decimals` is how many a whole unit has, `price` is
 * `{ mid, market }`. Rounded once, down, at the 18th decimal.
 */
function rateOf({ worth, decimals, price = null }) {
	const market = marketOf(worth);
	if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error('An asset has 0 to 18 decimals.');
	const one = worth.token ? ONE : decimal.read(worth.dollars ?? worth.sats);
	if (!one) throw new Error('What a unit is worth is a number over zero, as text.');
	if (market && !price?.mid) throw new Error('There is no price.');
	if (market && price.market !== market) throw new Error(`This asset is priced in the ${market} market, not in ${price.market}.`);
	const bitcoin = market ? price.mid : SATS_PER_BTC * ONE;
	const rate = (bitcoin * 10n ** BigInt(decimals + PLACES)) / one;
	if (rate < FINE) throw new Error('One unit is worth too much for its rate to be exact.');
	return decimal.write(rate, PLACES);
}

/**
 * The rate as the number the host asks for, or null for what is no rate. The
 * last step, and the only one in floating point: the nearest such number is at
 * most one part in 2^53 off, 1.1 in 10^16.
 */
function numberOf(text) {
	const rate = typeof text === 'string' && /^(0|[1-9]\d*)(\.\d+)?$/.test(text) ? Number(text) : 0;
	return rate > 0 && Number.isFinite(rate) ? rate : null;
}

module.exports = { marketOf, rateOf, numberOf };
