'use strict';

/**
 * The wallets behind an asset exchange: what each has in its channel, when it
 * was last there, and the two ways in which the owner can end that channel. The
 * engine knows only who is connected now, so the app notes it, in the record.
 */
const { CLAIM_RATE_TENTHS, CLAIM_VBYTES, CLOSE_VBYTES, DEARER_TENTHS, LEAST_CLAIM_RATE, RAISE_FROM_TENTHS, RAISE_PART, RAISE_SATS, RAISE_VBYTES, SIGNED_ONCE_RATE } = require('./limits');
const { httpError } = require('./maker');
const { isClosing, over, sentence, walletsOf } = require('./view');

const PRIMARY = '/x/assets/primary';
const CLOSE = '/x/assets/close';
const HOUR = 3600000;

/** Why the two cannot close a channel together now, by the module's code. */
const CANNOT = {
	PEER_UNREACHABLE: 'The wallet is not connected now. It has to be.',
	CHANNEL_SETTLING: 'The channel is getting ready. Try again in a minute.',
	ASSETS_STARTING: 'The exchange is still starting. Try again in a minute.',
	SWITCH_IN_PROGRESS: 'The wallet is switching the channel now. Try again after that.',
	PAYMENTS_UNDER_WAY: 'Payments that are on their way end first.',
	CLOSE_NOT_OFFERED: 'The app of the wallet cannot do that, or the wallet was restored from a backup.',
	CLOSE_FEE_SHORT: 'The side that opened the channel has too little bitcoin in it for the network fee.',
	CHANNEL_HELD: 'The channel is held because of a switch, and only a close by force ends it.',
	CHANNEL_FAILED: 'The channel has failed, and only a close by force ends it.',
	CHAIN_NO_ANSWER: 'Its Electrum server does not answer, or gives too little to check a block.',
	CHAIN_SILENT: 'The newest block from its Electrum server is more than a day old.',
	EXIT_COIN_SHORT: 'It waits for bitcoin to pay its fee. Add some to the exchange.',
	EXIT_FEES_HIGH: 'Blocks cost much now, and it waits until they cost less.',
	RECORDS_UNREADABLE: 'Its records cannot be read.'
};

/** A way to close a channel that is not open to the exchange now, with why. */
const cannot = (why) => ({ can: false, why, holdsSats: null, units: null, feeSats: null });
/**
 * Of a channel whose data here is older than the wallet's the engine closes none and
 * knows no balance: it says 0. Bitcoin comes home from it by itself once the wallet has
 * closed it. Of one with units nobody here can say what becomes of the exchange's part.
 */
const byWalletAlone = ({ auxiliary }) => cannot(`Only the wallet can close this channel: this exchange has an older copy of it. What of it is yours is not known here.${auxiliary ? '' : ' It comes back once the wallet has closed it.'}`);

class Wallets {
	constructor(exchange) {
		this.exchange = exchange;
		this.known = new Map();
	}

	/** Whether there is anybody to look after while nobody looks at the page. */
	any({ seen }) {
		return Object.keys(seen ?? {}).length > 0;
	}

	/** Everybody behind it with what is in their channels, by what the engine and the module say now. Where wallets are named, whether each is one of them, and where the network limits a change, what one that could make it has for that. Null when that cannot be read. */
	view(id, peers, channels, primary, { limits = null, named = null } = {}) {
		const rec = this.exchange.registry.get(id);
		const own = this.exchange.channel.nodes(rec);
		const rows = walletsOf(peers, channels, own);
		if (!rows) return null;
		const seen = this._note(id, rows);
		const of = (nodeId) => ({ name: rec.names?.[nodeId] ?? null, named: named.some((one) => one.nodeId === nodeId) });
		return rows.map((row) => ({ ...row, seenAt: seen.get(row.nodeId) ?? null, ...(named && of(row.nodeId)),
			channels: channels.filter((one) => one.peerPubkey === row.nodeId && behind(one, own)).map((one) => ({ channelId: one.channelId, sats: one.capacitySats, closing: isClosing(one), ...assetIn(one, primary), ...(limits && !one.auxiliary && !one.localDataLoss && { theirSats: one.remoteBalanceSats }) })) }));
	}

