'use strict';

/**
 * What an asset exchange trades, at which price and how much of it, as its owner
 * typed it, and his two ways to stop it.
 *
 * The record says what he wants. What the module is told follows from that and
 * from what the module itself limits (termsOf), and from nothing else. A price
 * reaches the module last, by a file: first the record, then the limits, then the
 * price (_hand). Whatever goes wrong before that leaves the module without one,
 * and without a price it trades nothing.
 *
 * A stop waits for nothing: not for the change before it, not for a disk that is
 * full, not for a daemon that does not answer. It counts from the press on, and
 * is tried again until it is written down and the module has taken it (beat).
 */
const { isDeepStrictEqual } = require('node:util');
const { ageOf } = require('../price/clock');
const decimal = require('../price/decimal');
const { clearRate } = require('../price/file');
const { marketOf, rateOf } = require('../price/rate');
const { typePrice } = require('../price/typed');
const { NOTHING, bidOf, dayAfter, dayAnew, numbersOf, raiseTo, readDollars, risksOf, satsFor, termsOf, tradedSats, unitsFor } = require('./amounts');
const { boundsOf, percent, readForm, refusal, refuseOffer, refuseOther, takesFor } = require('./form');
const { FAR_HUNDREDTHS, OFFER_FORM, POST_AGAIN_HUNDREDTHS, QUOTES_OUT_MS, SHOWN_HUNDREDTHS, STOP_TAKES_MS, SUGGESTED } = require('./limits');
const { exchangePaths, httpError } = require('./maker');
const { amountOf, called, lacksCoin, sats, sellable, sentence } = require('./view');

const PRIMARY = '/x/assets/primary';
const DAY_MS = 86400000;
const TRIES = 3;
const SIDES = ['out', 'in'];

/** Whether an offer is of the kind that this version makes. Any other one waits for its owner. */
const counts = (offer) => offer?.version === OFFER_FORM;
/** Whether two bids are at most so many hundredths of the first one apart. */
const near = (from, to, hundredths) => (from < to ? to - from : from - to) * 100n <= from * hundredths;
const offered = (primary) => primary.assets.filter(({ offer }) => offer);
const assetOf = ({ assetId, worth, decimals }) => ({ id: assetId, worth, decimals });
/** What keeps a price back that is no fault of anything. */
const HELD = 'held';
const held = () => Object.assign(new Error('Nothing is handed over now.'), { code: HELD });
const changed = () => httpError(409, 'CHANGED', 'The price or the offer has changed since these numbers were shown. Look at them again.');
const silent = () => Object.assign(new Error('The exchange does not answer.'), { silent: true });
const unread = (what) => refusal('UNREAD', null, `${what} cannot be read now. Try again in a minute.`);

class Offer {
	constructor(exchange) {
		this.exchange = exchange;
		this.manager = exchange.manager;
		this.known = new Map();
	}

	get _clock() {
		return this.manager.prices.clock;
	}

	/** What is no part of the record: its price feed, the bids that a quote may still be out on, and stops that are not written down yet. */
	_own(id) {
		if (!this.known.has(id)) {
			this.known.set(id, {
				feed: null, release: null, bids: [], midnight: null,
				wish: {}, stops: { all: 0, sales: 0 }, soldUntil: null,
				// Which daemon was told what, what is on its way to it, and why it has not taken it.
				told: {}, posting: Promise.resolve(), beating: null, refused: null, pressing: false
			});
		}
		return this.known.get(id);
	}

	/** The record, with the stops that have not reached the disk yet. */
	_now(id) {
		const rec = this.exchange.registry.get(id);
		const { stoppedAt, sellsNoMore } = this._own(id).wish;
		return { ...rec, stoppedAt: rec.stoppedAt ?? stoppedAt ?? null, offer: rec.offer && sellsNoMore ? { ...rec.offer, selling: false } : rec.offer ?? null };
	}

	_file(id) {
		return exchangePaths(id).priceFile;
	}

	/** What the module is to have on offer, and nothing else. */
	_wanted(id) {
		const { offer } = this._now(id);
		return counts(offer) ? [termsOf(offer, this.exchange._live(id).info?.limits)] : [];
	}

	_holds(id, primary) {
		return isDeepStrictEqual(offered(primary).map(({ offer }) => offer), this._wanted(id));
	}

