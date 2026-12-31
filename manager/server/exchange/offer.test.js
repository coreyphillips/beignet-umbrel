'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What an asset exchange trades, over the real record, the real price part and
 * the real file between them, with a module that trades by the library's rules
 * and wallets that take whatever they can get.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-offer-'));
process.env.DATA_DIR = path.join(root, 'data');
const { ASSET, COINS, FORM, ID, OTHER, TERMS, UNIT, bench } = require('../fixtures/offer-bench');
const { dice, handClock } = require('../price/stand-ins');
const { clearRate, readRate } = require('../price/file');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const refuses = (code, message) => (err) => {
	assert.equal(err.code, code, err.message);
	if (message) assert.match(err.message, message);
	return true;
};
const OFFERS = '/x/assets/primary/offers';
const posts = ({ log }) => log.filter(({ route }) => route === OFFERS);
/** What a wrong number costs in a day, with a most of 400,000 sats. */
const RISKS = { wrongSats: 40000, hardSats: 440000, worthSats: 44445, twiceSats: 400000, tenfoldSats: 3600000 };
const priced = ({ file, clock }) => readRate(file, ASSET, clock).why === null;
/** An answer that comes when the test lets it. */
function gate() {
	let open;
	const until = new Promise((resolve) => { open = resolve; });
	return { until, open };
}
/** Waits for what comes about by itself, however busy the machine is. */
async function reached(what) {
	for (const end = Date.now() + 30000; !what(); await new Promise((resolve) => setTimeout(resolve, 2))) assert.ok(Date.now() < end, `not after half a minute: ${what}`);
}
/** What waits for nothing. Where it does, the test fails and does not wait with it. */
async function atOnce(promise) {
	let late;
	const end = new Promise((_, reject) => { late = setTimeout(reject, 30000, new Error('not after half a minute')); });
	try {
		return await Promise.race([promise, end]);
	} finally {
		clearTimeout(late);
	}
}
/** An exchange that trades by the first numbers. */
async function trading(options) {
	const at = bench(options);
	await at.press();
	await at.module.ask();
	assert.equal((await at.look()).trading.state, 'trades');
	return at;
}

// ── The offer and its price ──

test('what was typed is written down, then the module gets its limits, then the price, and then it trades', async () => {
	const at = bench();
	assert.equal((await at.look()).trading.state, 'none');
	assert.equal(at.quote('out', 100, { assetId: ASSET }), 'NOT_OFFERED');
	const written = [];
	at.world.daemon['POST ' + OFFERS] = (body, own) => {
		written.push(at.written().offer);
		return own(body);
	};
	const after = await at.press();
	const [first] = posts(at);
	assert.deepEqual(first.offers, [{ assetId: ASSET, spreadPpm: 10000, dailyUnits: { out: '39600', in: '39600' }, maxUnitsOut: '21780', maxUnitsIn: '39600', room: { sharePpm: 500000, maxUnits: '10890' } }]);
	assert.equal(first.priced, false, 'the module has its limits before there is a price');
	assert.deepEqual([written[0].largestSats, written[0].mostSats, written[0].revision, written[0].version], [200000, 400000, 1, 1]);
	assert.ok(priced(at));
	assert.ok(['waits', 'trades'].includes(after.trading.state));
	await at.module.ask();
	const { trading: how, offer, form, price, today } = await at.look();
	assert.deepEqual(how, { state: 'trades' });
	assert.deepEqual(offer, { assetId: ASSET, name: 'USDX', decimals: 2, worth: { dollars: '1' }, earn: '1', largestSats: 200000, mostSats: 400000, selling: true, revision: 1, counts: true, missing: null });
	assert.deepEqual(form, FORM);
	assert.deepEqual([price.price, price.from, price.typed, price.ageMs, price.why, price.fault], ['100000', ['Kraken', 'Coinbase', 'Bitfinex'], false, 0, null, null]);
	assert.deepEqual(today.out, { used: '0', left: '39600', usedSats: 0, leftSats: 400000, quoted: '0' });
	const sold = at.take(at.quote('out', 19800));
	assert.ok(Math.abs(sold.sats - 200000) < 1);
	const then = await at.look();
	assert.deepEqual([then.today.out, then.today.in.used], [{ used: '19800', left: '19800', usedSats: 200000, leftSats: 200000, quoted: '0' }, '0']);
	assert.equal(new Date(then.today.endsAt).toISOString(), '2026-12-28T00:00:00.000Z');
});

test('while the module does not take the limits there is no price, and what is there trades by the old limits until it ends', async () => {
	const refused = { error: { code: 'WALLET_ERROR', message: 'the store is busy' } };
	for (const [how, why] of [['silent', /does not answer/], [() => refused, /the store is busy/]]) {
		const at = bench();
		at.world.daemon['POST ' + OFFERS] = how;
		await at.press();
		assert.ok(!priced(at));
		const { trading: state, warnings, price, today } = await at.look();
		assert.equal(state.state, 'untaken');
		assert.match(state.why, why);
		assert.deepEqual([today.out.left, today.out.leftSats], [null, 400000], 'once it is taken');
		assert.equal(warnings[0].code, 'OFFER_NOT_TAKEN');
		assert.match(price.fault, why);
		await at.round();
		assert.ok(!priced(at), 'also at the next round');
		delete at.world.daemon['POST ' + OFFERS];
		await at.beat();
		await at.module.ask();
		assert.equal((await at.look()).trading.state, 'trades', 'it is told again, and gets its price with it');
	}
	// The price falls by a fifth, and the module takes nothing: the new price may not be used with limits that are larger than it allows.
	const at = await trading();
	at.world.daemon['POST ' + OFFERS] = 'silent';
	at.world.price = '98000';
	await at.round();
	assert.equal(readRate(at.file, ASSET, at.clock).rate, 10000000, 'the last one stands until it ends by its age');
	at.clock.pass(2 * MINUTE + 1);
	assert.ok(!priced(at));
});

test('a price that only moves is handed over alone: the limits go again after 5 percent, and at each lowest price of the day', async () => {
	const at = await trading();
	const before = posts(at).length;
	for (const price of ['102000', '104900', '102000', '100000']) {
		await at.minutes(6, price);
		assert.equal(readRate(at.file, ASSET, at.clock).rate, Number(price) * 100);
	}
	assert.equal(posts(at).length, before);
	at.world.price = '99000';
	await at.round();
	assert.equal(posts(at).at(-1).offers[0].dailyUnits.out, '39204', 'what 400,000 sats buy at the lowest price');
	assert.equal(posts(at).at(-1).offers[0].maxUnitsOut, '21780', 'and one wallet still fits as before');
	for (const price of ['101900', '104500', '105100']) {
		await at.minutes(6, price);
	}
	assert.deepEqual(['maxUnitsOut', 'dailyUnits'].map((field) => posts(at).at(-1).offers[0][field]), ['22890', { out: '39204', in: '39204' }], 'the size of one follows the price, and the day does not');
});

/**
 * The price does what it likes for a while, and wallets take all that they can
 * get, each way, over midnight too. With `presses` the owner types other numbers
 * now and then. Gives the most that a day came to, in parts of what was typed
 * when its last quote was made, and how many trades there were.
 */
