/**
 * What a lightning-first wallet's page says, derived once from what the
 * daemon and the manager report (the pattern of lib/recovery.js).
 *
 * A lightning-first wallet has one balance the user sees. Underneath it are
 * three kinds of sats: spendable over Lightning now, arriving (on-chain
 * deposits waiting to confirm, confirmed deposits waiting to move into the
 * home channel, channel funding not yet usable), and receivable (the primary's
 * side of the home channel). This module is where those three are told
 * apart, so every card reads them the same way.
 */

import { fmtSats } from './format.js';
import { heldNote, heldSats, isHeldChannel } from './held-channel.js';
import { channelSendableSats, liquiditySendableSats } from './sendable.js';

// The manager moves confirmed on-chain funds into the home channel at or
// above this (manager/server/lfbw.js CHANNELIZE_FLOOR_SATS).
export const CHANNELIZE_FLOOR_SATS = 25000;
// Headroom asked of a JIT provisioning so the channel is not exhausted by
// the very payment that created it.
export const INBOUND_HEADROOM_SATS = 10000;
/** How long a splice revert stays on the Overview after it happened. */
export const REVERT_NOTE_MS = 60 * 60 * 1000;

const CLOSED = new Set(['CLOSED', 'FORCE_CLOSED']);
const usable = (c) => (c.htlcUsable != null ? !!c.htlcUsable : c.state === 'NORMAL');

/** The wallet's channels with its primary, live ones only. */
export function primaryChannels(channels, primaryPubkey) {
	return (channels || []).filter((c) => c.peerPubkey === primaryPubkey && !CLOSED.has(c.state));
}

/** The one usable channel with the primary, or null. */
export function homeChannel(channels, primaryPubkey) {
	return primaryChannels(channels, primaryPubkey).find(usable) || null;
}

/**
 * The wallet's live channels with its PREVIOUS primary (the manager records
 * one when the primary is re-pointed and forgets it once these are gone):
 * their balance is part of Total and must stay findable on the page.
 */
export function previousPrimaryChannels(channels, previousPrimary) {
	if (!previousPrimary || !previousPrimary.pubkey) return [];
	return primaryChannels(channels, previousPrimary.pubkey);
}

/**
 * Which invoice to mint. `plain` when the home channel can take the amount
 * as it stands, so a briefly offline primary does not block a receive the
 * channel already covers; `jit` when the primary has to provision inbound
 * first (POST /jit/invoice registers the intent with the primary, which
 * opens a channel when none exists and splices the existing one bigger
 * when the payment outgrows it); a refusal when nothing can be minted yet.
 */
export function planInvoice({
	wantedSats = 0,
	channels,
	primaryPubkey,
	setup,
	primaryRunning = true,
	primaryConnected = true
}) {
	if (setup !== 'ready' || !primaryPubkey) return { kind: 'refuse', code: 'NOT_READY' };
	const inbound = primaryChannels(channels, primaryPubkey)
		.filter(usable)
		.reduce((sum, c) => sum + (c.remoteBalanceSats || 0), 0);
	const covered = wantedSats > 0 ? inbound >= wantedSats : inbound > 0;
	if (covered) return { kind: 'plain' };
	if (!primaryRunning) return { kind: 'refuse', code: 'PRIMARY_DOWN', reason: 'not-running' };
	// A primary whose daemon is up but whose peer connection is down (a Tor
	// reestablish window, say) cannot provision either: the intent never
	// reaches it, and the invoice would be minted only to fail.
	if (!primaryConnected) return { kind: 'refuse', code: 'PRIMARY_DOWN', reason: 'not-connected' };
	return { kind: 'jit' };
}

/**
 * What to say when a payment is larger than Can send but not larger than
 * Total: the difference is arriving, and the figures say how (umbrel #89).
 * Null when the amount is payable now or exceeds Total, which stays the
 * plain refusal, and when more is missing than is arriving: then the channel
 * itself cannot send, as while its peer is away. `status` is lfbwStatus().
 */
