'use strict';

/**
 * The price of bitcoin for the rest of the server: for the test behind Settings,
 * "Test price sources", which asks each exchange once and says what came of it,
 * for a look at it, and as a feed for as long as an offer needs it. All of them
 * ask through one Asker, so that an exchange which wants a rest gets it from
 * all. Nobody is asked before somebody presses something.
 */
const { ageOf, systemClock } = require('./clock');
const decimal = require('./decimal');
const { Asker } = require('./ask');
const { PriceFeed } = require('./feed');
const { AGREE_THOUSANDTHS, ANSWER_LIVES_MS, ROUND_MS } = require('./limits');
const { judge } = require('./rule');
const { SOURCES, sourcesFor } = require('./sources');

const MARKET = 'usd';

function createPrices({ torProxy, clock = systemClock, table = SOURCES, asker = new Asker({ torProxy, clock }) }) {
	const sources = sourcesFor(MARKET, table);
	const looks = new Map();
	let running = null;

	async function ask() {
		const results = await Promise.all(sources.map((s) => asker.ask(s, MARKET)));
		const { why, mid, near = [] } = judge(new Map(results.filter((r) => r.answer).map((r) => [r.id, r.answer])), clock);
		return {
			market: MARKET,
			sources: results.map(({ id, name, answer, error, tookMs }) => {
				// One that came early may be too old by the time the last one came.
				const ageMs = answer && ageOf(answer, clock);
				if (answer && ageMs > ANSWER_LIVES_MS) return { id, name, price: null, ageMs: null, tookMs, near: false, error: { code: 'old', by: ageMs } };
				return { id, name, price: answer && decimal.write(answer.mid), ageMs, tookMs, near: near.includes(id), error };
			}),
			price: why ? null : decimal.write(mid),
			why,
			agreePercent: Number(AGREE_THOUSANDTHS) / 10
		};
	}

	/** Each exchange of a market once. */
	async function once(market) {
		const asked = sourcesFor(market, table).filter((s) => !asker.restMs(s));
		const results = await Promise.all(asked.map((s) => asker.ask(s, market)));
		return new Map(results.filter((r) => r.answer).map((r) => [r.id, r.answer]));
	}

	return {
		clock,
		/** A PriceFeed, with what is shared by all of them. */
		feed: (options) => new PriceFeed({ asker, table, clock, ...options }),
		/** The names of these exchanges. */
		called: (ids) => table.filter(({ id }) => ids.includes(id)).map(({ name }) => name),
		/**
		 * The price in a market now, `{ why: null, mid, at, from }` or `{ why }`, for
		 * somebody who types an offer. It is of the last half a minute, however often
		 * it is asked for, and no price that anything is traded at.
		 */
		async look(market) {
			const last = looks.get(market);
			if (!last || clock.uptime() - last.up >= ROUND_MS) looks.set(market, { up: clock.uptime(), answers: once(market) });
			return judge(await looks.get(market).answers, clock);
		},
		/** Who is asked, by name. */
		names: () => sources.map((s) => s.name),
		/**
		 * Ask each of them once, over Tor. Gives what each said, `{ id, name,
		 * price, ageMs, tookMs, near, error }`, `near` being whether it agrees with
		 * the price that comes of it, which is null with `why` when none does. A
		 * second press while the first is on its way joins it.
		 */
		test() {
			running ??= ask().finally(() => {
				running = null;
			});
			return running;
		}
	};
}

module.exports = { createPrices };
