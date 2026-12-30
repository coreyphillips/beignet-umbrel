'use strict';

/**
 * The one channel that leads from an asset exchange to the network. A wallet of
 * this app opens it and pays for it, on one press of the owner, and then moves
 * half of it over with a payment. Nothing else of an exchange spends the money
 * of a wallet.
 *
 * Whether there is such a channel, the lists of the two nodes say, and never
 * the record. The record says what was asked for and how far that has come.
 * Each step is written down before it is taken, so that a stop between two of
 * them neither opens a second channel nor pays anything twice.
 */
const { isLfbw } = require('../lfbw');
const { httpError } = require('./maker');
const { over, sats: written, sentence } = require('./view');

const LEAST_SATS = 100000;
// Change below this the engine leaves to the miners.
const LEAST_CHANGE = 546;
const TRIES = 3;
const WAITS = { half: 3 * 24 * 3600 * 1000, even: 10 * 60 * 1000 };
const INVOICE_SECS = 7 * 24 * 3600;
// The engine's earlyStates (src/lightning/channel/channel-manager.ts): of such an opening nothing was sent. A node that ends forgets it, unless it has signed.
const UNSIGNED = new Set(['NONE', 'SENT_OPEN', 'SENT_ACCEPT', 'SENT_FUNDING_CREATED', 'DUAL_FUNDING_V2', 'AWAITING_TX_SIGNATURES']);
const UNCONFIRMED = new Set(['AWAITING_FUNDING_CONFIRMED', 'AWAITING_CHANNEL_READY', 'CHANNEL_READY']);
const CLOSING = new Set(['SHUTTING_DOWN', 'NEGOTIATING_CLOSING']);

/** The state that it has, or that it goes back to when its two nodes meet again. */
const stateOf = ({ state, preReestablishState }) => (state === 'AWAITING_REESTABLISH' ? preReestablishState ?? state : state);
const usable = (row) => row?.state === 'NORMAL' && row.htlcUsable !== false;
const moving = (half) => ['due', 'asked'].includes(half?.state);
/** Whether the app has something to look after here while nobody looks. */
const underWay = ({ channel }) => !!channel && (channel.asked || moving(channel.half));

/**
 * What an opening from these coins costs, as the engine takes them: confirmed
 * ones that nobody holds, the largest first (selectDualFundingInputs in
 * src/lightning/wallet/wallet-funding-provider.ts), each with its weight
 * (src/lightning/channel/splice-weight.ts).
 */
function priceOf(coins, sats, satsPerVbyte) {
	const free = coins.filter(({ height, frozen, address }) => height > 0 && !frozen && /^(bc|tb|bcrt)1/.test(address))
		.map(({ valueSats }) => valueSats).sort((a, b) => b - a);
	const allSats = coins.reduce((sum, { valueSats }) => sum + valueSats, 0);
	let freeSats = 0;
	let mostSats = 0;
	let feeSats = null;
	for (const [i, value] of free.entries()) {
		freeSats += value;
		const fee = Math.ceil(((320 * (i + 1) + 380) * 250 * satsPerVbyte) / 1000);
		const rest = freeSats - sats - fee;
		mostSats = Math.max(mostSats, freeSats - fee);
		if (feeSats === null && rest >= 0) feeSats = rest < LEAST_CHANGE ? fee + rest : fee;
	}
	return { freeSats, heldSats: allSats - freeSats, mostSats, feeSats };
}

/** What evens a channel out once one side has less than a quarter of it: how much, and to whom. */
function uneven({ localBalanceSats: here, remoteBalanceSats: there, capacitySats }) {
	if (Math.min(here, there) * 4 >= capacitySats) return null;
	return { sats: Math.floor(Math.abs(here - there) / 2), to: here < there ? 'exchange' : 'wallet' };
}

class NetworkChannel {
	constructor(exchange) {
		this.exchange = exchange;
		this.manager = exchange.manager;
	}

	/** Those of today's wallets that can have such a channel: on its network, with Lightning, and with channels of their own. */
	_wallets(rec) {
		return this.manager.registry.list().filter((one) => one.network === rec.network && !one.onchainOnly && !isLfbw(one));
	}

