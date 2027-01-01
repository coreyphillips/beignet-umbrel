'use strict';

/**
 * The trading side of a module in the role of the primary: its offers, the price
 * that it asks for, its quotes, the count of a day and its stop, by the rules of
 * the library (extension-primary.ts, extension-price.ts, extension-trades.ts and
 * extension-primary-view.ts of packages/beignet/src). A test trades with it the
 * way that wallets would, as much and as often as it lets them.
 *
 * `state` is all that it keeps over a restart. A test may change it, too:
 *   stock    by asset: `{ unit, pieces, wallets }`, as `GET /primary` has them, and
 *            `taken: false` for one that the network's limits do not let it sell
 *   widest   the sats of the largest bitcoin channel behind it
 *   unread   the count of the day cannot be read
 *   limits   what the network limits, as `GET /info` has it, or null
 */
const fs = require('node:fs');

const SIDES = ['out', 'in'];
const PRICE_LIVES_MS = 120_000;
const QUOTE_LIVES_MS = 600_000;
const MOST_UNITS = 2n ** 64n - 1n;
const FIELDS = { offer: ['assetId', 'spreadPpm', 'maxUnitsOut', 'maxUnitsIn', 'dailyUnits', 'room'], dailyUnits: ['out', 'in'], room: ['sharePpm', 'maxUnits'] };
const PRIMARY = '/x/assets/primary';
/** What the module names on mainnet (extension-networks.ts). */
const LIMITS = { leastSats: 100000, mostSats: 1000000, walletsSats: 5000000, assets: 1, mintedSince: { height: 978493, time: 1796229686000 } };
const MOST_NAMED = 1000;

const bad = (message) => ({ status: 400, error: { code: 'INVALID_PARAMS', message } });
const no = (code, message) => ({ status: 409, error: { code, message } });
const only = (value, fields) => value && typeof value === 'object' && Object.keys(value).sort().join() === [...fields].sort().join();
const isUnits = (value) => typeof value === 'string' && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= MOST_UNITS;
const isWhole = (value, most) => Number.isSafeInteger(value) && value >= 0 && value <= most;
const isOffer = (one) => only(one, FIELDS.offer) && only(one.dailyUnits, FIELDS.dailyUnits) && only(one.room, FIELDS.room) && /^[0-9a-f]{64}$/.test(one.assetId) &&
	isWhole(one.spreadPpm, 500000) && isWhole(one.room.sharePpm, 1000000) &&
	[one.maxUnitsOut, one.maxUnitsIn, one.dailyUnits.out, one.dailyUnits.in, one.room.maxUnits].every(isUnits);

const empty = () => ({ offers: [], stopped: null, used: {}, quotes: [], trades: [], stock: {}, widest: 0, unread: false, limits: null, named: null });

