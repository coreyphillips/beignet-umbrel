/**
 * What the page says of an asset exchange's offer: what its numbers mean, the
 * price, the day, the two ways to stop and the end of a wallet's channel. The
 * app gives the figures (server/exchange), and the words stand here.
 */
import { assetAmount, assetName, sats } from './asset-exchange.js';
import { fmtDuration, fmtTime, shortId } from './format.js';
import { whyNone } from './price-sources.js';

/** A whole number with digits, or with commas in groups of three. Null for anything else, since 1,5 is two numbers to two people. */
export function readWhole(text) {
	const typed = text.trim();
	const digits = /^[1-9]\d{0,2}(,\d{3})+$/.test(typed) ? typed.replaceAll(',', '') : typed;
	const number = Number(digits);
	return /^(0|[1-9]\d*)$/.test(digits) && Number.isSafeInteger(number) ? number : null;
}

const DAY = 86400000;
const startOf = (ms) => new Date(ms).setHours(0, 0, 0, 0);
const daysTo = (ms, now) => Math.round((startOf(ms) - startOf(now)) / DAY);
const dateOf = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

/** A moment by the clock of this browser, to stand after "until" or "since": 7:00 PM, tomorrow at 1:00 AM, January 3 at 2:02 PM. */
export function moment(ms, now = Date.now()) {
	const days = daysTo(ms, now);
	const day = { '-1': 'yesterday', 0: null, 1: 'tomorrow' }[days];
	return day === null ? fmtTime(ms) : `${day ?? dateOf(ms)} at ${fmtTime(ms)}`;
}

/** The same to stand by itself: at 2:02 PM, yesterday at 2:02 PM, on January 3 at 2:02 PM. */
export function when(ms, now = Date.now()) {
	const days = daysTo(ms, now);
	return days === 0 ? `at ${fmtTime(ms)}` : Math.abs(days) === 1 ? moment(ms, now) : `on ${moment(ms, now)}`;
}

/** A sentence of the app, with the moments in it by the clock of this browser. */
export const said = (message, now = Date.now()) => message.replace(/\{\{(\d+)\}\}/g, (_, ms) => moment(Number(ms), now));

/** The next moment at which the count of a day begins anew. */
const nextCount = (now = Date.now()) => new Date(now).setUTCHours(24, 0, 0, 0);