	/** Which nodes these are. The one that opened it counts also when the app no longer has that wallet. */
	nodes(rec) {
		return new Set([rec.channel?.nodeId, ...this._wallets(rec).map(({ nodeId }) => nodeId)].filter(Boolean));
	}

	/** Of the exchange's channels that are not over, those with a wallet of this app, whoever opened them. */
	of(rec, rows) {
		const own = this.nodes(rec);
		return rows.filter((row) => !over(row) && !row.auxiliary && own.has(row.peerPubkey));
	}

	/** What a daemon answers, also when that is a refusal. Null when nobody does. */
	_ask(rec, method, route, body) {
		return this.exchange.call(rec, method, route, this.exchange.times.act, body).catch(() => null);
	}

	async _list(rec, route) {
		const said = await this._ask(rec, 'GET', route);
		return said?.ok && Array.isArray(said.result) ? said.result : null;
	}

	async _node(rec) {
		return (await this._ask(rec, 'GET', '/info'))?.result?.nodeId ?? null;
	}

	/** The exchange's node ID and its channels. */
	async _own(rec) {
		const [node, rows] = await Promise.all([this._node(rec), this._list(rec, '/channels')]);
		if (!node || !rows) throw httpError(409, 'CHANNELS_UNKNOWN', 'Its channels cannot be read now, so nothing was done. Try again in a minute.');
		return { node, rows };
	}

	_save(id, change) {
		const rec = this.exchange.registry.get(id);
		this.exchange._save(rec, { channel: { ...rec.channel, ...change } });
	}

	_half(id, change) {
		this._save(id, { half: { ...this.exchange.registry.get(id).channel.half, ...change } });
	}

	// ── Opening it ──

	/** What a wallet would pay for one of this size, at today's rate or at `least`, and why it cannot. */
	async _offer(wallet, sats, least = 1) {
		const { id, name, nodeId } = wallet;
		const offer = { id, name, provider: !!wallet.liquidityProvider, freeSats: null, heldSats: null, mostSats: null, satsPerVbyte: null, feeSats: null, keepsSats: null };
		if (!nodeId || !this.manager.runtimeState(id).healthy) return { ...offer, problem: 'It does not run.' };
		const [coins, fees] = await Promise.all([this._list(wallet, '/utxos'), this._ask(wallet, 'GET', '/fees/estimates')]);
		const satsPerVbyte = Math.max(least, Math.ceil(fees?.result?.normal));
		if (!coins || !Number.isFinite(satsPerVbyte)) return { ...offer, problem: 'What it has cannot be read now.' };
		const price = priceOf(coins, sats, satsPerVbyte);
		const { freeSats, heldSats, mostSats, feeSats } = price;
		if (feeSats !== null) return { ...offer, ...price, satsPerVbyte, keepsSats: freeSats - sats - feeSats, problem: null };
		const has = `It has ${written(freeSats)} sats free${heldSats ? `, and ${written(heldSats)} more that cannot be used now, because something else holds them or they wait for a block` : ''}.`;
		return { ...offer, ...price, satsPerVbyte, problem: `${has} ${mostSats < LEAST_SATS ? 'That is too little for a channel.' : `So it can give ${written(mostSats)} sats at the most.`}` };
	}

	/** What each wallet would pay for a channel of this size, and what it keeps. */
	async offers(id, sats) {
		const rec = this.exchange.ready(id);
		if (!(Number.isSafeInteger(sats) && sats >= LEAST_SATS)) throw httpError(400, 'BAD_CHANNEL', `A channel to the network takes ${written(LEAST_SATS)} sats or more.`);
		return { sats, halfSats: Math.floor(sats / 2), wallets: await Promise.all(this._wallets(rec).map((wallet) => this._offer(wallet, sats))) };
	}