/** `price` is what the loader gives the module: `(assetId) => Promise<{ rate, time } | null>`. */
function trader({ state = empty(), price = async () => null, now = Date.now } = {}) {
	const prices = new Map();
	const gaps = new Map();
	const dayOf = () => new Date(now()).toISOString().slice(0, 10);
	const usedOf = (assetId, side) => BigInt(state.used[dayOf()]?.[assetId]?.[side] ?? 0);
	const live = () => state.quotes.filter((one) => one.until > now());
	const quotedOf = (assetId, side) => live().filter((one) => one.assetId === assetId && one.side === side).reduce((sum, { units }) => sum + BigInt(units), 0n);
	const mostOf = (offer, side) => BigInt(side === 'out' ? offer.maxUnitsOut : offer.maxUnitsIn);
	const leftOf = (offer, side) => (mostOf(offer, side) && BigInt(offer.dailyUnits[side]) > usedOf(offer.assetId, side) ? BigInt(offer.dailyUnits[side]) - usedOf(offer.assetId, side) : 0n);

	const sells = (offer) => mostOf(offer, 'out') > 0n;
	const isTaken = ({ assetId }) => !state.limits || state.stock[assetId]?.taken !== false;
	const sellsSeveral = (offers) => !!state.limits && offers.filter(sells).length > 1;
	const sellsTo = (peer) => state.named?.includes(peer) ?? !state.limits;
	/** What the units of all wallets are worth, in sats. Null without a price for them. */
	const walletsSats = () => {
		let sum = 0;
		for (const [assetId, { wallets = [] }] of Object.entries(state.stock)) {
			const held = wallets.reduce((all, { units, own = '0' }) => all + BigInt(units) - BigInt(own), 0n);
			if (held && !prices.has(assetId)) return null;
			if (held) sum += (Number(held) / prices.get(assetId).rate) * 1e8;
		}
		return Math.round(sum);
	};

	const gapOf = (assetId) => {
		const last = prices.get(assetId);
		const reason = !last ? 'PRICE_MISSING' : now() - last.time > PRICE_LIVES_MS ? 'PRICE_STALE' : null;
		if (!reason) gaps.delete(assetId);
		else if (gaps.get(assetId)?.reason !== reason) gaps.set(assetId, { reason, since: now() });
		return gaps.get(assetId) ?? null;
	};
	/** One round of the prices. What is no price drops the last one, and none older than it is taken. */
	const ask = () => Promise.all(state.offers.map(async ({ assetId }) => {
		const said = await Promise.resolve(price(assetId)).catch(() => null);
		if (!(said && Number.isFinite(said.rate) && said.rate > 0 && Number.isSafeInteger(said.time) && said.time <= now())) prices.delete(assetId);
		else if (!(said.time < prices.get(assetId)?.time)) prices.set(assetId, said);
	}));

	/** Units for one bitcoin at which it sells, or buys. */
	const rateOf = (offer, side) => prices.get(offer.assetId).rate * (1 + ((side === 'out' ? -1 : 1) * offer.spreadPpm) / 1e6);

	/** Why it gives no quote for this now, or the quote. It holds its units until it is taken or over. `peer` is the wallet that asks. */
	function quote(side, units, { assetId = state.offers[0]?.assetId, livesMs = QUOTE_LIVES_MS, peer } = {}) {
		const offer = state.offers.find((one) => one.assetId === assetId);
		if (state.stopped !== null) return 'PRIMARY_STOPPED';
		if (state.unread) return 'RECORDS_UNREADABLE';
		if (!offer) return 'NOT_OFFERED';
		if (side === 'out' && !sellsTo(peer)) return 'WALLET_NOT_NAMED';
		if (side === 'out' && (!isTaken(offer) || sellsSeveral(state.offers))) return 'LIMIT';
		if (gapOf(assetId)) return gapOf(assetId).reason;
		if (BigInt(units) + quotedOf(assetId, side) > mostOf(offer, side)) return 'LIMIT';
		if (BigInt(units) + quotedOf(assetId, side) > leftOf(offer, side)) return 'CAP';
		const one = { id: (state.quotes.at(-1)?.id ?? 0) + 1, assetId, side, units: String(units), rate: rateOf(offer, side), price: prices.get(assetId), at: now(), until: now() + livesMs };
		state.quotes = [...live(), one];
		return one;
	}
	/** A wallet takes a quote that it has. */
	function take(one) {
		if (!live().includes(one)) return 'QUOTE_EXPIRED';
		const day = dayOf();
		const count = (state.used[day] ??= {})[one.assetId] ??= { out: '0', in: '0' };
		count[one.side] = String(BigInt(count[one.side]) + BigInt(one.units));
		state.quotes = state.quotes.filter((other) => other !== one);
		const trade = { ...one, day, sats: (Number(one.units) / one.rate) * 1e8 };
		state.trades.push(trade);
		return trade;
	}

	function warningsOf() {
		const found = [];
		const warn = (code, { assetId = null, direction = null, since = null, has = null, needs = null } = {}) => found.push({ code, assetId, direction, since, has, needs });
		for (const offer of state.offers) {
			const { assetId } = offer;
			const gap = gapOf(assetId);
			if (gap) warn(gap.reason, { assetId, since: gap.since });
			const last = prices.get(assetId);
			const bought = last && mostOf(offer, 'out') ? BigInt(Math.floor((state.widest * rateOf(offer, 'out')) / 1e8)) : 0n;
			const share = (bought * BigInt(offer.room.sharePpm)) / 1000000n;
			const filled = bought + (share < BigInt(offer.room.maxUnits) ? share : BigInt(offer.room.maxUnits));
			const fullest = (state.stock[assetId]?.wallets ?? []).reduce((most, { units }) => (BigInt(units) > most ? BigInt(units) : most), 0n);
			for (const [direction, need] of [['out', bought], ['in', fullest > filled ? fullest : filled]]) {
				const [most, left, cap] = [mostOf(offer, direction), leftOf(offer, direction), BigInt(offer.dailyUnits[direction])];
				const about = { assetId, direction, needs: String(need) };
				if (!most) continue;
				if (most < need) warn('LIMIT_LOW', { ...about, has: String(most) });
				else if (!state.unread && (left < need || left * 5n <= cap)) warn('CAP_NEAR', { ...about, has: String(left) });
			}
		}
		for (const [assetId, { wallets = [] }] of Object.entries(state.stock))
			if (wallets.length && !state.offers.some((one) => one.assetId === assetId && mostOf(one, 'in'))) warn('OFFER_MISSING', { assetId, direction: 'in' });
		if (state.limits) {
			const { walletsSats: needs } = state.limits;
			const has = walletsSats();
			for (const offer of state.offers) if (sells(offer) && !isTaken(offer)) warn('ASSET_NOT_TAKEN', { assetId: offer.assetId, direction: 'out' });
			if (sellsSeveral(state.offers)) warn('ONE_ASSET_ONLY', { direction: 'out' });
			if (state.named === null && state.offers.some(sells)) warn('WALLET_NOT_NAMED', { direction: 'out' });
			if (has * 5 >= needs * 4) warn('PRIMARY_FULL', { direction: 'out', has, needs });
		}
		if (state.unread) warn('RECORDS_UNREADABLE');
		return found;
	}

	/** `GET /primary`, over what else of it a test or another stand-in says. */
	function view({ warnings = [], ...rest } = {}) {
		const both = (of) => Object.fromEntries(SIDES.map((side) => [side, of(side)]));
		const ids = [...new Set([...Object.keys(state.stock), ...state.offers.map(({ assetId }) => assetId)])];
		return {
			...rest,
			now: now(),
			stopped: state.stopped,
			day: dayOf(),
			walletsSats: walletsSats(),
			mostWalletsSats: state.limits?.walletsSats ?? null,
			named: state.named,
			assets: ids.map((assetId) => {
				const { unit = {}, pieces = [], wallets = [], coming = '0' } = state.stock[assetId] ?? {};
				const offer = state.offers.find((one) => one.assetId === assetId) ?? null;
				const sum = (amounts) => String(amounts.reduce((all, one) => all + BigInt(one), 0n));
				const last = prices.get(assetId);
				const gap = offer && gapOf(assetId);
				return {
					assetId,
					unit: { assetId, shortId: assetId.slice(0, 6), name: null, ticker: null, decimals: null, source: null, ...unit },
					offer,
					price: offer && { rate: last?.rate ?? null, time: last?.time ?? null, reason: gap?.reason ?? null, since: gap?.since ?? null },
					units: { inChannels: sum(wallets.map(({ own }) => own)), coming, onChain: sum(pieces), free: sum(pieces), pieces, histories: pieces.map(() => 1), quotedPieces: 0, switchable: sum(pieces), reason: null },
					wallets,
					today: state.unread ? { ...both(() => ({ used: null, left: null })), reason: 'RECORDS_UNREADABLE' }
						: { ...both((side) => ({ used: String(usedOf(assetId, side)), left: offer && String(leftOf(offer, side)) })), reason: null },
					quoted: both((side) => String(quotedOf(assetId, side))),
					underWay: both(() => ({ units: '0', sats: 0 }))
				};
			}),
			warnings: [...warningsOf(), ...warnings]
		};
	}

	return {
		state, ask, quote, take, view,
		/** Its routes, each over the rest of `GET /primary`. */
		routes: (rest = () => ({})) => ({
			[`GET ${PRIMARY}`]: () => view(rest()),
			[`POST ${PRIMARY}/offers`]: ({ offers }) => {
				if (!Array.isArray(offers) || !offers.every(isOffer)) return bad('an offer has no fields but ' + FIELDS.offer.join(', '));
				// The whole is refused then, and what it had stays.
				if (sellsSeveral(offers)) return no('ONE_ASSET_ONLY', 'A primary can sell only one asset on this network.');
				if (offers.some((one) => sells(one) && !isTaken(one))) return no('ASSET_NOT_TAKEN', 'This network takes no asset that has a group, or that was issued before those it takes.');
				for (const assetId of prices.keys()) if (!offers.some((one) => one.assetId === assetId)) prices.delete(assetId);
				state.offers = offers;
				void ask();
				return view(rest());
			},
			[`POST ${PRIMARY}/wallets`]: ({ wallets }) => {
				if (wallets !== null && !(Array.isArray(wallets) && wallets.length <= MOST_NAMED && wallets.every((one) => /^0[23][0-9a-f]{64}$/.test(one)))) return bad('wallets is the whole list of their node IDs, or null');
				state.named = wallets && [...new Set(wallets)];
				return view(rest());
			},
			[`POST ${PRIMARY}/stop`]: () => {
				state.stopped ??= now();
				state.quotes = [];
				return view(rest());
			},
			[`POST ${PRIMARY}/resume`]: async () => {
				prices.clear();
				state.stopped = null;
				await ask();
				return view(rest());
			}
		})
	};
}