	/** Notes who is there. It is written down when one goes away, and now and then, so that after a restart it is at most an hour too old, and never too new. */
	_note(id, rows) {
		const rec = this.exchange.registry.get(id);
		if (!this.known.has(id)) this.known.set(id, { seen: new Map(Object.entries(rec.seen ?? {})), here: new Set(), at: 0 });
		const own = this.known.get(id);
		const now = Date.now();
		const held = rows.filter(({ channel }) => channel);
		const here = new Set(held.filter(({ connected }) => connected).map(({ nodeId }) => nodeId));
		const seen = new Map(held.map(({ nodeId }) => [nodeId, here.has(nodeId) ? now : own.seen.get(nodeId) ?? null]));
		const others = [...seen.keys()].sort().join() !== Object.keys(rec.seen ?? {}).sort().join();
		const gone = [...own.here].some((nodeId) => seen.has(nodeId) && !here.has(nodeId));
		Object.assign(own, { seen, here });
		if (others || gone || (here.size && now - own.at > HOUR)) {
			try {
				this.exchange._save(rec, { seen: Object.fromEntries(seen) });
				own.at = now;
			} catch {
				/* the next look does it */
			}
		}
		return seen;
	}

	end(id) {
		this.known.delete(id);
	}

	// ── The end of a channel ──

	/**
	 * What a channel holds for the exchange and what its end costs it, when the two
	 * close it together and when the exchange does it alone, each as `{ can, why,
	 * holdsSats, units, feeSats }`, all of it null but `why` where it cannot be closed
	 * that way. What comes back is what it holds less the fee, and can be more than
	 * that with `atMost`. `mostMoreSats` is what the exchange adds at the most to have
	 * a close by force taken into a block.
	 */
	async closing(id, channelId) {
		const rec = this.exchange.ready(id);
		const { act } = this.exchange.times;
		const [peers, channels, primary, fees] = await Promise.all(['/peers', '/channels', PRIMARY, '/fees/estimates'].map((route) => this.exchange._read(rec, route, act)));
		if (!Array.isArray(channels) || !Array.isArray(peers)) throw httpError(409, 'CHANNELS_UNKNOWN', 'Its channels cannot be read now, so nothing was done. Try again in a minute.');
		const row = channels.find((one) => one.channelId === channelId && behind(one, this.exchange.channel.nodes(rec)));
		if (!row) throw httpError(409, 'NO_CHANNEL', 'That channel is not there any more.');
		const { asset } = assetIn(row, primary);
		const connected = peers.some(({ pubkey, state }) => pubkey === row.peerPubkey && state === 'ready');
		const older = row.localDataLoss ? byWalletAlone(row) : null;
		return {
			channelId,
			nodeId: row.peerPubkey,
			connected,
			closing: isClosing(row),
			auxiliary: !!row.auxiliary,
			asset,
			together: older ?? (await this._together(rec, row, connected, fees?.normal)),
			force: older ?? { can: true, why: null, holdsSats: row.localBalanceSats, units: asset && asset.own, ...forceCosts(row, fees?.normal, this.exchange._live(id).info?.limits) }
		};
	}

	/** The module knows what a channel with units comes to, and which one a switch holds up. The engine knows it of any other one. One that is closing waits for something, and is over for the engine once both have signed. */
	async _together(rec, row, connected, rate) {
		const { channelId, auxiliary, localBalanceSats } = row;
		const { act } = this.exchange.times;
		const begun = (waitsFor) => cannot(['The two are closing it together already.', ...(Object.hasOwn(CANNOT, waitsFor ?? '') ? [CANNOT[waitsFor]] : [])].join(' '));
		const said = await this.exchange._read(rec, `${CLOSE}?channelId=${channelId}`, act);
		if (!said) return cannot('What that comes to cannot be read now. Try again in a minute.');
		const { can, reason, gets, feeSats, close } = said;
		if (auxiliary || reason !== 'NO_CHANNEL') {
			if (reason === 'CHANNEL_CLOSING') return begun(close?.reason);
			if (!can) return cannot(Object.hasOwn(CANNOT, reason ?? '') ? CANNOT[reason] : `The exchange gives a reason that this version of the app has no words for: ${reason}.`);
			return { can: true, why: null, holdsSats: gets.sats + feeSats, units: gets.units, feeSats };
		}
		if (isClosing(row)) return begun(connected ? null : 'PEER_UNREACHABLE');
		if (!connected) return cannot(CANNOT.PEER_UNREACHABLE);
		const quote = await this.exchange.call(rec, 'POST', '/channel/close-quote', act, { channelId }).catch(() => null);
		if (quote?.ok) return { can: true, why: null, holdsSats: quote.result.amountSats + quote.result.feeSats, units: null, feeSats: quote.result.feeSats };
		if (!quote) return cannot('The exchange did not answer. Try again in a minute.');
		// This engine lists a channel that can switch, and closes it, but quotes none: to its quote there is no such channel.
		if (!/^channel not found/i.test(quote.error?.message)) return cannot(sentence(quote.error?.message));
		if (row.state !== 'NORMAL') return cannot(CANNOT.CHANNEL_SETTLING);
		// Each of the two has a closing transaction of its own then and pays for that one, if it can. Either can be mined.
		return { can: true, why: null, holdsSats: localBalanceSats, units: null, feeSats: Number.isFinite(rate) ? Math.min(Math.ceil(rate * CLOSE_VBYTES), localBalanceSats) : null, atMost: true };
	}

