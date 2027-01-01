'use strict';

/** What the owner is told of an asset exchange that runs, from what its engine and its module answer. */
const { byDayAlone } = require('./amounts');
const { RAISE_COIN } = require('./limits');

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
/** Whether the engine counts a channel as ended. That says nothing about when its money is home. */
const over = ({ state }) => OVER.has(state);

const CLOSING = new Set(['SHUTTING_DOWN', 'NEGOTIATING_CLOSING']);
/** The state that a channel has, or that it goes back to when its two nodes meet again. */
const stateOf = ({ state, preReestablishState }) => (state === 'AWAITING_REESTABLISH' ? preReestablishState ?? state : state);
const isClosing = (row) => CLOSING.has(stateOf(row));

/** Those closed by force that wait for one of these, in the engine's words: for its way out until a block has that, then for what it paid out. */
const waitingFor = (channels, ...words) => (Array.isArray(channels) ? channels : []).filter(({ exit, closeStatus }) => [exit, ...(closeStatus?.outputs ?? [])].some((one) => words.includes(one?.waitsFor)));

/** What somebody else said, as a sentence of its own. */
const sentence = (said) => String(said).trim().replace(/[.\s]+$/, '') + '.';

const sats = (amount) => Number(amount).toLocaleString('en-US');

/** An amount of an asset, with all its decimal places. The page writes them alike (lib/asset-amount.js). */
function amountOf(units, decimals) {
	const digits = String(units).padStart(decimals + 1, '0');
	const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	return decimals ? `${whole}.${digits.slice(-decimals)}` : whole;
}

function linkOf(info) {
	const without = (linkProblem) => ({ link: null, linkProblem });
	if (!info) return without('Its link cannot be read now.');
	const { irohUri, irohRelayOnly, irohListenError } = info;
	if (irohListenError)
		return without(`Its link does not work now, so no wallet can reach it. The app tries again. The reason: ${sentence(irohListenError.message)}`);
	if (!irohUri) return without('Its link is not ready yet. That can take half a minute.');
	if (irohRelayOnly !== true) return without('Its link is not shown, because it would give away the address of this Umbrel.');
	return { link: irohUri, linkProblem: null };
}

/** Every node with a channel that has not ended, and every node that is connected, but for `own`, the way to the network. Null when it cannot be read. */
function walletsOf(peers, channels, own = new Set()) {
	if (!Array.isArray(peers) || !Array.isArray(channels)) return null;
	const connected = new Set(peers.filter(({ state }) => state === 'ready').map(({ pubkey }) => pubkey));
	const withChannel = new Set(channels.filter((row) => !over(row) && (row.auxiliary || !own.has(row.peerPubkey))).map(({ peerPubkey }) => peerPubkey));
	return [...new Set([...withChannel, ...[...connected].filter((nodeId) => !own.has(nodeId))])]
		.map((nodeId) => ({ nodeId, connected: connected.has(nodeId), channel: withChannel.has(nodeId) }));
}

const WARNINGS = {
	NO_FREE_COIN: ({ needs }) => `It has no bitcoin coin of at least ${sats(needs)} sats free for fees, so no wallet can change to an asset or back.`,
	SPARE_COINS_LOW: ({ has, needs }) => `It has ${sats(has)} of the ${sats(needs)} small bitcoin coins that it keeps ready for fees, so payments in an asset can be refused.`,
	RECORDS_UNREADABLE: () => 'Some of its records cannot be read, so not everything is shown.',
	BITCOIN_SHORT: ({ has, needs }) => `If every wallet changed back now, it would be ${sats(needs - has)} sats short.`,
	ROUTING_TERMS_LOW: () => 'It asks less for routing than its module allows, so it trades nothing.',
	PRIMARY_FULL: ({ has, needs }) => `The wallets behind it hold ${sats(has)} sats' worth of assets together, and ${sats(needs)} is the most. One that would go above that cannot change until another has changed back. They can all still pay, be paid and change back.`
};

/** That a wallet of the app has its words. */
const twin = ({ name }) => ({
	code: 'WORDS_IN_USE',
	message: `The wallet "${name}" on this Umbrel has the words of this exchange, and two with the same words can lose money. Close that wallet's channels, if it has any, then delete it.`
});

/** Those that more bitcoin ends, unless the module makes its coins itself. */
const COINS = new Set(['NO_FREE_COIN', 'SPARE_COINS_LOW']);

