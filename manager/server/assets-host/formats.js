'use strict';

/**
 * The older proof format: what follows from it, and what a person reads.
 *
 * A transfer that divides units carries a proof of how it did. From a block
 * of its own on each chain takes only the current format of that proof
 * (mainnet from block 978,493), and this app makes no other. What an earlier
 * version of it made can still be in a wallet: units, a transfer on its way,
 * a channel. The library says of each whether it is of the older format.
 * Which rule follows, and every sentence of the host's about it, is here.
 *
 *  - Units moved in the older format in that block or later are accepted by
 *    no wallet (`refused` on the library's record). They are in no balance.
 *  - A transfer in it that is not out is not sent any more. It is cancelled
 *    once it has not been out for GIVE_UP_BLOCKS blocks, and followed again
 *    should it turn up on the chain after that. If its units were sent again
 *    in between, the second transfer is over then.
 *  - An open begun in it that is not in a block yet is taken back.
 *  - A channel opened in it carries nothing any more. While both sides hold
 *    units it is closed together, once both wallets make the current format:
 *    a force close would lose the units of both. The engine closes by force
 *    on its own, on either side, when a close together is not finished after
 *    about ten blocks, and when the peer has been away for about two weeks.
 */
const { refusal, LIGHTNING_REFUSALS } = require('./errors');

/**
 * How many blocks a transfer has to be not out before it is cancelled. A
 * server that has just started answers before its node has loaded the
 * transactions that wait for a block, and one can be a block behind: for a
 * while it shows what a transfer spends as unspent, and is wrong.
 */
const GIVE_UP_BLOCKS = 6;

const CLOSING_WORDS = Object.freeze(['CLOSING', 'SHUTTING_DOWN', 'NEGOTIATING_CLOSING']);
const OVER_WORDS = Object.freeze(['CLOSED', 'FORCE_CLOSED', 'FAILED']);

/** The block from which the wallet's chain takes only the current format. Null for a chain with no such block. */
function sinceOf(host) {
	if (host.cfg.formatHeight) return host.cfg.formatHeight;
	return host.cfg.tapNetwork && typeof host.lib.formatHeight === 'function' ? host.lib.formatHeight(host.cfg.tapNetwork) : null;
}

/** Whether the block at `height` takes only the current format. */
function appliesAt(host, height) {
	const since = sinceOf(host);
	return since !== null && Number.isInteger(height) && height >= since;
}

/** Whether the next block does. Not known, and so not said, while the wallet has no height. */
function appliesNext(host) {
	const tip = host.tip();
	return tip > 0 && appliesAt(host, tip + 1);
}

/* ---------------------------------------------------------------- channels */

/** Whether both sides of a channel hold units, those a payment in flight holds included. */
function isSplit(c) {
	const funded = (c.assets || []).reduce((sum, a) => sum + BigInt(a.amount || 0), 0n);
	return (c.local > 0n && c.remote > 0n) || c.local + c.remote < funded;
}

/**
 * What there is to say of a channel opened in the older format, `c` as the
 * adapter reads it and `word` as the dashboard is told its state. Null when
 * there is nothing to say: for any other channel, one that is over, and one
 * whose way out loses nothing.
 *
 *   opening  begun by this wallet, and its funding is not in a block yet: in
 *            the next one its units would be lost. The funding can be taken
 *            back, whether or not it is out
 *   lost     opened in a block that no longer takes the format: no wallet
 *            accepts its units, however it closes. Its bitcoin is not lost
 *   forced   closed by force in such a block, or not yet in one, with units
 *            on both sides: those units are lost for both
 *   failed   given up by the node, so that only a force close is left, which
 *            loses its units
 *   closing  in the middle of a close together, with units on both sides
 *   update   open, with units on both sides: closed together once the other
 *            side is updated too
 *   close    open, with all its units on one side: closed together at any
 *            time, and a force close loses nothing
 */
function channelOf(host, c, word) {
	if (!c.oldFormat || OVER_WORDS.includes(word)) return null;
	if (!c.confirmed) return c.initiator && appliesNext(host) ? 'opening' : null;
	const split = isSplit(c);
	if (word === 'FORCE_CLOSING') {
		if (!c.refused && !split) return null;
		return (c.closedIn > 0 ? appliesAt(host, c.closedIn) : appliesNext(host)) ? 'forced' : null;
	}
	if (word === 'ERRORED') return c.refused || split ? 'failed' : null;
	// The transaction that closes it is made: what it brings back is read from it.
	if (c.state === 'CLOSED') return null;
	if (c.refused) return 'lost';
	if (split && c.closing) return 'closing';
	if (CLOSING_WORDS.includes(word)) return null;
	return split ? 'update' : 'close';
}

