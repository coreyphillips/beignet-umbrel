'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The price as the wallet host takes it: how many of an asset's smallest units
 * one bitcoin buys. Exact as text, and a floating point number only at the very
 * end. Held against what the host's documentation and its published examples
 * say comes out of a rate, with the host's own arithmetic written out below.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const { marketOf, numberOf, rateOf } = require('./rate');

const price = (text, market = 'usd') => ({ mid: decimal.read(text), market });

// The host's arithmetic (ts-tap, src/rfq/math.ts) for a rate in whole units.
const MSAT_PER_BTC = 100_000_000_000n;
const unitsFor = (msat, rate) => (msat * rate) / MSAT_PER_BTC;
const msatFor = (units, rate) => (((units * 10n ** 22n) / (rate * 10n ** 11n)) * MSAT_PER_BTC) / 10n ** 11n;

/** What a floating point number is, exactly: a fraction. */
function fraction(number) {
	let n = number;
	let d = 1n;
	while (!Number.isInteger(n)) {
		n *= 2;
		d *= 2n;
	}
	return { n: BigInt(n), d };
}

test('the rates of the documentation, digit for digit', () => {
	// docs/beignet.md: one unit a sat, and "a mid of 1,000,000 units a BTC".
	assert.equal(rateOf({ worth: { sats: '1' }, decimals: 0 }), '100000000');
	assert.equal(rateOf({ worth: { sats: '100' }, decimals: 0 }), '1000000');
	// "... a spread of 1% and a carrier of 355 sat, a quote of 500 units has a
	// face of about 50,860 sat and a margin of about 505 sat"
	const rate = BigInt(numberOf('1000000'));
	const face = msatFor(500n, (rate * 990_000n) / 1_000_000n) / 1000n + 355n;
	assert.equal(face, 50_860n);
	assert.equal(face - 355n - msatFor(500n, rate) / 1000n, 505n);
});

test("the host's published examples come out of our numbers", () => {
	// tests/fixtures/rfq/math-go.json: a rate, an amount, the units it is in msat, the msat it is in units.
	const dollar = rateOf({ worth: { dollars: '1' }, decimals: 0, price: price('42000') });
	const msat = rateOf({ worth: { sats: '1' }, decimals: 3 });
	assert.deepEqual([dollar, msat], ['42000', '100000000000']);
	for (const [text, amount, units, back] of [
		[dollar, 1n, 0n, 2_380_952n],
		[dollar, 1000n, 0n, 2_380_952_380n],
		[dollar, 99_999_999_999n, 41_999n, 238_095_238_092_857_142n],
		[dollar, 100_000_000_000n, 42_000n, 238_095_238_095_238_095n],
		[msat, 9_007_199_254_740_993n, 9_007_199_254_740_993n, 9_007_199_254_740_993n]
	]) {
		const rate = BigInt(numberOf(text));
		assert.equal(unitsFor(amount, rate), units, `${amount} msat at ${text}`);
		assert.equal(msatFor(amount, rate), back, `${amount} units at ${text}`);
	}
});

test('an asset worth a number of dollars, in its smallest units', () => {
	const at = (worth, decimals, text) => rateOf({ worth: { dollars: worth }, decimals, price: price(text) });
	assert.equal(at('1', 2, '50288.485'), '5028848.5', 'cents');
	assert.equal(at('1', 6, '50288.485'), '50288485000', 'millionths');
	assert.equal(at('0.25', 0, '50288.485'), '201153.94', 'four units a dollar');
	assert.equal(at('1000', 0, '50000'), '50');
	assert.equal(at('200000', 0, '50000'), '0.25', 'one unit is worth four bitcoin');
	assert.equal(at('3', 0, '50000'), '16666.666666666666666666', 'rounded down at the 18th decimal');
	assert.equal(at('1', 18, '99999999.99999999'), '99999999999999990000000000');
});

test('an asset worth a number of sats needs no price', () => {
	assert.equal(rateOf({ worth: { sats: '0.5' }, decimals: 0 }), '200000000');
	assert.equal(rateOf({ worth: { sats: '100' }, decimals: 3 }), '1000000000');
	assert.equal(rateOf({ worth: { sats: '3' }, decimals: 0 }), '33333333.333333333333333333');
	assert.equal(rateOf({ worth: { sats: '100' }, decimals: 0, price: price('50000') }), '1000000', 'and takes no notice of one');
});