async function greedy(seed, { hours = 30, presses = false } = {}) {
	const { between, chance, pick } = dice(seed);
	const clock = handClock({ now: Date.UTC(2026, 11, 30, 6) + Math.floor(between(0, 12 * HOUR)) });
	const at = bench({ clock, state: { stock: { [ASSET]: { unit: UNIT, pieces: ['900000000000'], wallets: [] } } } });
	let usd = 100000;
	await at.press();
	let quotes = [];
	const days = {};
	let most = 0;
	const trade = () => {
		for (const { quote, revision, typed } of quotes.filter(() => chance(0.5))) {
			quotes = quotes.filter((one) => one.quote !== quote);
			const taken = at.take(quote);
			if (!taken.sats) continue;
			const day = (days[taken.day] ??= { out: 0, in: 0 });
			// What it buys costs it fewer sats than its lowest price says, so that is the most.
			day[taken.side] += (Number(taken.units) / quote.price.rate / 0.99) * 1e8;
			if (revision === at.record.offer.revision) most = Math.max(most, day[taken.side] / typed);
		}
		for (const side of ['out', 'in']) {
			const offer = at.state.offers[0];
			const free = [side === 'out' ? offer.maxUnitsOut : offer.maxUnitsIn, offer.dailyUnits[side]].map(BigInt);
			for (const units of [free[0], free[1], free[0] / 2n, free[0] / 9n]) {
				const quote = units && at.quote(side, units);
				if (quote?.id) quotes.push({ quote, revision: at.record.offer.revision, typed: at.record.offer.mostSats });
			}
		}
	};
	const end = clock.now() + hours * HOUR;
	while (clock.now() < end) {
		usd *= Math.exp(between(-1, 1) * pick([0.0005, 0.002, chance(0.02) ? 0.5 : 0]));
		at.world.price = chance(0.02) ? null : usd.toFixed(2);
		const left = 24 * HOUR - (clock.now() % (24 * HOUR));
		if (left <= MINUTE) {
			// The first moment of a day, before anybody was asked for a price.
			clock.pass(left);
			await at.offer._newDay(ID).catch(() => {});
			trade();
		}
		await at.round(MINUTE);
		if (presses && chance(0.006)) {
			await at.press({ most: pick(['330000', '400000', '1000000']) }, { sure: true }).catch((err) => assert.ok(['NO_PRICE', 'MOST_LOW'].includes(err.code), err.message));
			await at.module.ask();
		}
		trade();
	}
	at.offer.end(ID);
	return { most, trades: at.state.trades.length };
}

/** The most of many of them. */
async function greediest(seeds, options) {
	const all = [];
	for (let seed = 1; seed <= seeds; seed++) all.push(await greedy(seed, options));
	assert.ok(all.every(({ trades }) => trades > 4), 'one was never put to the test');
	return Math.max(...all.map(({ most }) => most));
}

test('whatever the price does, wallets that take all they can get never get more in a day than was typed', async () => {
	const most = await greediest(8);
	assert.ok(most <= 1.00001, `${most} of what was typed`);
	assert.ok(most > 0.95, `it was never near it: ${most}`);
});

test('nor when the owner types other numbers in the middle of it, from his press on', async () => {
	const most = await greediest(6, { presses: true });
	assert.ok(most <= 1.00001, `${most} of what was typed`);
	assert.ok(most > 0.95, `it was never near it: ${most}`);
});

test('the limits of a new day are posted in its first moment, and not at the next round', async () => {
	const clock = handClock({ now: Date.UTC(2026, 11, 31) - 30060 });
	const at = await trading({ clock });
	at.take(at.quote('out', 19800));
	await at.press({ most: '1000000' });
	at.world.price = '98000';
	await at.round();
	assert.equal(posts(at).at(-1).offers[0].dailyUnits.out, '97416', 'what was sold for 200,000 sats, and what 800,000 buy now');
	const before = posts(at).length;
	clock.pass(60);
	await reached(() => posts(at).length > before);
	assert.equal(posts(at).at(-1).offers[0].dailyUnits.out, '97020', 'what 1,000,000 sats buy');
	assert.deepEqual([at.record.offer.day.day, at.record.offer.day.before.out.units], ['2026-12-31', '0']);
	at.offer.end(ID);
	// Nor by a price that nothing is traded at any more.
	const late = await trading({ clock: handClock({ now: Date.UTC(2026, 11, 31) - 20 * MINUTE }) });
	late.clock.pass(20 * MINUTE);
	await late.offer._newDay(ID);
	assert.equal(late.record.offer.day.day, '2026-12-30');
});

// ── What it says that it does ──

const wallet = (units) => [{ channelId: 'c1', peer: '02' + 'aa'.repeat(32), units: String(units), own: '9900' }];

test('it is not said to trade what it cannot: a side that is used up, a count that does not read, no coin for a switch and no units', async () => {
	const at = await trading();
	const { endsAt: until } = (await at.look()).today;
	/** How it trades, and what it warns of that. */
	const says = async (one) => {
		const { trading: how, warnings } = await one.look();
		return [how, ...warnings.filter(({ side, code }) => side || ['COUNT_UNREAD', 'NO_FREE_COIN'].includes(code)).map(({ message }) => message)];
	};
	const sold = `Today's limit for selling is used up: no wallet can change to "USDX" or be paid in it until {{${until}}}.`;
	const bought = `Today's limit is used up: no wallet can pay or change back until {{${until}}}.`;
	for (const _ of [1, 2]) at.take(at.quote('out', 19800));
	assert.deepEqual(await says(at), [{ state: 'buys', until }, sold]);
	at.take(at.quote('in', 39600));
	assert.deepEqual(await says(at), [{ state: 'used-up', until }, bought, sold]);
	assert.deepEqual([at.quote('out', 1), at.quote('in', 1)], ['CAP', 'CAP'], 'not one unit');
	await at.offer.stop(ID);
	assert.deepEqual((await at.offer.start(ID)).trading, { state: 'used-up', until }, 'nor right after "Start again"');
	await at.offer.selling(ID, { selling: false });
	assert.deepEqual(await says(at), [{ state: 'used-up', until }, bought], 'what its owner does not sell anyway is nobody\'s worry');
	await at.round(until - at.clock.now());
	assert.deepEqual(await says(at), [{ state: 'buys' }]);
	assert.equal((await at.offer.selling(ID, { selling: true })).trading.state, 'trades', 'and on the next day it does');

	const back = await trading();
	back.take(back.quote('in', 39600));
	assert.deepEqual(await says(back), [{ state: 'sells', until }, bought]);
	const unread = await trading();
	unread.state.unread = true;
	assert.deepEqual(await says(unread), [{ state: 'waits' }, `What was traded today cannot be read, so nothing is until {{${until}}}.`]);

	const poor = await trading();
	poor.world.warnings = [{ code: 'NO_FREE_COIN', assetId: null, direction: null, since: null, has: 1000, needs: 9046 }];
	const keeps = (more) => { poor.world.coins = { ...COINS, keep: more && { ...COINS.keep, ...more } }; };
	for (const more of [{}, { enoughFor: 0, missingSats: 250000 }, { enoughFor: 0, reason: 'COINS_UNCONFIRMED' }, null]) {
		keeps(more);
		assert.deepEqual(await says(poor), [{ state: 'no-coin' }, 'It has no bitcoin coin of at least 9,046 sats free for fees, so no wallet can change to an asset or back.'], JSON.stringify(more));
	}
	keeps({ enoughFor: 0, split: { txid: 'aa'.repeat(32), confirmations: 0, needed: 6 } });
	assert.deepEqual(await says(poor), [{ state: 'trades' }], 'a switch can use the coins of a split before they have a block');
	const empty = await trading();
	empty.state.stock[ASSET].pieces = [];
	assert.deepEqual(await says(empty), [{ state: 'no-units' }]);
	empty.take(empty.quote('in', 39600));
	assert.deepEqual((await empty.look()).trading, { state: 'no-units', until });
	// Without a coin no wallet gets units by a change, whatever is left of the day. Once nothing is, the day says more.
	back.world.warnings = poor.world.warnings;
	assert.deepEqual((await back.look()).trading, { state: 'no-coin' });
	for (const _ of [1, 2]) back.take(back.quote('out', 19800));
	assert.deepEqual((await back.look()).trading, { state: 'used-up', until });
});