const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
const number = (amount) => amount.toLocaleString('en-US');
/** A number that came as text, with commas and all its places. */
const grouped = (text) => text.replace(/^\d+/, (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
/** Dollars that came as text, to the cent. */
export const dollars = (text) => {
	const [whole, cents] = text.split('.');
	return grouped(cents === undefined ? whole : `${whole}.${cents.padEnd(2, '0').slice(0, 2)}`);
};
const ago = (ms) => (ms < 1000 ? 'now' : `${fmtDuration(Math.floor(ms / 1000))} ago`);

// ── What it does now ──

const TRYING = 'The app keeps trying.';
const notStopped = ({ until }, now) => `Not stopped yet: the exchange has not confirmed it. It gets no new price, so nothing is traded after ${moment(until, now)} at the latest. ${TRYING}`;

const STOPPED = { all: 'stopped everything', sales: 'stopped selling' };

/**
 * Whether it trades, by what its module says, or null where nothing is to be
 * said. That something is stopped stands there only once the module has said so.
 */
export function tradingLine(about, now = Date.now()) {
	const line = about.trading && stateLine(about, now);
	const what = line && STOPPED[about.trading.unwritten];
	return what ? `${line} That you ${what} is not saved yet, since the disk does not take it. If the app starts again before that, it is forgotten.` : line;
}

function stateLine({ ready, reason, trading, offer }, now) {
	const { state, since, until, why } = trading;
	if (!ready) {
		if (!offer && state === 'none') return null;
		// One that hangs may still trade by the last price that it has.
		if (reason?.code === 'NOT_ANSWERING') return state === 'stopping' ? notStopped(trading, now) : 'It does not answer, so whether it trades is not known.';
		return `Nothing is traded while it does not run.${state === 'stopping' ? ' When it runs again, it stays stopped.' : ''}`;
	}
	const name = offer && assetName(offer);
	switch (state) {
		case 'trades': return `It trades: wallets can change bitcoin to ${name} and back, and pay.`;
		case 'buys':
			if (why === 'unnamed') return `It buys ${name} back. It sells none before you have named a wallet.`;
			return until ? `It buys ${name} back, and sells none until ${moment(until, now)}.` : `It buys ${name} back and sells none.`;
		case 'sells': return `It sells ${name}, and buys none back until ${moment(until, now)}.`;
		case 'used-up': return `Nothing is traded until ${moment(until, now)}.`;
		case 'no-coin': return `No wallet can change bitcoin to ${name} or back now.`;
		case 'no-units': return `It buys ${until ? `no ${name} back until ${moment(until, now)}` : `${name} back`}, and has none now for a wallet to change to.`;
		case 'stopped': return `You stopped everything ${when(since, now)}. No wallet can pay, be paid or change back.`;
		case 'stopping': return notStopped(trading, now);
		case 'sells-still':
			return `It still sells: the exchange has not confirmed that it stopped.${why ? ` The reason: ${why}` : ''}${until ? ` Nothing is sold after ${moment(until, now)} at the latest.` : ''} ${TRYING}`;
		case 'none': return 'Nothing is offered yet, so no wallet can change bitcoin into an asset.';
		case 'unknown': return 'Whether it trades cannot be read now.';
		// Why stands in the warnings.
		default: return 'Nothing is traded now.';
	}
}

export const STOP_SELLING = (name) => `Wallets can then not change to ${name} or be paid in it. They can still pay and change back. An invoice that is out stays good for up to ten minutes.`;
export const STOP_ALL = 'Wallets can then not pay, be paid or change back until you start it again. What it has taken on already still ends.';

// ── What the numbers of an offer mean ──

export const mostHint = (endsAt = nextCount()) => `For what it sells and for what it buys, each. The count begins anew every day at ${fmtTime(endsAt)}.`;

/** What one unit is worth. */
export function worthOf(worth) {
	if (worth.token) return 'what USDT trades at';
	if (worth.sats) return `${grouped(worth.sats)} ${worth.sats === '1' ? 'sat' : 'sats'}`;
	return `${grouped(worth.dollars)} ${worth.dollars === '1' ? 'dollar' : 'dollars'}`;
}

/** What a wallet gets for its bitcoin and what is earned with it, at the price that the numbers were worked out by. */
export function numbersLines({ numbers, price }, { largest }) {
	const wallet = `wallet of ${sats(readWhole(largest))} gets up to ${assetAmount(numbers.units, numbers)}, and you earn about ${sats(numbers.earnSats)}. One ${assetName(numbers)} is worth ${grouped(numbers.unitSats)} sats.`;
	return [price ? `At ${dollars(price.dollars)} dollars for one bitcoin a ${wallet}` : `A ${wallet}`];
}

/** What one unit is worth is held against nothing, so this stands beside it, before the press. */
export const worthHint = (risks) => `Nothing checks this number.${risks ? ` Half of the real worth would cost you up to ${sats(risks.twiceSats)} a day, and a tenth of it up to ${sats(risks.tenfoldSats)}.` : ''}`;

/** What a wrong price can cost. `by`: "typed" for a price that was typed, "sats" where one unit is worth sats and there is no price. */
export function riskLine({ wrongSats, hardSats, worthSats, twiceSats, tenfoldSats }, by = null) {
	if (by === 'sats') return `If what one unit is worth is wrong by 10%, that costs you up to ${sats(worthSats)} a day.`;
	if (by === 'typed') return `If a price that you type is wrong by 10%, that costs you up to ${sats(wrongSats)} a day. Twice the real price costs up to ${sats(twiceSats)}, and ten times up to ${sats(tenfoldSats)}.`;
	return `If bitcoin's price is wrong by 10% for a day, that costs you up to ${sats(wrongSats)}. However wrong it gets, the first day costs at most ${sats(hardSats)} on each side.`;
}

/** What the numbers mean for the wallets behind it. With the largest wallet that the network lets in, only the most a day bounds how many change at once (amounts.js of the server). */
export function meansLines({ there, back, spareSats, fallPercent, name, decimals }, { largest, worth, limits }, endsAt = nextCount(), now = Date.now()) {
	const asset = assetName({ name, decimals });
	const until = moment(endsAt, now);
	const pays = spareSats > 0 ? `What wallets pay counts too: after ${sats(spareSats)}' worth a full wallet has to wait until ${until}.` : `What wallets pay counts too, so a full wallet can have to wait until ${until}.`;
	const wallets = `${there.toLocaleString('en-US')} such ${there === 1 ? 'wallet' : 'wallets'}`;
	const inTurn = !limits || readWhole(largest) < limits.mostSats;
	return [
		`${worth.kind === 'sats' ? `In a day ${wallets}` : `At this price ${wallets} a day`} can change to ${asset}, and ${back.toLocaleString('en-US')} can change back. ${pays}`,
		...(inTurn ? [`Two wallets of ${sats(readWhole(largest))} cannot change at the same time. The second one waits until the price of the first is over: two minutes as a rule, ten at most.`] : []),
		...(worth.kind === 'sats' ? [] : [`If bitcoin falls by more than ${fallPercent}%, a full wallet cannot change back until you raise the most a day. This page tells you when.`])
	];
}

/** Whether one of those is so close that it should be read: one full wallet a day, or under a tenth of room for a fall. */
export const isAtEdge = (numbers) => !!numbers && (numbers.back <= 1 || numbers.fallPercent < 10);

// ── What the network limits ──

const dayOf = (ms) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'long' });