	/** The owner's press. It pays what was shown, or nothing. */
	open(id, { walletId, sats, satsPerVbyte, feeSats } = {}) {
		if (![sats, satsPerVbyte, feeSats].every(Number.isSafeInteger) || sats < LEAST_SATS || satsPerVbyte < 1)
			throw httpError(400, 'BAD_CHANNEL', 'Say which wallet opens it, how large it is and what it may cost.');
		return this.exchange._turn(id, async (rec, live) => {
			this.exchange.ready(id);
			const { node, rows } = await this._own(rec);
			// To any further press, the one that is there or on its way is the answer.
			if (rec.channel?.asked || this.of(rec, rows).length) return;
			const wallet = this._wallets(rec).find((one) => one.id === walletId);
			if (!wallet) throw httpError(404, 'NOT_FOUND', 'That wallet cannot open it.');
			const not = (code, why) => httpError(409, code, `The channel was not opened, and nothing was paid. ${why}`);
			const theirs = await this._list(wallet, '/channels');
			if (!theirs) throw not('WALLET_UNREAD', `The channels of ${wallet.name} cannot be read now.`);
			if (theirs.some((row) => !over(row) && row.peerPubkey === node)) throw not('CHANNEL_THERE', `${wallet.name} has one with this exchange already. Look again in a minute.`);
			if (!(await this._connect(rec, wallet, node))) throw not('NOT_CONNECTED', 'The two nodes do not reach each other now. Try again in a minute.');
			// The last thing before it, so that the engine finds the coins that were counted.
			const offer = await this._offer(wallet, sats, satsPerVbyte);
			if (offer.problem) throw not('WALLET_CANNOT_PAY', `${wallet.name}: ${offer.problem}`);
			if (offer.satsPerVbyte > satsPerVbyte || offer.feeSats > feeSats)
				throw not('DEARER', `It costs more now than was shown: ${written(offer.feeSats)} sats, at ${written(offer.satsPerVbyte)} sat/vB.`);
			live.unseen = null;
			this.exchange._save(this.exchange.registry.get(id), { channel: { walletId, nodeId: wallet.nodeId, sats, satsPerVbyte, feeSats, askedAt: Date.now(), asked: true, opened: false,
				before: theirs.filter(({ peerPubkey }) => peerPubkey === node).map(({ channelId }) => channelId),
				half: { sats: Math.floor(sats / 2), to: 'exchange', state: 'due', until: Date.now() + WAITS.half } } });
			const said = await this._ask(wallet, 'POST', '/channel/open', { pubkey: node, amountSats: sats, satsPerVbyte });
			if (!said || said.ok) return;
			const after = await this._list(wallet, '/channels');
			if (!after || after.some((row) => !over(row) && row.peerPubkey === node)) return;
			this._save(id, { asked: false });
			throw not('NOT_OPENED', `${wallet.name} says: ${sentence(said.error?.message)}`);
		});
	}

	/** The exchange dials, because nothing can dial it here, and does so again by itself later. The wallet, which has to open the channel, says when they are connected. */
	async _connect(rec, wallet, node) {
		const connected = async () => (await this._list(wallet, '/peers'))?.some((peer) => peer.pubkey === node && peer.state === 'ready');
		if (await connected()) return true;
		await this._ask(rec, 'POST', '/peer/connect', { pubkey: wallet.nodeId, host: '127.0.0.1', port: this.manager.listenPort(wallet) });
		const end = Date.now() + this.exchange.times.act;
		while (!(await connected())) {
			if (Date.now() > end) return false;
			await new Promise((resolve) => setTimeout(resolve, this.exchange.times.ask));
		}
		return true;
	}

	// ── What goes on while nobody presses anything ──

	/** Looks after an opening and a half that is on its way, and takes the next step. */
	step(id) {
		return this.exchange._turn(id, (rec, live) => this._step(id, rec, live), () => {});
	}