test('who can come back goes by the wallets that hold the asset, and by no bitcoin channel that is wider than the largest wallet', async () => {
	const limits = async (at) => (await at.look()).warnings.filter(({ side }) => side).map(({ code, side, raise }) => [code, side, raise?.mostSats ?? null]);
	const tooWide = ['LIMIT_LOW', 'out', null];
	for (const [form, widest] of [[{ largest: '100000', most: '200000' }, 200000], [{}, 300000], [{}, 1000000]]) {
		const at = bench({ state: { widest } });
		await at.press(form);
		await at.round();
		assert.ok(at.module.view().warnings.some(({ code, direction }) => code === 'LIMIT_LOW' && direction === 'in'), 'the module reckons with that channel');
		assert.deepEqual(await limits(at), [tooWide], `nobody has a unit, and no price has moved: ${widest}`);
	}
	// With one that has some beside it, what is said and what is raised is about that one.
	const at = await trading({ state: { widest: 1000000 } });
	at.state.stock[ASSET].wallets = wallet(29700);
	assert.deepEqual(await limits(at), [tooWide]);
	at.take(at.quote('in', 19800));
	assert.deepEqual(await limits(at), [['CAP_SHORT', 'in', 530000], tooWide]);
	for (const price of [98000, 95500, 93000, 90500, 88000, 85500, 83000, 80800, 78600, 76500, 74500, 72500]) await at.minutes(6, String(price));
	const { warnings: [first] } = await at.look();
	assert.equal(first.message, 'The price has moved: a wallet with 297.00 "USDX" in its channel cannot change back while the most a day is 400,000 sats.');
	assert.ok(first.raise.mostSats < 800000, `for a wallet of 413,794 sats beside what is used, and it is ${first.raise.mostSats}`);
	// The day itself can still be near its end.
	const near = await trading({ state: { widest: 300000 } });
	near.take(near.quote('in', 32000));
	assert.deepEqual(await limits(near), [['CAP_NEAR', 'in', 460000], tooWide]);
});

test('a bitcoin channel that is too large to change hides nothing of the day from the others', async () => {
	const said = async (widest, sold) => {
		const at = await trading({ state: { widest } });
		for (const units of sold) at.take(at.quote('out', units));
		return (await at.look()).warnings.filter(({ side }) => side).map(({ code, side, message, raise }) => [code, side, message, raise?.mostSats ?? null]);
	};
	const tooLarge = ['LIMIT_LOW', 'out', 'A wallet behind it has a channel that is too large to change to "USDX": the largest wallet is 200,000 sats.', null];
	for (const [sold, ...raised] of [[[]], [[19800]], [[19801], 430000], [[19800, 11880], 540000], [[19800, 19800], 620000]]) {
		const own = await said(200000, sold);
		assert.deepEqual(own.map(([, , , mostSats]) => mostSats), raised, `sold ${sold}`);
		assert.deepEqual(await said(1000000, sold), [...own, tooLarge], `sold ${sold}, beside one of 1,000,000`);
	}
});

test('what is left of a day is no more than it still trades at the price of now', async () => {
	const at = await trading();
	for (const price of [97500, 95000, 92600, 90200, 88000, 85500, 83000, 85500, 88000, 90200, 92600, 95000, 97500, 100000]) await at.minutes(6, String(price));
	const { today, price } = await at.look();
	assert.deepEqual([price.price, today.out.left, today.out.usedSats, today.out.leftSats, today.in.leftSats], ['100000', '32868', 0, 332000, 332000]);
	const sold = [21000, 11868].map((units) => at.take(at.quote('out', units)).sats);
	assert.ok(Math.abs(sold[0] + sold[1] - 332000) < 1);
	assert.equal(at.quote('out', 1), 'CAP');
	assert.equal((await at.look()).today.out.leftSats, 0);
	// Nobody says a price now, and the last one is what it is held against.
	const silent = await trading();
	for (const next of [97500, 95000, 97500, 100000]) await silent.minutes(6, String(next));
	await silent.minutes(3, null);
	assert.deepEqual([(await silent.look()).price.price, (await silent.look()).today.out.leftSats], [null, 380000]);
});

// ── The two ways to stop ──

test('stop everything is there at once, and stays: over rounds, over the app and over the daemon', async () => {
	const at = await trading();
	const quote = at.quote('out', 1000);
	const { trading: state, warnings } = await at.offer.stop(ID);
	assert.deepEqual(state, { state: 'stopped', since: at.clock.now() });
	assert.ok(!priced(at));
	assert.equal(at.take(quote), 'QUOTE_EXPIRED');
	assert.deepEqual(warnings.filter(({ code }) => code.startsWith('PRICE')), [], 'nobody misses a price then');
	const since = at.record.stoppedAt;
	for (const next of [() => at.round(), () => at.beat(), () => at.daemon(), () => at.beat(), () => at.round(), () => at.restart(), () => at.beat(), () => at.round()]) {
		await next();
		const seen = await at.look();
		assert.deepEqual(seen.trading, { state: 'stopped', since });
		assert.deepEqual([at.quote('out', 1), at.quote('in', 1), priced(at)], ['PRIMARY_STOPPED', 'PRIMARY_STOPPED', false]);
	}
	assert.equal((await at.look()).price.price, '100000', 'the price is still looked at, for whoever wants to start again');
});

test('stop everything waits for nothing, and nothing that was under way undoes it', async () => {
	// For a change that takes its time, whatever that is.
	const at = await trading();
	const { until, open } = gate();
	const other = at.exchange._turn(ID, () => until);
	assert.equal((await atOnce(at.offer.stop(ID))).trading.state, 'stopped');
	open();
	await other;
	assert.equal((await at.look()).trading.state, 'stopped');

	// For a form that is on its way to the module, at each of its steps.
	for (const route of ['GET /x/assets/primary', 'POST ' + OFFERS]) {
		for (const nth of [1, 2, 3]) {
			const busy = await trading();
			const wait = gate();
			let seen = 0;
			busy.world.daemon[route] = async (body, own) => {
				if (++seen === nth) await wait.until;
				return own(body);
			};
			let over = false;
			const press = busy.press({ most: '1000000' }).catch((err) => err).finally(() => { over = true; });
			await reached(() => seen >= nth || over);
			const stopping = busy.offer.stop(ID);
			await reached(() => busy.state.stopped !== null); // whatever else the module was asked
			wait.open();
			await Promise.all([press, stopping]);
			await busy.round();
			await busy.beat();
			assert.equal((await busy.look()).trading.state, 'stopped');
			assert.deepEqual([busy.quote('out', 1), priced(busy)], ['PRIMARY_STOPPED', false], `${route}, ${nth}`);
			assert.equal(busy.written().stoppedAt, busy.clock.now() - 30000);
		}
	}
});