/**
 * One in a daemon of its own, which keeps its state in `file` and asks for its
 * prices as often as a test can wait for them. What wallets would do comes by a
 * route that no daemon has: `{ stock }`, `{ quote: [side, units] }`, `{ take: id }`,
 * or `{ greedy: true }`, from when on they take whatever they get.
 */
const WALLETS = 'POST /stand-in/wallets';
function tradeIn(file, price, limits = null) {
	const state = { ...empty(), ...(fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8'))), limits };
	const own = trader({ state, price });
	let kept = null;
	const keep = () => {
		const now = JSON.stringify(state);
		if (now === kept) return;
		fs.writeFileSync(file + '.new', now);
		fs.renameSync(file + '.new', file);
		kept = now;
	};
	const most = (side) => {
		const offer = state.offers[0];
		const { left } = own.view().assets.find(({ assetId }) => assetId === offer?.assetId)?.today[side] ?? {};
		const free = offer && [BigInt(left ?? 0), BigInt(side === 'out' ? offer.maxUnitsOut : offer.maxUnitsIn)].reduce((a, b) => (a < b ? a : b));
		return free ? String(free) : null;
	};
	setInterval(() => void own.ask(), 100);
	setInterval(() => {
		for (const side of state.greedy ? SIDES : []) {
			const one = most(side) && own.quote(side, most(side));
			if (one?.id) own.take(one);
		}
		keep();
	}, 10);
	return {
		view: own.view,
		routes: (rest) => ({
			...own.routes(rest),
			[WALLETS]: ({ stock, quote, take, greedy }) => {
				if (stock) state.stock = stock;
				if (greedy !== undefined) state.greedy = greedy;
				return quote ? own.quote(...quote) : take ? own.take(state.quotes.find(({ id }) => id === take)) : {};
			}
		}),
		keep
	};
}

module.exports = { LIMITS, QUOTE_LIVES_MS, WALLETS, empty, tradeIn, trader };