/** Which asset it can sell, for before one is chosen. Null where it can sell any. */
export function oneAssetLine(limits) {
	if (!limits) return null;
	const { time } = limits.mintedSince;
	return `It can sell one asset here: one that ${time ? `was issued since ${dayOf(time)} and ` : ''}cannot be re-issued.`;
}

/** How much can change, and who agrees to what. None where nothing is limited. */
export function limitLines(limits) {
	if (!limits) return [];
	const [least, most, all] = [limits.leastSats, sats(limits.mostSats), sats(limits.walletsSats)];
	return [
		`A wallet changes at once all that it has, but for a small part that stays in its channel: at least ${number(least)} and at most ${most}. With less it has to be paid first, with more it has to pay some out first.`,
		'Before a wallet changes, all of its channel has to fit into what is left of the most a day, also the part that does not change.',
		`All wallets together can hold ${all}' worth. After that none can change until another has changed back.`,
		'Where the network fee is more than a tenth of what a wallet changes, its owner has to agree to it first.'
	];
}

// Of what is on its side a wallet keeps a hundredth of the channel, some bitcoin for its payments in the
// asset, and up to a tenth for the fee of changing back. This is a little more than that.
const KEPT_FOR_PAYMENTS = 10000;

/** That a wallet with bitcoin in its channel has too little or too much on its side to change, or may have. Only its own app knows that to the sat. */
export function roomLine({ sats: size, closing, asset, theirSats }, limits) {
	if (!limits || asset || closing || !Number.isFinite(theirSats)) return null;
	const { leastSats, mostSats } = limits;
	const has = `It has ${sats(theirSats)} on its side`;
	const part = 'and a part of that stays in the channel.';
	const least = `A change to an asset takes at least ${number(leastSats)}, so it`;
	if (theirSats < leastSats) return `${has}. ${least} has to be paid first.`;
	if (theirSats - size / 100 - theirSats / 10 - KEPT_FOR_PAYMENTS < leastSats) return `${has}, ${part} ${least} may have to be paid first.`;
	return theirSats > mostSats ? `${has}, ${part} One change takes at most ${number(mostSats)}, so it may have to pay some out first.` : null;
}