export function arrivingFundsNote(amountSats, status) {
	if (!status || !(amountSats > 0) || status.homeHeld) return null;
	if (amountSats <= status.canSend || amountSats > status.total) return null;
	const short = amountSats - status.canSend;
	if (short > status.pending) return null;
	const parts = [];
	if (status.unconfirmed > 0) {
		parts.push(
			`${fmtSats(status.unconfirmed)} are arriving on-chain: they need one confirmation, and then a move into your channel, so about two blocks`
		);
	}
	if (status.confirmedOnchain > 0) {
		parts.push(
			status.feeWait
				? `${fmtSats(status.confirmedOnchain)} have confirmed and are waiting on the fee rate; "Move now anyway" on the Overview moves them at today's fee, about one block`
				: status.confirmedOnchain >= CHANNELIZE_FLOOR_SATS
				? `${fmtSats(status.confirmedOnchain)} are moving into your channel, about one block from now`
				: `${fmtSats(status.confirmedOnchain)} are waiting for more to arrive before they move (amounts under ${fmtSats(CHANNELIZE_FLOOR_SATS)} stay put)`
		);
	}
	const openingSats = status.pendingChannels
		? status.pendingChannels.reduce((s, c) => s + (c.localBalanceSats || 0), 0)
		: 0;
	if (openingSats > 0) {
		parts.push(`${fmtSats(openingSats)} are in a channel that is still confirming, about one block from now`);
	}
	const splicing = Math.max(0, status.pending - status.unconfirmed - status.confirmedOnchain - openingSats);
	if (splicing > 0) {
		parts.push(`${fmtSats(splicing)} rejoin your balance when the current splice locks, about one block from now`);
	}
	const arriving = parts.length > 0 ? parts.join('; ') : `${fmtSats(status.pending)} are on their way into your channel`;
	return `This asks for ${fmtSats(short)} more than you can send right now, but it is within your total balance. ${arriving}. Once that lands, you can pay this; the request stays here so you can try again.`;
}

/**
 * The page's figures. `balance` is GET /balance, `liquidity` GET /liquidity,
 * `channels` GET /channels, `utxos` GET /utxos, `peers` GET /peers; each may
 * be null while it loads.
 */