/** Whether a force close of a channel in this state leaves units that no wallet accepts, and bitcoin in one output with them. */
const FORCE_LOSES = Object.freeze(['update', 'closing', 'failed', 'lost']);
const losesUnits = (old) => FORCE_LOSES.includes(old);

/**
 * Whether the two sides of such a channel have to meet: they do until it is
 * closed, by both or by force, or the node has given it up.
 */
const MET = Object.freeze(['FORCE_CLOSING', 'ERRORED', 'MISSING', ...OVER_WORDS]);
const needsPeer = (c, word) => !!c.oldFormat && !!c.confirmed && c.state !== 'CLOSED' && !MET.includes(word);

/** Whether the units of a channel in this state are in no balance: no wallet accepts them, or the only close it has left loses them. */
const isLost = (old) => old === 'lost' || old === 'forced' || old === 'failed';

/* --------------------------------------------------------------- sentences */

const blockText = (height) => `block ${Number(height).toLocaleString('en-US')}`;
const afterBlock = (since) => (since ? `after ${blockText(since)} ` : '');
const fromThen = (since) => (since ? 'which no wallet accepts from that block on' : 'which no wallet accepts any more');

const ONE_OUTPUT = 'it comes back in one output with those units, which this app cannot spend yet';
/** Why not to force close a channel: for its units, or, where those are lost already, for the bitcoin beside them. */
const doNotForce = (old) =>
	old === 'lost' ? `Do not force close the channel: your bitcoin in it would come back in one output with units no wallet accepts, which this app cannot spend yet.` : 'Do not force close the channel: the units of both sides would be lost.';

/** The status's warning for each state of an old channel, those that cannot wait first. */
const CHANNEL_WARNINGS = Object.freeze([
	[
		'opening',
		'CHANNEL_OPENING_OUTDATED',
		() =>
			'An asset channel of this wallet is still being opened in the older proof format, which the network no longer takes: once its funding transaction is in a block, the units in it are lost. Take the funding back now, then open the channel again.'
	],
	[
		'closing',
		'CHANNEL_CLOSING_OUTDATED',
		(since, unreachable) =>
			unreachable
				? 'An asset channel of this wallet is being closed, the close is not finished, and the wallet on the other side is not connected. Update that wallet if it is not updated yet, then start it, or connect to it, before about ten blocks have passed: after that one of the two closes by force, and the units of both sides are lost.'
				: 'An asset channel of this wallet is being closed, and the close is not finished. Update the wallet on the other side now and keep both running until it is done: if that takes longer than about ten blocks, one of the two closes by force, and the units of both sides are lost.'
	],
	[
		'update',
		'CHANNEL_OUTDATED',
		() =>
			'An asset channel of this wallet was opened before the current proof format. Update the wallet on the other side now, then close the channel together. Do not wait: if the other side has asked for the close, its wallet closes by force after about ten blocks, and the units of both sides are lost. Do not force close it either.'
	],
	[
		'close',
		'CHANNEL_OUTDATED_ONE_SIDE',
		() => 'An asset channel of this wallet was opened before the current proof format, so nothing is sent or received over it any more. Close it together with its peer, then open a new one.'
	],
	[
		'lost',
		'CHANNEL_UNITS_LOST',
		(since) =>
			`An asset channel of this wallet was opened ${afterBlock(since)}in the older proof format, so no wallet accepts the units in it, however it closes. Its bitcoin is not lost. Update the other side, then close the channel together to get it back.`
	]
]);

/** The warnings for the channels of a wallet, `list` as the host has it: one for each state there is, whatever the count. */
function channelWarnings(host, list) {
	const since = sinceOf(host);
	return CHANNEL_WARNINGS.flatMap(([state, code, text]) => {
		const those = list.filter((c) => c.old === state);
		return those.length ? [{ code, text: text(since, those.some((c) => c.peerUnreachable)) }] : [];
	});
}

/** The warning for units no wallet accepts. */
const unitsWarning = (since) => ({
	code: 'UNITS_REFUSED',
	text: `Some units in this wallet were moved ${afterBlock(since)}in the older proof format, which no wallet accepts. They are in no balance and cannot be sent. The page of the asset says how many.`
});

/** What the library says of a payment, a price or an invoice over such a channel, for where the host sees it first. */
function channelOutdated() {
	const [code, message, status] = LIGHTNING_REFUSALS.ERR_BEIGNET_LN_OLD_CHANNEL;
	return refusal(code, message, status);
}

