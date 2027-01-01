'use strict';

/**
 * What comes into an asset exchange. Its module counts what is there, and keeps
 * the bitcoin in coins of the right size. The app tells it for how many wallets
 * that has to be enough, and hands out the addresses. It remembers those for
 * units, because the module says of none whether it was paid.
 */
const { askChain, endOf } = require('./end');
const { boundsOf } = require('./form');
const { httpError } = require('./maker');
const { called, dayOf, isClosing, sats: written, sentence, waitOf, waitingFor } = require('./view');

const PRIMARY = '/x/assets/primary';
// What the module takes (POST /primary/coins).
const MOST_WALLETS = 10;
// So many unpaid ones the module looks for in one pass.
const MOST_OPEN = 20;
// A piece whose history takes as much as this of what a switch can carry, in percent, goes into none.
const WORN = 100;
const ID = /^[0-9a-f]{64}$/;
const UNITS = /^[1-9]\d{0,18}$/;

/** A number may have lost its last digits. */
const text = (value, form) => typeof value === 'string' && form.test(value);
const whole = (value, least, most) => Number.isSafeInteger(value) && value >= least && value <= most;

class Stock {
	constructor(exchange) {
		this.exchange = exchange;
		this.manager = exchange.manager;
		this.ends = new Map();
	}

	/** For how many wallets, and of which size. The module keeps it, and says it with everything else. */
	keepFor(id, { wallets, sats } = {}) {
		const { leastSats, mostSats } = boundsOf(this.exchange._live(id).info);
		if (!whole(wallets, 1, MOST_WALLETS) || !whole(sats, leastSats, mostSats))
			throw httpError(400, 'BAD_WALLETS', `It can keep bitcoin for 1 to ${MOST_WALLETS} wallets, with channels from ${written(leastSats)} to ${written(mostSats)} sats.`);
		return this.exchange._turn(id, () => this._said(id, PRIMARY + '/coins', { keep: { wallets, sats } }, 'That was not saved.'));
	}

	/** The one that nobody has paid yet, which changes with every deposit. */
	async bitcoinAddress(id) {
		const { address } = await this._said(id, '/address/new', {}, 'There is no address now.');
		return { address };
	}

	/** One address for each piece. Their amounts differ by the smallest unit, so that the pieces tell which of them was paid. */
	unitAddresses(id, { assetId, units, pieces } = {}) {
		if (!text(assetId, ID) || !text(units, UNITS) || !whole(pieces, 1, MOST_OPEN))
			throw httpError(400, 'BAD_UNITS', 'Give the whole ID of the asset, how many units go into a piece, and how many pieces there are.');
		return this.exchange._turn(id, async (rec) => {
			this.exchange.ready(id);
			const open = rec.addresses ?? [];
			if (open.length + pieces > MOST_OPEN)
				throw httpError(409, 'TOO_MANY_ADDRESSES', `Only ${MOST_OPEN} addresses can wait for units at a time, and ${open.length} do. Use those, or take them off the list.`);
			const primary = await this.exchange._read(rec, PRIMARY);
			const there = this._units(primary, assetId);
			if (!there) throw httpError(409, 'UNITS_UNREAD', 'There is no address now: which units the exchange has cannot be read. Try again in a minute.');
			const held = (await this._holdings(rec)).get(assetId);
			if (held?.type === 'collectible') throw httpError(409, 'COLLECTIBLE', 'That is a collectible. An exchange trades only assets that come in units.');
			const problem = held && this._problem(id, held);
			if (problem) throw httpError(409, 'ASSET_NOT_TAKEN', problem);
			const taken = new Set([...there, ...open.filter((one) => one.assetId === assetId).map((one) => one.units)]);
			for (let next = BigInt(units), left = pieces; left; next++) {
				const amount = String(next);
				if (taken.has(amount)) continue;
				const { address } = await this._said(id, PRIMARY + '/address', { assetId, units: amount }, 'There is no address now.');
				// Written down before it is shown.
				const { addresses = [], assets = [] } = this.exchange.registry.get(id);
				const { name = null, decimals = null } = held ?? {};
				this.exchange._save(this.exchange.registry.get(id), {
					addresses: [...addresses, { assetId, units: amount, address, at: Date.now() }],
					assets: assets.some((one) => one.assetId === assetId) ? assets : [...assets, { assetId, name, decimals }]
				});
				left--;
			}
		});
	}

