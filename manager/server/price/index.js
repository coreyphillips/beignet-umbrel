'use strict';

/**
 * The price of bitcoin for the rest of the server. So far that is one thing:
 * the test behind Settings, "Test price sources", which asks each exchange once
 * and says what came of it. Nobody is asked before somebody presses it.
 */
const { ageOf, systemClock } = require('./clock');
const decimal = require('./decimal');
const { Asker } = require('./ask');
const { AGREE_THOUSANDTHS, ANSWER_LIVES_MS } = require('./limits');
const { judge } = require('./rule');
const { SOURCES, sourcesFor } = require('./sources');

const MARKET = 'usd';

function createPrices({ torProxy, clock = systemClock, table = SOURCES }) {
	const asker = new Asker({ torProxy, clock });
	const sources = sourcesFor(MARKET, table);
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

	return {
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