/** Why no channel is opened with a peer that has asset channels of its own, by what the library says of it. Null when it says neither. */
function openRefusal(because) {
	if (because === 'outdated') {
		return refusal(
			'PEER_OUTDATED',
			'The wallet on the other side does not make the current proof format yet, which a new asset channel needs. Nothing was opened and nothing was spent. Update it, then open the channel again.',
			409
		);
	}
	if (because === 'unsupported') {
		return refusal(
			'PEER_NOT_SUPPORTED',
			"This app does not support asset channels with that peer yet: it runs Lightning Labs' tapd 0.8.9 or later, or a node that asks for the same. Nothing was opened and nothing was spent.",
			409
		);
	}
	return null;
}

/** A close together that the other side has to be updated for first. */
const closeOutdated = (old) =>
	refusal('PEER_OUTDATED', `The wallet on the other side is not updated yet, so the channel was not closed and nothing changed. Update it, then close the channel together. ${doNotForce(old)}`, 409);

/** What stands where another channel is told that a force close is a way out. */
const onceBack = (old) => `Try again once it is back. ${doNotForce(old)}`;
const FAILED_CHANNEL = `This channel has failed and can no longer be closed together with its peer. A force close loses the units in it. Your bitcoin is not lost, but ${ONE_OUTPUT}.`;

/** A force close that loses units is done only for a request that says so: a page from before the update does not know that it would. */
function forceLosesUnits(old) {
	const so =
		old === 'lost'
			? `The units in this channel are lost however it closes. After a force close your bitcoin is not lost, but ${ONE_OUTPUT}. To get the bitcoin back, update the wallet on the other side and close the channel together.`
			: old === 'failed'
				? FAILED_CHANNEL
				: `A force close loses the units in this channel for good, on both sides. Your bitcoin is not lost, but ${ONE_OUTPUT}. To keep the units, update the wallet on the other side and close the channel together.`;
	return refusal('FORCE_LOSES_UNITS', `Nothing was done. ${so}`, 409);
}

/** A send or a burn an earlier version prepared, while it is not out and not cancelled yet: what its row says. */
const notSentYet = (kind) => ({
	code: 'OLD_FORMAT',
	message: `This was prepared before the update, in the older proof format, which the network no longer takes. The wallet does not send it. If it is not on the chain after about an hour, its units are free again and you can ${kind === 'burn' ? 'burn' : 'send'} them again.`,
	retrying: false
});

/** The same once it was cancelled instead of sent. */
const notSent = () => ({
	code: 'OLD_FORMAT',
	message: 'This was prepared before the update, in the older proof format, which the network no longer takes. It was not sent, and nothing was spent. Do it again.',
	retrying: false
});

/** A transfer whose units an earlier one took, which was cancelled as not out and is in a block all the same. */
const overtaken = (kind) => ({
	code: 'OVERTAKEN',
	message: `Not ${kind === 'burn' ? 'burned' : 'sent'}: an earlier transfer that this wallet had given up went through after all and used the same units, or the same coin for its fee. Your balance is up to date.`,
	retrying: false
});

/** What a transfer in the older format says once it is in a block that does not take it: a row's `notice`. */
const notAccepted = (since, kind) => ({
	code: 'OLD_FORMAT',
	message: `This confirmed ${afterBlock(since)}in the older proof format, ${fromThen(since)}. ${
		kind === 'burn' ? 'The units it left cannot be used by this wallet.' : 'What it sent cannot be used by the recipient, and its change cannot be used by this wallet.'
	}`
});

/** Asked to send such a transfer again: it would only help it into a block. */
const notSentAgain = () => refusal('OLD_FORMAT', 'This was made before the update, in the older proof format, which the network no longer takes, so it is not sent again.', 409);

/** A transfer to this wallet that its sender made in the older format. */
const receivedText = (since) =>
	`The sender's wallet made this transfer in the older proof format, which no wallet accepts${since ? ` since ${blockText(since)}` : ' any more'}, so it cannot be credited. Ask the sender to update their wallet before they send again.`;

/** The same on the row of a payment an earlier version took for good. */
const receivedOld = (since) => ({
	code: 'OLD_FORMAT',
	message: `The sender's wallet made this transfer ${afterBlock(since)}in the older proof format, ${fromThen(since)}. What it brought is in no balance and cannot be sent. Ask the sender to update their wallet before they send again.`
});

const HELD_BACK = 'That much cannot be sent yet: a part of the balance shares an output with units no wallet accepts.';

module.exports = {
	GIVE_UP_BLOCKS,
	sinceOf,
	appliesAt,
	appliesNext,
	channelOf,
	losesUnits,
	needsPeer,
	isLost,
	channelWarnings,
	unitsWarning,
	channelOutdated,
	openRefusal,
	closeOutdated,
	onceBack,
	FAILED_CHANNEL,
	forceLosesUnits,
	notSentYet,
	notSent,
	overtaken,
	notAccepted,
	notSentAgain,
	receivedText,
	receivedOld,
	HELD_BACK
};