	async _step(id, rec, live) {
		if (!live.ready || !underWay(rec)) return;
		const { nodeId, walletId, asked } = rec.channel;
		const wallet = this.manager.registry.get(walletId);
		const [node, here, there] = await Promise.all([this._node(rec), this._list(rec, '/channels'), wallet ? this._list(wallet, '/channels') : []]);
		// While one of the two does not answer, nothing is known.
		if (!node || !here || !there) return;
		const ours = here.find((row) => !over(row) && row.peerPubkey === nodeId);
		// Of a wallet that this app no longer has, the exchange's own list says all that can be known.
		const listed = wallet ? there.filter((row) => row.peerPubkey === node) : here.filter((row) => row.peerPubkey === nodeId);
		const theirs = listed.find((row) => !over(row));
		if (asked) {
			const state = theirs && stateOf(theirs);
			const signed = state && !UNSIGNED.has(state) && state !== 'ERRORED';
			// It is negotiated. One that failed there stands as ERRORED until the engine has cleared it away.
			if (state && !signed && state !== 'ERRORED') {
				live.unseen = null;
				// A stop can leave it on the wallet's disk alone. Once the two meet it is over, and the exchange dials only a peer that it has a channel with.
				if (!ours && theirs.state === 'AWAITING_REESTABLISH') await this._connect(rec, wallet, node);
				return;
			}
			live.unseen ??= Date.now();
			if (!signed && Date.now() - live.unseen < this.exchange.times.unseen) return;
			live.unseen = null;
			// One that was funded since the press is this one, also when it is closed by now.
			this._save(id, { asked: false, opened: !!theirs || listed.some(({ channelId, fundingTxid }) => fundingTxid && !rec.channel.before.includes(channelId)) });
		}
		if (!moving(this.exchange.registry.get(id).channel.half)) return;
		if (!wallet || (!ours && !theirs && rec.channel.half.state === 'due')) return this._save(id, { half: null });
		await this._move(id, wallet, usable(ours) && usable(theirs), !ours && !theirs);
	}

	/** By an ordinary payment of one invoice. The engine pays that one once, also after a restart, so it can be asked again. */
	async _move(id, wallet, can, over) {
		const rec = this.exchange.registry.get(id);
		const { half } = rec.channel;
		const [payee, payer] = half.to === 'exchange' ? [rec, wallet] : [wallet, rec];
		const late = Date.now() > half.until;
		if (half.state === 'due') {
			if (late) return this._half(id, { state: 'stuck' });
			const made = can && (await this._ask(payee, 'POST', '/invoice/create',
				{ amountSats: half.sats, description: 'To even out the channel of the asset exchange', expirySecs: INVOICE_SECS }));
			if (!made?.ok) return;
			const { bolt11, paymentHash } = made.result;
			this._half(id, { state: 'asked', bolt11, paymentHash, tries: 0 });
		}
		const { bolt11, paymentHash, tries } = this.exchange.registry.get(id).channel.half;
		const known = await this._ask(payer, 'GET', '/payment?paymentHash=' + paymentHash);
		let status = known?.ok ? known.result.status : known?.error?.code;
		if (['FAILED', 'NOT_FOUND'].includes(status)) {
			if (over) return this._save(id, { half: null });
			if (late || tries >= TRIES) return this._half(id, { state: 'stuck' });
			if (!can) return;
			this._half(id, { tries: tries + 1 });
			status = (await this._ask(payer, 'POST', '/invoice/pay-safe', { bolt11, maxFeeSats: 0, timeoutMs: 5000 }))?.result?.status;
		}
		if (status === 'COMPLETED') this._half(id, { state: 'moved' });
	}

	/** Evens it out by the amount that was shown, while that still does so. */
	even(id, { sats, to } = {}) {
		return this.exchange._turn(id, async (rec, live) => {
			this.exchange.ready(id);
			if (underWay(rec)) return;
			const [row] = this.of(rec, (await this._own(rec)).rows);
			const wallet = row && this._wallets(rec).find(({ nodeId }) => nodeId === row.peerPubkey);
			const after = row && { ...row, localBalanceSats: row.localBalanceSats + (to === 'exchange' ? sats : -sats), remoteBalanceSats: row.remoteBalanceSats - (to === 'exchange' ? sats : -sats) };
			if (!wallet || !usable(row)) throw httpError(409, 'CHANNEL_AWAY', 'The channel cannot carry a payment now, so nothing was moved. Try again when both run.');
			if (!Number.isSafeInteger(sats) || sats < 1 || uneven(row)?.to !== to || uneven(after)) throw httpError(409, 'CHANGED', 'The two sides have changed since, so nothing was moved. Look at it again.');
			this._save(id, { walletId: wallet.id, nodeId: wallet.nodeId, sats: row.capacitySats, asked: false, opened: true,
				half: { sats, to, state: 'due', until: Date.now() + WAITS.even } });
			await this._step(id, this.exchange.registry.get(id), live);
		});
	}

	// ── Closing it ──

