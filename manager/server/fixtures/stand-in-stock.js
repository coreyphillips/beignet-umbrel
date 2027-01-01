'use strict';

/**
 * What a module that is asked to keep the bitcoin of an exchange in coins of
 * the right size says of it, and the addresses that it hands out. The bitcoin
 * is that of the world (stand-in-lightning.js). It goes by each coin, with the
 * rules of the library (packages/beignet/src/extension-coins-table.ts) at one
 * rate, 10 sat/vB. It splits nothing by itself: a test says when.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RATE = 10;
/** What pays for a claim, what a switch costs at the most, and what a coin for one has to have at the least. */
const CLAIM = 370 * RATE + 330;
const FLAT = 750 * RATE;
const FOR_SWITCH = FLAT + 1546;
const SPARE = 4;
const DEEP = 6;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const read = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const total = (coins) => coins.reduce((sum, sats) => sum + sats, 0);

/** For how many wallets coins are enough, what one more has to bring, and which split is due. */
function tableOf({ wallets, sats }) {
	const small = 3 * CLAIM;
	const back = Math.max(Math.ceil((sats * 100) / 198), FLAT) + 1546;
	const [stand, large] = [Math.min(4 * FLAT, back), Math.min(2 * FLAT, back)];
	const goals = Array.from({ length: wallets }, (_, i) => ({ small: 2 * (wallets - i) + 2, backs: wallets - i, large: wallets - i + 1 }));
	const lacking = (needs, coins) => {
		const count = (from) => coins.filter((one) => one >= from).length;
		const times = (many, one) => Array(Math.max(0, many)).fill(one);
		const backs = Math.max(0, needs.backs - count(back));
		const more = Math.max(0, needs.large - count(large) - backs);
		return [...times(needs.small - (count(CLAIM) + backs + more - needs.large), small), ...times(backs, back), ...times(more, stand)];
	};
	const split = (coins) => {
		const [coin, ...rest] = [...coins].sort((a, b) => b - a);
		for (const needs of [...goals, { small: SPARE, backs: 0, large: 2 }]) {
			if (!coin || !lacking(needs, coins).length) return null;
			const made = lacking(needs, rest);
			const feeSats = Math.ceil(78.5 + 31 * made.length) * RATE;
			const left = coin - feeSats - total(made);
			if (left < 0 || 100 * feeSats > 3 * total(coins)) continue;
			made[made.length - 1] += left;
			return { coin, rest, made, feeSats };
		}
		return null;
	};
	const stages = (coins) => {
		const next = split(coins);
		return next ? [coins, ...stages([...next.rest, ...next.made])] : [coins];
	};
	const enoughFor = (coins) => goals.find((needs) => !lacking(needs, coins).length)?.backs ?? 0;
	const missing = (coins) => {
		const all = stages(coins);
		const does = (one) => all.every((stage) => enoughFor(stages([...stage, one]).pop()) === wallets);
		if (does(0)) return 0;
		let [low, high] = [0, CLAIM];
		while (!does(high)) [low, high] = [high, 2 * high];
		while (high - low > 1) {
			const half = Math.floor((low + high) / 2);
			if (does(half)) high = half;
			else low = half;
		}
		const made = high === CLAIM ? small : high === large ? stand : high;
		return does(made) ? made : high;
	};
	return { enoughFor, missing, split };
}

/** `coins.keep` over coins as amounts. Those that the split under way has made count without a block, and others do not. */
function keepOf(wish, { free, made = [], unconfirmed = [], split = null, lastDay = { splits: 0, feeSats: 0 } }) {
	if (!wish) return null;
	const table = tableOf(wish);
	const held = [...free, ...made];
	const coming = [...held, ...unconfirmed];
	const enoughFor = table.enoughFor(held);
	const due = !split && enoughFor < wish.wallets;
	const soon = () => table.enoughFor(coming) > enoughFor || !!table.split(coming);
	return { ...wish, satPerVbyte: RATE, needsSats: table.missing([]), missingSats: table.missing(coming), enoughFor, split,
		reason: due && !table.split(held) ? (soon() ? 'COINS_UNCONFIRMED' : 'COINS_SHORT') : null, lastDay };
}

/** `own` is the folder with the notes of this daemon, `world` the file that the daemons share. */
function stock(own, world) {
	const file = path.join(own, 'keep.json');
	const wallet = path.basename(own);
	const coins = () => read(world)?.coins[wallet] ?? [];
	return {
		/** The parts of `GET /x/assets/primary` that are about bitcoin. */
		bitcoin() {
			const { height = 0, splits = {}, coins: all = {} } = read(world) ?? {};
			const last = splits[wallet];
			const isIts = ({ txid }) => txid === last?.txid;
			const has = all[wallet] ?? [];
			const amounts = (which) => has.filter(which).map(({ valueSats }) => valueSats);
			// Each coin counts once. One of a test carries units where it says so: `units`.
			const loose = (which) => (one) => !one.units && !one.frozen && which(one);
			const [free, made, others] = [(one) => one.height > 0, (one) => !one.height && isIts(one), (one) => !one.height && !isIts(one)].map((which) => amounts(loose(which)));
			const [withUnits, kept] = [({ units }) => units, ({ units, frozen }) => !units && frozen].map(amounts);
			const at = has.find(isIts)?.height;
			const confirmations = at ? height - at + 1 : 0;
			const split = last && confirmations < DEEP ? { ...last, confirmations, needed: DEEP } : null;
			const sum = (sats) => ({ count: sats.length, sats: total(sats) });
			const ready = free.filter((sats) => sats >= CLAIM).length;
			const largest = Math.max(0, ...free);
			const warn = (code, has, needs) => ({ code, assetId: null, direction: null, has, needs });
			return {
				coins: { free: sum(free), kept: sum(kept), unconfirmed: sum([...made, ...others]), withUnits: sum(withUnits), forSwitch: { count: free.filter((sats) => sats >= FOR_SWITCH).length, leastSats: FOR_SWITCH },
					spare: { ready, needed: 0, coinSats: CLAIM }, reason: null,
					keep: keepOf(read(file), { free, made, unconfirmed: others, split, lastDay: { splits: last ? 1 : 0, feeSats: last?.feeSats ?? 0 } }) },
				warnings: [...(largest < FOR_SWITCH ? [warn('NO_FREE_COIN', largest, FOR_SWITCH)] : []), ...(ready < SPARE ? [warn('SPARE_COINS_LOW', ready, SPARE)] : [])]
			};
		},
		keep: (wish) => fs.writeFileSync(file, JSON.stringify(wish)),
		/** The same until it was paid. */
		address: () => ({ address: 'bcrt1q' + hash(`${own} ${coins().length}`).slice(0, 38) }),
		unitAddress: ({ assetId, units }) => ({ address: 'tapbcrt1' + hash(`${own} ${assetId} ${units}`) })
	};
}

/** The split that is due, made in the world: its coins have no block yet. */
const splitIn = (world, wallet, wish) => world.change((now) => {
	const has = now.coins[wallet];
	const { coin, made, feeSats } = tableOf(wish).split(has.filter(({ height }) => height > 0).map(({ valueSats }) => valueSats));
	const taken = has.find(({ height, valueSats }) => height > 0 && valueSats === coin);
	const txid = hash('split of ' + taken.txid);
	now.coins[wallet] = [...has.filter((one) => one !== taken), ...made.map((valueSats, vout) => ({ txid, vout, valueSats, height: 0, frozen: false }))];
	now.splits = { ...now.splits, [wallet]: { txid, feeSats, at: 1 } };
});

module.exports = { keepOf, splitIn, stock };