	/**
	 * Closes it the way that was pressed, while it still comes to what was shown.
	 * By force it also takes the box that was ticked, because nothing takes it back.
	 */
	close(id, channelId, { by, holdsSats, units, feeSats, sure } = {}) {
		if (!['together', 'force'].includes(by)) throw httpError(400, 'BAD_CLOSE', 'Say whether the two close it together.');
		if (by === 'force' && sure !== true) throw httpError(400, 'NOT_SURE', 'A close by force cannot be undone. Tick the box first.');
		return this.exchange._turn(id, async (rec) => {
			const now = await this.closing(id, channelId);
			const way = now[by];
			if (!way.can) throw httpError(409, 'CLOSE_UNAVAILABLE', `The channel was not closed. ${way.why}`);
			const dearer = way.feeSats === null ? feeSats !== null : !Number.isFinite(feeSats) || way.feeSats * 10 > feeSats * DEARER_TENTHS;
			if (way.holdsSats !== holdsSats || way.units !== units || dearer)
				throw httpError(409, 'CHANGED', 'The channel was not closed: what comes back, or what that costs, has changed since it was shown. Look at it again.');
			const route = by === 'force' ? '/channel/forceclose' : now.auxiliary ? CLOSE : '/channel/close';
			const said = await this.exchange.call(rec, 'POST', route, this.exchange.times.act, { channelId }).catch(() => null);
			if (!said) throw httpError(409, 'NO_ANSWER', 'The exchange did not answer, so it is not known whether the channel is being closed. Look at this page again in a minute.');
			if (!said.ok) throw httpError(409, 'NOT_CLOSED', `The channel was not closed. The reason: ${sentence(said.error?.message)}`);
			this.exchange._log(id, `channel ${channelId.slice(0, 8)} is being closed ${by === 'force' ? 'by force' : 'together with its wallet'}, on the owner's press`);
		});
	}
}

/** Whether a channel is one of a wallet behind the exchange, and not over. One with a node of this app is the way to the network, unless it holds an asset. */
const behind = (row, own) => !over(row) && (!!row.auxiliary || !own.has(row.peerPubkey));

/**
 * What a close by force costs the exchange: the claim of its own side, and where
 * the network limits it, what it adds to the closing transaction: at once, where
 * blocks cost more now than that was signed with, and at the most.
 */
function forceCosts({ auxiliary, localBalanceSats, htlcCount, feeratePerKw }, estimate, limits) {
	const claim = (rate) => (Number.isFinite(rate) ? Math.ceil(rate * CLAIM_VBYTES[auxiliary ? 'asset' : 'bitcoin']) : null);
	if (!limits) return { feeSats: claim(Math.max(LEAST_CLAIM_RATE, Math.ceil((estimate * CLAIM_RATE_TENTHS) / 10))) };
	const payments = htlcCount ?? 0;
	const mostMoreSats = auxiliary ? Math.min(RAISE_SATS.most, RAISE_SATS.asset + RAISE_SATS.payment * payments) : Math.floor(localBalanceSats / RAISE_PART);
	const claimSats = claim(auxiliary ? estimate + SIGNED_ONCE_RATE : estimate);
	const [signed, size] = [feeratePerKw / 250, RAISE_VBYTES.closing + RAISE_VBYTES.payment * payments];
	const addedSats = estimate * 10 >= signed * RAISE_FROM_TENTHS ? Math.min(mostMoreSats, Math.ceil((size + RAISE_VBYTES.added) * estimate - size * signed)) : 0;
	return { feeSats: claimSats === null ? null : claimSats + addedSats, mostMoreSats };
}

/** The units in a channel: all of them, and those of the exchange's own side. `asset` is null for one that holds bitcoin alone, and its units null where they do not read. */
function assetIn({ channelId, auxiliary }, primary) {
	if (!auxiliary) return { asset: null };
	for (const { assetId, unit, wallets } of Array.isArray(primary?.assets) ? primary.assets : []) {
		const one = wallets?.find((wallet) => wallet.channelId === channelId);
		if (one) return { asset: { assetId, name: unit?.ticker ?? unit?.name ?? null, decimals: unit?.decimals ?? null, units: one.units, own: one.own } };
	}
	return { asset: { assetId: null, name: null, decimals: null, units: null, own: null } };
}

module.exports = { Wallets };
