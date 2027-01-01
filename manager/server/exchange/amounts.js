'use strict';

/**
 * From what an owner types to what the module gets, in whole numbers alone. A
 * number that people write in two ways is refused and never guessed at.
 *
 * A bid is how many of the asset's smallest units one bitcoin buys here, as a
 * whole number of 10^-18. In a record it is the digits of that. Where a sum
 * does not come out even, units are rounded down and sats that were traded up.
 *
 * "Most a day" is typed in sats, and the module counts units. It gets as many
 * as that buys at the lowest price of the day, so whatever the price does, no
 * trade of the day takes the sats over what was typed. No price lifts it again
 * on that day: exchanges that lie, or a slip of the finger, would sell ten
 * times the units at ten times the price. Only the owner does, with a press on
 * a form that shows the price (dayAnew).
 */
const decimal = require('../price/decimal');
const { DAY_GROWS_TENTHS, FULL_TENTHS, LEAST_EARN_PPM, PART_SATS, ROOM_PPM, ROOM_TENTHS, WRONG_TENTH } = require('./limits');

const PLACES = 18;
const PPM = 1_000_000n;
const SATS_PER_BTC = 100_000_000n;
/** Units for one sat at a bid of 1. */
const SCALE = SATS_PER_BTC * 10n ** BigInt(PLACES);
const MOST_UNITS = 2n ** 64n - 1n;
const MOST_SATS = 2_100_000_000_000_000;

const GROUPED = /^\d{1,3}(,\d{3})+$/;
const least = (a, b) => (a < b ? a : b);
const ceil = (a, b) => (a + b - 1n) / b;

/** Digits, or digits with commas in groups of three, without the commas. Null for anything else. */
function plain(text) {
	const digits = GROUPED.test(text) ? text.replaceAll(',', '') : text;
	return /^(0|[1-9]\d*)$/.test(digits) ? digits : null;
}
const trimmed = (text) => (typeof text === 'string' ? text.trim() : '');

/** Whole sats, or null. */
function readSats(text) {
	const sats = Number(plain(trimmed(text)) ?? NaN);
	return sats <= MOST_SATS ? sats : null;
}

/** A percentage in millionths, or null. */
function readPercent(text) {
	const parts = /^(0|[1-9]\d{0,2})(?:\.(\d{1,2}))?$/.exec(trimmed(text));
	return parts && Number(parts[1] + (parts[2] ?? '').padEnd(2, '0')) * 100;
}

/** A price in dollars as `typePrice` takes it, or null. */
function readDollars(text) {
	const [whole, cents, ...more] = trimmed(text).split('.');
	const digits = plain(whole);
	if (!digits || more.length || (cents !== undefined && !/^\d{1,2}$/.test(cents))) return null;
	const price = cents === undefined ? digits : `${digits}.${cents}`;
	return decimal.read(price) ? price : null;
}

/** What one unit is worth, or null. Without commas, and with no three digits after a point that could be thousands. */
function readWorth(text) {
	const worth = trimmed(text);
	return decimal.read(worth) && !/^[1-9]\d{0,2}\.\d{3}$/.test(worth) ? worth : null;
}

/** The bid by a rate as the price part writes one, less what is earned. */
function bidOf(rate, earnPpm) {
	const [whole, fraction = ''] = rate.split('.');
	return (BigInt(whole + fraction.padEnd(PLACES, '0')) * (PPM - BigInt(earnPpm))) / PPM;
}

const unitsFor = (sats, bid) => (BigInt(sats) * BigInt(bid)) / SCALE;
/** In sats. More than there are of them where a unit is worth nothing. */
const satsFor = (units, bid) => (BigInt(bid) ? Number(least(ceil(BigInt(units) * SCALE, BigInt(bid)), BigInt(Number.MAX_SAFE_INTEGER))) : Number.MAX_SAFE_INTEGER);