test('a stop that the module has not heard of is not called one, is tried again, and no price goes out meanwhile', async () => {
	for (const how of ['silent', () => ({ error: { code: 'WALLET_ERROR', message: 'busy' } })]) {
		const at = await trading();
		at.world.daemon['POST /x/assets/primary/stop'] = how;
		const pressed = at.clock.now();
		const { trading: state } = await at.offer.stop(ID);
		assert.deepEqual(state, { state: 'stopping', since: pressed, until: pressed + 12 * MINUTE });
		assert.ok(!priced(at));
		await at.round();
		await at.beat();
		assert.deepEqual([(await at.look()).trading.state, priced(at)], ['stopping', false]);
		assert.equal(at.quote('out', 1), 'PRICE_MISSING', 'the module asks for a price, and gets none');
		delete at.world.daemon['POST /x/assets/primary/stop'];
		await at.beat();
		assert.deepEqual((await at.look()).trading, { state: 'stopped', since: pressed });
	}
	// One that does not run: nothing is known of it, and it hears of the stop first of all.
	const at = await trading();
	Object.assign(at.exchange._live(ID), { ready: false, answers: false, reason: { code: 'STARTING', message: 'It is starting.' } });
	at.world.daemon['*'] = 'silent';
	const { trading: state } = await at.offer.stop(ID);
	assert.equal(state.state, 'stopping');
	delete at.world.daemon['*'];
	at.daemon();
	const before = at.log.length;
	await at.beat();
	assert.equal(at.log[before].route, '/x/assets/primary/stop');
	assert.equal((await at.look()).trading.state, 'stopped');
	// It says that it has stopped, and it has not: something else has started it again.
	at.state.stopped = null;
	assert.equal((await at.look()).trading.state, 'stopping');
	await at.beat();
	assert.equal((await at.look()).trading.state, 'stopped');
});

test('a full disk keeps neither stop away, and gets it as soon as it can', async (t) => {
	const at = await trading();
	const { exchange } = at;
	const save = exchange.registry.upsertPersisted;
	const full = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
	exchange.registry.upsertPersisted = full;
	const since = at.clock.now();
	assert.deepEqual((await at.offer.stop(ID)).trading, { state: 'stopped', since }, 'the module keeps that itself');
	const { trading: said } = await at.offer.selling(ID, { selling: false });
	assert.deepEqual(said, { state: 'stopped', since, unwritten: 'sales' }, 'and this one only the app');
	assert.deepEqual([at.written().stoppedAt ?? null, at.written().offer.selling], [null, true]);
	await at.beat();
	await at.round();
	assert.deepEqual([(await at.look()).trading, (await at.look()).offer.selling], [said, false]);
	exchange.registry.upsertPersisted = save;
	await at.beat();
	assert.deepEqual([at.written().stoppedAt, at.written().offer.selling], [since, false]);
	assert.deepEqual((await at.look()).trading, { state: 'stopped', since });
	assert.equal(at.state.offers[0].maxUnitsOut, '0');
	// What is not on the disk is gone with the app, so the page says that it is not there, also while nobody answers.
	const forgets = await trading();
	forgets.exchange.registry.upsertPersisted = full;
	assert.deepEqual((await forgets.offer.selling(ID, { selling: false })).trading, { state: 'buys', unwritten: 'sales' });
	forgets.world.daemon['*'] = 'silent';
	const { trading: unheard } = await forgets.offer.stop(ID);
	assert.deepEqual([unheard.state, unheard.unwritten], ['stopping', 'all']);
	Object.assign(forgets.exchange._live(ID), { ready: false, answers: false, reason: { code: 'STARTING', message: 'It is starting.' } });
	assert.equal((await forgets.look()).trading.unwritten, 'all');
	delete forgets.world.daemon['*'];
	forgets.restart();
	await forgets.beat();
	await forgets.round();
	assert.deepEqual((await forgets.look()).trading, { state: 'trades' });
	// The price cannot be taken back either.
	const other = await trading();
	t.mock.method(fs, 'rmSync', (file) => { throw Object.assign(new Error(`EIO: ${file}`), { code: 'EIO' }); });
	assert.equal((await other.offer.stop(ID)).trading.state, 'stopped');
	t.mock.restoreAll();
	clearRate(other.file);
});

test('stop selling leaves the way back open, in every state, and says so only once the module does', async () => {
	const at = await trading();
	const { trading: state, offer } = await at.offer.selling(ID, { selling: false });
	assert.deepEqual([state, offer.selling], [{ state: 'buys' }, false]);
	assert.deepEqual(posts(at).at(-1).offers[0], { assetId: ASSET, spreadPpm: 10000, dailyUnits: { out: '39600', in: '39600' }, maxUnitsOut: '0', maxUnitsIn: '39600', room: { sharePpm: 500000, maxUnits: '10890' } }, 'the same offer, and none sold');
	await at.round();
	assert.equal(at.quote('out', 1), 'LIMIT');
	assert.ok(at.quote('in', 19800).id);
	at.restart();
	await at.beat();
	await at.round();
	assert.deepEqual([(await at.look()).trading.state, at.quote('out', 1)], ['buys', 'LIMIT'], 'after a restart as before');
	await at.press({ most: '1000000' });
	await at.round();
	assert.deepEqual([(await at.look()).trading.state, at.quote('out', 1)], ['buys', 'LIMIT'], 'another offer does not start it again');
	assert.equal((await at.offer.selling(ID, { selling: true })).trading.state, 'trades');
	assert.ok(at.quote('out', 19800).id);

	// Without a price, and without an answer.
	at.world.price = null;
	at.world.daemon['POST ' + OFFERS] = 'silent';
	await at.minutes(3);
	const pressed = at.clock.now();
	const { trading: still } = await at.offer.selling(ID, { selling: false });
	assert.equal(still.state, 'sells-still');
	assert.equal(still.until, pressed + 12 * MINUTE);
	delete at.world.daemon['POST ' + OFFERS];
	await at.beat();
	assert.equal((await at.look()).trading.state, 'waits');
	assert.equal(at.state.offers[0].maxUnitsOut, '0', 'it takes no price');
	await assert.rejects(async () => at.offer.selling(ID, { selling: 'no' }), refuses('BAD_SELLING'));
	await assert.rejects(async () => bench().offer.selling(ID, { selling: false }), refuses('NO_OFFER'));
});

// ── The way back from a stop ──

test('start again is said to have worked only when the module says so', async () => {
	const START = 'POST /x/assets/primary/resume';
	const stopped = async () => {
		const at = await trading();
		await at.offer.stop(ID);
		return at;
	};
	const at = await stopped();
	assert.deepEqual((await at.offer.start(ID)).trading, { state: 'trades' });
	assert.deepEqual([at.written().stoppedAt, !!at.quote('out', 19800).id], [null, true]);

	// Each reason for which it does not trade, although it is started.
	const without = [
		[(one) => { one.world.price = null; }, 'waits', (one) => one.minutes(3)],
		[(one) => { one.world.terms = { ...TERMS, reason: 'ROUTING_TERMS_LOW' }; }, 'waits'],
		[(one) => { one.world.daemon['GET /x/assets/primary'] = (body, own) => { const said = own(); said.assets[0].offer = { ...said.assets[0].offer, maxUnitsIn: '0' }; return said; }; }, 'waits'],
		[(one) => { one.world.daemon['GET /x/assets/primary'] = (body, own) => { const said = own(); said.assets[0].offer = null; return said; }; }, 'untaken'],
		[(one) => { one.world.daemon['GET /x/assets/primary'] = 'silent'; }, 'unknown']
	];
	for (const [change, state, wait] of without) {
		const one = await stopped();
		change(one);
		await wait?.(one);
		assert.equal((await one.offer.start(ID)).trading.state, state);
	}

	// It refuses, or does not answer: it is still stopped, or nobody knows.
	const one = await stopped();
	one.world.daemon[START] = () => ({ error: { code: 'WALLET_ERROR', message: 'the store is busy' } });
	await assert.rejects(one.offer.start(ID), refuses('NOT_STARTED', /not started again.*the store is busy/));
	assert.equal((await one.look()).trading.state, 'stopped');
	one.world.daemon[START] = 'silent';
	await assert.rejects(one.offer.start(ID), refuses('NOT_STARTED', /not known/));
	assert.equal((await one.look()).trading.state, 'stopped');
	delete one.world.daemon[START];
	assert.equal((await one.offer.start(ID)).trading.state, 'trades', 'and it can be pressed again');
});