/** Whether no coin pays for a switch now. One can use those of a split before they have a block. The claim of a payment cannot. */
const lacksCoin = ({ warnings, coins }) => !!warnings?.some(({ code }) => code === 'NO_FREE_COIN') && !coins?.keep?.split;

/**
 * Whether nobody waits for a coin that the module warns of: before the first offer,
 * where it stands there already that nobody has asked for its coins yet, or that
 * they are enough for no wallet.
 */
const isEarly = (keep, offer) => !offer?.counts && (keep === null || keep?.enoughFor === 0);

/** A moment in a sentence. The page writes it as the time of its own browser. */
const at = (ms) => `{{${ms}}}`;

/** What its module lacks to check the chain, by the code of that. Where the network limits it, nothing that needs a new block goes on without. */
const CHAIN = {
	CHAIN_NO_ANSWER: ({ since }) => `Since ${at(since)} its Electrum server has not answered, or has given too little to check a block. Until that ends`,
	CHAIN_SILENT: () => 'The newest block from its Electrum server is more than a day old. Until a new one comes'
};
const chainFault = (failing) => (Array.isArray(failing) ? failing : []).filter(({ code }) => Object.hasOwn(CHAIN, code)).sort((a, b) => a.since - b.since)[0];
function ofChain(failing) {
	const fault = chainFault(failing);
	return fault && { code: fault.code, message: `${CHAIN[fault.code](fault)} no wallet can change to an asset, and a change or a close that is under way waits. If it lasts an hour, use another server.`, press: 'server' };
}
const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
/** A price as a text of digits, to the cent. */
const dollarsOf = (price) => Number(price).toLocaleString('en-US', { minimumFractionDigits: /\./.test(price) ? 2 : 0, maximumFractionDigits: 2 });

/** Why there is no price, from what the feed says (S/price/feed.js). */
function whyNoPrice({ why, waits, last, waitsUntil, sources, fault }) {
	const speak = sources.filter(({ price }) => price);
	const silent = sources.filter(({ price }) => !price);
	if (why === 'ended') return 'the price that you typed is over';
	if (why === 'apart') return `the exchanges do not agree: ${list(speak.map(({ name, price }) => `${name} says ${dollarsOf(price)}`))}`;
	if (why === 'waits') return last ? `the price jumped from ${dollarsOf(last)} to ${dollarsOf(waits)} dollars. It counts from ${at(waitsUntil)} on if it holds` : `only ${list(speak.map(({ name }) => name))} answer. Their price counts from ${at(waitsUntil)} on if they go on to agree`;
	if (why === 'few') {
		if (silent.some(({ error }) => error?.code === 'no-tor')) return 'the app asks the exchanges over Tor alone, and has none';
		if (silent.some(({ error }) => error?.code === 'tor-down')) return 'Tor does not answer';
		return silent.some(({ error }) => error) ? `${list(silent.map(({ name }) => name))} ${silent.length === 1 ? 'does' : 'do'} not answer` : 'the exchanges are being asked';
	}
	return fault ? `the app cannot hand it over: ${fault === 'ENOSPC' ? 'the disk is full' : fault}` : 'it is on its way';
}

const dayOf = (ms) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'long' });
/** What an exchange may sell where the network limits it, to stand after "only". */
const sellable = (limits) => `an asset that ${limits?.mintedSince?.time ? `was issued since ${dayOf(limits.mintedSince.time)} and ` : ''}cannot be re-issued`;

/** That a close by force cannot go on without a coin that pays for it, and how much is enough by the estimate of now. */
function ofExits(channels, keep) {
	const waiting = waitingFor(channels, 'coin');
	if (!waiting.length) return null;
	const rate = Math.max(RAISE_COIN.leastRate, keep?.satPerVbyte ?? 0);
	const needs = waiting.reduce((sum, { htlcCount }) => sum + (RAISE_COIN.sats + RAISE_COIN.payment * (htlcCount ?? 0)) * rate, 0);
	const which = waiting.length === 1 ? 'A channel that was closed by force waits for bitcoin to pay its fee.' : `${waiting.length} channels that were closed by force wait for bitcoin to pay their fees.`;
	return { code: 'EXIT_COIN_SHORT', message: `${which} Add about ${sats(Math.ceil(needs / 1000) * 1000)} sats.`, press: 'bitcoin' };
}