	// ── The price ──

	/** Follows the price for as long as an offer counts and its exchange is to run, also while that is stopped: nobody should start again without having seen one. */
	follow(id) {
		const rec = this.exchange.registry.get(id);
		const own = this._own(id);
		if (!rec?.wanted || !counts(rec.offer) || this.exchange.ending) return this._leave(id, own);
		if (own.feed) return;
		const { offer } = rec;
		own.feed = this.manager.prices.feed({ asset: assetOf(offer), file: this._file(id), through: (rate, write) => this._hand(id, rate, write) });
		// What was quoted before this app started can still be out.
		own.bids = [{ up: this._clock.uptime(), bid: BigInt(offer.day.lowest) }];
		if (offer.typed) void own.feed.choose(offer.typed);
		own.release = own.feed.need();
	}

	_leave(id, own) {
		own.release?.();
		clearTimeout(own.midnight);
		Object.assign(own, { feed: null, release: null });
		this._clear(id);
	}

	/** Takes the price back. Where the disk does not let that, it ends by its age. */
	_clear(id) {
		try {
			clearRate(this._file(id));
		} catch (err) {
			this.exchange._log(id, `the price could not be taken back: ${err.message}`);
		}
	}

	/** The exchange is no more, or the app ends. */
	end(id) {
		const own = this.known.get(id);
		if (own) this._leave(id, own);
		this.known.delete(id);
	}

	/** The offer, while something may be traded by it. `revision`: only while it is still that one. */
	_going(id, revision) {
		const { offer, stoppedAt } = this.exchange.registry.get(id) ? this._now(id) : {};
		if (!counts(offer) || stoppedAt || this._own(id).pressing || !this.exchange._live(id).ready || (revision ?? offer.revision) !== offer.revision) throw held();
		return offer;
	}

	/**
	 * Has the module hold the limits that go with a bid, and resolves with what it
	 * then says. The lowest bid of the day makes them, so they are never larger than
	 * this one or one before it allows.
	 */
	async _limit(id, bid) {
		const own = this._own(id);
		const { revision } = this._going(id);
		const primary = await this._read(id);
		if (!primary) throw silent();
		const offer = this._going(id, revision);
		const up = this._clock.uptime();
		own.bids = own.bids.filter((one) => up - one.up <= QUOTES_OUT_MS);
		const day = dayAfter(offer.day, { day: primary.day, bid, recent: own.bids.map((one) => one.bid) });
		const moved = !near(BigInt(offer.bid), bid, POST_AGAIN_HUNDREDTHS);
		if (day !== offer.day || moved) this._change(id, { day, ...(moved && { bid: String(bid) }) });
		const now = this._holds(id, primary) ? primary : await this._post(id);
		this._going(id, revision);
		clearTimeout(own.midnight);
		own.midnight = setTimeout(() => this.exchange._alone(id, () => this._newDay(id)), DAY_MS - (primary.now % DAY_MS));
		own.midnight.unref?.();
		return now;
	}

	/** The module counts anew from the first moment of a day on, but what was traded before a press is in the limits of its own day alone. */
	async _newDay(id) {
		const { up, bid } = this._own(id).bids.at(-1) ?? {};
		if (this._clock.uptime() - up <= QUOTES_OUT_MS) await this._limit(id, bid);
	}

	/** Stands between a price and its file: first the limits, then the price. Rejects when it is not to be handed over. */
	async _hand(id, rate, write) {
		const bid = bidOf(rate, this._going(id).earnPpm);
		const now = await this._limit(id, bid);
		write();
		this._own(id).bids.push({ up: this._clock.uptime(), bid });
		// The module asks for the price every half a minute, and whenever it is told an offer.
		if (offered(now)[0].price.reason) await this._post(id);
	}

	/** Writes a part of the offer down, over what is there now. */
	_change(id, change) {
		const { offer } = this.exchange.registry.get(id);
		this.exchange._save({ id }, { offer: { ...offer, ...change } });
	}

	// ── The module ──

	async _read(id) {
		const primary = await this.exchange._read(this.exchange.registry.get(id), PRIMARY);
		return Array.isArray(primary?.assets) ? primary : null;
	}

