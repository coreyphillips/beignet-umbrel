'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * From what the owner types to what the module gets: each number read or
 * refused, turned into units by whole numbers alone, and held to "most a day"
 * through days in which the price does what it likes. The sums that they are
 * held against are worked out here in another way: as fractions, rounded once.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const amounts = require('./amounts');
const { rateOf } = require('../price/rate');
const { dice } = require('../price/stand-ins');

const { NOTHING, bidOf, capOf, dayAfter, dayAnew, leastDaySats, leastEarnPpm, numbersOf, raiseTo, readDollars, readPercent, readSats, readWorth, risksOf, satsFor, termsOf, tradedSats, unitsFor } = amounts;
const ID = 'ab'.repeat(32);
const MOST_UNITS = 2n ** 64n - 1n;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

test('sats are whole, with digits or with commas in groups of three, and nothing else is guessed at', () => {
	for (const [text, sats] of [['200000', 200000], ['200,000', 200000], [' 1,000,000 ', 1000000], ['7', 7], ['007', null], ['0', 0], ['2100000000000000', 2100000000000000]]) assert.equal(readSats(text), sats, text);
	for (const text of ['', ' ', '200.000', '200,00', '1,5', '2e5', '+5', '-5', '200 000', '1,0000', ',100', '100,', '0x10', '1,000,00', '12,34,567', '0,100', '٢٠٠', '2100000000000001', '9'.repeat(20), 200000, null, undefined])
		assert.equal(readSats(text), null, String(text));
});

test('a percentage has a point and at most two places', () => {
	for (const [text, ppm] of [['1', 10000], ['1.25', 12500], ['0.5', 5000], ['0.71', 7100], [' 10 ', 100000], ['2.0', 20000], ['0', 0], ['100', 1000000]]) assert.equal(readPercent(text), ppm, text);
	for (const text of ['', '1,25', '1,5', '1.255', '.5', '5.', '1%', '1e1', '-1', '01', '1000', '9'.repeat(20), 1, null]) assert.equal(readPercent(text), null, String(text));
});

test('dollars have a point for the cents alone, and what a unit is worth is not taken where its point could be a comma', () => {
	for (const [text, dollars] of [['100000', '100000'], ['100,000.50', '100000.50'], ['100,000', '100000'], ['0.5', '0.5'], ['1.25', '1.25']]) assert.equal(readDollars(text), dollars, text);
	for (const text of ['', '100.000', '1,5', '100,00', '100000.555', '1e5', '-1', '$5', '1 000', '1.000.000', '0', '0.00', '1000000000', '9'.repeat(20), 5, null]) assert.equal(readDollars(text), null, String(text));
	for (const [text, worth] of [['1', '1'], ['1.25', '1.25'], ['0.001', '0.001'], ['0.00000001', '0.00000001'], ['1500', '1500'], ['12.3456', '12.3456']]) assert.equal(readWorth(text), worth, text);
	for (const text of ['', '1,5', '1,500', '1.500', '200.000', '0.123456789', '0', '0.0', '1e3', '-1', '.5', '1.', '1000000000', 1, null]) assert.equal(readWorth(text), null, String(text));
});

