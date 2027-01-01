'use strict';

/**
 * Taken from chicory-umbrel, server/asset-coins.js, at f6b4f26, and changed.
 *
 * The bitcoin of an asset exchange, sent out. All that may go leaves in one
 * payment, which is looked at before it is sent. The engine signs it at the
 * look, holds its coins, and sends that same one however often it is asked. It
 * tells of one by the name it was asked under and lists none, so the name is in
 * the record of the exchange before the engine hears it.
 */
const crypto = require('node:crypto');
const { ageOf } = require('./end');
const { httpError } = require('./maker');
const { over, sats: written, sentence, warningsOf } = require('./view');

const PRIMARY = '/x/assets/primary';
const SWEEP = '/onchain/sweep';
// What stays for each channel, because its end may have to pay a fee of its own, and may wait without it.
const KEPT_SATS = 25000;
// The coins of a look are held for as long, and its fee is not older.
const LOOK_MS = 600000;
// Without an estimate the engine answers the last one it had, or one that it was built with, half an hour old.
const ESTIMATE_MS = 1800000;
const MOST_SATS_PER_VBYTE = 400;
const OFFER_MS = 600000;
const SYNC_MS = 120000;
// The engine's words for a payment. One in any other state was never signed, or was taken back.
const STATUS = { prepared: 'review', submitted: 'waiting', confirmed: 'confirmed' };
// The module counts a coin at any other address among those that it keeps.
const NATIVE = /^(bc|tb|bcrt)1/;
const LOST = 'The exchange did not answer, so it is not known whether this was sent. Look at this page again in a minute.';

const sum = (coins) => coins.reduce((sats, { valueSats }) => sats + valueSats, 0);
// The engine pays for the end of a channel with these alone. What a switch gives back lies at a taproot address.
const pays = ({ address }) => /^(bc|tb|bcrt)1q/.test(address);

/** All that could not pay for an end, and of the others the largest that leave so much, each whole. */
function chosen(free, keptSats) {
	let sats = sum(free.filter(pays)) - keptSats;
	return [...free].sort((a, b) => b.valueSats - a.valueSats).filter((coin) => {
		if (!pays(coin)) return true;
		const goes = coin.valueSats <= sats;
		if (goes) sats -= coin.valueSats;
		return goes;
	});
}

/** What stays and why, a sentence for each reason. */
const staysOf = ({ sats, channels, heldSats, comingSats, unitSats }) => [
	sats && `${written(sats)} sats stay for later fees of its ${channels > 1 ? `${channels} channels` : 'channel'}. That takes at least ${written(KEPT_SATS)} sats${channels > 1 ? ' for each' : ''}, and a coin goes whole or not at all.`,
	heldSats && `${written(heldSats)} sats stay because something that is under way holds them.`,
	comingSats && `${written(comingSats)} sats stay because they wait for their block.`,
	unitSats && `${written(unitSats)} sats stay under its units.`
].filter(Boolean);

class Out {
	constructor(exchange) {
		this.exchange = exchange;
		this.offered = new Map();
		this.keeping = new Set();
	}

	/** Signs one payment of all that may go, and sends nothing. */
	look(id, { address } = {}) {
		return this._act(id, async (rec) => {
			if (typeof address !== 'string' || !address || !(await this._said(rec, 'POST', '/address/validate', { address })).valid)
				throw httpError(400, 'BAD_ADDRESS', `This is not a bitcoin address on ${rec.network}.`);
			await this._release(rec);
			const { free, channels, leastSats, ...stay } = await this._there(rec);
			const coins = chosen(free, channels * KEPT_SATS);
			const debitSats = sum(coins);
			const left = free.filter((coin) => !coins.includes(coin));
			// A wallet can change with what waits for its block too.
			const sells = stay.sells || (stay.comingSats > 0 && stay.comingSats >= leastSats) || left.some(({ valueSats }) => valueSats >= leastSats);
			const stays = { ...stay, sats: sum(left), channels, takes: coins.some(pays), sells };
			if (!coins.length) throw httpError(409, 'NO_COINS', ['Nothing can go' + (staysOf(stays).length ? ' now.' : ': no bitcoin is free in it.'), ...staysOf(stays)].join(' '));
			const satsPerVbyte = await this._rate(rec);
			const requestId = crypto.randomUUID();
			this.exchange._save(rec, { sending: { id: requestId, stays } });
			const signed = await this._call(rec, 'POST', SWEEP + '/prepare', {
				requestId, address, satsPerVbyte, debitSats, maxFeeSats: debitSats - 1, inputOutpoints: coins.map(({ txid, vout }) => ({ txid, vout }))
			});
			if (!signed.ok) await this._refused(id, signed);
		});
	}

