'use strict';

/**
 * An asset's rate handed to another process, by a file that is written beside
 * itself and then moved into place: a reader finds the last one whole, or none.
 *
 * `readRate` checks all that a reader has to, and nothing should read the file
 * without it. The time in the file alone is not enough: a wall clock that was
 * ahead and is set back makes an old price look new. So the uptime counts too,
 * and with it which start of the machine it counts from.
 *
 * Nothing is synced to the disk. A power cut may leave any of it behind, and
 * the machine has then restarted, so the reader refuses it.
 */
const fs = require('fs');
const path = require('path');
const { ageOf, systemClock } = require('./clock');
const { PRICE_LIVES_MS } = require('./limits');
const { numberOf } = require('./rate');
const { typedEnd } = require('./typed');

const VERSION = 1;

/**
 * Hand over an asset's rate:
 *
 *   asset, rate     whose it is, and how many units one bitcoin buys, as text
 *   price, market   what a bitcoin cost, and in what; null for an asset worth sats
 *   from            the exchanges it comes from; empty when it was typed
 *   typed           what `typePrice` gave, or null for a price that was asked for
 *   at, up          when it was true, by both clocks: for a price that was asked
 *                   for the time of the oldest answer in it, else the time of
 *                   writing, so that whatever stops the writer ends it too
 *
 * Throws when the disk will not take it; the file is then as it was.
 */
function writeRate(file, { asset, rate, price, market, from, typed, at, up }, clock) {
	const beside = `${file}.tmp`;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	try {
		fs.writeFileSync(beside, JSON.stringify({ version: VERSION, asset, rate, price, market, from, typed, at, up, boot: clock.boot() }), { mode: 0o600 });
		fs.renameSync(beside, file);
	} catch (e) {
		fs.rmSync(beside, { force: true });
		throw e;
	}
}

/** Take the rate back. No file is no price. */
const clearRate = (file) => fs.rmSync(file, { force: true });

/** Whether the file is of the form `writeRate` gives it, and is either typed or from exchanges, never both. */
const whole = (r) =>
	r?.version === VERSION &&
	typeof r.asset === 'string' &&
	numberOf(r.rate) !== null &&
	Number.isSafeInteger(r.at) &&
	Number.isSafeInteger(r.up) &&
	typeof r.boot === 'string' &&
	r.boot !== '' &&
	Array.isArray(r.from) &&
	(r.typed === null || (typeof r.typed === 'object' && !r.from.length));

/**
 * The asset's rate as the wallet host asks for it, `{ why: null, rate, time,
 * typed }`, or `{ why }` when there is no price: 'none', 'unreadable',
 * 'wrong-asset', 'restarted' (from before the machine did), 'ahead' (its time
 * has not come: a clock was set back), 'old', or 'ended' (it was typed and is
 * over).
 *
 * `time` is how old the price is, counted back from now. For one that was asked
 * for that is the time of its oldest answer, however often it is read; only a
 * typed one, which has an end of its own, is as new as the reading.
 */
function readRate(file, asset, clock = systemClock) {
	let r;
	try {
		r = JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch (e) {
		return { why: e.code === 'ENOENT' ? 'none' : 'unreadable' };
	}
	if (!whole(r)) return { why: 'unreadable' };
	if (r.asset !== asset) return { why: 'wrong-asset' };
	if (r.boot !== clock.boot()) return { why: 'restarted' };
	if (r.at > clock.now() || r.up > clock.uptime()) return { why: 'ahead' };
	const age = ageOf(r, clock);
	if (age > PRICE_LIVES_MS) return { why: 'old' };
	if (r.typed && !typedEnd(r.typed, clock)) return { why: 'ended' };
	return { why: null, rate: numberOf(r.rate), time: clock.now() - (r.typed ? 0 : age), typed: !!r.typed };
}

module.exports = { writeRate, clearRate, readRate };