	/** About what it costs to close it together with the wallet, which of the two pays that, and what each gets back. */
	async closing(id) {
		const rec = this.exchange.ready(id);
		const [row] = this.of(rec, (await this._own(rec)).rows);
		if (!row) throw httpError(409, 'NO_CHANNEL', 'It has no channel to the network.');
		const { channelId } = row;
		const quote = async (one) => {
			const said = await this._ask(one, 'POST', '/channel/close-quote', { channelId });
			if (!said?.ok) throw httpError(409, 'CLOSE_UNAVAILABLE', `It cannot be closed now. ${said ? `The reason: ${sentence(said.error?.message)}` : 'Try again in a minute.'}`);
			return said.result;
		};
		const own = await quote(rec);
		const paidBy = own.feePayer === 'local' ? 'exchange' : 'wallet';
		const wallet = this._wallets(rec).find(({ nodeId }) => nodeId === row.peerPubkey);
		// Whoever pays goes by what it knows of today's fees.
		const { networkFeeSats: feeSats } = paidBy === 'wallet' && wallet ? await quote(wallet) : own;
		return { channelId, feeSats, paidBy, exchangeSats: own.amountSats, walletSats: row.remoteBalanceSats - (paidBy === 'wallet' ? feeSats : 0) };
	}

	close(id, { channelId, feeSats, paidBy } = {}) {
		return this.exchange._turn(id, async () => {
			const now = await this.closing(id);
			if (now.channelId !== channelId || now.paidBy !== paidBy || !(now.feeSats <= feeSats))
				throw httpError(409, 'DEARER', 'The channel was not closed: what that costs, or who pays it, has changed since it was shown. Look at it again.');
			const { channel } = this.exchange.registry.get(id);
			if (channel?.half?.state === 'asked') throw httpError(409, 'PAYMENT_UNDER_WAY', 'The channel was not closed: a payment is on its way over it. Try again in a minute.');
			const said = await this._ask(this.exchange.registry.get(id), 'POST', '/channel/close', { channelId });
			if (said && !said.ok) throw httpError(409, 'NOT_CLOSED', `The channel was not closed. The reason: ${sentence(said.error?.message)}`);
			if (moving(channel?.half)) this._save(id, { half: null });
		});
	}

	// ── What the page shows ──

	/** `rows` is what the exchange lists. No wallet is asked for this. */
	view(rec, rows) {
		const own = rec.channel;
		const [row] = Array.isArray(rows) ? this.of(rec, rows) : [];
		const wallet = this.manager.registry.list().find(({ id, nodeId }) => (row ? nodeId === row.peerPubkey : id === own?.walletId));
		const said = { state: 'none', wallet: wallet?.name ?? null, runs: !!wallet && !!this.manager.runtimeState(wallet.id).healthy, sats: null, here: null, there: null,
			txid: null, note: null, half: null, even: null };
		if (!Array.isArray(rows)) return { ...said, state: 'unknown' };
		if (!row && own?.asked) return { ...said, state: 'asked', sats: own.sats };
		if (!row) return { ...said, note: own ? (own.opened ? 'CLOSED' : 'NOT_OPENED') : null };
		const state = stateOf(row);
		const { sats, to, state: far } = own?.nodeId === row.peerPubkey && own.half ? own.half : {};
		// Nothing more begins over one that ends, and what has not moved is no matter once the two are even.
		const ends = CLOSING.has(state) || state === 'ERRORED';
		const tells = far === 'asked' || (!ends && (far === 'due' || (far === 'stuck' && !!uneven(row))));
		return {
			...said,
			state: UNSIGNED.has(state) || UNCONFIRMED.has(state) ? 'opening' : CLOSING.has(state) ? 'closing' : state === 'ERRORED' ? 'broken' : row.state === 'AWAITING_REESTABLISH' ? 'away' : 'open',
			sats: row.capacitySats,
			here: row.localBalanceSats,
			there: row.remoteBalanceSats,
			txid: row.fundingTxid ?? null,
			half: tells ? { state: far, sats, to } : null,
			even: usable(row) && !moving(own?.half) ? uneven(row) : null
		};
	}
}

module.exports = { LEAST_SATS, NetworkChannel, priceOf, underWay };