	/** Sends what was looked at last. Of one that is out a second press changes nothing. */
	send(id, { requestId } = {}) {
		return this._act(id, async (rec) => {
			const sweep = await this._sweep(rec);
			if (!STATUS[sweep?.status] || sweep.requestId !== requestId) throw httpError(409, 'REVIEW_GONE', 'This is not what you looked at last. Look at it again.');
			if (sweep.status !== 'prepared') return;
			const again = async (code, why) => {
				await this._release(rec);
				throw httpError(409, code, `${why} Look at it again.`);
			};
			if (Date.now() - sweep.createdAt > LOOK_MS) await again('REVIEW_OLD', 'This is older than ten minutes.');
			// Its own coins are held, so what is free now is what stays. One that takes nothing of that leaves a channel no less.
			const { free, channels } = await this._there(rec);
			if (rec.sending.stays.takes && sum(free.filter(pays)) < channels * KEPT_SATS) await again('MORE_STAYS', 'More has to stay now than when you looked.');
			const sent = await this._submit(rec, LOST);
			// The engine may refuse after it has sent. Its record says which.
			if (!sent.ok && (await this._sweep(rec, LOST))?.status === 'prepared') await this._refused(id, sent);
		});
	}

	/** Takes a look back. One that is no longer the last one holds nothing. */
	cancel(id, { requestId } = {}) {
		return this._act(id, async (rec) => {
			if (rec.sending?.id === requestId) await this._release(rec);
		});
	}

	/** What the page shows of the last one. */
	async view(rec) {
		const sweep = await this._sweep(rec, undefined, this.exchange.times.answer).catch(() => ({ status: 'unread' }));
		if (sweep?.status === 'unread') return sweep;
		const status = STATUS[sweep?.status];
		if (!status) return null;
		const { requestId, address, amountSats, feeSats, satsPerVbyte, txid, broadcastAccepted } = sweep;
		const { stays } = rec.sending;
		return { requestId, status: status === 'waiting' && broadcastAccepted ? 'sent' : status, address, amountSats, feeSats, satsPerVbyte, txid,
			...(status === 'review' && { stays: staysOf(stays), warning: stays.sells ? null : 'After that no wallet can change to an asset or back until bitcoin comes in again.' }) };
	}

	/**
	 * While nobody looks: what has no block is offered to the network again, which may not have taken it, or have forgotten
	 * it. The coins of a look that is too old, or that an end of the daemon or the app left half done, are given back.
	 */
	async keep(id) {
		if (this.keeping.has(id) || !this.exchange.registry.get(id)?.sending) return;
		this.keeping.add(id);
		await this.exchange._turn(id, async (rec, { ready }) => {
			if (!ready) return;
			const sweep = await this._sweep(rec, undefined, this.exchange.times.answer);
			if (sweep?.status === 'submitted') {
				if (!sweep.broadcastAccepted || !(Date.now() - this.offered.get(id) < OFFER_MS)) await this._submit(rec);
			} else if (sweep?.status !== 'prepared' || Date.now() - sweep.createdAt > LOOK_MS) await this._release(rec);
		}, () => null).finally(() => this.keeping.delete(id));
	}

	/** Without this node nobody offers it again. */
	async refuseIfSending(rec) {
		if ((await this._sweep(rec))?.status === 'submitted')
			throw httpError(409, 'STILL_SENDING', 'The asset exchange cannot be removed yet: a payment out of it is not confirmed.');
	}

	/** One at a time, and the page gets what it left. */
	_act(id, act) {
		return this.exchange._turn(id, () => act(this.exchange.ready(id)));
	}

	_submit(rec, lost) {
		this.offered.set(rec.id, Date.now());
		return this._call(rec, 'POST', SWEEP + '/submit', { requestId: rec.sending.id }, lost);
	}

	/**
	 * Gives back what is held for the last one. One that the engine does not know may still stand in its queue, where a read
	 * does not stand. A cancel comes after it there, so only its answer says that nothing is held.
	 */
	async _release(rec) {
		if (!rec.sending) return;
		const status = (await this._sweep(rec))?.status;
		if (status === 'submitted') throw httpError(409, 'ALREADY_SENDING', 'The last payment out is not confirmed yet. More can go once it is.');
		if (status === 'cancelled' || status === 'confirmed') return;
		const { ok, error } = await this._call(rec, 'POST', SWEEP + '/cancel', { requestId: rec.sending.id });
		if (!ok && error?.code !== 'NOT_FOUND') throw httpError(409, 'NO_ANSWER', 'The exchange did not answer. Try again in a minute.');
	}