test('a stop that is pressed after "start again" wins, however far that is', async () => {
	const START = 'POST /x/assets/primary/resume';
	// It waits for its turn.
	const at = await trading();
	await at.offer.stop(ID);
	const { until, open } = gate();
	const other = at.exchange._turn(ID, () => until);
	const starting = at.offer.start(ID);
	await atOnce(at.offer.stop(ID));
	open();
	await Promise.all([other, starting]);
	assert.equal((await at.look()).trading.state, 'stopped');
	assert.ok(!priced(at));

	// The module is asked for the price, or starts, or has just started.
	for (const [route, when] of [['GET /x/assets/primary', 'before'], [START, 'before'], [START, 'after']]) {
		const one = await trading();
		await one.offer.stop(ID);
		const wait = gate();
		one.world.daemon[route] = async (body, own) => {
			delete one.world.daemon[route];
			if (when === 'before') await wait.until;
			const said = await own(body);
			if (when === 'after') await wait.until;
			return said;
		};
		const start = one.offer.start(ID);
		await reached(() => !one.world.daemon[route]);
		const before = one.log.length;
		const stop = one.offer.stop(ID);
		await reached(() => one.log.slice(before).some((said) => said.route === '/x/assets/primary/stop'));
		wait.open();
		await Promise.all([start, stop]);
		await one.beat();
		await one.round();
		assert.deepEqual([(await one.look()).trading.state, one.quote('out', 1), priced(one)], ['stopped', 'PRIMARY_STOPPED', false], `${route} ${when}`);
		assert.ok(one.written().stoppedAt);
		if (route !== START) assert.ok(!one.log.slice(before).some((said) => 'POST ' + said.route === START), 'one that is stopped before it starts is never told to start');
	}
	// The same of selling.
	const one = await trading();
	await one.offer.selling(ID, { selling: false });
	const wait = gate();
	const turn = one.exchange._turn(ID, () => wait.until);
	const sell = one.offer.selling(ID, { selling: true });
	await atOnce(one.offer.selling(ID, { selling: false }));
	wait.open();
	await Promise.all([turn, sell]);
	assert.equal((await one.look()).trading.state, 'buys');
});

// ── What its owner presses ──

test('what was shown is what is taken: another price or another offer meanwhile is refused, and changes nothing', async () => {
	const at = await trading();
	const asked = { ...FORM, most: '600000' };
	const shown = async () => {
		const { numbers, revision } = await at.offer.numbers(ID, asked);
		return { units: numbers.units, revision };
	};
	const first = await shown();
	const before = [at.record.offer, posts(at).length];
	at.world.price = '101500';
	await at.round();
	await assert.rejects(at.offer.set(ID, { ...asked, shown: first }), refuses('CHANGED'));
	const other = await shown();
	for (const wrong of [undefined, {}, { units: other.units }, { ...other, revision: 0 }, { ...other, units: null }, { ...other, units: '-1' }, { ...other, units: Number(other.units) + 0.5 }, { ...other, units: '9'.repeat(30) }])
		await assert.rejects(at.offer.set(ID, { ...asked, shown: wrong }), refuses('CHANGED'), JSON.stringify(wrong));
	assert.deepEqual([at.record.offer, posts(at).length], before);
	assert.ok(priced(at));
	at.world.price = '100600';
	await at.round();
	await at.offer.set(ID, { ...asked, shown: other });
	assert.equal(at.record.offer.mostSats, 600000, 'less than a hundredth apart is as shown');
	await assert.rejects(at.offer.set(ID, { ...asked, shown: await shown().then((one) => ({ ...one, revision: one.revision - 1 })) }), refuses('CHANGED'), 'another device was faster');
	const both = await shown();
	const two = await Promise.allSettled([at.offer.set(ID, { ...asked, shown: both }), at.offer.set(ID, { ...asked, shown: both })]);
	assert.deepEqual(two.map(({ status, reason }) => reason?.code ?? status), ['fulfilled', 'CHANGED'], 'of two at once only one counts');
});

test('what is far from the last price, or from none, takes a second press', async () => {
	// A new worth, a typed price, or both.
	const at = await trading();
	for (const form of [{ worth: { kind: 'dollars', amount: '10' } }, { worth: { kind: 'dollars', amount: '0.1' } }, { typed: '10000' }, { typed: '1000000' }, { worth: { kind: 'sats', amount: '2000' } }]) {
		const { far } = await at.offer.numbers(ID, { ...FORM, ...form });
		assert.match(far, /^A wallet of 200,000 sats then gets up to [\d,.]+ "USDX"\. At the lowest price since the count of today began it was 198\.00 "USDX"\. If this is wrong, whoever trades with you gains the difference\.$/);
		await assert.rejects(at.press(form), refuses('FAR'));
	}
	assert.equal(at.record.offer.revision, 1);
	for (const form of [{}, { worth: { kind: 'dollars', amount: '1.05' } }, { typed: '95000' }, { worth: { kind: 'sats', amount: '1000' } }]) assert.equal((await at.offer.numbers(ID, { ...FORM, ...form })).far, null, JSON.stringify(form));
	await at.press({ worth: { kind: 'dollars', amount: '10' } }, { sure: true });
	assert.equal(at.record.offer.worth.dollars, '10');

	// After some days without a trade the last price is not one of today.
	const rested = await trading();
	await rested.offer.stop(ID);
	rested.clock.pass(5 * 24 * HOUR);
	await rested.minutes(6, '115000');
	const { far: apart } = await rested.offer.numbers(ID, FORM);
	assert.equal(apart, 'A wallet of 200,000 sats then gets up to 227.70 "USDX". At the lowest price of its last day of trading it was 198.00 "USDX". If this is wrong, whoever trades with you gains the difference.');

	// The lowest price of the day is not enough for a typed one: what the exchanges say now counts too.
	const dipped = await trading();
	for (const price of [97500, 95000, 92600, 90500, 93000, 95500, 98000, 100000]) await dipped.minutes(6, String(price));
	assert.equal((await dipped.offer.numbers(ID, { ...FORM, typed: '90500' })).far, null);
	assert.match((await dipped.offer.numbers(ID, { ...FORM, typed: '88500' })).far, /^The price that you typed is 11\.5% lower than what the exchanges last said\. If this is wrong/);
	await assert.rejects(dipped.press({ typed: '88500' }), refuses('FAR'));
	dipped.own.feed.heard = null;
	assert.match((await dipped.offer.numbers(ID, { ...FORM, typed: '90500' })).far, /^No exchange says a price now, so nothing can be held against the one that you typed\./);

	// A first offer has no price of the day: there the exchanges are what a typed one is held against.
	const first = bench();
	assert.equal((await first.offer.numbers(ID, { ...FORM, typed: '95000' })).far, null);
	assert.match((await first.offer.numbers(ID, { ...FORM, typed: '10000' })).far, /^The price that you typed is 90% lower than what the exchanges last said\. If this is wrong/);
	assert.match((await first.offer.numbers(ID, { ...FORM, typed: '111000.5' })).far, /^The price that you typed is 11% higher than/);
	await assert.rejects(first.press({ typed: '10000' }), refuses('FAR'));
	const silent = bench({ price: null });
	assert.match((await silent.offer.numbers(ID, { ...FORM, typed: '100000' })).far, /^No exchange says a price now, so nothing can be held against the one that you typed\./);
	await silent.press({ typed: '100000' }, { sure: true });
	await silent.module.ask();
	assert.equal((await silent.look()).trading.state, 'trades');
	const { problem } = await bench({ price: null }).offer.numbers(ID, FORM);
	assert.deepEqual([problem.code, problem.field, problem.message], ['NO_PRICE', 'typed', 'There is no price now, so nobody can say what these numbers come to. Type a price, or wait for the exchanges.']);
});

