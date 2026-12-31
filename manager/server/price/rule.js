'use strict';

/**
 * When the exchanges' answers make a price, and when that price counts.
 */
const { ageOf } = require('./clock');
const { AGREE_THOUSANDTHS, ANSWER_LIVES_MS, ENOUGH_AT_START, HOLD_MS, JUMP_THOUSANDTHS } = require('./limits');

const least = (a, b) => (a < b ? a : b);
/** Whether `a` and `b` are at most `thousandths` of `base` apart. */
const within = (a, b, thousandths, base) => (a < b ? b - a : a - b) * 1000n <= base * thousandths;
const agree = (a, b) => within(a, b, AGREE_THOUSANDTHS, least(a, b));

/**
 * The price in `answers`, a Map from an exchange's id to `{ mid, at, up }`: the
 * middle one of those that still count, or the mean of the middle two, if the
 * two answers there agree. As old as the oldest that was counted.
 *
 * Gives `{ why: null, mid, at, up, from, near }`, `from` being everybody counted
 * and `near` those who agree with the price; or `{ why }`: 'few' when fewer than
 * two still count, 'apart' when no two in the middle agree. Of three, one that
 * lies can only choose between the two that do not.
 */
function judge(answers, clock) {
	const live = [...answers].filter(([, a]) => ageOf(a, clock) <= ANSWER_LIVES_MS);
	if (live.length < 2) return { why: 'few' };
	const mids = live.map(([, a]) => a.mid).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const half = mids.length >> 1;
	const odd = mids.length % 2 === 1;
	const agreed = agree(mids[half - 1], mids[half]) || (odd && agree(mids[half], mids[half + 1]));
	if (!agreed) return { why: 'apart' };
	const mid = odd ? mids[half] : (mids[half - 1] + mids[half]) / 2n;
	return {
		why: null,
		mid,
		at: Math.min(...live.map(([, a]) => a.at)),
		up: Math.min(...live.map(([, a]) => a.up)),
		from: live.map(([id]) => id),
		near: live.filter(([, a]) => agree(a.mid, mid)).map(([id]) => id)
	};
}

/**
 * The price from one look to the next. It counts at once when it is near every
 * good price of the last HOLD_MS, so that a jump cannot be made of small steps,
 * and near the last one, however old that is. Any other price waits until it
 * has held; so does the first one after a start, unless three agree on it. What
 * waits holds as long as every look has a price near the one the wait began
 * with, and no two looks are further apart than an answer lives.
 */
class PriceRule {
	constructor() {
		this.good = []; // the good prices of the last HOLD_MS, and always the last one: { mid, up }
		this.wait = null; // { from: the price it began with, since, seen }
	}

	/** What `judge` says of the answers now, with `why: 'waits'` for a price that does not count yet. */
	look(answers, clock) {
		const found = judge(answers, clock);
		if (found.why) {
			this.wait = null;
			return found;
		}
		const { mid } = found;
		const up = clock.uptime();
		this.good = this.good.filter((g, i, all) => up - g.up <= HOLD_MS || i === all.length - 1);
		const calm = this.good.length ? this.good.every((g) => within(mid, g.mid, JUMP_THOUSANDTHS, g.mid)) : found.near.length >= ENOUGH_AT_START;
		if (!calm && !this._held(mid, up)) return { ...found, why: 'waits' };
		this.good.push({ mid, up });
		this.wait = null;
		return found;
	}

	_held(mid, up) {
		const { wait } = this;
		const goesOn = wait && up - wait.seen <= ANSWER_LIVES_MS && within(mid, wait.from, JUMP_THOUSANDTHS, wait.from);
		this.wait = goesOn ? { ...wait, seen: up } : { from: mid, since: up, seen: up };
		return up - this.wait.since >= HOLD_MS;
	}

	/** The last good price, or null before there was one. */
	last() {
		return this.good.at(-1)?.mid ?? null;
	}

	/** The uptime at which what waits will have held, or null when nothing waits. */
	waitsUntil() {
		return this.wait && this.wait.since + HOLD_MS;
	}
}

module.exports = { judge, PriceRule };