	/** Tells the module something. Resolves with what it then says of everything, and rejects with why not. */
	async _tell(id, route, body = {}, timeoutMs = this.exchange.times.answer) {
		const said = await this.exchange.call(this.exchange.registry.get(id), 'POST', PRIMARY + route, timeoutMs, body).catch(() => null);
		if (!said) throw silent();
		if (!said.ok) throw Object.assign(new Error(sentence(said.error?.message)), { refusal: said.error?.code });
		return said.result;
	}

	/** Has the module hold what the record says now, and nothing else. One after the other, so that the last word is the newest. */
	_post(id) {
		const own = this._own(id);
		const post = async () => {
			for (let tries = 0; tries < TRIES; tries++) {
				const said = await this._tell(id, '/offers', { offers: this._wanted(id) });
				if (this._holds(id, said)) return said;
			}
			throw new Error('It holds other limits than those that it was told.');
		};
		const posted = own.posting.then(post).then((said) => {
			own.refused = null;
			return said;
		}, (err) => {
			own.refused = err.message;
			throw err;
		});
		own.posting = posted.catch(() => {});
		return posted;
	}

	/** Has the module give up the price that it holds, so that nothing more is quoted by it. Resolves with what it then says. */
	async _forget(id) {
		clearRate(this._file(id));
		const end = Date.now() + this.exchange.times.answer;
		for (;;) {
			const primary = await this._read(id);
			if (!primary) throw httpError(409, 'NO_ANSWER', 'Nothing was changed: the exchange does not answer. Try again in a minute.');
			if (offered(primary).every(({ price }) => price.reason === 'PRICE_MISSING')) return primary;
			if (Date.now() > end) throw httpError(409, 'PRICE_KEPT', 'Nothing was changed: the exchange still uses the last price. Try again in two minutes.');
			// It asks for the price whenever it is told an offer, and there is none.
			await this._post(id).catch(() => {});
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}

	/** Once more what has not reached the disk or the module, and to a daemon that has just started, the price. Asked every few seconds while it runs. */
	beat(id) {
		const own = this._own(id);
		if (own.beating) return;
		const { proc } = this.exchange._live(id);
		const { offer, stoppedAt } = this._now(id);
		const due = [
			[own.wish.stoppedAt || own.wish.sellsNoMore, async () => this._writeStops(id)],
			[stoppedAt && own.told.stop !== proc, () => this._sendStop(id)],
			[counts(offer) && (own.refused || (!offer.selling && own.told.sales !== proc)), async () => {
				await this._post(id);
				own.told.sales = proc;
				await own.feed?.again();
			}],
			[own.feed && own.told.price !== proc, () => {
				own.told.price = proc;
				return own.feed.again();
			}]
		].filter(([is]) => is);
		if (!due.length) return;
		// One that fails is tried at the next beat, and keeps none of the others away.
		own.beating = due.reduce((before, [, act]) => before.then(() => this.exchange._alone(id, act)), Promise.resolve()).finally(() => { own.beating = null; });
	}

	// ── What its owner types ──

	/** What a form comes to, and what is wrong with it. Nothing is done. */
	async numbers(id, given = {}) {
		const { problem, numbers, price, far, risks, before } = await this._work(id, given);
		return { problem, numbers, price, far, risks, revision: before.revision };
	}

	/** The press on the form. What was shown is what is taken, and the count of the day begins anew at the price that was shown with it. */
	set(id, given = {}) {
		return this._press(id, async () => {
			const worked = await this._work(id, given);
			const { problem, numbers, far, before } = worked;
			if (problem) throw httpError(409, problem.code, problem.message);
			if (far && given.sure !== true) throw httpError(409, 'FAR', far);
			const { revision, units } = given.shown ?? {};
			if (revision !== before.revision || !/^\d{1,20}$/.test(units) || !near(BigInt(units), BigInt(numbers.units), SHOWN_HUNDREDTHS)) throw changed();
			return worked;
		}, ({ fields, unit, bid, typed }, primary, offer) => {
			// A wallet can have taken what was on offer until now while this was worked out.
			const other = refuseOther(fields.assetId, primary);
			if (other) throw httpError(409, other.code, other.message);
			const { today, quoted } = primary.assets.find(({ assetId }) => assetId === fields.assetId) ?? { today: { out: { used: '0' }, in: { used: '0' } }, quoted: { out: '0', in: '0' } };
			const used = Object.fromEntries(SIDES.map((side) => [side, today[side].used]));
			if (!quoted || SIDES.some((side) => used[side] === null)) throw httpError(409, 'UNREAD', 'Nothing was changed: what was traded today cannot be read.');
			const kept = counts(offer) && offer.assetId === fields.assetId ? offer.day : null;
			return { ...fields, ...unit, version: OFFER_FORM, selling: offer?.selling ?? true, typed, bid: String(bid), day: dayAnew(kept, { day: primary.day, bid, used, quoted }) };
		});
	}

	/** Raises "most a day" to what was shown, and counts by the price that was shown with it. `sure`: also where that is far from the lowest one of the day (raiseFor says so). */
	raise(id, { mostSats, revision, units, sure } = {}) {
		const { offer } = this._now(this.exchange._record(id).id);
		if (!counts(offer)) throw httpError(409, 'NO_OFFER', 'There is no offer.');
		return this.set(id, { ...formOf(offer), most: String(mostSats), shown: { revision, units }, sure });
	}

	/**
	 * Changes the offer while the module has no price, so that nothing is traded
	 * between the old one and the new one, and then hands over what counts.
	 * `work` checks, `make` gives the parts of the offer that change.
	 */
	_press(id, work, make) {
		return this.exchange._turn(id, async () => {
			const own = this._own(id);
			this.exchange.ready(id);
			const worked = await work();
			own.pressing = true;
			let before;
			try {
				const primary = await this._forget(id);
				before = this.exchange.registry.get(id).offer;
				this._write(id, { ...before, ...make(worked, primary, before), revision: (before?.revision ?? 0) + 1 });
			} finally {
				own.pressing = false;
			}
			// What does not reach it now is told again (beat), and until then it gets no price.
			const refusal = await this._post(id).then(() => null, (err) => err.refusal);
			if (refusal === 'ASSET_NOT_TAKEN') await this._giveBack(id, before);
		}, async () => {
			await this._own(id).feed?.again();
			return this.exchange.look(id);
		});
	}

	/** Writes an offer down, and has the price follow it at once, before a round of the old worth comes to its end. */
	_write(id, offer) {
		const { feed } = this._own(id);
		this.exchange._save({ id }, { offer });
		if (!feed || !counts(offer)) return this.follow(id);
		if (!isDeepStrictEqual(assetOf(offer), feed.asset)) feed.change(assetOf(offer));
		if (!isDeepStrictEqual(offer.typed, feed.typed)) void feed.choose(offer.typed);
	}

	/**
	 * The module will never take the offer that was just pressed, and has kept the
	 * one `before` it. So does the record, or wallets that hold what was on offer
	 * could not change back. A stop that was pressed meanwhile stays one.
	 */
	async _giveBack(id, before) {
		const { selling, ...refused } = this._now(id).offer;
		this._write(id, before && { ...before, selling });
		await this._post(id).catch(() => {});
		await this._own(id).feed?.again();
		throw httpError(409, 'ASSET_NOT_TAKEN', `This exchange cannot sell ${called(refused)}: only ${sellable(this.exchange._live(id).info?.limits)}. ${before ? 'The offer was not changed.' : 'Nothing is offered.'}`);
	}

	async _work(id, given) {
		const rec = this.exchange.ready(id);
		const offer = this._now(id).offer;
		const before = { revision: offer?.revision ?? 0, offer: counts(offer) ? offer : null };
		const bounds = boundsOf(this.exchange._live(id).info);
		const { fields, problem } = readForm(given);
		const risks = fields.mostSats && risksOf(fields.mostSats);
		const without = (why) => ({ problem: why, numbers: null, price: null, far: null, risks, before });
		if (problem) return without(problem);
		const primary = await this._read(id);
		if (!primary) return without(unread('What the exchange has'));
		const { unit } = primary.assets.find(({ assetId }) => assetId === fields.assetId) ?? {};
		// Only the asset's own first record says how many decimal places it has, and its ID proves that.
		if (unit?.source !== 'issuer' || unit.decimals === null) return without(refusal('NO_DECIMALS', 'asset', 'How many decimal places this asset has is not known here yet. That comes with its first units.'));
		const asset = { name: unit.ticker ?? unit.name, decimals: unit.decimals };
		const priced = await this._priced(id, fields, given.typed);
		if (priced.problem) return without(priced.problem);
		let rate;
		try {
			rate = rateOf({ worth: fields.worth, decimals: asset.decimals, price: priced.mid === null ? null : { mid: priced.mid, market: marketOf(fields.worth) } });
		} catch (err) {
			return without(refusal('BAD_WORTH', 'worth', err.message));
		}
		const bid = bidOf(rate, fields.earnPpm);
		const about = { assetId: fields.assetId, ...asset };
		const numbers = numbersOf({ rate, decimals: asset.decimals, ...fields });
		const wrong = refuseOffer(fields, { bid, before: offer, primary, asset: about, bounds });
		return { problem: wrong, numbers: { ...numbers, ...asset }, price: priced.shown, far: this._far(id, { fields, bid, priced, about, before: before.offer, day: primary.day }), risks, before, fields, unit: asset, bid, typed: priced.typed };
	}

	/** The price that a form is worked out by: one that was typed with it, the one that counts now, or else what the exchanges say. */
	async _priced(id, { worth }, text) {
		const market = marketOf(worth);
		if (!market) return { mid: null, typed: null, shown: null };
		const { called: names, look } = this.manager.prices;
		const { feed } = this._own(id);
		if (text !== undefined && text !== null) {
			const dollars = readDollars(text);
			if (!dollars) return { problem: refusal('BAD_PRICE', 'typed', 'Type the price in dollars, with a point for the cents, such as 100000 or 100,000.50.') };
			const typed = typePrice(dollars, this._clock);
			const heard = feed?.market === market ? feed.heard : await look(market);
			return { mid: decimal.read(dollars), typed, heard: heard?.mid ? heard : null, shown: { dollars, typed: true, from: [], ageMs: 0 } };
		}
		// One that was typed and is over keeps nobody from what the exchanges say.
		const found = feed?.market === market && feed.found.why !== 'ended' ? feed.found : await look(market);
		if (found.why) return { problem: refusal('NO_PRICE', 'typed', 'There is no price now, so nobody can say what these numbers come to. Type a price, or wait for the exchanges.') };
		const typed = found === feed?.found ? feed.typed : null;
		return { mid: found.mid, typed, shown: { dollars: decimal.write(found.mid), typed: !!typed, from: names(found.near ?? []), ageMs: ageOf(found, this._clock) } };
	}

	/** Why a press on this takes a second one, or null: more than a tenth off the lowest price of the last day, or a typed price that is that far from the exchanges', or that nothing can be held against. */
	_far(id, { fields, bid, priced = {}, about, before, day }) {
		const gains = 'If this is wrong, whoever trades with you gains the difference.';
		if (before?.assetId === fields.assetId) {
			const lowest = BigInt(before.day.lowest);
			const gets = (one) => `${amountOf(unitsFor(fields.largestSats, one), about.decimals)} ${called(about)}`;
			const since = before.day.day === day ? 'since the count of today began' : 'of its last day of trading';
			if (!near(lowest, bid, FAR_HUNDREDTHS)) return `A wallet of ${sats(fields.largestSats)} sats then gets up to ${gets(bid)}. At the lowest price ${since} it was ${gets(lowest)}. ${gains}`;
		}
		if (!('heard' in priced)) return null;
		const compared = this._compare(priced.shown.dollars, priced.heard);
		return compared && !compared.far ? null : `${compared ? `The price that you typed is ${compared.percent}% ${compared.lower ? 'lower' : 'higher'} than what the exchanges last said.` : 'No exchange says a price now, so nothing can be held against the one that you typed.'} ${gains}`;
	}

	// ── A typed price ──

	/** How far a typed price is from what the exchanges last said, or null where nobody has heard them. */
	_compare(dollars, heard) {
		if (!heard) return null;
		const [mine, theirs] = [decimal.read(dollars), heard.mid];
		const apart = mine < theirs ? theirs - mine : mine - theirs;
		return { dollars: decimal.write(theirs), ageMs: ageOf(heard, this._clock), lower: mine < theirs, percent: percent(100 * Number((apart * 10_000n) / theirs)), far: !near(theirs, mine, FAR_HUNDREDTHS) };
	}

	/** A price as it was typed, held against the exchanges, before the press that takes it. */
	typed(id, { dollars } = {}) {
		const price = readDollars(dollars);
		const { offer } = this._now(this.exchange.ready(id).id);
		if (!price) throw httpError(400, 'BAD_PRICE', 'Type the price in dollars, with a point for the cents, such as 100000 or 100,000.50.');
		return { dollars: price, compared: this._compare(price, this._own(id).feed?.heard), risks: offer && risksOf(offer.mostSats), revision: offer?.revision ?? 0 };
	}

	/** Uses a typed price for 24 hours, or the exchanges' again with null. It never lifts the limits of the day. */
	price(id, { dollars, sure, revision } = {}) {
		return this._press(id, () => {
			const { offer } = this._now(id);
			if (!counts(offer) || !marketOf(offer.worth)) throw httpError(409, 'NO_OFFER', 'There is no offer that takes a price.');
			if (revision !== offer.revision) throw changed();
			if (dollars === null) return null;
			const { dollars: price, compared } = this.typed(id, { dollars });
			if ((!compared || compared.far) && sure !== true) throw httpError(409, 'FAR', 'That price is far from the last one, or nothing can be held against it. Look at it again.');
			return typePrice(price, this._clock);
		}, (typed) => ({ typed }));
	}

	// ── The two ways to stop ──

	/** Writes down the stops that have not reached the disk yet. */
	_writeStops(id) {
		const own = this._own(id);
		const { stoppedAt, sellsNoMore } = own.wish;
		if (!stoppedAt && !sellsNoMore) return;
		const now = this._now(id);
		this.exchange._save({ id }, { stoppedAt: now.stoppedAt, ...(now.offer && { offer: now.offer }) });
		own.wish = {};
	}

	/** A stop that was pressed. What cannot be done now is done as soon as it can (beat), and the page says how far it is. */
	async _stop(id, wish, tell) {
		const own = this._own(id);
		own.wish = { ...own.wish, ...wish };
		own.told = {};
		try {
			this._writeStops(id);
		} catch (err) {
			this.exchange._log(id, `a stop is not on the disk yet: ${err.message}`);
		}
		await tell().catch(() => {});
		return this.exchange.look(id);
	}

	/** "Stop everything": no wallet can pay, be paid or change back until it is started again. */
	stop(id) {
		this._own(this.exchange._record(id).id).stops.all++;
		return this._stop(id, { stoppedAt: this._clock.now() }, async () => {
			// The module's own stop is what counts. This one is for the time until it has heard of it.
			this._clear(id);
			await this._sendStop(id);
		});
	}

	async _sendStop(id) {
		const { proc } = this.exchange._live(id);
		const { stopped } = await this._tell(id, '/stop');
		if (stopped !== null) this._own(id).told.stop = proc;
	}

	/** "Start again". Whether it has worked, only the module says. A stop that is pressed after it wins, also over one that waits for its turn. */
	start(id) {
		const own = this._own(this.exchange._record(id).id);
		const { all } = own.stops;
		const again = () => own.stops.all !== all;
		return this.exchange._turn(id, async () => {
			this.exchange.ready(id);
			await own.beating;
			if (again()) return;
			this.exchange._save({ id }, { stoppedAt: null });
			delete own.wish.stoppedAt;
			// The module asks for the price while it starts, so that has to be there before.
			await own.feed?.again();
			if (again()) return;
			try {
				await this._tell(id, '/resume', {}, this.exchange.times.act);
			} catch (err) {
				throw httpError(409, 'NOT_STARTED', err.silent ? 'The exchange did not answer, so it is not known whether it started again. Look at this page again in a minute.' : `It was not started again. The reason: ${err.message}`);
			} finally {
				if (again()) await this._sendStop(id).catch(() => {});
			}
		});
	}

	/** "Stop selling", and "Sell again". */
	selling(id, { selling } = {}) {
		if (typeof selling !== 'boolean') throw httpError(400, 'BAD_SELLING', 'Say whether it is to sell.');
		if (!this.exchange._record(id).offer) throw httpError(409, 'NO_OFFER', 'There is no offer.');
		const own = this._own(id);
		if (!selling) {
			own.stops.sales++;
			own.soldUntil = this._clock.now() + STOP_TAKES_MS;
			return this._stop(id, { sellsNoMore: true }, async () => { if (counts(this._now(id).offer)) await this._post(id); });
		}
		const { sales } = own.stops;
		return this.exchange._turn(id, async () => {
			this.exchange.ready(id);
			await own.beating;
			if (own.stops.sales !== sales) return;
			this._change(id, { selling: true });
			delete own.wish.sellsNoMore;
			await this._post(id).catch((err) => { throw httpError(409, 'NOT_STARTED', `It does not sell yet. The reason: ${err.message} The app tries again.`); });
		});
	}

	// ── What the page shows ──

	/**
	 * How it trades, its offer, its price and what was traded today. `primary` is
	 * what its module says now, or null while nobody answers: it alone says that
	 * something is stopped, or that it trades. One that is `blind` cannot check a
	 * block now, and sells nothing without.
	 */
	view(id, primary, blind = false) {
		const own = this._own(id);
		const { offer, stoppedAt } = this._now(id);
		const here = Array.isArray(primary?.assets) ? primary : null;
		if (stoppedAt && here?.stopped === null) delete own.told.stop;
		const refused = here && this._holds(id, here) ? null : own.refused;
		// The module keeps a stop of everything itself, and that nothing is sold only the record says.
		const unwritten = own.wish.stoppedAt && here?.stopped == null ? 'all' : own.wish.sellsNoMore ? 'sales' : null;
		const trading = { ...tradingOf({ offer, stoppedAt, refused, soldUntil: own.soldUntil, blind }, here), ...(unwritten && { unwritten }) };
		if (!counts(offer)) {
			const { earn, walletSats, days } = SUGGESTED;
			const largest = here?.coins?.keep?.sats ?? walletSats;
			const form = { assetId: offer?.assetId ?? null, worth: { kind: 'dollars', amount: '1' }, earn, largest: String(largest), most: String(largest * days) };
			return { trading, offer: offer && { assetId: offer.assetId, name: offer.name ?? null, counts: false }, form, price: null, today: null };
		}
		const { assetId, name, decimals, worth, earnPpm, largestSats, mostSats, selling, revision } = offer;
		return {
			trading,
			offer: { assetId, name, decimals, worth, earn: percent(earnPpm), largestSats, mostSats, selling, revision, counts: true, missing: here && missingOf(offer, here) },
			form: formOf(offer),
			price: own.feed && priceOf(own.feed, this.manager.prices.called, this._clock),
			today: here && todayOf(offer, here, this._bidNow(id) ?? own.bids.at(-1)?.bid ?? offer.day.lowest)
		};
	}

	/** The bid by the price that counts now, or null without one. */
	_bidNow(id) {
		const { offer } = this._now(id);
		const { feed } = this._own(id);
		if (!feed || feed.found.why !== null) return null;
		const { mid } = feed.found;
		return bidOf(rateOf({ worth: offer.worth, decimals: offer.decimals, price: mid && { mid, market: feed.market } }), offer.earnPpm);
	}

	/** The raise of "most a day" with which so many units more fit into today, or null without a price. */
	raiseFor(id, side, needs, primary) {
		const { offer } = this._now(id);
		const bid = counts(offer) ? this._bidNow(id) : null;
		const usedSats = bid === null ? null : todayOf(offer, primary, bid)?.[side].usedSats ?? null;
		if (usedSats === null) return null;
		const { found: { mid }, typed } = this._own(id).feed;
		const mostSats = raiseTo({ ...offer, usedSats, needSats: satsFor(needs, bid) });
		return { mostSats, same: mostSats === offer.mostSats, units: String(unitsFor(offer.largestSats, bid)), revision: offer.revision, dollars: mid && decimal.write(mid), typed: !!typed,
			far: this._far(id, { fields: offer, bid, about: offer, before: offer, day: primary.day }), ...risksOf(mostSats) };
	}
}

/** An offer as the texts of the form that would make it again. */
function formOf({ assetId, worth, earnPpm, largestSats, mostSats }) {
	const kind = worth.token ?? Object.keys(worth)[0];
	return { assetId, worth: { kind, amount: worth[kind] ?? null }, earn: percent(earnPpm), largest: String(largestSats), most: String(mostSats) };
}

/** When the count of a day begins anew after `now`. */
const nextDay = (now) => new Date(now).setUTCHours(24, 0, 0, 0);

/** What it does now, by what the module says. `until` is when a side that is used up trades again. */
function tradingOf({ offer, stoppedAt, refused, soldUntil, blind }, primary) {
	if (primary && primary.stopped !== null) return { state: 'stopped', since: stoppedAt ?? primary.stopped };
	if (stoppedAt) return { state: 'stopping', since: stoppedAt, until: stoppedAt + STOP_TAKES_MS };
	if (!offer) return { state: 'none' };
	if (!counts(offer)) return { state: 'old' };
	if (!primary) return { state: 'unknown' };
	const here = primary.assets.find(({ assetId }) => assetId === offer.assetId);
	if (!offer.selling && here?.offer && here.offer.maxUnitsOut !== '0') return { state: 'sells-still', until: soldUntil, why: refused };
	if (!here?.offer || refused) return { state: 'untaken', why: refused };
	const { today, units } = here;
	if (here.price.reason || here.offer.maxUnitsIn === '0' || primary.terms?.reason === 'ROUTING_TERMS_LOW' || today.out.used === null) return { state: 'waits' };
	const until = nextDay(primary.now);
	const offered = offer.selling && here.offer.maxUnitsOut !== '0';
	// It sells to the wallets on its list, and where the network limits it to nobody while there is no list.
	const unnamed = offered && (primary.named ? !primary.named.length : primary.mostWalletsSats != null);
	// What the module may not sell, or cannot now, it still buys back. Why stands in the warnings.
	const barred = offered && (blind || !!primary.warnings?.some(({ code, assetId }) => code === 'ONE_ASSET_ONLY' || (code === 'ASSET_NOT_TAKEN' && assetId === offer.assetId)));
	const sells = offered && !unnamed && !barred && today.out.left !== '0';
	const buys = today.in.left !== '0';
	if (!sells && !buys) return { state: 'used-up', until };
	if (lacksCoin(primary)) return { state: 'no-coin' };
	if (!sells) return { state: 'buys', ...(!barred && (unnamed ? { why: 'unnamed' } : offered && { until })) };
	if (units?.switchable === '0') return { state: 'no-units', ...(!buys && { until }) };
	return buys ? { state: 'trades' } : { state: 'sells', until };
}

function priceOf(feed, names, clock) {
	const { at, typedAt, from, sources, fault, ...said } = feed.state();
	return { ...said, market: feed.market, ageMs: at === null ? null : ageOf(feed.found, clock), typedAt, from: names(from), sources: sources.map(({ name, price, error }) => ({ name, price, error })), fault: fault === HELD ? null : fault };
}

/** The units that it lacks for a wallet of the largest size, or null when it has them, or when that is not known. */
function missingOf({ assetId, largestSats, bid }, { assets }) {
	const has = assets.find((one) => one.assetId === assetId)?.units?.switchable ?? null;
	const lacks = has === null ? 0n : takesFor(unitsFor(largestSats, bid)) - BigInt(has);
	return lacks > 0n ? String(lacks) : null;
}

/**
 * The day as the module counts it, in units and in sats. What is used is what
 * its units came to at the most, and what is left makes that up to what was
 * typed. By `bid`, the price of now, it can be less: the units that are left
 * are those of the lowest price of the day. `largest` is what the largest
 * wallet gets by it.
 */
function todayOf(offer, { now, day, assets }, bid) {
	const here = assets.find(({ assetId }) => assetId === offer.assetId);
	if (!here) return null;
	const kept = offer.day.day === day ? offer.day : { ...offer.day, before: NOTHING };
	const side = (which) => {
		const { used, left } = here.today[which];
		const quoted = here.quoted?.[which] ?? null;
		if (used === null) return { used, left, usedSats: null, leftSats: null, quoted };
		const usedSats = tradedSats(kept, which, used);
		const rest = Math.max(0, offer.mostSats - usedSats);
		const leftSats = left === '0' ? 0 : left === null || BigInt(left) >= unitsFor(rest, bid) ? rest : satsFor(left, bid);
		return { used, left, usedSats, leftSats, quoted };
	};
	return { endsAt: nextDay(now), largest: String(unitsFor(offer.largestSats, bid)), out: side('out'), in: side('in') };
}

module.exports = { Offer, counts };