// What was traded on a side before the owner's last press, and what the quotes that were out then would add.
const NONE = Object.freeze({ units: '0', sats: 0, openUnits: '0', openSats: 0 });
const NOTHING = Object.freeze({ out: NONE, in: NONE });

/**
 * The most units of the day, on one side: what was traded before the owner's
 * last press, and what the rest of the sats buys at the lowest price since. A
 * quote that was out then can be taken at its own price, or lapse, and the
 * worse of the two counts.
 *
 * Where more sats are used than he types now that is less than was traded, so
 * that nothing goes on. It is one unit at the least: a zero tells the module
 * that this side is not traded at all.
 */
function capOf({ mostSats, day: { lowest, before } }, side) {
	const { units, sats, openUnits, openSats } = before[side];
	const open = BigInt(openUnits) - ceil(BigInt(openSats) * BigInt(lowest), SCALE);
	const cap = BigInt(units) + unitsFor(mostSats - sats, lowest) + least(open, 0n);
	return cap > 0n ? cap : least(BigInt(units), 1n);
}

/** What `units` of today have come to in sats, at the most. */
function tradedSats({ lowest, before }, side, units) {
	const { units: known, sats, openUnits, openSats } = before[side];
	const more = BigInt(units) - BigInt(known);
	if (more < 0n) return Number(ceil(BigInt(sats) * BigInt(units), BigInt(known)));
	const open = least(more, BigInt(openUnits));
	const atTheirs = open && Number(ceil(BigInt(openSats) * open, BigInt(openUnits)));
	return sats + Math.max(Number(atTheirs), satsFor(open, lowest)) + satsFor(more - open, lowest);
}

/** The day after one more price. `recent`: the bids that a quote can still be out on, which count for a new day too. */
function dayAfter(kept, { day, bid, recent }) {
	// A clock that was set back begins no new day.
	if (day <= kept.day) return bid < BigInt(kept.lowest) ? { ...kept, lowest: String(bid) } : kept;
	const first = least(bid, (BigInt(kept.first) * DAY_GROWS_TENTHS) / 10n);
	return { day, first: String(first), lowest: String(recent.reduce(least, first)), before: NOTHING };
}

/**
 * The day from an owner's press on, by the price that the press showed. What is
 * `used` and `quoted` was read after the module had given up its last price, so
 * that nothing more comes in at that one.
 */
function dayAnew(kept, { day, bid, used, quoted }) {
	const old = !kept ? { lowest: String(bid), before: NOTHING } : kept.day === day ? kept : { ...kept, before: NOTHING };
	const before = (side) => {
		const { openUnits, openSats } = old.before[side];
		const open = BigInt(quoted[side]);
		const sats = tradedSats(old, side, used[side]);
		const theirSats = tradedSats(old, side, BigInt(used[side]) + open) - sats;
		// Nobody knows which of them is taken, so all of them count as the dearest: as so many units as their sats buy at its price.
		const dearest = [open, unitsFor(theirSats, old.lowest), ...(openSats ? [(BigInt(theirSats) * BigInt(openUnits)) / BigInt(openSats)] : [])].reduce(least);
		return { units: used[side], sats, openUnits: String(dearest || least(open, 1n)), openSats: theirSats };
	};
	return { day, first: String(bid), lowest: String(bid), before: { out: before('out'), in: before('in') } };
}

/**
 * Whether only the day bounds what one quote can be for. The module holds
 * against an offer all that the whole channel of a wallet buys, so by the largest
 * wallet one with a larger channel could never change, however little it changes.
 * Where the module limits each change itself (`limits` in GET /info), and the
 * largest wallet is as large as that lets it be, that one limit is enough.
 */
const byDayAlone = ({ largestSats }, limits) => !!limits && largestSats >= limits.mostSats;

