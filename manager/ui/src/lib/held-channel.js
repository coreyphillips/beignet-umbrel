import { isClosedChannel } from './channels.js';
import { fmtSats } from './format.js';

/**
 * A channel the engine holds. It took in a splice at zero confirmations, and
 * another transaction has since spent one of that splice's coins, six blocks
 * deep, so the funding the channel stands on can never confirm. The row says
 * so (`fundingConflict`) while its state stays NORMAL. The engine takes no
 * payment, splice or cooperative close on it, and moves the wallet's side of
 * it out of `lightning` and `total` into `conflictedSats` (GET /balance).
 */
export const isHeldChannel = (c) => !!c?.fundingConflict && !isClosedChannel(c);

/** Whether the engine takes a force close of a held channel: it can when the funding before the splice still stands. */
export const heldExit = (c) => c.fundingConflict.exit === 'earlier-funding-close';

/** The sats on hold, which are in no other figure of the daemon's. */
export const heldSats = (balance) => balance?.conflictedSats || 0;

/** What a page with a balance says of them. */
export const heldNote = (sats) => `${fmtSats(sats)} are on hold in a channel, and in no balance here.`;

/** Why a held channel takes no payments, and what its owner can do. `where` is the way to the force close from there. */
export function heldReason(c, where) {
	const why = c.fundingConflict.exitBlockedBy;
	return `On hold: a splice this channel took in can never confirm, because another transaction spent one of its coins. The channel takes no payments, and its figures still count that splice. ${
		heldExit(c)
			? `Force close it${where ? ` (${where})` : ''} to get its balance back on-chain.`
			: `No force close of it is safe${why ? `: ${why}` : ''}. Its balance waits until one is, or until the peer closes the channel.`
	}`;
}