export function lfbwStatus({ rec, info, balance, liquidity, channels, utxos, peers }) {
	const lf = (rec && rec.lfbw) || null;
	const primaryPubkey = (lf && lf.primaryPubkey) || null;
	const withPrimary = primaryChannels(channels, primaryPubkey);
	const home = withPrimary.find(usable) || null;
	// One that was open stays in the engine's `lightning` (a splice in `splicingSats`) while its peer is away.
	const phase = (c) => (c.state === 'AWAITING_REESTABLISH' ? c.preReestablishState : c.state);
	const pendingChannels = withPrimary.filter((c) => !usable(c) && !isHeldChannel(c) && !['NORMAL', 'SPLICING'].includes(phase(c)));
	// On hold, the home channel takes no deposit either, and the manager opens no second one beside it.
	const homeHeld = !home && withPrimary.some(isHeldChannel);

	const onchain = balance ? balance.onchain || 0 : (info && info.onchainBalanceSats) || 0;
	const unconfirmed = (utxos || []).filter((u) => !u.height || u.height <= 0).reduce((s, u) => s + (u.valueSats || 0), 0);
	const confirmedOnchain = Math.max(0, onchain - unconfirmed);
	const openingSats = pendingChannels.reduce((s, c) => s + (c.localBalanceSats || 0), 0);
	const splicingSats = balance ? balance.splicingSats || 0 : (info && info.splicingBalanceSats) || 0;

	// The daemon's own send ceiling (lib/sendable.js): the balance above the
	// reserve overstated it by the commitment fee on a channel this wallet
	// opened, and an amount in that gap failed as "Insufficient balance".
	const canSend = liquidity ? liquiditySendableSats(liquidity) : home ? channelSendableSats(home) : 0;
	const canReceive = withPrimary.filter(usable).reduce((s, c) => s + (c.remoteBalanceSats || 0), 0);
	const lightning = balance ? balance.lightning || 0 : (info && info.lightningBalanceSats) || 0;
	const pending = unconfirmed + confirmedOnchain + openingSats + splicingSats;
	const total = lightning + onchain + openingSats + splicingSats;

	// The manager's last channelize decision rides on the record. A wait on
	// the fee is the one the owner can override ("Move now anyway"); it is
	// only current while confirmed funds are still sitting there.
	const last = (lf && lf.lastChannelize) || null;
	const feeWait =
		last && last.reason === 'fee-too-high' && confirmedOnchain >= CHANNELIZE_FLOOR_SATS
			? { feeSats: last.feeSats || 0, amountSats: last.amountSats || confirmedOnchain }
			: null;

	const notes = [];
	const held = heldSats(balance);
	if (held > 0) notes.push(heldNote(held));
	if (lf && lf.setup === 'ready') {
		if (homeHeld && onchain > 0) {
			notes.push(`${fmtSats(onchain)} stay on-chain while your channel is on hold.`);
		}
		if (unconfirmed > 0 && !homeHeld) {
			notes.push(
				`${fmtSats(unconfirmed)} are arriving on-chain and move into your Lightning balance once the deposit confirms (about one block). Until then the sender could still replace their transaction, so nothing is spent against it.`
			);
		}
		if (confirmedOnchain > 0 && !homeHeld) {
			notes.push(
				feeWait
					? `${fmtSats(confirmedOnchain)} have confirmed and are waiting for the fee rate to come down, or for more to arrive: moving them now would pay about ${fmtSats(feeWait.feeSats)} in fees, more than a twentieth of the amount.`
					: confirmedOnchain >= CHANNELIZE_FLOOR_SATS
					? `${fmtSats(confirmedOnchain)} have confirmed and are moving into your Lightning balance.`
					: `${fmtSats(confirmedOnchain)} are waiting: amounts under ${fmtSats(CHANNELIZE_FLOOR_SATS)} stay put until more arrives, because a channel has minimums and an on-chain fee to cover.`
			);
		}
		if (openingSats > 0) {
			notes.push(`${fmtSats(openingSats)} are in a channel that is still confirming.`);
		}
		if (splicingSats > 0) {
			notes.push(
				lf.unpairedFunding
					? `${fmtSats(splicingSats)} rejoin your balance when the current splice locks. A payer's transaction is growing your channel; it locks once the chain has confirmed it (three blocks by default), and the sats it brings show up then.`
					: `${fmtSats(splicingSats)} rejoin your balance when the current splice locks.`
			);
		}
		// A stranger's coin spent elsewhere before its splice confirmed
		// (beignet #760): the engine and the primary put the channel back on
		// its previous funding. Nothing of the wallet's is lost either way.
		const splice = lf.lastSplice || null;
		if (splice && splice.state === 'conflicted') {
			notes.push(
				'A payer spent the coin behind their funding elsewhere before it confirmed. Your channel is being restored to its previous state with your primary; nothing of yours is lost, and that payment will not arrive.'
			);
		} else if (splice && splice.state === 'reverted' && Date.now() - (splice.at || 0) < REVERT_NOTE_MS) {
			notes.push(
				'Your channel was restored to its previous funding after a payer spent the coin behind their funding elsewhere. Nothing of yours was lost; that payment did not arrive.'
			);
		}
	}

	const primaryConnected = !!primaryPubkey && (peers || []).some((p) => p.pubkey === primaryPubkey && (p.state === 'connected' || p.state === 'ready' || p.connected === true));

	// Re-pointed primary: the channel with the old one stays open until it
	// is moved, and it is listed here so its balance is not a figure the
	// user cannot find (umbrel #86).
	const previousPrimary = (lf && lf.previousPrimary) || null;
	const previousChannels = previousPrimaryChannels(channels, previousPrimary);

	return {
		lf,
		primaryPubkey,
		home,
		homeHeld,
		pendingChannels,
		channels: withPrimary,
		previousPrimary,
		previousChannels,
		total,
		canSend,
		canReceive,
		pending,
		lightning,
		onchain,
		unconfirmed,
		confirmedOnchain,
		notes,
		feeWait,
		primaryConnected,
		setup: lf ? lf.setup : null
	};
}