/** What keeps the wallets behind it from coming back comes first, then what keeps them from paying, then what keeps others from changing. */
const ORDER = ['WORDS_IN_USE', 'OFFER_OLD', 'OFFER_NOT_TAKEN', 'OFFER_MISSING', 'PRICE_MISSING', 'PRICE_STALE', 'COUNT_UNREAD', 'UNREAD', 'RECORDS_UNREADABLE',
	'LIMIT_LOW in', 'CAP_SHORT in', 'CAP_NEAR in', 'EXIT_COIN_SHORT', 'BITCOIN_SHORT', 'NO_FREE_COIN', 'ROUTING_TERMS_LOW', 'CHAIN_NO_ANSWER', 'CHAIN_SILENT', null, 'SPARE_COINS_LOW', 'WALLET_NOT_NAMED', 'ASSET_NOT_TAKEN', 'ONE_ASSET_ONLY', 'PRIMARY_FULL', 'NO_NETWORK_CHANNEL', 'LOW_HERE', 'LOW_THERE', 'CAP_SHORT out', 'CAP_NEAR out',
	'LIMIT_LOW out', 'UNITS_SHORT', 'HISTORY_LONG', 'NO_UNITS', 'FEW_PIECES', 'BITCOIN_MISSING'];
const rankOf = ({ code, side }) => {
	const [own, unknown] = [ORDER.indexOf(side ? `${code} ${side}` : code), ORDER.indexOf(null)];
	return own < 0 ? unknown : own;
};
/** Those that stand first on the page, before anything else. */
const isFirst = (one) => rankOf(one) < ORDER.indexOf('SPARE_COINS_LOW');

/** The most units that one wallet has in its channel. */
const fullestOf = (wallets) => wallets.reduce((most, { units }) => (BigInt(units) > most ? BigInt(units) : most), 0n);

/** What the limits of one side keep wallets from, and the raise that ends it. */
function ofLimits({ code, direction: side, has, needs }, { offer, today, raise, limits }, asset, name) {
	const until = at(today.endsAt);
	// A limit that is too low for anybody says nothing of how much of it is left.
	const left = code === 'CAP_NEAR' ? has : today[side].left;
	const tell = (is, message, units) => ({ code: is, side, message, press: 'raise', raise: raise?.(side, units) ?? null });
	/** By the module's own measure: whether less than so many units are left, or no more than a fifth of the day. That it cannot be read stands there already. */
	const nears = (units) => left !== null && (BigInt(left) < BigInt(units) ? 'CAP_SHORT' : BigInt(left) * 5n <= BigInt(asset.offer.dailyUnits[side]) && 'CAP_NEAR');
	if (side === 'out') {
		// One that is too large changes on no day, and the day goes on for the others.
		const tooLarge = code === 'LIMIT_LOW';
		// Where a raise lets that one in, it is offered for both, so that the first press ends both.
		const byDay = tooLarge && byDayAlone(offer, limits);
		const is = nears(tooLarge ? today.largest : needs);
		const most = tooLarge && !byDay ? today.largest : needs;
		const wide = `A wallet behind it has a channel that is too large to change to ${name}`;
		return [
			left === '0' ? tell('CAP_SHORT', `Today's limit for selling is used up: no wallet can change to ${name} or be paid in it until ${until}.`, most)
				: is && tell(is, `Near today's limit for selling. At the limit no wallet can change to ${name} or be paid in it until ${until}.`, most),
			tooLarge && (byDay ? tell(code, `${wide} while the most a day is ${sats(offer.mostSats)} sats.`, needs)
				: { code, side, message: `${wide}: the largest wallet is ${sats(offer.largestSats)} sats.`, press: 'offer' })
		];
	}
	// The module reckons with a bitcoin channel that could change as well, also with one that is too large for this offer. Nobody in that has anything to change back.
	const fullest = asset.wallets ? fullestOf(asset.wallets) : BigInt(needs);
	const full = fullest < BigInt(needs) ? fullest : BigInt(needs);
	if (left === '0') return tell('CAP_SHORT', `Today's limit is used up: no wallet can pay or change back until ${until}.`, full);
	if (code === 'LIMIT_LOW' && BigInt(has) < full)
		return tell(code, `The price has moved: a wallet with ${amountOf(full, asset.unit?.decimals ?? 0)} ${name} in its channel cannot change back while the most a day is ${sats(offer.mostSats)} sats.`, full);
	const is = nears(full);
	return is && tell(is, is === 'CAP_SHORT' ? `Today's limit is nearly used up: a full wallet cannot change back before ${until}.` : `Near today's limit. At the limit no wallet can pay or change back until ${until}.`, full);
}