test('between the old offer and the new one the module has no price, and a press that comes to nothing leaves the old one', async () => {
	const at = await trading();
	let seen = null;
	at.world.daemon['POST ' + OFFERS] = (body, own) => {
		if (body.offers[0].dailyUnits.out === '59400') seen = [at.module.view().assets[0].price.reason, at.quote('out', 1)];
		return own(body);
	};
	at.take(at.quote('out', 19800));
	const quote = at.quote('in', 10000);
	await at.press({ most: '600000' });
	assert.deepEqual(seen, ['PRICE_MISSING', 'PRICE_MISSING']);
	assert.ok(at.take(quote).sats, 'what is out stays good');
	await at.module.ask();
	assert.equal((await at.look()).trading.state, 'trades');

	const holdsOn = (body, own) => {
		const said = own(body);
		said.assets[0].price = { rate: 1, time: 1, reason: null, since: null };
		return said;
	};
	const unread = (body, own) => {
		const said = own(body);
		said.assets[0].today = { out: { used: null, left: null }, in: { used: null, left: null }, reason: 'RECORDS_UNREADABLE' };
		return said;
	};
	for (const [how, code, late] of [[holdsOn, 'PRICE_KEPT'], [unread, 'UNREAD'], ['silent', 'NO_ANSWER', true]]) {
		const one = await trading();
		one.exchange.times.answer = 100;
		const { numbers, revision } = await one.offer.numbers(ID, { ...FORM, most: '600000' });
		let asked = 0;
		one.world.daemon['GET /x/assets/primary'] = (body, own) => {
			// The form is worked out by the first of these.
			if (++asked === 1 && late) return own(body);
			if (how === 'silent') throw new Error('gone');
			return how(body, own);
		};
		await assert.rejects(one.offer.set(ID, { ...FORM, most: '600000', shown: { units: numbers.units, revision } }), refuses(code, /^Nothing was changed/));
		assert.deepEqual([one.record.offer.mostSats, one.record.offer.revision], [400000, 1]);
		delete one.world.daemon['GET /x/assets/primary'];
		await one.round();
		assert.equal((await one.look()).trading.state, 'trades', 'and the old one goes on');
	}
	const full = await trading();
	const save = full.exchange.registry.upsertPersisted;
	full.exchange.registry.upsertPersisted = () => { throw new Error('ENOSPC: no space left on device'); };
	await assert.rejects(full.press({ most: '600000' }), /no space left/);
	full.exchange.registry.upsertPersisted = save;
	await full.round();
	assert.deepEqual([full.record.offer.mostSats, (await full.look()).trading.state], [400000, 'trades']);
});

test('a wallet that takes the asset while another one is being offered keeps its way back', async () => {
	const pieces = ['50000', '50001'];
	const at = await trading({ state: { stock: { [ASSET]: { unit: UNIT, pieces, wallets: [] }, [OTHER]: { unit: { ...UNIT, ticker: 'EURX' }, pieces, wallets: [] } } } });
	const given = { ...FORM, assetId: OTHER };
	const { numbers, revision, problem } = await at.offer.numbers(ID, given);
	assert.equal(problem, null, 'nobody holds the first one yet');
	at.world.daemon['GET /x/assets/primary'] = (body, own) => {
		delete at.world.daemon['GET /x/assets/primary'];
		const said = own(body);
		at.take(at.quote('out', 19800));
		at.state.stock[ASSET].wallets = wallet(29700);
		return said;
	};
	await assert.rejects(at.offer.set(ID, { ...given, shown: { units: numbers.units, revision } }), refuses('OTHER_ASSET', /^A wallet still holds "USDX"\. You can offer another asset when every wallet has changed back or closed its channel\.$/));
	assert.deepEqual([at.record.offer.assetId, at.record.offer.revision, at.state.offers.map(({ assetId }) => assetId)], [ASSET, 1, [ASSET]]);
	await at.round();
	assert.ok(at.quote('in', 29700).id);
});

test('a changed offer counts what was traded today in sats, and a new worth is another price at once', async () => {
	const at = await trading();
	at.take(at.quote('out', 19800));
	at.take(at.quote('in', 9900));
	await at.press({ most: '600000' });
	await at.module.ask();
	const { today } = await at.look();
	assert.deepEqual([today.out, today.in], [
		{ used: '19800', left: '39600', usedSats: 200000, leftSats: 400000, quoted: '0' },
		{ used: '9900', left: '49500', usedSats: 100000, leftSats: 500000, quoted: '0' }]);
	assert.equal(at.quote('out', 21781), 'LIMIT');
	await at.press({ most: '330000', worth: { kind: 'sats', amount: '100' } }, { sure: true });
	await at.module.ask();
	const { price, form, offer } = await at.look();
	assert.deepEqual([price.market, price.price, price.sources, price.why, offer.worth, form.worth], [null, null, [], null, { sats: '100' }, { kind: 'sats', amount: '100' }]);
	assert.equal(readRate(at.file, ASSET, at.clock).rate, 1e8);
	assert.equal(posts(at).at(-1).offers[0].dailyUnits.out, String(19800 + 130000 * 0.99));
	await at.press({ worth: { kind: 'usdt', amount: '' }, most: '400000' }, { sure: true });
	assert.deepEqual([at.record.offer.worth, (await at.look()).price.market], [{ token: 'usdt' }, 'usdt']);
});

test('a typed price counts for 24 hours, never lifts the limits of the day, and the exchanges come back only when they are asked for', async () => {
	const at = await trading();
	const revision = () => at.record.offer.revision;
	at.world.price = '100210';
	await at.round();
	at.clock.pass(3000);
	const { dollars, compared, risks } = at.offer.typed(ID, { dollars: '100,000.50' });
	assert.deepEqual([dollars, compared, risks], ['100000.50', { dollars: '100210', ageMs: 3000, lower: true, percent: '0.2', far: false }, RISKS]);
	assert.deepEqual(at.offer.typed(ID, { dollars: '10000' }).compared, { dollars: '100210', ageMs: 3000, lower: true, percent: '90.02', far: true });
	for (const wrong of ['100.000', '1,00', '0', '-1', '1e5', '', undefined, 100000, '1000000000000']) await assert.rejects(async () => at.offer.typed(ID, { dollars: wrong }), refuses('BAD_PRICE'), String(wrong));
	await assert.rejects(at.offer.price(ID, { dollars: '1000000', revision: revision() }), refuses('FAR'));
	await assert.rejects(at.offer.price(ID, { dollars: '100000', revision: 0 }), refuses('CHANGED'));

	const cap = () => at.state.offers[0].dailyUnits.out;
	const before = cap();
	const typedAt = at.clock.now();
	await at.offer.price(ID, { dollars: '1000000', sure: true, revision: revision() });
	await at.module.ask();
	const { price, trading: state } = await at.look();
	assert.deepEqual([state.state, price.price, price.typed, price.typedAt, price.until, price.from], ['trades', '1000000', true, typedAt, typedAt + 24 * HOUR, []]);
	assert.equal(cap(), before, 'ten times the price sells no unit more in a day');
	await at.offer.price(ID, { dollars: '10,000', sure: true, revision: revision() });
	assert.equal(Number(cap()), Math.floor(Number(before) / 10));
	assert.equal((await at.look()).today.out.leftSats, 400000);
	at.restart();
	await at.beat();
	await at.round();
	assert.deepEqual([(await at.look()).price.typed, (await at.look()).trading.state], [true, 'trades'], 'it goes on over a restart of the app');
	at.clock.pass(24 * HOUR);
	await at.round();
	const over = await at.look();
	assert.deepEqual([over.trading.state, over.price.why, over.price.until], ['waits', 'ended', null]);
	assert.match(over.warnings[0].message, /^No price since \{\{\d+\}\}: the price that you typed is over\. No wallet can trade, pay or change back\.$/);
	assert.equal(over.warnings[0].press, 'price');
	assert.equal((await at.offer.numbers(ID, FORM)).price.typed, false, 'a form goes by the exchanges then');

	await at.offer.price(ID, { dollars: null, revision: revision() });
	await at.round();
	const back = await at.look();
	assert.deepEqual([back.trading.state, back.price.typed, back.price.price, at.record.offer.typed], ['trades', false, '100210', null]);

	// The machine starts anew: nobody knows how long that took.
	await at.offer.price(ID, { dollars: '100000', revision: revision() });
	at.clock.reboot();
	at.restart();
	await at.round();
	assert.deepEqual([(await at.look()).price.why, priced(at)], ['ended', false]);

	const sats = bench();
	await sats.press({ worth: { kind: 'sats', amount: '1000' } });
	await assert.rejects(sats.offer.price(ID, { dollars: '100000', sure: true, revision: 1 }), refuses('NO_OFFER'));
});

