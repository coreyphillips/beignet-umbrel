'use strict';

/**
 * A transaction that the network does not take, and what a person reads of it.
 *
 * A server whose mempool is full takes nothing below a fee of its own, and no
 * server takes one whose coin for the fee is gone. A send or a burn that is
 * refused at the press is taken back at once, and can be made again. One that
 * was out, and that the mempools have dropped since, is sent again on every
 * pass until it is taken, or until the person takes it back. A mint is only
 * sent again: the library cancels none that is signed.
 *
 * One that was taken back can still turn up on the chain. The library looks
 * for it, goes on with it then, and lets none pay the same beside it.
 */
const { refusal, codeOf, detailOf } = require('./errors');

const CODES = { ERR_WALLET_FEE_TOO_LOW: 'FEE_TOO_LOW', ERR_WALLET_INPUT_GONE: 'INPUT_GONE' };
/** Why the network does not take a transaction, or null where it says nothing of the kind. */
const refusedFor = (err) => CODES[codeOf(err)] || null;

const done = (kind) => (kind === 'burn' ? 'burned' : 'sent');
const again = (kind) => (kind === 'burn' ? 'burn it again' : 'send it again');
const ifLater = (kind) => `If it goes through later after all, it stands here as ${done(kind)}.`;

/** What its row says while it is sent again and again. */
function notTaken(code, kind) {
	const message =
		code === 'INPUT_GONE'
			? `The bitcoin that was to pay its fee is gone, so it cannot go out.${kind === 'mint' ? '' : ` Take it back, then ${again(kind)}.`}`
			: `The network does not take its fee now. It is sent again until it is taken${kind === 'mint' ? '' : ', or until you take it back'}.`;
	return { code, message, retrying: true };
}

/** The answer to the press on one that was taken back at once. */
function refusedAtOnce(code, kind, feeRate) {
	const message =
		code === 'INPUT_GONE'
			? `the bitcoin that was to pay its fee is gone. ${kind === 'burn' ? 'Burn' : 'Send'} it again.`
			: `the network takes nothing at ${feeRate} sat/vB now. Choose a higher fee rate and ${again(kind)}. Only one of the two can go through.`;
	return refusal(code, `Not ${done(kind)}: ${message}`, 409);
}

/** What the row of that one says, and of one that the person took back later. */
const notDone = (code, kind) => ({
	code,
	message: `Not ${done(kind)}: ${code === 'INPUT_GONE' ? 'the bitcoin that was to pay its fee is gone' : 'the network did not take its fee'}. ${ifLater(kind)}`,
	retrying: false
});
const takenBack = (kind) => ({ code: 'TAKEN_BACK', message: `You took it back. ${ifLater(kind)}`, retrying: false });

/** Asked to take back one that the network has, or that was never to be taken back. */
const notRefused = (kind) =>
	refusal('NOT_REFUSED', kind === 'send' || kind === 'burn' ? 'The network has this one, so it cannot be taken back.' : 'Only a send or a burn can be taken back.', 409);

/**
 * Why the library makes no `kind` of that asset (to that address) beside one
 * that was taken back, or null where `err` is about something else. It names
 * one that is out after all, for any transfer that could take its units: where
 * that one pays the same, this one is over, and else it can be prepared again,
 * of other units. So can it where the library names one that was taken back
 * while this one was prepared, and it takes the units and the place of that
 * one then. Where it names neither, and one of the same asset can still come
 * out, this one has to wait: the units of that one are in another that is out.
 */
async function secondTry(host, err, kind, assetId, address) {
	if (codeOf(err) !== 'ERR_TAPFREIGHTER_RESERVATION_CONFLICT') return null;
	const marks = host.markers();
	const rowOf = (id) => (marks.has(id) ? host.getRow(`${marks.get(id).kind}-${id}`) : null);
	const by = detailOf(err, 'by');
	const first = by && rowOf(by);
	if (first && first.kind === kind && (kind === 'burn' || first.address === address)) {
		return refusal('SENT_ALREADY', `An earlier try of this went out after all, so nothing was ${done(kind)} a second time. It stands under Holdings.`, 409);
	}
	if (by || detailOf(err, 'cancelled')) return refusal('PREVIEW_EXPIRED', 'That preview has expired. Prepare it again.', 410);
	for (const { id, mayBeOut } of await host.tap.stores.parcels.listParcels()) {
		const row = mayBeOut && rowOf(id);
		if (row && row.assets.some((a) => a.assetId === assetId)) {
			return refusal('EARLIER_TRY_OPEN', `An earlier ${row.kind} of this asset may still go through, so this one has to wait. Try again in about an hour.`, 409);
		}
	}
	return null;
}

module.exports = { refusedFor, notTaken, refusedAtOnce, notDone, takenBack, notRefused, secondTry };