	/** Takes one off the list. What is sent to it still arrives. */
	forget(id, address) {
		return this.exchange._turn(id, (rec) => this.exchange._save(rec, { addresses: (rec.addresses ?? []).filter((one) => one.address !== address) }));
	}

	/** What the wallets on this Umbrel hold that comes in units. Where the network limits what an exchange sells, each with the `problem` that keeps it from selling that one. Asked only while the owner chooses. */
	async held(id) {
		const all = [...(await this._holdings(this.exchange.ready(id))).values()];
		const { limits } = this.exchange._live(id).info;
		return { assets: all.filter(({ type, units }) => type === 'normal' && units !== '0').map(({ type, groupKey, genesis, ...one }) => ({ ...one, ...(limits && { problem: this._problem(id, { ...one, groupKey, genesis }) }) })) };
	}

	/** Why it could never sell an asset that a wallet here holds, or null. What that wallet does not know of it is no reason: the module looks at it again. */
	_problem(id, asset) {
		const since = this.exchange._live(id).info?.limits?.mintedSince;
		if (!since) return null;
		const { groupKey, genesis } = asset;
		const cannot = (why) => `${called(asset)} ${why}, so this exchange cannot sell it. Choose another one.`;
		if (groupKey) return cannot('can be re-issued');
		return (genesis?.height ?? Infinity) < since.height || (genesis?.timestamp ?? Infinity) < since.time ? cannot(`was issued before ${dayOf(since.time)}`) : null;
	}

	async _holdings({ network }) {
		const found = new Map();
		const wallets = this.manager.registry.list().filter((one) => one.network === network && this.manager.runtimeState(one.id).healthy);
		const said = await Promise.all(wallets.map((wallet) => this.exchange.call(wallet, 'GET', '/x/assets/balances', this.exchange.times.act).catch(() => null)));
		for (const [i, { name: wallet }] of wallets.entries()) {
			for (const { assetId, name, type, decimalDisplay, balance, groupKey = null, genesis = null } of said[i]?.ok && Array.isArray(said[i].result?.assets) ? said[i].result.assets : []) {
				const units = text(balance?.onchain, UNITS) ? balance.onchain : '0';
				const one = found.get(assetId) ?? { assetId, name, type, groupKey, genesis, decimals: decimalDisplay ?? 0, units: '0', wallets: [] };
				found.set(assetId, { ...one, units: String(BigInt(one.units) + BigInt(units)), wallets: units === '0' ? one.wallets : [...one.wallets, wallet] });
			}
		}
		return found;
	}

	async _said(id, route, body, not) {
		const said = await this.exchange.call(this.exchange.ready(id), 'POST', route, this.exchange.times.act, body).catch(() => null);
		if (!said?.ok) throw httpError(409, said?.error?.code ?? 'NO_ANSWER', `${not} ${said ? sentence(said.error?.message) : 'The exchange did not answer. Try again in a minute.'}`);
		return said.result;
	}

	/** The free pieces of an asset. Null when that is not known. */
	_units(primary, assetId) {
		if (!Array.isArray(primary?.assets)) return null;
		const asset = primary.assets.find((one) => one.assetId === assetId);
		return asset ? asset.units?.pieces ?? null : [];
	}

	/** What the page shows of it, and what still waits for a payment. Null when nothing is known. */
	view(id, primary, channels = null, balance = null) {
		const rec = this.exchange.registry.get(id);
		const open = rec.addresses ?? [];
		if (!primary) return null;
		const waiting = open.filter(({ assetId, units }) => !this._units(primary, assetId)?.includes(units));
		// Once paid, one never comes back, also when its units are gone again.
		if (waiting.length < open.length) {
			try {
				this.exchange._save(rec, { addresses: waiting });
			} catch {
				/* the next look does it */
			}
		}
		// By the rules of mainnet a close by force waits for blocks that cost less, where its fee is more than it may be.
		const waits = this.exchange._live(id).info?.limits && waitingFor(channels, 'fee', 'package').length > 0;
		return { bitcoin: { ...bitcoinOf(primary), closingSats: this._closing(rec, channels, balance), ...(waits && { closingWaits: true }) }, units: unitsOf(primary, rec.assets ?? []), waiting };
	}