test('an asset priced in its own market is not priced at a dollar', () => {
	assert.equal(rateOf({ worth: { token: 'usdt' }, decimals: 6, price: price('50350.5', 'usdt') }), '50350500000');
	for (const [worth, market] of [
		[{ token: 'usdt' }, 'usd'],
		[{ token: 'usdt' }, 'usdc'],
		[{ dollars: '1' }, 'usdt']
	]) {
		assert.throws(() => rateOf({ worth, decimals: 6, price: price('50350.5', market) }), /market/);
	}
});

test('what an asset is worth says which market has to be asked, if any', () => {
	assert.equal(marketOf({ dollars: '1' }), 'usd');
	assert.equal(marketOf({ token: 'usdt' }), 'usdt');
	assert.equal(marketOf({ token: 'usdc' }), 'usdc');
	assert.equal(marketOf({ sats: '100' }), null);
	for (const bad of [null, undefined, {}, 'usd', { euros: '1' }, { token: 'usd' }, { token: 'dai' }, { dollars: '1', sats: '100' }]) {
		assert.throws(() => marketOf(bad), /worth/, JSON.stringify(bad));
	}
});

test('the text is rounded once, down, by less than 10^-18 of a unit', () => {
	for (const worth of ['0.01', '1', '3', '7.77', '999.99', '123456', '99999999']) {
		for (const decimals of [0, 1, 2, 6, 8, 12, 18]) {
			for (const text of ['1234.56789', '50288.485', '99999999.99999999']) {
				const rate = rateOf({ worth: { dollars: worth }, decimals, price: price(text) });
				const [whole, rest = ''] = rate.split('.');
				assert.match(rate, /^(0|[1-9]\d*)(\.\d{0,17}[1-9])?$/);
				// rate against price * 10^decimals / worth, both sides whole.
				const left = BigInt(whole + rest.padEnd(18, '0')) * decimal.read(worth);
				const right = decimal.read(text) * 10n ** BigInt(decimals + 18);
				assert.ok(left <= right && right - left < decimal.read(worth), `${worth}, ${decimals}, ${text}`);
			}
		}
	}
});

test('the last step, to a floating point number, is off by at most one part in 2^53', () => {
	let worst = 0;
	for (let n = 1; n <= 3000; n += 1) {
		const rate = rateOf({ worth: { dollars: String((n % 97) + 1) }, decimals: n % 19, price: price(`${n * 16_661}.${n}`) });
		const [whole, rest = ''] = rate.split('.');
		const exact = BigInt(whole + rest.padEnd(18, '0')); // of 10^18
		const { n: top, d: under } = fraction(numberOf(rate));
		const off = top * 10n ** 18n - exact * under;
		const parts = (off < 0n ? -off : off) * 2n ** 53n;
		assert.ok(parts <= exact * under, rate);
		worst = Math.max(worst, Number((parts * 1000n) / (exact * under)) / 1000);
	}
	assert.ok(worst > 0.9, `the bound is reached (${worst}), so it cannot be given smaller`);
});

test('a rate is read back only from its own form', () => {
	assert.equal(numberOf('5028848.5'), 5_028_848.5);
	assert.equal(numberOf('0.25'), 0.25);
	for (const bad of ['', '0', '0.0', '-5', '5e4', '1,5', ' 5', '05', '5.', '.5', 'Infinity', 'NaN', '9'.repeat(400), 5, null, undefined, ['5']]) {
		assert.equal(numberOf(bad), null, JSON.stringify(bad));
	}
});

test('what makes no rate is refused', () => {
	const good = { worth: { dollars: '1' }, decimals: 2, price: price('50000') };
	assert.equal(rateOf(good), '5000000');
	for (const [what, change] of Object.entries({
		'no price': { price: null },
		'a price of zero': { price: price('0') },
		'worth nothing': { worth: { dollars: '0' } },
		'worth less than nothing': { worth: { dollars: '-1' } },
		'worth a number, not a text': { worth: { dollars: 1 } },
		'half a decimal': { decimals: 1.5 },
		'too many decimals': { decimals: 19 },
		'negative decimals': { decimals: -1 },
		'decimals as a text': { decimals: '2' }
	})) {
		assert.throws(() => rateOf({ ...good, ...change }), Error, what);
	}
});

test('a rate too small to be exact is refused', () => {
	const huge = { worth: { dollars: '999999999' }, price: price('0.001') };
	assert.throws(() => rateOf({ ...huge, decimals: 0 }), /too much/);
	assert.equal(rateOf({ ...huge, decimals: 6 }), '0.000001000000001');
});