test('a number that is typed wrong costs no more in a day than what stands there before the press', async () => {
	const rich = { stock: { [ASSET]: { unit: UNIT, pieces: ['9000000'], wallets: [] } } };
	/** What wallets gain that take all they get that day, each way, where a unit is worth 1,000 sats. */
	const gained = (at) => Object.fromEntries(['out', 'in'].map((side) => {
		let sum = 0;
		for (let left; (left = BigInt(at.module.view().assets[0].today[side].left)) > 0n;) {
			const { maxUnitsOut, maxUnitsIn } = at.state.offers[0];
			const most = BigInt(side === 'out' ? maxUnitsOut : maxUnitsIn);
			const { units, sats } = at.take(at.quote(side, left < most ? left : most));
			sum += (side === 'out' ? 1 : -1) * (Number(units) * 10 - sats);
		}
		return [side, Math.round(sum)];
	}));
	const holds = (cost, said, what) => assert.ok(cost > 0.8 * said && cost <= said, `${what}: ${cost}, and ${said} is said`);

	// What one unit is worth, which nothing can check.
	for (const [sats, which] of [['900', 'worthSats'], ['500', 'twiceSats'], ['100', 'tenfoldSats']]) {
		for (const worth of [{ kind: 'sats', amount: sats }, { kind: 'dollars', amount: String(sats / 1000) }]) {
			const at = bench({ state: rich });
			const { risks, far } = await at.offer.numbers(ID, { ...FORM, worth });
			assert.deepEqual([risks, far], [RISKS, null], 'one press is all that it takes');
			await at.press({ worth });
			await at.round();
			holds(gained(at).out, risks[which], JSON.stringify(worth));
		}
	}
	// The price, while no exchange says one.
	for (const [typed, which] of [['110000', 'wrongSats'], ['200000', 'twiceSats'], ['1000000', 'tenfoldSats']]) {
		const at = bench({ price: null, state: rich });
		await at.press({ typed }, { sure: true });
		await at.round();
		holds(gained(at).out, RISKS[which], typed);
	}
	// The price beside an offer that is there, also after some days without a trade.
	for (const days of [0, 1, 8, 30]) for (const [dollars, side] of [['1000000', 'out'], ['10000', 'in']]) {
		const at = await trading({ state: rich });
		await at.offer.stop(ID);
		at.clock.pass(days * 24 * HOUR);
		at.world.price = null;
		await at.round();
		await at.offer.start(ID);
		const { risks, revision } = at.offer.typed(ID, { dollars });
		await at.offer.price(ID, { dollars, sure: true, revision });
		await at.round();
		holds(gained(at)[side], side === 'out' ? risks.hardSats : 400000, `${dollars} after ${days} days`);
	}
});

test('a price that comes back from the exchanges is new to the module, however far the clock of the typed one was', async () => {
	const at = await trading();
	await at.offer.price(ID, { dollars: '109000', revision: 1 });
	await at.module.ask();
	assert.equal(at.module.view().assets[0].price.rate, 10900000);
	// The answers of the exchanges are a few seconds old when they are handed over, and the typed one was as new as its last reading.
	at.clock.pass(20000);
	await at.module.ask();
	await at.offer.price(ID, { dollars: null, revision: 2 });
	at.own.feed.found.at -= 5000;
	at.own.feed.found.up -= 5000;
	await at.own.feed.again();
	await at.module.ask();
	await at.module.ask();
	assert.equal(at.module.view().assets[0].price.rate, 10000000);
});