// ── The offer, its price and its day ──

export function offerLines(offer) {
	const asset = `${assetName(offer)} (${shortId(offer.assetId)})`;
	if (!offer.counts) return [`${asset}, as another version of this app wrote it down.`];
	return [`${asset}, one is worth ${worthOf(offer.worth)}.`, `You earn ${offer.earn}%. The largest wallet is ${sats(offer.largestSats)}, and the most a day ${sats(offer.mostSats)} each way.`];
}

/** The price of now with where it is from and how old it is. Why there is none stands in the warnings. */
export function priceLine({ why, price, market, typed, typedAt, until, ageMs, from, fault }, now = Date.now()) {
	if (why !== null) return 'There is no price now.';
	const late = fault ? ' The exchange does not have it yet.' : '';
	if (typed) return `You typed ${dollars(price)} dollars ${when(typedAt, now)}. It ends ${when(until, now)}, or when this Umbrel restarts.${late}`;
	return `One bitcoin is ${inMarket(price, market)}, by ${list(from)}, ${ago(ageMs)}.${late}`;
}

const inMarket = (price, market) => `${dollars(price)} ${market === 'usdt' ? 'USDT' : 'dollars'}`;

/** What each exchange says, or why it says nothing. */
export const sourceLines = ({ typed, market, sources }) => (typed ? [] : sources.map(({ name, price, error }) => ({ name, said: price ? inMarket(price, market) : error ? whyNone(error) : 'It is being asked.' })));

/** What was sold and bought back today, and what is left of it. What cannot be read is said to be so. */
export function todayLines(today, offer, now = Date.now()) {
	if (!today || [today.out, today.in].some(({ used }) => used === null)) return ['What was traded today cannot be read.'];
	const side = (what, { used, usedSats, leftSats, quoted }, none = null) => {
		const nothing = used === '0';
		const left = none ?? (leftSats > 0 ? `${sats(leftSats)} ${nothing ? '' : 'more '}can go today.` : 'Nothing more can go today.');
		return [
			nothing ? `${what}: nothing yet. ${left}` : `${what}: ${assetAmount(used, offer)}, which counts as ${sats(usedSats)}. ${left}`,
			...(quoted && quoted !== '0' ? [`Quotes that are out hold ${assetAmount(quoted, offer)} of that for up to ten minutes.`] : [])
		];
	};
	return [...side('Sold', today.out, offer.selling ? null : 'It sells none now.'), ...side('Bought back', today.in), `The count begins anew ${when(today.endsAt, now)}.`];
}

/** A typed price beside what the exchanges last said, before the press that takes it. */
export function compareLine({ dollars: typed, compared, risks }) {
	const most = risks ? `: up to ${sats(risks.hardSats)} a day on each side` : '';
	const gains = `If it is wrong, whoever trades with you gains the difference${most}.`;
	const mine = `You typed ${dollars(typed)} dollars.`;
	if (!compared) return `${mine} No exchange has said a price since the app started, so nothing can be held against it. ${gains}`;
	const apart = compared.percent === '0' ? 'the same' : `${compared.percent}% ${compared.lower ? 'lower' : 'higher'}`;
	return `${mine} The exchanges last said ${dollars(compared.dollars)}, ${ago(compared.ageMs)}: yours is ${apart}. ${compared.far ? gains : 'Nothing checks it, and it counts for 24 hours.'}`;
}

// ── What a warning lets one do ──

/** What a raise of the most a day comes to and can cost, for beside its press, which counts the day anew by the price of now. `far`: that is far above the lowest one of the day. */
export function raiseLine(raise) {
	if (!raise) return 'You can raise the most a day once there is a price.';
	const { mostSats, same, dollars: price, typed, far } = raise;
	const counted = price ? `, counted at ${typed ? 'the ' : ''}${dollars(price)} dollars for one bitcoin${typed ? ' that you typed' : ''}` : '';
	const what = same ? `The most a day goes by the lowest price of the day. At the price of now${price ? `, ${dollars(price)} dollars` : ''}, ${sats(mostSats)} are enough.` : `The most a day is then ${sats(mostSats)}${counted}.`;
	return [what, riskLine(raise, price ? typed && 'typed' : 'sats'), far].filter(Boolean).join(' ');
}

