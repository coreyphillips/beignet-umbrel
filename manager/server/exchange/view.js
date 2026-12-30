'use strict';

/** What the owner is told of an asset exchange that runs, from what its engine and its module answer. */

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
/** Whether the engine counts a channel as ended. That says nothing about when its money is home. */
const over = ({ state }) => OVER.has(state);

/** What somebody else said, as a sentence of its own. */
const sentence = (said) => String(said).trim().replace(/[.\s]+$/, '') + '.';

const sats = (amount) => Number(amount).toLocaleString('en-US');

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
	RECORDS_UNREADABLE: () => 'Some of its records cannot be read, so not everything is shown.'
};

/** That a wallet of the app has its words. */
const twin = ({ name }) => ({
	code: 'WORDS_IN_USE',
	message: `The wallet "${name}" on this Umbrel has the words of this exchange, and two with the same words can lose money. Close that wallet's channels, if it has any, then delete it.`
});

/** Those that more bitcoin ends, unless the module makes its coins itself. */
const COINS = new Set(['NO_FREE_COIN', 'SPARE_COINS_LOW']);

/**
 * Whether what stands there of the coins that the module makes says as much: that
 * nobody has asked it to yet, or that they are enough for no wallet. A switch can
 * use those of a split before they have a block. The claim of a payment cannot.
 */
const isTold = (code, keep) => keep === null || keep?.enoughFor === 0 || (code === 'NO_FREE_COIN' && !!keep?.split);

/** What the module warns of, in words. */
function warningsOf(primary) {
	if (!Array.isArray(primary?.warnings)) return [{ code: 'UNREAD', message: 'What it is short of cannot be read now.' }];
	const { keep } = primary.coins ?? {};
	const said = new Map();
	for (const warning of primary.warnings) {
		const { code } = warning;
		if (COINS.has(code) && isTold(code, keep)) continue;
		const message = Object.hasOwn(WARNINGS, code) ? WARNINGS[code](warning) : `It reports a problem that this version of the app has no words for: ${code}.`;
		said.set(message, { code, message, ...(COINS.has(code) && !keep && { press: 'bitcoin' }) });
	}
	return [...said.values()];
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
function shortOf(stock, channel) {
	const found = [];
	const short = (code, message, press) => found.push({ code, message, press });
	if (stock) {
		const { keep } = stock.bitcoin;
		if (keep?.missingSats > 0) {
			const has = keep.enoughFor === null ? 'It takes more bitcoin.' : `Bitcoin for ${sats(keep.enoughFor)} of ${sats(keep.wallets)} ${keep.wallets === 1 ? 'wallet' : 'wallets'}.`;
			short('BITCOIN_MISSING', `${has} Add ${sats(keep.missingSats)} sats in one payment, at today's fees.`, 'bitcoin');
		}
		const asked = stock.units.filter((one) => one.asked && one.pieces);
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

module.exports = { linkOf, over, sats, sentence, shortOf, twin, waitOf, walletsOf, warningsOf };