/** What the module says of an offer, its price and its limits, each with what ends it. Undefined where it is of something else. */
function ofOffer(warning, about, primary) {
	const { trading, price, today, stock, limits } = about;
	const { code, assetId, since } = warning;
	const asset = primary.assets?.find((one) => one.assetId === assetId);
	const name = called({ assetId: assetId ?? '', name: asset?.unit?.ticker ?? asset?.unit?.name });
	const stuck = 'they can neither pay, be paid nor change back';
	switch (code) {
		case 'OFFER_MISSING':
			// Why it is so stands there already.
			if (['old', 'untaken'].includes(trading?.state)) return null;
			return { code, message: `Nothing is offered for ${name}, and wallets hold it: ${stuck}.`, press: 'offer' };
		case 'PRICE_MISSING':
		case 'PRICE_STALE':
			// Nobody misses a price while nothing is traded anyway, nor that of an asset that is not offered.
			if (['stopped', 'stopping', 'old', 'untaken'].includes(trading?.state) || !price || !since) return null;
			return { code, message: `No price since ${at(since)}: ${sentence(whyNoPrice(price))} No wallet can trade, pay or change back.`, press: price.market ? 'price' : undefined };
		case 'LIMIT_LOW':
		case 'CAP_NEAR':
			// Where nothing is traded by an offer, its limits are nobody's worry.
			return today ? ofLimits(warning, about, asset, name) : null;
		case 'ASSET_NOT_TAKEN':
			return { code, message: `${name} is not sold: this exchange can sell only ${sellable(limits)}. Press "Stop selling", so that it goes on buying it back.` };
		case 'ONE_ASSET_ONLY':
			return { code, message: 'It can sell only one asset here, and more than one is on offer, so it sells none. Offer the one that it is to sell.', press: 'offer' };
		case 'HISTORY_LONG':
			return { code, message: `What it has of ${name} went through too many hands for a switch. Add a new piece.`, press: 'units' };
		case 'UNITS_SHORT':
			// The module goes by the wallets that are there, and the owner by the largest that he lets in (shortOf).
			return stock ? null : { code, message: `Not enough ${name}.`, press: 'units' };
		default:
			return undefined;
	}
}

/** What the module warns of, in words, and what the app itself sees of the offer, the stock and the way to the network. The worst comes first. */
function warningsOf(primary, about = {}) {
	const { trading, offer, stock, channel, limits, named, failing, channels } = about;
	const said = new Map();
	const tell = (one) => said.set(one.message, one);
	if (trading?.state === 'old')
		tell({ code: 'OFFER_OLD', message: `Nothing is traded until you have looked at the offer again: this version of the app finds the price in another way than the one before. Wallets that hold ${called(offer)} can neither pay, be paid nor change back until then.`, press: 'offer' });
	if (trading?.state === 'untaken')
		tell({ code: 'OFFER_NOT_TAKEN', message: `The exchange has not taken the offer, so nothing is traded.${trading.why ? ` The reason: ${sentence(trading.why)}` : ''} The app tries again.`, press: 'offer' });
	for (const one of limits ? [ofChain(failing), ofExits(channels, primary?.coins?.keep)] : []) if (one) tell(one);
	if (named?.length === 0) tell({ code: 'WALLET_NOT_NAMED', message: 'None yet, so no wallet can change to an asset.', press: 'named' });
	if (!Array.isArray(primary?.warnings)) tell({ code: 'UNREAD', message: 'What it is short of cannot be read now.' });
	else {
		const { keep } = primary.coins ?? {};
		if (about.today && about.today.out.used === null) tell({ code: 'COUNT_UNREAD', message: `What was traded today cannot be read, so nothing is until ${at(about.today.endsAt)}.` });
		for (const warning of primary.warnings) {
			const { code } = warning;
			if (COINS.has(code) && (isEarly(keep, offer) || (code === 'NO_FREE_COIN' && !lacksCoin(primary)))) continue;
			// The app says it from the list itself, also before there is an offer and where the list is an empty one.
			if (code === 'WALLET_NOT_NAMED') continue;
			const own = ofOffer(warning, about, primary);
			for (const one of [own].flat()) if (one) tell(one);
			if (own !== undefined) continue;
			const message = Object.hasOwn(WARNINGS, code) ? WARNINGS[code](warning) : `It reports a problem that this version of the app has no words for: ${code}.`;
			tell({ code, message, ...(((COINS.has(code) && !keep) || code === 'BITCOIN_SHORT') && { press: 'bitcoin' }) });
		}
	}
	for (const one of channel ? shortOf(stock, channel, offer) : []) tell(one);
	return [...said.values()].sort((a, b) => rankOf(a) - rankOf(b)).map((one) => ({ ...one, first: isFirst(one) }));
}

