'use strict';

/**
 * An asset's rate for as long as something needs it. The exchanges are asked
 * every 30 seconds, the first time at once, and what comes of it is handed over
 * by a file. Nobody is asked while nothing needs it, while a price typed by
 * hand is chosen, or for an asset that is worth a number of sats.
 *
 * When there is no price, the reason decides what becomes of the last one.
 * Silence says nothing against it, so it ends by its age. Exchanges that
 * contradict each other, or a jump, say that it may be wrong: it is taken back
 * at once.
 */
const { ageOf, systemClock } = require('./clock');
const decimal = require('./decimal');
const { clearRate, writeRate } = require('./file');
const { ANSWER_LIVES_MS, ROUND_MS } = require('./limits');
const { marketOf, rateOf } = require('./rate');
const { PriceRule } = require('./rule');
const { SOURCES, sourcesFor } = require('./sources');
const { typedEnd } = require('./typed');

class PriceFeed {
	/** `asset` is `{ id, worth, decimals }`, the last two as `rateOf` takes them; `asker` an Asker, shared by all feeds. */
	constructor({ asset, asker, file, table = SOURCES, clock = systemClock }) {
		Object.assign(this, { asset, asker, file, clock });
		this.market = marketOf(asset.worth);
		this.sources = this.market ? sourcesFor(this.market, table) : [];
		this.typed = null;
		this.holders = new Set();
		this.fault = null;
		this._begin();
	}

	/** Something needs the rate, from now until it calls what this gives back. */
	need() {
		const holder = {};
		this.holders.add(holder);
		if (this.holders.size === 1) this._begin();
		return () => {
			if (this.holders.delete(holder) && !this.holders.size) this._begin();
		};
	}

	/** Use a price that was typed (`typePrice`), or the exchanges' again with null. Never changed by anything else. */
	choose(typed) {
		if (typed && !this.market) throw new Error('This asset is worth a number of sats and needs no price.');
		this.typed = typed;
		this._begin();
	}

	/** Forget everything there was, the last price too, and ask at once if somebody needs it. */
	_begin() {
		clearTimeout(this.timer);
		this.round = null; // whatever is still on its way comes too late
		this.rule = new PriceRule();
		this.results = new Map();
		this.answers = new Map();
		this.found = { why: this.holders.size ? 'few' : 'off' };
		this._try(() => clearRate(this.file));
		if (this.holders.size) this._round();
	}

	async _round() {
		const round = (this.round = {});
		this.timer = setTimeout(() => this._round(), ROUND_MS);
		this.timer.unref?.();
		try {
			if (this.market && !this.typed) {
				// Its pause may end between two rounds: then the nearer one asks it.
				const due = this.sources.filter((s) => this.asker.restMs(s) < ROUND_MS / 2);
				const results = await Promise.all(due.map((s) => this.asker.ask(s, this.market)));
				if (round !== this.round) return;
				for (const r of results) {
					this.results.set(r.id, r);
					if (r.answer) this.answers.set(r.id, r.answer);
				}
			}
			this.found = this._find();
		} catch (e) {
			if (round !== this.round) return;
			// Nothing above should throw. If it does, nobody has compared anything, and the last price may be wrong.
			this.found = { why: 'few' };
			this._try(() => clearRate(this.file));
			this.fault = e.message;
			return;
		}
		if (!this.found.why) this._try(() => this._handOver(this.found));
		else if (this.found.why !== 'few') this._try(() => clearRate(this.file));
	}

	/** What counts now: `{ why: null, mid, at, up, from }` or `{ why }`. */
	_find() {
		const now = { why: null, mid: null, at: this.clock.now(), up: this.clock.uptime(), from: [] };
		if (this.typed) return typedEnd(this.typed, this.clock) ? { ...now, mid: decimal.read(this.typed.price) } : { why: 'ended' };
		return this.market ? this.rule.look(this.answers, this.clock) : now;
	}

	_handOver({ mid, at, up, from }) {
		const { market, typed, clock } = this;
		const { id, worth, decimals } = this.asset;
		const rate = rateOf({ worth, decimals, price: market && { mid, market } });
		writeRate(this.file, { asset: id, rate, price: market && decimal.write(mid), market, from, typed, at, up }, clock);
	}

	/** Do something to the file, and keep what went wrong for the state. */
	_try(act) {
		try {
			act();
			this.fault = null;
		} catch (e) {
			this.fault = e.code || e.message;
		}
	}

	/**
	 * What a page shows, ready to be sent: the price as text or null with `why`
	 * ('off', 'few', 'apart', 'waits' with `waitsUntil`, or 'ended'), whether it
	 * was typed and until when it then counts, each exchange's answer while it
	 * counts and its last failure, and the `fault` that keeps the rate from being
	 * handed over, if there is one.
	 */
	state() {
		const { clock, found, typed } = this;
		const waits = found.why === 'waits';
		return {
			why: found.why,
			price: found.why || !found.mid ? null : decimal.write(found.mid),
			at: found.why ? null : found.at,
			waitsUntil: waits ? clock.now() + this.rule.waitsUntil() - clock.uptime() : null,
			typed: !!typed,
			until: typed && typedEnd(typed, clock),
			sources: this.sources.map(({ id, name }) => {
				const last = this.answers.get(id);
				const answer = last && ageOf(last, clock) <= ANSWER_LIVES_MS ? last : null;
				return { id, name, price: answer && decimal.write(answer.mid), at: answer && answer.at, error: this.results.get(id)?.error ?? null };
			}),
			fault: this.fault
		};
	}
}

module.exports = { PriceFeed };