	/**
	 * The bitcoin that comes back from closes, until the wallet has it. Of channels with
	 * units the engine says how much that is. Its sum for the others went on counting one
	 * that can switch once it was closed by force, also when its bitcoin was back, up to
	 * 0.47.14, so of those the chain says whether that is so.
	 */
	_closing(rec, channels, balance) {
		if (!Array.isArray(channels) || !balance) return null;
		const rows = channels.filter(({ auxiliary }) => !auxiliary);
		const home = this._home(rec, rows.filter(({ state }) => state === 'FORCE_CLOSED'));
		return rows.filter((row) => isClosing(row) || home.get(row.channelId) === false).reduce((sum, { localBalanceSats }) => sum + localBalanceSats, balance.assetChannelClosingSats ?? 0);
	}

	/** Which of these have their bitcoin back in the wallet, as far as the chain has said by now. It is asked beside the look, and no more about one that has. */
	_home(rec, rows) {
		if (!this.ends.has(rec.id)) this.ends.set(rec.id, { home: new Map(), at: 0, asking: false });
		const own = this.ends.get(rec.id);
		const open = rows.filter(({ channelId }) => !own.home.get(channelId));
		const due = Date.now() - own.at >= this.exchange.times.step || open.some(({ channelId }) => !own.home.has(channelId));
		if (open.length && due && !own.asking) {
			Object.assign(own, { at: Date.now(), asking: true });
			void this._ask(rec, open, own.home).finally(() => { own.asking = false; });
		}
		return own.home;
	}

	async _ask(rec, rows, home) {
		const known = await this.exchange._read(rec, '/transactions', this.exchange.times.act);
		const own = new Set(Array.isArray(known) ? known.map(({ txid }) => txid) : []);
		for (const row of rows) {
			const end = known && (await endOf((questions) => askChain(rec.electrum, questions), row, own).catch(() => null));
			home.set(row.channelId, end ? end.owedSats === 0 : home.get(row.channelId) ?? null);
		}
	}
}

/** The bitcoin, as the module counts it. An older one does not keep it in coins of the right size, and says nothing of that. */
function bitcoinOf({ coins }) {
	const { free, unconfirmed, withUnits, keep } = coins ?? {};
	return { freeSats: free?.sats ?? null, comingSats: unconfirmed?.sats ?? null, underUnits: withUnits ?? null, keeps: keep !== undefined, keep: keep ? { ...keep, waits: waitOf(keep) } : null };
}

/** Every asset that was asked for here, and every other one that is there. */
function unitsOf({ assets }, asked) {
	const known = new Map((Array.isArray(assets) ? assets : []).map((one) => [one.assetId, one]));
	const none = { units: { pieces: [], coming: '0', onChain: '0', inChannels: '0' } };
	const rows = [...new Set([...asked.map(({ assetId }) => assetId), ...known.keys()])].map((assetId) => {
		const here = asked.find((one) => one.assetId === assetId);
		const { unit, units } = known.get(assetId) ?? none;
		const { pieces, histories, coming = null, onChain = null, inChannels = null } = units ?? {};
		const usable = pieces?.filter((_, i) => !(histories?.[i] >= WORN)) ?? null;
		return { assetId, name: unit?.ticker ?? unit?.name ?? here?.name ?? null, decimals: unit?.decimals ?? here?.decimals ?? null, asked: !!here,
			pieces: usable, worn: usable && pieces.length - usable.length, coming, onChain, inChannels };
	});
	return rows.filter(({ asked: here, coming, onChain, inChannels }) => here || [coming, onChain, inChannels].some((units) => units !== '0'));
}

module.exports = { MOST_OPEN, Stock };