const WAITS = {
	// What one more payment has to bring stands beside it.
	COINS_SHORT: null,
	COINS_UNCONFIRMED: 'The bitcoin that came in waits for its block. After that it is split into coins of the right size.',
	SPLIT_AFTER_PAYMENT: 'Payments need the small coins now. New ones are made after that.',
	SPLIT_AFTER_SWITCH: 'A wallet is switching its channel, or may do so now. After that, the bitcoin is split into coins of the right size.',
	SPLIT_FEES_HIGH: 'Fees are high now. Once they fall, the bitcoin is split into coins of the right size.',
	SPLIT_DAY_LIMIT: 'The bitcoin was split as often as it may be in 24 hours, or that has cost as much as it may. After that it goes on.',
	PRIMARY_STOPPED: 'It does not trade now, and until it does again its bitcoin is not split.',
	RECORDS_UNREADABLE: 'Some of its records cannot be read, so its bitcoin is not split.',
	ASSETS_STARTING: 'It is still starting.'
};

/** Why the module makes no coins of the right size now, or null. */
function waitOf({ reason }) {
	if (!reason) return null;
	return Object.hasOwn(WAITS, reason) ? WAITS[reason] : `It waits for something that this version of the app has no words for: ${reason}.`;
}

/** An asset's name is its issuer's, who can write anything there. */
const called = ({ assetId, name }) => (name ? `"${[...name].length > 14 ? [...name].slice(0, 13).join('') + '\u{2026}' : name}"` : `the asset ${assetId.slice(0, 12)}`);

/** What it is short of beside that, each with what the owner can press for it. */
function shortOf(stock, channel, offer = null) {
	const found = [];
	const short = (code, message, press) => found.push({ code, message, press });
	if (stock) {
		const { keep } = stock.bitcoin;
		if (keep?.missingSats > 0) {
			const has = keep.enoughFor === null ? 'It takes more bitcoin.' : `Bitcoin for ${sats(keep.enoughFor)} of ${sats(keep.wallets)} ${keep.wallets === 1 ? 'wallet' : 'wallets'}.`;
			short('BITCOIN_MISSING', `${has} Add ${sats(keep.missingSats)} sats in one payment, at today's fees.`, 'bitcoin');
		}
		const asked = stock.units.filter((one) => one.asked && one.pieces);
		const { missing } = offer ?? {};
		if (missing) short('UNITS_SHORT', `Not enough ${called(offer)} for a wallet of ${sats(offer.largestSats)} sats. Add ${amountOf(missing, offer.decimals)}.`, 'units');
		if (!stock.units.some((one) => one.asked)) short('NO_UNITS', 'It has no units, so no wallet can change bitcoin into an asset.', 'units');
		// One for each wallet that switches, and one to spare: what a quote counts on, no other quote does.
		if (keep) {
			for (const asset of asked.filter((one) => one.pieces.length <= keep.wallets))
				short('FEW_PIECES', `It has ${sats(asset.pieces.length)} of the ${sats(keep.wallets + 1)} pieces of ${called(asset)} that it takes: one for each wallet, and one to spare.`, 'units');
		}
	}
	if (channel.state === 'none') short('NO_NETWORK_CHANNEL', 'No channel leads from it to the network, so the wallets behind it can pay only each other.', 'channel');
	if (channel.even?.to === 'exchange')
		short('LOW_HERE', `Payments out will soon fail: only ${sats(channel.here)} of ${sats(channel.sats)} sats of its channel to the network are on its side.`, 'even');
	if (channel.even?.to === 'wallet')
		short('LOW_THERE', `Payments to the wallets behind it will soon fail: only ${sats(channel.there)} of ${sats(channel.sats)} sats of its channel to the network are on the other side.`, 'even');
	return found;
}

module.exports = { amountOf, called, chainFault, dayOf, dollarsOf, fullestOf, isClosing, lacksCoin, linkOf, over, sats, sellable, sentence, shortOf, stateOf, twin, waitOf, waitingFor, walletsOf, warningsOf };