/** An offer as the module takes it (POST /primary/offers), for the largest wallet at `bid`, the price of the last posting. */
function termsOf({ assetId, earnPpm, largestSats, selling, bid, ...offer }, limits) {
	const units = (amount) => String(least(amount, MOST_UNITS));
	const most = unitsFor(BigInt(largestSats) * BigInt(ROOM_TENTHS), bid) / 10n;
	const [out, back] = [units(capOf(offer, 'out')), units(capOf(offer, 'in'))];
	return {
		assetId,
		spreadPpm: earnPpm,
		dailyUnits: { out, in: back },
		maxUnitsOut: !selling ? '0' : byDayAlone({ largestSats }, limits) ? out : units(most),
		// A lower one would save nothing over a day, and could lock a wallet in.
		maxUnitsIn: back,
		room: { sharePpm: ROOM_PPM, maxUnits: units(least(most, MOST_UNITS) / 2n) }
	};
}

/** What a full wallet of this size can hold, in sats. */
const fullSats = (sats) => Math.ceil((sats * FULL_TENTHS) / 10);

/** The least a day with which a full wallet still fits, also one that is as much larger as the limits let in. */
const leastDaySats = (largestSats) => Math.ceil((largestSats * FULL_TENTHS * ROOM_TENTHS) / 100);

/** The least that can be earned so that half of the largest wallet can come in two parts, in steps of a hundredth of a percent. */
const leastEarnPpm = (largestSats) => Math.max(LEAST_EARN_PPM, Math.ceil((PART_SATS * 10000) / (largestSats / 2 + PART_SATS)) * 100);

/** The "most a day" with which `needSats` more fit into today, and with which it is not nearly used up any more. */
function raiseTo({ largestSats, mostSats, usedSats, needSats }) {
	const least = Math.max(mostSats, leastDaySats(largestSats), usedSats + Math.ceil((needSats * ROOM_TENTHS) / 10), Math.ceil(usedSats * 1.4));
	return least === mostSats ? mostSats : Math.ceil(least / 10000) * 10000;
}

/** What a form comes to, for the page. */
function numbersOf({ rate, decimals, earnPpm, largestSats, mostSats }) {
	const bid = bidOf(rate, earnPpm);
	const [full, one] = [fullSats(largestSats), (10n ** BigInt(decimals) * SCALE * 1000n) / bidOf(rate, 0)];
	return {
		units: String(unitsFor(largestSats, bid)),
		dayUnits: String(unitsFor(mostSats, bid)),
		earnSats: Math.round((largestSats * earnPpm) / 1e6),
		// To a thousandth of a sat, for a unit that is worth less than one.
		unitSats: decimal.write(one, 3),
		there: Math.floor(mostSats / largestSats),
		back: Math.floor(mostSats / full),
		spareSats: Math.max(0, mostSats - full),
		fallPercent: Math.max(0, Math.floor(100 - (100 * full) / mostSats))
	};
}

/**
 * What a wrong number can cost in a day. A price that gets wrong after a press:
 * a tenth off, and by any amount on the first day, on each side. But by a price
 * that was typed for the press, and by what one unit is worth, the day itself is
 * counted. At twice the real price twice the units go for the same sats, so all
 * of the sats are lost once, and at ten times the price nine times. A worth that
 * is a tenth too low sells a ninth too many units.
 */
const risksOf = (mostSats) => ({
	wrongSats: Math.ceil(mostSats / WRONG_TENTH),
	hardSats: Math.ceil((mostSats * Number(DAY_GROWS_TENTHS)) / 10),
	worthSats: Math.ceil(mostSats / (WRONG_TENTH - 1)),
	twiceSats: mostSats,
	tenfoldSats: 9 * mostSats
});

module.exports = { MOST_UNITS, NOTHING, bidOf, byDayAlone, capOf, dayAfter, dayAnew, fullSats, leastDaySats, leastEarnPpm, numbersOf, raiseTo, readDollars, readPercent, readSats, readWorth, risksOf, satsFor, termsOf, tradedSats, unitsFor };
