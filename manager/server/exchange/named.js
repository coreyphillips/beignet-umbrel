'use strict';

/**
 * The wallets that an asset exchange sells to. Where the network limits how
 * much may be at stake, its module sells to none that its owner has not named.
 * The module keeps the list, by the IDs of their nodes, and the app keeps a
 * name for each, which only the owner sees. One that is not on the list can
 * still pay, be paid and change back.
 */
const { httpError } = require('./maker');
const { sentence } = require('./view');

const PRIMARY = '/x/assets/primary';
const NODE = /^0[23][0-9a-f]{64}$/;
const LONGEST_NAME = 40;

class Named {
	constructor(exchange) {
		this.exchange = exchange;
	}

	/** The list with its names, or null where nobody has to be named. One that was never made is an empty one. */
	view({ names = {} }, primary, limits) {
		const list = primary?.named;
		if (list === undefined || (list === null && !limits)) return null;
		return (list ?? []).map((nodeId) => ({ nodeId, name: names[nodeId] ?? null }));
	}

	/** Puts a wallet on it, or gives one that is there another name. A link is such an ID, with the way to it behind. */
	add(id, { wallet, name } = {}) {
		const nodeId = typeof wallet === 'string' ? wallet.trim().split('@')[0].toLowerCase() : '';
		const called = typeof name === 'string' ? name.trim() : '';
		if (!NODE.test(nodeId)) throw httpError(400, 'BAD_WALLET', 'That is no ID of a wallet. It has 66 characters and begins with 02 or 03. A link works too.');
		if (!called || [...called].length > LONGEST_NAME) throw httpError(400, 'BAD_NAME', `Give it a name of up to ${LONGEST_NAME} characters.`);
		return this._change(id, async (rec, list) => {
			const info = await this.exchange._read(rec, '/info');
			if (info?.nodeId === nodeId) throw httpError(400, 'OWN_WALLET', 'That is the ID of this exchange. Use the one that the wallet\'s own app shows.');
			if (!list.includes(nodeId)) await this._tell(rec, [...list, nodeId]);
			this.exchange._save(rec, { names: { ...rec.names, [nodeId]: called } });
		});
	}

	/** Takes one off it. Its name stays, because it can still have a channel. */
	drop(id, nodeId) {
		return this._change(id, async (rec, list) => {
			if (list.includes(nodeId)) await this._tell(rec, list.filter((one) => one !== nodeId));
		});
	}

	/** The module takes the whole list each time, so what is on it now is read first: whoever is missing then would be taken off. */
	_change(id, change) {
		return this.exchange._turn(id, async () => {
			const rec = this.exchange.ready(id);
			const primary = await this.exchange._read(rec, PRIMARY, this.exchange.times.act);
			if (primary?.named === undefined) throw httpError(409, 'LIST_UNREAD', 'Nothing was changed: the list cannot be read now. Try again in a minute.');
			await change(rec, primary.named ?? []);
		});
	}

	async _tell(rec, wallets) {
		const said = await this.exchange.call(rec, 'POST', PRIMARY + '/wallets', this.exchange.times.act, { wallets }).catch(() => null);
		if (!said) throw httpError(409, 'NO_ANSWER', 'The exchange did not answer, so it is not known whether the list was changed. Look at this page again in a minute.');
		if (!said.ok) throw httpError(409, 'LIST_REFUSED', `The list was not changed. The reason: ${sentence(said.error?.message)}`);
	}
}

module.exports = { Named };
