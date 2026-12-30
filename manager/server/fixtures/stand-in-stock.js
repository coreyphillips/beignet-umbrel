'use strict';

/**
 * What a module that is asked to keep the bitcoin of an exchange in coins of
 * the right size says of it, and the addresses that it hands out. The bitcoin
 * is that of the world (stand-in-lightning.js). It splits nothing: a test says
 * what a split under way looks like.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RATE = 10;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const sum = (coins) => ({ count: coins.length, sats: coins.reduce((sats, { valueSats }) => sats + valueSats, 0) });

/** What it holds for so many wallets of this size, at 10 sat/vB: small coins, ways back, one to stand by, and what the split costs. */
function needs(wallets, sats) {
	const small = 3 * (370 * RATE + 330);
	const wayBack = Math.ceil(Math.max((sats / 2) * (100 / 99), 750 * RATE) + 1546);
	return small * (2 * wallets + 2) + wayBack * wallets + 3000 * RATE + Math.ceil(78.5 + 31 * (3 * wallets + 3)) * RATE;
}

function keepOf(wish, free, unconfirmed) {
	if (!wish) return null;
	const { wallets, sats } = wish;
	const has = free.sats + unconfirmed.sats;
	const missingSats = Math.max(0, needs(wallets, sats) - has);
	let enoughFor = wallets;
	while (enoughFor && needs(enoughFor, sats) > has) enoughFor--;
	return { wallets, sats, satPerVbyte: RATE, needsSats: needs(wallets, sats), missingSats, enoughFor, split: null,
		reason: missingSats ? 'COINS_SHORT' : unconfirmed.sats ? 'COINS_UNCONFIRMED' : null, lastDay: { splits: 0, feeSats: 0 } };
}

/** `own` is the folder with the notes of this daemon, `world` the file that the daemons share. */
function stock(own, world) {
	const file = path.join(own, 'keep.json');
	const coins = () => read(world)?.coins[path.basename(own)] ?? [];
	return {
		/** The part of `GET /x/assets/primary` that is about bitcoin. */
		coins() {
			const [free, unconfirmed] = [sum(coins().filter(({ height }) => height > 0)), sum(coins().filter(({ height }) => !height))];
			return { free, unconfirmed, keep: keepOf(read(file), free, unconfirmed) };
		},
		keep: (wish) => fs.writeFileSync(file, JSON.stringify(wish)),
		/** The same until it was paid. */
		address: () => ({ address: 'bcrt1q' + hash(`${own} ${coins().length}`).slice(0, 38) }),
		unitAddress: ({ assetId, units }) => ({ address: 'tapbcrt1' + hash(`${own} ${assetId} ${units}`) })
	};
}

module.exports = { needs, stock };