const PRESSES = { offer: 'Look at the offer', price: 'Type a price', units: 'Add units', bitcoin: 'Add bitcoin', channel: 'Open one', even: 'Even it out', named: 'Name a wallet', server: 'Use another server' };

/** What stands on the press of a warning, or null where there is none. */
export function pressLabel({ press, raise }) {
	if (press === 'raise') return raise ? (raise.same ? 'Count by the price of now' : `Raise it to ${sats(raise.mostSats)}`) : null;
	return Object.hasOwn(PRESSES, press ?? '') ? PRESSES[press] : null;
}

// ── The wallets behind it ──

/** An amount without the asset's name, for one that has just been said. */
const figure = (units, asset) => assetAmount(units, asset).split(' ')[0];

/** The channel of a wallet. */
export function walletLine({ sats: size, closing, asset }) {
	const channel = `A channel of ${sats(size)}`;
	if (closing) return `${channel}, which is being closed.`;
	if (!asset) return `${channel}.`;
	if (asset.units === null) return `${channel}. What it has of an asset cannot be read now.`;
	return `${channel} with ${assetAmount(asset.units, asset)} in it. ${figure(asset.own, asset)} of them are on the side of the exchange.`;
}

/** What each way to close a wallet's channel comes to, before its press. */
export function closeLines({ connected, closing, asset, together, force }) {
	/** The sats and the units that come back, each null where there are none. */
	const parts = ({ holdsSats, units, feeSats }) => [
		!holdsSats ? null : feeSats === null ? `what is left of ${sats(holdsSats)}` : holdsSats > feeSats ? `about ${sats(holdsSats - feeSats)}` : null,
		!units || units === '0' ? null : asset?.assetId ? assetAmount(units, asset) : 'units of an asset'
	];
	const back = (way, when = '') => {
		const all = parts(way).filter(Boolean).join(' and ');
		if (all) return `You get back ${all}${when}.`;
		if (!way.holdsSats) return 'You get nothing back: none of it is yours.';
		return way.atMost ? `You get back at most ${sats(way.holdsSats)}, and maybe nothing: that depends on the network fee.` : `You get nothing back: what is yours in it, ${sats(way.holdsSats)}, is less than the network fee.`;
	};
	const UNTOLD = 'What it costs cannot be told now.';
	const byForce = force && parts(force);
	return {
		together: together.can ? [`${back(together)} The wallet gets its own on the chain.`, together.feeSats === null ? UNTOLD : together.feeSats ? `It costs you ${together.atMost ? 'at most ' : ''}about ${sats(together.feeSats)}.` : 'It costs you nothing.'] : [together.why],
		force: !force ? [] : !force.can ? [force.why] : [
			...(closing ? ['The two are closing it together already, which costs less. Give that a day first.']
				: connected ? [`This wallet is connected now. ${asset ? 'Ask its owner to change back to bitcoin first, or close together: both cost less.' : 'Close together instead: that costs less.'}`] : []),
			'Only for a wallet that is gone for good, or that cannot close together with you. It cannot be undone.',
			`${back(force, ', in about a day')}${!byForce.some(Boolean) ? '' : force.feeSats === null ? ` ${UNTOLD}` : ` It costs you about ${sats(force.feeSats)} at today's fees.`}`,
			...(force.mostMoreSats && byForce.some(Boolean) ? [`If blocks cost more by then, the exchange adds up to ${sats(force.mostMoreSats)} of its own bitcoin to get into one.`] : []),
			...(byForce.every(Boolean) ? ['These sats lie under these units then, and can be used again once a wallet takes the units.'] : []),
			...(asset ? ['The units of the wallet reach the chain too, but its app has no button yet to send them on.'] : [])
		]
	};
}