test('one press raises the most a day to where a wallet can change back, and shows what that can cost before it', async () => {
	const at = await trading();
	at.state.stock[ASSET].wallets = wallet(29700);
	assert.deepEqual((await at.look()).warnings.filter(({ side }) => side), []);
	// Bitcoin falls by two fifths, in steps that count.
	for (const price of [98000, 95500, 93000, 90500, 88000, 85500, 83000, 80800, 78600, 76500, 74500, 72500, 70500, 68500, 66500, 64700, 63000, 61200, 60000]) await at.minutes(6, String(price));
	const { warnings: [first] } = await at.look();
	assert.equal(first.message, 'The price has moved: a wallet with 297.00 "USDX" in its channel cannot change back while the most a day is 400,000 sats.');
	assert.deepEqual([first.press, first.first], ['raise', true]);
	const { raise } = first;
	// 500,000 sats, and a tenth for what the price does next.
	assert.deepEqual(raise, { mostSats: 550000, same: false, units: '11880', revision: 1, dollars: '60000', typed: false, far: null, wrongSats: 55000, hardSats: 605000, worthSats: 61112, twiceSats: 550000, tenfoldSats: 4950000 });
	assert.equal(at.quote('in', 29700), 'LIMIT');
	await at.offer.raise(ID, raise);
	await at.module.ask();
	assert.deepEqual([at.record.offer.mostSats, at.record.offer.largestSats, at.record.offer.earnPpm], [550000, 200000, 10000]);
	assert.ok(at.quote('in', 29700).id);
	await assert.rejects(at.offer.raise(ID, raise), refuses('CHANGED'), 'a second press on what was there before');

	// The price is back, but the limits of the day are not: the same number, by the price of now.
	const dip = await trading();
	dip.state.stock[ASSET].wallets = wallet(29700);
	await dip.offer.price(ID, { dollars: '50000', sure: true, revision: 1 });
	await dip.offer.price(ID, { dollars: null, revision: 2 });
	await dip.round();
	await dip.round();
	const [low] = (await dip.look()).warnings;
	assert.deepEqual([low.code, low.raise.same, low.raise.mostSats], ['LIMIT_LOW', true, 400000]);
	// Twice the lowest price of the day: as on the form, that is said before it is taken.
	assert.equal(low.raise.far, 'A wallet of 200,000 sats then gets up to 198.00 "USDX". At the lowest price since the count of today began it was 99.00 "USDX". If this is wrong, whoever trades with you gains the difference.');
	await assert.rejects(dip.offer.raise(ID, low.raise), refuses('FAR'));
	assert.equal(dip.record.offer.revision, 3);
	await dip.offer.raise(ID, { ...low.raise, sure: true });
	await dip.module.ask();
	assert.ok(dip.quote('in', 29700).id);

	// One that goes by a typed price says so.
	const typed = await trading();
	typed.state.stock[ASSET].wallets = wallet(29700);
	await typed.offer.price(ID, { dollars: '70000', sure: true, revision: 1 });
	await typed.round();
	const [{ raise: byHand }] = (await typed.look()).warnings;
	assert.deepEqual([byHand.dollars, byHand.typed], ['70000', true]);

	// What is used counts, and without a price nobody says what it takes.
	const used = await trading();
	used.state.stock[ASSET].wallets = wallet(29700);
	used.take(used.quote('in', 19800));
	const [near] = (await used.look()).warnings;
	assert.match(near.message, /^Today's limit is nearly used up: a full wallet cannot change back before \{\{\d+\}\}\.$/);
	assert.equal(near.raise.mostSats, 530000);
	await used.offer.raise(ID, near.raise);
	await used.module.ask();
	assert.ok(used.quote('in', 29700).id);
	used.take(used.state.quotes[0]);
	used.world.price = null;
	await used.minutes(3);
	assert.deepEqual((await used.look()).warnings.map(({ code, raise: one }) => [code, one ?? null]).slice(0, 2), [['PRICE_MISSING', null], ['CAP_SHORT', null]]);
	await assert.rejects(used.offer.raise(ID, { ...near.raise, revision: 2 }), refuses('NO_PRICE'));
	await assert.rejects(async () => bench().offer.raise(ID, near.raise), refuses('NO_OFFER'));
});

// ── Nothing by itself ──

test('no price goes to an offer that its owner has not made with this version of the app', async () => {
	const terms = { assetId: ASSET, spreadPpm: 10000, dailyUnits: { out: '39600', in: '39600' }, maxUnitsOut: '21780', maxUnitsIn: '39600', room: { sharePpm: 500000, maxUnits: '10890' } };
	const made = (await trading()).record.offer;
	const wallets = [{ channelId: 'c1', peer: '02' + 'aa'.repeat(32), units: '29700', own: '9900' }];
	const never = async (at) => {
		for (let i = 0; i < 3; i++) {
			await at.round();
			await at.beat();
			assert.deepEqual([at.quote('out', 1), at.quote('in', 1), priced(at)], ['PRICE_MISSING', 'PRICE_MISSING', false]);
		}
		return at.look();
	};
	// The module kept offers of a record that is gone.
	const gone = await never(bench({ state: { offers: [terms] } }));
	assert.deepEqual([gone.trading.state, gone.offer, gone.price, gone.today], ['none', null, null, null]);

	// The way in which a price is found has changed, or the form of an offer.
	for (const version of [0, 2, undefined, '1']) {
		const at = bench({ state: { offers: [terms], stock: { [ASSET]: { unit: UNIT, pieces: [], wallets } } }, record: { offer: { ...made, version } } });
		const seen = await never(at);
		assert.deepEqual([seen.trading, seen.offer, seen.form.assetId], [{ state: 'old' }, { assetId: ASSET, name: 'USDX', counts: false }, ASSET]);
		assert.deepEqual([seen.warnings[0].code, seen.warnings[0].press], ['OFFER_OLD', 'offer']);
		// Its wallets come back with one press, whatever else it lacks.
		at.world.coins = { ...COINS, keep: null };
		await at.press();
		await at.module.ask();
		assert.equal((await at.look()).trading.state, 'no-units');
		assert.ok(at.quote('in', 29700).id);
	}
	// It is turned off, or another asset is on offer beside it.
	const off = bench({ state: { offers: [terms] }, record: { wanted: false, offer: made } });
	assert.equal(off.own.feed, null);
	await never(off);
	const beside = bench({ state: { offers: [{ ...terms, assetId: OTHER }] }, record: { offer: made } });
	await beside.round();
	assert.deepEqual(beside.state.offers.map(({ assetId }) => assetId), [ASSET], 'only what the record says is on offer');
	// A price that was handed over before the machine started anew.
	const at = await trading();
	at.clock.reboot();
	assert.ok(!priced(at));
});

test('an offer from before is shown with one thing to do, also when the module warns of its limits', async () => {
	const at = bench();
	await at.press();
	await at.round();
	// A wallet that is too full for the day, behind the offer of another version.
	at.state.stock[ASSET].wallets = [{ channelId: 'c', peer: '02' + 'aa'.repeat(32), units: '90000', own: '30000' }];
	at.exchange._save({ id: ID }, { offer: { version: 0, assetId: ASSET, name: 'USDX' } });
	at.restart();
	await at.minutes(3);
	assert.ok(at.module.view().warnings.some(({ code }) => code === 'LIMIT_LOW'), 'it does warn');
	const { trading, offer, today, warnings } = await at.look();
	assert.deepEqual([trading.state, offer, today], ['old', { assetId: ASSET, name: 'USDX', counts: false }, null]);
	assert.deepEqual(warnings.filter(({ first }) => first).map(({ code, press }) => [code, press]), [['OFFER_OLD', 'offer']]);
	assert.doesNotMatch(JSON.stringify(warnings), /undefined|null\}\}|NaN/);
});

test('after a restart it goes on, at once where three exchanges agree and after five minutes where two do', async () => {
	const at = await trading();
	at.restart();
	assert.ok(!priced(at), 'the app takes the price back when it ends');
	await at.beat();
	await at.round();
	assert.deepEqual([(await at.look()).trading.state, at.record.offer.revision], ['trades', 1]);
	at.world.price = { kraken: '100000', coinbase: '100010' };
	at.restart();
	await at.round();
	const { trading: state, price, warnings } = await at.look();
	assert.deepEqual([state.state, price.why, price.waitsUntil > at.clock.now()], ['waits', 'waits', true]);
	assert.match(warnings[0].message, /only Kraken and Coinbase answer\. Their price counts from \{\{\d+\}\} on if they go on to agree\./);
	await at.minutes(5.5);
	assert.equal((await at.look()).trading.state, 'trades');
	// The daemon alone starts anew: its module asks before the app has looked, and gets the price that stands there.
	at.daemon();
	await at.module.ask();
	assert.ok(at.quote('out', 100).id);
});

test('exchanges that lie or fall silent, as the page tells it', async () => {
	const at = await trading();
	at.world.price = { kraken: '50000', coinbase: '100000', bitfinex: '100020' };
	await at.round();
	assert.deepEqual([(await at.look()).trading.state, readRate(at.file, ASSET, at.clock).rate], ['trades', 10000000], 'one that lies is overruled');
	at.world.price = { kraken: '50000', coinbase: '50010', bitfinex: '100000' };
	await at.round();
	const lies = await at.look();
	assert.deepEqual([lies.trading.state, priced(at), lies.price.waits, lies.price.last], ['waits', false, '50010', '100000']);
	assert.match(lies.warnings[0].message, /the price jumped from 100,000 to 50,010 dollars\. It counts from \{\{\d+\}\} on if it holds\. No wallet can trade, pay or change back\.$/);
	at.world.price = { kraken: '50000', coinbase: '70000', bitfinex: '100000' };
	await at.round();
	assert.match((await at.look()).warnings[0].message, /the exchanges do not agree: Kraken says 50,000, Coinbase says 70,000 and Bitfinex says 100,000\./);
	at.world.price = null;
	const silent = await trading();
	silent.world.price = null;
	await silent.round();
	assert.equal((await silent.look()).trading.state, 'trades', 'the last price stands for two minutes');
	await silent.minutes(2.5);
	assert.match((await silent.look()).warnings[0].message, /Kraken, Coinbase and Bitfinex do not answer\./);
	silent.world.price = { kraken: '100000' };
	await silent.minutes(1.5);
	assert.match((await silent.look()).warnings[0].message, /Coinbase and Bitfinex do not answer\./);
});