	async _refused(id, { error }) {
		await this._release(this.exchange.registry.get(id));
		throw httpError(409, error?.code ?? 'REFUSED', `The exchange could not make this payment, and nothing was sent. ${sentence(error?.message)}`);
	}

	/** The last one as the engine keeps it. Null where there is none. */
	async _sweep(rec, lost, ms) {
		if (!rec.sending) return null;
		const { ok, result, error } = await this._call(rec, 'GET', `${SWEEP}?requestId=${rec.sending.id}`, undefined, lost, ms);
		if (!ok && error?.code !== 'NOT_FOUND') throw httpError(409, 'NO_ANSWER', lost ?? 'The exchange did not answer. Try again in a minute.');
		return ok ? result : null;
	}

	/** What a payment costs for each vbyte now, within bounds. */
	async _rate(rec) {
		const { normal, timestamp } = (await this.exchange._read(rec, '/fees/estimates', this.exchange.times.act)) ?? {};
		if (!(normal > 0) || !(Date.now() - timestamp <= ESTIMATE_MS)) throw httpError(409, 'NO_FEE', 'Nothing can go now: what a payment costs is not known. Try again in a minute.');
		return Math.min(MOST_SATS_PER_VBYTE, Math.ceil(normal));
	}

	/** The coins that are free, for how many channels some of them stay, and what else is there. After a block between two answers the second look finds them alike. */
	async _there(rec) {
		const synced = await this.exchange.call(rec, 'POST', '/wallet/refresh', SYNC_MS).catch(() => null);
		const there = synced?.ok && ((await this._read(rec)) ?? (await this._read(rec)));
		if (!there) throw httpError(409, 'COINS_UNREAD', 'Nothing can go now: which bitcoin of the exchange is free cannot be read. Try again in a minute.');
		return there;
	}

	/** The engine names the coins and does not know of units, the module knows and only counts. So what the two say has to be the same. Null when it is not. */
	async _read(rec) {
		const [coins, rows, primary] = await Promise.all(['/utxos', '/channels', PRIMARY].map((route) => this.exchange._read(rec, route, this.exchange.times.act)));
		const counts = primary?.coins;
		if (!Array.isArray(coins) || !Array.isArray(rows) || ![counts?.free, counts?.kept, counts?.unconfirmed].every((one) => Number.isFinite(one?.sats))) return null;
		if (warningsOf(primary).some(({ code }) => ['UNREAD', 'RECORDS_UNREADABLE'].includes(code))) return null;
		const free = coins.filter(({ height, frozen }) => height > 0 && !frozen);
		const native = free.filter(({ address }) => NATIVE.test(address));
		if (native.length !== counts.free.count || sum(native) !== counts.free.sats) return null;
		const channels = await this._channels(rec, rows).catch(() => null);
		if (channels === null) return null;
		return { free, channels, leastSats: counts.forSwitch?.leastSats ?? 0, sells: !!counts.keep?.split,
			heldSats: counts.kept.sats - (sum(free) - sum(native)), comingSats: counts.unconfirmed.sats, unitSats: counts.withUnits?.sats ?? 0 };
	}

	/**
	 * For how many channels something stays: for each that one side can still end by itself, and after such an end for as
	 * long as a removal waits for it or a claim is to come. What both have closed has paid for itself. One of which this
	 * node has an older copy it cannot end.
	 */
	async _channels(rec, rows) {
		const its = rows.filter(({ localDataLoss }) => !localDataLoss);
		const ended = its.filter(({ state, fundingTxid }) => state === 'FORCE_CLOSED' && fundingTxid);
		const own = new Set(ended.length ? (await this._said(rec, 'GET', '/transactions')).map(({ txid }) => txid) : []);
		const ages = await Promise.all(ended.map((row) => ageOf(rec, row, own)));
		const wait = ended.filter(({ htlcCount, closeStatus }, i) => !ages[i].past && (!ages[i].settled || htlcCount || closeStatus?.over === false));
		return its.filter((row) => !over(row)).length + wait.length;
	}

	/** The answer of its daemon, also when that is a refusal. */
	_call(rec, method, route, body, lost = 'The exchange did not answer. Try again in a minute.', ms = this.exchange.times.act) {
		return this.exchange.call(rec, method, route, ms, body).catch(() => { throw httpError(409, 'NO_ANSWER', lost); });
	}

	async _said(rec, method, route, body) {
		const { ok, result } = await this._call(rec, method, route, body);
		if (!ok) throw httpError(409, 'NO_ANSWER', 'The exchange did not answer. Try again in a minute.');
		return result;
	}
}

module.exports = { Out };