/** What `sats` buy at the bid, as one fraction that is rounded once. `price` in cents, `worth` in 10^-8 of a dollar, or of a sat. */
const wanted = ({ sats, cents, worth, inSats, decimals, ppm }) => {
	const bitcoin = inSats ? 100_000_000n * 100n : cents;
	return (BigInt(sats) * bitcoin * 10n ** BigInt(decimals) * (1_000_000n - BigInt(ppm)) * 10n ** 8n) / (100n * worth * 1_000_000n * 100_000_000n);
};
const text = (value, places) => {
	const digits = String(value).padStart(places + 1, '0');
	return `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, '');
};

test('units are what whole numbers say, never more, over prices from a cent to ten million dollars and 0 to 18 places', () => {
	const { between, pick, chance } = dice(20261230);
	let exact = 0;
	for (let i = 0; i < 20000; i++) {
		const decimals = Math.floor(between(0, 19));
		const cents = BigInt(Math.floor(10 ** between(0, 9)));
		const inSats = chance(0.2);
		const worth = BigInt(Math.floor(10 ** between(inSats ? 4 : 2, 11)));
		const ppm = 100 * Math.floor(between(50, 1001));
		const sats = pick([100000, 200000, Math.floor(10 ** between(5, 9)), 1000000000]);
		const given = `${sats} sats, ${cents} cents, a unit of ${worth}, ${decimals} places, ${ppm} ppm, seed step ${i}`;
		let rate;
		try {
			rate = rateOf({ worth: { [inSats ? 'sats' : 'dollars']: text(worth, 8) }, decimals, price: inSats ? null : { mid: cents * 10n ** 8n, market: 'usd' } });
		} catch (e) {
			assert.match(e.message, /too much/, given);
			continue;
		}
		const bid = bidOf(rate, ppm);
		const units = unitsFor(sats, bid);
		const own = wanted({ sats, cents, worth, inSats, decimals, ppm });
		// The rate has 18 places, so a sum that comes out even can fall one unit short, or a billionth part.
		const short = own - units;
		assert.ok(short >= 0n && short <= 1n + own / 10n ** 9n, `${given}: ${units}, not ${own}`);
		if (!short) exact++;
		// And back: what they cost is never told as less than it was.
		if (units) {
			const cost = satsFor(units, bid);
			assert.ok(cost <= sats && unitsFor(cost, bid) >= units, given);
			assert.ok(cost === 0 || unitsFor(cost - 1, bid) < units, given);
		}
	}
	assert.ok(exact > 10000, `only ${exact} came out the same`);
});

/** An offer as the record has it, over `bid`. */
const offered = (more = {}, bid = bidOf('10000000', 10000)) => ({ assetId: ID, earnPpm: 10000, largestSats: 200000, mostSats: 400000, selling: true, bid: String(bid),
	day: { day: '2026-12-30', first: String(bid), lowest: String(bid), before: NOTHING }, ...more });

test('what is posted for the first numbers, and what "Stop selling" leaves of it', () => {
	assert.deepEqual(termsOf(offered()), { assetId: ID, spreadPpm: 10000, dailyUnits: { out: '39600', in: '39600' }, maxUnitsOut: '21780', maxUnitsIn: '39600', room: { sharePpm: 500000, maxUnits: '10890' } });
	assert.deepEqual(termsOf(offered({ selling: false })), { ...termsOf(offered()), maxUnitsOut: '0' });
});

test('with the largest wallet that the network lets in, only the day bounds what one channel can be for', () => {
	const limits = { leastSats: 100000, mostSats: 1000000 };
	const top = offered({ largestSats: 1000000, mostSats: 2000000 });
	const { maxUnitsOut: own, ...rest } = termsOf(top);
	assert.deepEqual([own, rest.dailyUnits.out, rest.room.maxUnits], ['108900', '198000', '54450']);
	assert.deepEqual(termsOf(top, limits), { ...rest, maxUnitsOut: '198000' }, 'and nothing else is another');
	assert.deepEqual(termsOf({ ...top, selling: false }, limits), { ...rest, maxUnitsOut: '0' });
	// A smaller one that was typed stays the bound, as it is where the network limits nothing.
	const below = offered({ largestSats: 999999, mostSats: 2000000 });
	assert.deepEqual(termsOf(below, limits), termsOf(below));
	assert.deepEqual(termsOf(top, null), termsOf(top));
	assert.equal(termsOf(offered({ largestSats: 3000000, mostSats: 6000000 }), limits).maxUnitsOut, '594000', 'also one from before there were limits');
});

test('of any typed numbers no limit comes to more than was typed, and the module can read all of them', () => {
	const { between, chance } = dice(7);
	for (let i = 0; i < 5000; i++) {
		const rate = text(BigInt(Math.floor(10 ** between(0, 15))) * 10n ** BigInt(Math.floor(between(0, 20))) + 1n, 18);
		const earnPpm = 100 * Math.floor(between(50, 1001));
		const largestSats = Math.floor(10 ** between(5, 9));
		const mostSats = Math.ceil(largestSats * between(1.65, 10));
		const bid = bidOf(rate, earnPpm);
		const terms = termsOf(offered({ earnPpm, largestSats, mostSats, selling: chance(0.8) }, bid));
		const own = (sats, part = 10n) => {
			const units = (BigInt(sats) * part * bid) / (10n * 10n ** 26n);
			return units > MOST_UNITS ? MOST_UNITS : units;
		};
		for (const units of [terms.maxUnitsOut, terms.maxUnitsIn, terms.dailyUnits.out, terms.dailyUnits.in, terms.room.maxUnits]) {
			assert.match(units, /^(0|[1-9]\d{0,19})$/);
			assert.ok(BigInt(units) <= MOST_UNITS);
		}
		assert.deepEqual([terms.dailyUnits.out, terms.dailyUnits.in, terms.maxUnitsIn], Array(3).fill(String(own(mostSats))), rate);
		assert.ok(['0', String(own(largestSats, 11n))].includes(terms.maxUnitsOut), rate);
		assert.equal(terms.room.maxUnits, String(own(largestSats, 11n) / 2n), rate);
	}
});

test('what a form comes to, for each of the numbers that were worked out before', () => {
	const rows = [
		[330000, 1, 1, 30000, 9],
		[400000, 2, 1, 100000, 25],
		[600000, 3, 2, 300000, 50],
		[1000000, 5, 3, 700000, 70]
	];
	for (const [mostSats, there, back, spareSats, fallPercent] of rows) {
		const { units, earnSats, unitSats, dayUnits, ...rest } = numbersOf({ rate: '10000000', decimals: 2, earnPpm: 10000, largestSats: 200000, mostSats });
		assert.deepEqual([units, earnSats, unitSats, dayUnits], ['19800', 2000, '1000', String(mostSats * 0.099)]);
		assert.deepEqual(rest, { there, back, spareSats, fallPercent });
	}
	const { unitSats } = numbersOf({ rate: rateOf({ worth: { dollars: '0.0001' }, decimals: 0, price: { mid: 100000n * 10n ** 10n, market: 'usd' } }), decimals: 0, earnPpm: 10000, largestSats: 200000, mostSats: 400000 });
	assert.equal(unitSats, '0.1', 'also of a unit that is worth less than a sat');
	assert.equal(numbersOf({ rate: '10000000', decimals: 2, earnPpm: 10000, largestSats: 200001, mostSats: 400000 }).spareSats, 99998, 'no half sats');
});

test('what a wrong number costs in a day is what is said of it, also where payments in parts eat up all that is earned', () => {
	assert.deepEqual(risksOf(400000), { wrongSats: 40000, hardSats: 440000, worthSats: 44445, twiceSats: 400000, tenfoldSats: 3600000 });
	assert.deepEqual([risksOf(330001).wrongSats, risksOf(330001).worthSats], [33001, 36667], 'and never less');
	const { worthSats, twiceSats, tenfoldSats } = risksOf(400000);
	const at = (sats) => bidOf(rateOf({ worth: { sats: String(sats) }, decimals: 2, price: null }), 0);
	// A unit is worth 1,000 sats, and this was typed. A price of bitcoin that is so many times too high sells as many units.
	for (const [typed, most] of [[900, worthSats], [500, twiceSats], [100, tenfoldSats]]) {
		const gone = satsFor(unitsFor(400000, at(typed)), at(1000)) - 400000;
		assert.ok(gone <= most && gone > most * 0.999, `${typed}: ${gone}, and ${most} is said`);
	}
});

test('the least that can be earned and the least a day are those that keep a wallet from being locked in', () => {
	// 355 sats go along with a part: half the largest wallet in two of them.
	for (const [largest, ppm] of [[100000, 7100], [200000, 5000], [142000, 5000], [140000, 5100], [1000000, 5000]]) assert.equal(leastEarnPpm(largest), ppm, String(largest));
	for (const [largest, least] of [[200000, 330000], [100000, 165000], [100001, 165002]]) assert.equal(leastDaySats(largest), least);
});

const dayOf = (at) => new Date(at).toISOString().slice(0, 10);

test('a raise goes to where the wallet fits and the day is not nearly used up, in steps of 10,000 sats, and never below what was typed', () => {
	const raise = (usedSats, needSats, more) => raiseTo({ largestSats: 200000, mostSats: 400000, usedSats, needSats, ...more });
	assert.equal(raise(0, 0), 400000);
	assert.equal(raise(0, 0, { mostSats: 400001 }), 400001, 'what is enough stays as it was typed');
	assert.equal(raise(350000, 0), 490000);
	assert.equal(raise(350001, 0), 500000);
	assert.equal(raise(100000, 300000), 430000);
	assert.equal(raise(0, 0, { mostSats: 1 }), leastDaySats(200000));
	for (let used = 0; used < 3e6; used += 7919) {
		const to = raise(used, 300000);
		assert.ok(to >= used + 300000 && (to - used) * 5 > to, 'and what warns of it has ended');
	}
});

test('the cap falls with the lowest price of a day and rises with none', () => {
	const start = dayAnew(null, { day: '2026-12-30', bid: 1000n * 10n ** 26n, used: { out: '0', in: '0' }, quoted: { out: '0', in: '0' } });
	const offer = (day) => ({ mostSats: 400000, day });
	const after = (kept, day, bid, recent = []) => dayAfter(kept, { day, bid: BigInt(bid) * 10n ** 26n, recent: recent.map((one) => BigInt(one) * 10n ** 26n) });
	const cap = (day) => Number(capOf(offer(day), 'out')) / 400e6;
	assert.equal(capOf(offer(start), 'out'), capOf(offer(start), 'in'));
	let day = after(start, '2026-12-30', 1000);
	assert.equal(day, start, 'nothing new is nothing to write down');
	day = after(day, '2026-12-30', 5000);
	assert.equal(cap(day), 1, 'ten times the price sells no unit more');
	day = after(day, '2026-12-30', 500);
	assert.equal(cap(day), 0.5);
	day = after(day, '2026-12-30', 1000);
	assert.equal(cap(day), 0.5, 'and stays there');
	assert.equal(cap(after(day, '2026-12-29', 1000)), 0.5, 'also when the clock is set back');
	assert.equal(cap(after(day, '2026-12-31', 1000)), 1, 'a new day goes by its own prices');
	assert.equal(cap(after(day, '2026-12-31', 1000, [900, 950])), 0.9, 'and by those that quotes can still be out on');
	assert.equal(cap(after(day, '2026-12-31', 9000)), 1.1, 'at most a tenth over where the day before began');
	for (const later of ['2027-01-02', '2027-01-29', '2099-01-01']) assert.equal(cap(after(day, later, 9000)), 1.1, `also after a stop, ${later}: nobody has looked meanwhile`);
	assert.equal(cap(after(after(day, '2026-12-31', 9000), '2027-01-01', 9000)).toFixed(2), '1.21', 'and no lie grows faster');
	assert.equal(cap(after(after(day, '2026-12-31', 1000, [100]), '2027-01-01', 1000)), 1, 'a day begins where its first price was, not where its lowest is');
});

/**
 * Days in which the price goes where it likes, with quotes that live ten
 * minutes on a price that is up to two old, taken or not, over midnight too.
 * Gives the most sats that any day traded each way, in parts of what was typed.
 * With `presses` the owner types other numbers now and then, and another worth.
 */
function wildDays(seed, { presses = false } = {}) {
	const { between, chance, pick } = dice(seed);
	const begin = Date.UTC(2026, 11, 30, Math.floor(between(0, 24)));
	let mid = 10 ** between(4, 12);
	let worth = 1;
	let offer = null;
	let prices = [];
	let quotes = [];
	const used = new Map();
	const traded = new Map();
	const usedOn = (day) => used.get(day) ?? { out: 0n, in: 0n };
	const quoted = (side) => quotes.filter((one) => one.side === side).reduce((sum, { units }) => sum + units, 0n);
	let most = 0;
	let pressed = 0;
	for (let at = begin; at < begin + 3 * DAY; at += MINUTE / 2) {
		mid *= Math.exp(between(-1, 1) * pick([0.0005, 0.002, chance(0.01) ? 0.4 : 0]));
		if (presses && chance(0.001)) worth *= pick([0.1, 10, 1.5]);
		const bid = bidOf((mid / worth).toFixed(6), 10000);
		const day = dayOf(at);
		const since = (minutes) => prices.filter((one) => at - one.at <= minutes * MINUTE);
		if (!offer || offer.worth !== worth || (presses && chance(0.002))) {
			const { out, in: back } = usedOn(day);
			pressed++;
			offer = { ...offered({ worth, mostSats: presses ? pick([330000, 400000, 1000000, 5000000]) : 400000 }, bid),
				day: dayAnew(offer?.day ?? null, { day, bid, used: { out: String(out), in: String(back) }, quoted: { out: String(quoted('out')), in: String(quoted('in')) } }) };
		}
		offer = { ...offer, day: dayAfter(offer.day, { day, bid, recent: since(15).map((one) => one.bid) }), bid: String(bid) };
		prices = [...since(15), { at, bid, pressed }];
		const { dailyUnits } = termsOf(offer);
		quotes = quotes.filter((one) => at - one.at <= 10 * MINUTE);
		for (const quote of quotes.filter(() => chance(0.2))) {
			quotes = quotes.filter((one) => one !== quote);
			const count = usedOn(day);
			used.set(day, { ...count, [quote.side]: count[quote.side] + quote.units });
			const all = traded.get(day) ?? { out: 0, in: 0 };
			// What it buys costs it fewer sats than this, so this is the most.
			const sum = { ...all, [quote.side]: all[quote.side] + Number((quote.units * 10n ** 29n) / quote.bid) / 1000 };
			traded.set(day, sum);
			// What was traded before the owner typed less cannot be taken back.
			if (quote.pressed === pressed) most = Math.max(most, sum[quote.side] / offer.mostSats);
		}
		for (const side of ['out', 'in']) {
			if (!chance(0.3)) continue;
			const free = BigInt(dailyUnits[side]) - usedOn(day)[side] - quoted(side);
			const units = free < 1n ? 0n : chance(0.5) ? free : (free * BigInt(Math.floor(between(1, 1000)))) / 1000n;
			if (units > 0n) quotes.push({ at, side, units, bid: pick(since(2).filter((one) => one.pressed === pressed)).bid, pressed });
		}
	}
	return most;
}

test('over days in which the price does what it likes no more is traded than was typed, on either side', () => {
	let most = 0;
	for (let seed = 1; seed <= 120; seed++) most = Math.max(most, wildDays(seed));
	assert.ok(most <= 1.000001, `${most} of what was typed`);
	assert.ok(most > 0.99, `it was never near it: ${most}`);
});

test('nor when the owner types other numbers or another worth in the middle of a day', () => {
	let most = 0;
	for (let seed = 1; seed <= 120; seed++) most = Math.max(most, wildDays(seed, { presses: true }));
	assert.ok(most <= 1.000001, `${most} of what was typed`);
	assert.ok(most > 0.99, `it was never near it: ${most}`);
});

test('from a press on, a day goes by the price that was shown with it, and what was traded before counts in sats', () => {
	// So many units for a sat.
	const bid = (units) => BigInt(units) * 10n ** 26n;
	const press = (kept, units, { out = 0, quoted = 0 } = {}) => dayAnew(kept, { day: '2026-12-30', bid: bid(units),
		used: { out: String(out), in: '0' }, quoted: { out: String(quoted), in: '0' } });
	const cap = (day, mostSats = 400000) => Number(capOf({ mostSats, day }, 'out'));
	const first = press(null, 1000);
	assert.deepEqual([cap(first), first.before], [400e6, NOTHING]);
	assert.equal(cap(press(first, 10000)), 4000e6, 'a worth that was ten times too high is mended at once');
	assert.equal(cap(dayAfter(press(first, 1000), { day: '2026-12-31', bid: bid(5000), recent: [] })), 440e6);
	// 10,000 of the 400,000 sats are used.
	const sold = { out: 10e6 };
	for (const units of [10000, 100]) {
		const day = press(first, units, sold);
		assert.deepEqual([day.before.out, cap(day)], [{ units: '10000000', sats: 10000, openUnits: '0', openSats: 0 }, 10e6 + 390000 * units]);
	}
	// A quote of 5,000 sats is out. It can be taken at the old price, or lapse: whichever is worse counts, also when the price moves on.
	const [up, down] = [10000, 100].map((units) => press(first, units, { ...sold, quoted: 5e6 }));
	for (const day of [up, down]) assert.deepEqual(day.before.out, { units: '10000000', sats: 10000, openUnits: '5000000', openSats: 5000 });
	const worse = (units) => 10e6 + Math.min(390000 * units, 5e6 + 385000 * units);
	const to = (day, units) => dayAfter(day, { day: day.day, bid: bid(units), recent: [] });
	assert.deepEqual([up, down, to(up, 1000), to(up, 500), to(down, 50)].map((day) => cap(day)), [10000, 100, 1000, 500, 50].map(worse));
	const twice = press(press(first, 10000, sold), 1000, { out: 30e6 });
	assert.deepEqual(twice.before.out, { units: '30000000', sats: 12000, openUnits: '0', openSats: 0 }, 'each part of the day at its own price');
	assert.equal(cap(twice, 13000), 31e6);
	for (const less of [12000, 11000, 1]) assert.ok(cap(twice, less) >= 1 && cap(twice, less) <= 30e6, 'and where more is used than is typed now, nothing more is traded');
	assert.deepEqual([tradedSats(up, 'out', '10000000'), tradedSats(up, 'out', '15000000'), tradedSats(up, 'out', '25000000'), tradedSats(up, 'out', '5000000')], [10000, 15000, 16000, 5000]);
	const next = dayAnew(first, { day: '2026-12-31', bid: bid(2000), used: { out: '3000000', in: '0' }, quoted: { out: '0', in: '0' } });
	assert.deepEqual(next.before.out, { units: '3000000', sats: 3000, openUnits: '0', openSats: 0 }, 'on a day that has no price of its own yet, by the last one');
});

test('of quotes from between presses the dearest can be the one that is taken, and that is how it counts', () => {
	const press = (kept, bid, used, quoted) => dayAnew(kept, { day: '2026-12-30', bid, used: { out: String(used), in: '0' }, quoted: { out: String(quoted), in: '0' } });
	const unitsPerSat = (units) => BigInt(units) * 10n ** 26n;
	// One of 100,000 sats at 1,000 units for a sat, then one of 90,000 at 1,040. At the last press both are out, or the first one is taken.
	const [dear, cheap] = [100000 * 1000, 90000 * 1040];
	const out = press(press(press(null, unitsPerSat(1000), 0, 0), unitsPerSat(1040), 0, dear), unitsPerSat(1080), 0, dear + cheap);
	const taken = press(out, unitsPerSat(1080), dear, cheap);
	assert.deepEqual([tradedSats(out, 'out', dear), taken.before.out.sats], [100000, 100000]);
	for (const day of [out, taken]) {
		const both = tradedSats(day, 'out', dear + cheap);
		assert.ok(both >= 190000 && both < 195000, `${both}`);
	}
	// A single unit that is worth 1,010.1 sats comes to no less after the price has fallen to half of that.
	const coarse = 10n ** 27n / 10101n;
	assert.equal(tradedSats(press(press(null, coarse, 0, 0), 2n * coarse, 1, 1), 'out', 2), 2021);

	// Six presses at any prices, with quotes from before each that are taken, lapse or stay out, and in the end all that is left.
	const { between, chance } = dice(11);
	const sum = (quotes) => quotes.reduce((all, { units }) => all + units, 0n);
	let most = 0;
	for (let round = 0; round < 3000; round++) {
		let [day, quotes, units, sats] = [null, [], 0n, 0];
		const lapse = (which) => { quotes = quotes.filter((one) => !which(one)); };
		const take = (which) => {
			const those = quotes.filter(which);
			units += sum(those);
			sats += those.reduce((all, one) => all + Number((one.units * 10n ** 29n) / one.bid) / 1000, 0);
			quotes = quotes.filter((one) => !those.includes(one));
		};
		for (let left = 5; left >= 0; left--) {
			const bid = unitsPerSat(Math.floor(between(500, 2000)));
			day = press(day, bid, units, sum(quotes));
			if (!left) lapse(() => chance(0.5));
			const free = () => capOf({ mostSats: 400000, day }, 'out') - units - sum(quotes);
			for (const part of left ? [between(0, 1), between(0, 1)] : [1]) if (free() > 0n) quotes.push({ units: (free() * BigInt(Math.ceil(part * 1000))) / 1000n, bid });
			take(() => !left || chance(0.35));
			lapse(() => chance(0.35));
		}
		most = Math.max(most, sats);
	}
	assert.ok(most <= 400000.01 && most > 399999, `${most} sats, and 400,000 were typed`);
});
