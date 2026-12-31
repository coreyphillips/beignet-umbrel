'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * An asset's rate while something needs it: a round every 30 seconds, nobody
 * asked before or after, the last good price handed over, taken back when the
 * exchanges contradict it, left to its age when they are silent, and a typed
 * one in its place only when that was chosen.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const { PriceFeed } = require('./feed');
const { readRate } = require('./file');
const { typePrice } = require('./typed');
const { TABLE, handClock } = require('./stand-ins');

const SECOND = 1000;
const HOUR = 3_600_000;
const ID = 'a1'.repeat(32);

/**
 * A feed whose exchanges say what `says` holds: a price as text, or a failure's
 * code. A unit is worth one dollar if nothing else is said, so its rate is the
 * price.
 */
function world(t, { worth = { dollars: '1' }, says = { kraken: '50000', coinbase: '50010', bitfinex: '50020' }, through } = {}) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-feed-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const clock = handClock();
	const w = { clock, says, asked: [], rests: {}, file: path.join(dir, 'rate.json'), slow: null };
	const asker = {
		restMs: (s) => w.rests[s.id] || 0,
		ask: async (s, m) => {
			w.asked.push(`${s.id} ${m}`);
			if (w.slow) await w.slow;
			const text = w.says[s.id];
			const mid = decimal.read(text);
			const base = { id: s.id, name: s.name, tookMs: 5 };
			return mid === null
				? { ...base, answer: null, error: { code: text } }
				: { ...base, error: null, answer: { mid, at: clock.now(), up: clock.uptime() } };
		}
	};
	w.feed = new PriceFeed({ asset: { id: ID, worth, decimals: 0 }, asker, table: TABLE, file: w.file, clock, through });
	w.settle = () => new Promise((r) => setImmediate(r));
	/** Time goes by, with the timers that fall into it. */
	w.pass = async (ms) => {
		for (let left = ms; left > 0; ) {
			const step = Math.min(left, 5 * SECOND);
			clock.pass(step);
			t.mock.timers.tick(step);
			await w.settle();
			left -= step;
		}
	};
	w.read = () => {
		const got = readRate(w.file, ID, clock);
		return got.why || got.rate;
	};
	w.written = () => JSON.parse(fs.readFileSync(w.file, 'utf8'));
	w.all = (text) => {
		w.says = { kraken: text, coinbase: text, bitfinex: text };
	};
	return w;
}

test('nobody is asked until something needs the price, then all at once and every 30 seconds', async (t) => {
	const w = world(t);
	await w.pass(10 * 60 * SECOND);
	assert.deepEqual(w.asked, []);
	assert.equal(w.feed.state().why, 'off');

	const release = w.feed.need();
	await w.settle();
	assert.deepEqual(w.asked.splice(0), ['kraken usd', 'coinbase usd', 'bitfinex usd']);
	assert.equal(w.read(), 50010);
	await w.pass(25 * SECOND);
	assert.deepEqual(w.asked, []);
	await w.pass(5 * SECOND);
	assert.equal(w.asked.splice(0).length, 3);
	await w.pass(300 * SECOND);
	assert.equal(w.asked.splice(0).length, 30);

	release();
	await w.pass(600 * SECOND);
	assert.deepEqual(w.asked, [], 'and nobody once it is let go');
	assert.equal(w.read(), 'none', 'nor does the last price stay behind');
	assert.equal(w.feed.state().why, 'off');
});

test('it goes on until the last one lets go, and letting go twice counts once', async (t) => {
	const w = world(t);
	const first = w.feed.need();
	const second = w.feed.need();
	await w.settle();
	assert.equal(w.asked.splice(0).length, 3, 'two that need it are one round');
	first();
	first();
	await w.pass(30 * SECOND);
	assert.equal(w.asked.splice(0).length, 3);
	second();
	await w.pass(60 * SECOND);
	assert.deepEqual(w.asked, []);
	w.feed.need();
	await w.settle();
	assert.equal(w.asked.length, 3);
});

test("they are asked for the asset's own market, and one that rests is left alone", async (t) => {
	const w = world(t, { worth: { token: 'usdt' } });
	w.feed.need();
	await w.settle();
	assert.deepEqual(w.asked.splice(0), ['kraken usdt', 'coinbase usdt', 'bitfinex usdt']);
	w.rests.kraken = 60 * SECOND;
	await w.pass(30 * SECOND);
	assert.deepEqual(w.asked.splice(0), ['coinbase usdt', 'bitfinex usdt']);
	// The round nearest to the end of its pause takes it back in.
	w.rests.kraken = 10;
	await w.pass(30 * SECOND);
	assert.deepEqual(w.asked.splice(0), ['kraken usdt', 'coinbase usdt', 'bitfinex usdt']);
});

test('silence leaves the last price to its age, and the state says who fails and why', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.says = { kraken: '50000', coinbase: 'slow', bitfinex: 'refused' };
	await w.pass(60 * SECOND);
	assert.equal(w.read(), 50010, 'their answers from before still count');
	await w.pass(30 * SECOND);
	const s = w.feed.state();
	assert.deepEqual([s.why, s.price], ['few', null]);
	assert.deepEqual(
		s.sources.map((x) => [x.id, x.error && x.error.code]),
		[['kraken', null], ['coinbase', 'slow'], ['bitfinex', 'refused']]
	);
	// The price of 30 seconds ago stands on answers of 60 seconds before that.
	assert.equal(w.read(), 50010);
	await w.pass(60 * SECOND);
	assert.equal(w.read(), 'old');
	assert.equal(JSON.stringify(s).includes('50010'), false, 'and an answer that no longer counts is not shown as one');
});

test('exchanges that contradict each other take the last price back at once', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	assert.equal(w.read(), 50010);
	w.says = { kraken: '45000', coinbase: '46000', bitfinex: '47000' };
	await w.pass(30 * SECOND);
	assert.equal(w.feed.state().why, 'apart');
	assert.equal(w.read(), 'none');
});

test('a jump takes the last price back at once and hands over the new one after 5 minutes', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.all('45000');
	await w.pass(30 * SECOND);
	const s = w.feed.state();
	assert.deepEqual([s.why, s.price], ['waits', null]);
	assert.equal(s.waitsUntil, w.clock.now() + 300 * SECOND);
	assert.equal(w.read(), 'none');
	await w.pass(270 * SECOND);
	assert.equal(w.read(), 'none');
	await w.pass(30 * SECOND);
	assert.equal(w.read(), 45000);
	assert.deepEqual([w.feed.state().price, w.feed.state().why, w.feed.state().waitsUntil], ['45000', null, null]);
});

test('a round that breaks takes the last price back, in the file and in the state, and the next one is made', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	assert.equal(w.read(), 50010);
	const { ask } = w.feed.asker;
	w.feed.asker.ask = async () => {
		throw new Error('never thought of');
	};
	await w.pass(30 * SECOND);
	assert.equal(w.read(), 'none');
	const s = w.feed.state();
	assert.deepEqual([s.price, s.why, s.fault], [null, 'few', 'never thought of']);
	w.feed.asker.ask = ask;
	await w.pass(30 * SECOND);
	assert.equal(w.read(), 50010);
	assert.equal(w.feed.state().fault, null);

	// One that breaks after the asking has begun anew takes nothing back.
	let fail;
	w.feed.asker.ask = () => new Promise((resolve, reject) => (fail = reject));
	await w.pass(30 * SECOND);
	w.feed.choose(typePrice('48000', w.clock));
	await w.settle();
	fail(new Error('too late'));
	await w.settle();
	assert.deepEqual([w.read(), w.feed.state().fault], [48000, null]);
});

test('stopping forgets the last good price', async (t) => {
	const w = world(t);
	const release = w.feed.need();
	await w.settle();
	release();
	w.all('30000');
	w.feed.need();
	await w.settle();
	assert.equal(w.read(), 30000, 'three agree, and there is nothing to compare them with');
});

test('an answer that comes after the asking has stopped is not handed over', async (t) => {
	const w = world(t);
	let arrive;
	w.slow = new Promise((r) => (arrive = r));
	const release = w.feed.need();
	await w.settle();
	release();
	arrive();
	await w.settle();
	assert.equal(w.read(), 'none');
	await w.pass(60 * SECOND);
	assert.equal(w.asked.length, 3);
});

test('a slow round does not push the next one further away', async (t) => {
	const w = world(t);
	let arrive;
	w.slow = new Promise((r) => (arrive = r));
	w.feed.need();
	await w.settle();
	await w.pass(20 * SECOND);
	w.slow = null;
	arrive();
	await w.settle();
	await w.pass(5 * SECOND);
	assert.equal(w.asked.length, 3);
	await w.pass(5 * SECOND);
	assert.equal(w.asked.length, 6, '30 seconds after the first began');
});

test('a full disk is said, and the asking goes on', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	const full = t.mock.method(fs, 'writeFileSync', () => {
		throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
	});
	w.all('50100');
	await w.pass(30 * SECOND);
	assert.equal(w.feed.state().fault, 'ENOSPC');
	assert.equal(w.read(), 50010, 'the one before, for as long as it lives');
	await w.pass(120 * SECOND);
	assert.equal(w.read(), 'old');
	full.mock.restore();
	await w.pass(30 * SECOND);
	assert.equal(w.feed.state().fault, null);
	assert.equal(w.read(), 50100);
});

test('a typed price is used when it was chosen: nobody is asked, and it says what it is', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.asked.splice(0);
	const typed = typePrice('48000', w.clock);
	w.feed.choose(typed);
	await w.settle();
	assert.equal(w.read(), 48000);
	assert.deepEqual([w.written().typed, w.written().from], [typed, []]);
	const s = w.feed.state();
	assert.deepEqual([s.price, s.typed, s.until, s.why], ['48000', true, w.clock.now() + 24 * HOUR, null]);
	await w.pass(10 * 60 * SECOND);
	assert.equal(w.read(), 48000, 'written anew each round');
	assert.deepEqual(w.asked, []);

	await w.pass(24 * HOUR - 10 * 60 * SECOND);
	assert.equal(w.read(), 'none', 'over after 24 hours');
	assert.equal(w.feed.state().why, 'ended');
	assert.deepEqual(w.asked, [], 'and the exchanges are not asked in its place');

	w.feed.choose(null);
	await w.settle();
	assert.equal(w.asked.length, 3);
	assert.equal(w.read(), 50010);
	assert.equal(w.feed.state().typed, false);
});

test('a typed price is never what a jump is measured from, and silence never brings one', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.feed.choose(typePrice('10', w.clock));
	await w.settle();
	w.feed.choose(null);
	await w.settle();
	assert.equal(w.read(), 50010, 'three agree, as after a start');
	w.all('slow');
	await w.pass(600 * SECOND);
	assert.equal(w.read(), 'old');
	assert.equal(w.feed.state().typed, false);
});

test('answers still on their way when a price is typed do not replace it', async (t) => {
	const w = world(t);
	let arrive;
	w.slow = new Promise((r) => (arrive = r));
	w.feed.need();
	await w.settle();
	w.feed.choose(typePrice('48000', w.clock));
	await w.settle();
	arrive();
	await w.settle();
	assert.equal(w.read(), 48000);
});

test('the state can be sent to a page', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	const s = JSON.parse(JSON.stringify(w.feed.state()));
	assert.equal(s.price, '50010');
	assert.equal(s.at, w.clock.now());
	assert.deepEqual(s.sources[0], { id: 'kraken', name: 'Kraken', price: '50000', at: w.clock.now(), error: null });
});

test('the file holds the exact rate, the price it comes from, whose price that is and how old', async (t) => {
	const w = world(t, { worth: { dollars: '3' } });
	w.feed.need();
	await w.settle();
	await w.pass(10 * SECOND);
	const { typed, boot, version, ...rest } = w.written();
	assert.deepEqual(rest, {
		asset: ID,
		rate: '16670',
		price: '50010',
		market: 'usd',
		from: ['kraken', 'coinbase', 'bitfinex'],
		at: w.clock.now() - 10 * SECOND,
		up: w.clock.uptime() - 10 * SECOND
	});
	assert.equal(typed, null);
	assert.equal(readRate(w.file, ID, w.clock).time, w.clock.now() - 10 * SECOND);
});

test('a price is as old as the oldest answer in it, not as the round that wrote it', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.says = { kraken: '50000', coinbase: '50010', bitfinex: 'slow' };
	await w.pass(30 * SECOND);
	assert.equal(readRate(w.file, ID, w.clock).time, w.clock.now() - 30 * SECOND, 'Bitfinex spoke one round ago');
});

test('an asset worth a number of sats has its rate without anybody being asked', async (t) => {
	const w = world(t, { worth: { sats: '100' } });
	const release = w.feed.need();
	await w.pass(600 * SECOND);
	assert.deepEqual(w.asked, []);
	assert.equal(w.read(), 1_000_000);
	const { price, market, typed } = w.written();
	assert.deepEqual([price, market, typed], [null, null, null]);
	assert.deepEqual([w.feed.state().why, w.feed.state().price, w.feed.state().sources], [null, null, []]);
	assert.throws(() => w.feed.choose(typePrice('48000', w.clock)), /sats/);
	release();
	assert.equal(w.read(), 'none');
});

test('a rate that cannot be made is said, and nothing is handed over', async (t) => {
	const w = world(t, { worth: { dollars: '999999999' } });
	w.all('0.001');
	w.feed.need();
	await w.settle();
	assert.match(w.feed.state().fault, /too much/);
	assert.equal(w.read(), 'none');
});

/** What stands between a price and its file, in the test's hand: it notes each rate, and goes on or refuses when the test says so. */
function gate() {
	const held = [];
	const through = (rate, write) => new Promise((resolve, reject) => held.push({ rate, go: () => { try { resolve(write()); } catch (e) { reject(e); } }, refuse: (e) => reject(e) }));
	return { held, through };
}

test('whoever trades by the rate can hold it back or refuse it, and nothing is handed over before', async (t) => {
	const { held, through } = gate();
	const w = world(t, { through });
	w.feed.need();
	await w.settle();
	assert.deepEqual([held.length, held[0].rate, w.read()], [1, '50010', 'none']);
	held[0].go();
	await w.settle();
	assert.deepEqual([w.read(), w.feed.state().fault], [50010, null]);

	w.all('50020');
	await w.pass(30 * SECOND);
	held[1].refuse(new Error('It did not take the limits.'));
	await w.settle();
	assert.deepEqual([w.read(), w.feed.state().fault, w.feed.state().why], [50010, 'It did not take the limits.', null], 'the last one is left to its age');
	await w.pass(30 * SECOND);
	held[2].go();
	await w.settle();
	assert.deepEqual([w.read(), w.feed.state().fault], [50020, null]);
});

test('a rate that was held back comes too late once a newer one, a doubt or another choice is there', async (t) => {
	const { held, through } = gate();
	const w = world(t, { through });
	w.feed.need();
	await w.settle();
	const late = async () => {
		const [one] = held.splice(0, 1);
		one.go();
		await w.settle();
	};
	w.all('50020');
	await w.pass(30 * SECOND);
	await late();
	assert.equal(w.read(), 'none', 'a newer price');
	await late();
	assert.equal(w.read(), 50020);
	w.all('50030');
	await w.pass(30 * SECOND);
	w.says = { kraken: '50000', coinbase: '40000', bitfinex: '30000' };
	await w.pass(30 * SECOND);
	await late();
	assert.equal(w.read(), 'none', 'they contradict each other now');
	w.all('50030');
	await w.pass(30 * SECOND);
	w.feed.choose(typePrice('48000', w.clock));
	await late();
	assert.equal(w.read(), 'none', 'a price was typed');
	await late();
	assert.equal(w.read(), 48000);
	w.feed.choose(null);
	await w.settle();
	w.feed.change({ id: ID, worth: { dollars: '2' }, decimals: 0 });
	await late();
	assert.equal(w.read(), 'none', 'it is worth something else');
	assert.equal(w.feed.state().fault, null);
});

test('what counts now can be handed over once more, and nothing where nothing does', async (t) => {
	const { held, through } = gate();
	const w = world(t, { through });
	await w.feed.again();
	assert.equal(held.length, 0, 'nobody needs it');
	w.feed.need();
	await w.settle();
	w.clock.pass(10 * SECOND);
	const done = w.feed.again();
	assert.deepEqual([held.length, w.asked.length], [2, 3], 'nobody is asked for it');
	held[0].go();
	held[1].go();
	await done;
	assert.equal(readRate(w.file, ID, w.clock).time, w.clock.now() - 10 * SECOND, 'and it is as old as it is');
	w.says = { kraken: '50000', coinbase: '40000', bitfinex: '30000' };
	await w.pass(30 * SECOND);
	await w.feed.again();
	assert.equal(held.length, 2);
});

test('an asset that is worth something else keeps the price of its market, and begins anew in another one', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	w.feed.change({ id: ID, worth: { dollars: '2' }, decimals: 1 });
	assert.equal(w.read(), 'none', 'the last rate counts no more');
	await w.feed.again();
	assert.deepEqual([w.read(), w.asked.length], [250050, 3]);
	w.feed.change({ id: ID, worth: { token: 'usdt' }, decimals: 1 });
	await w.settle();
	assert.deepEqual([w.read(), w.asked.slice(3)], [500100, ['kraken usdt', 'coinbase usdt', 'bitfinex usdt']]);
	await w.feed.choose(typePrice('48000', w.clock));
	assert.equal(w.read(), 480000, 'a typed one is there at once');
	w.feed.change({ id: ID, worth: { sats: '100' }, decimals: 0 });
	await w.settle();
	assert.deepEqual([w.read(), w.feed.state().typed], [1_000_000, false]);
});

test('what the exchanges last agreed on stays known while a typed price is used', async (t) => {
	const w = world(t);
	assert.equal(w.feed.heard, null);
	w.feed.need();
	await w.settle();
	const { at } = w.feed.heard;
	await w.pass(60 * SECOND);
	w.all('slow');
	await w.pass(60 * SECOND);
	w.feed.choose(typePrice('48000', w.clock));
	await w.pass(60 * SECOND);
	assert.deepEqual([decimal.write(w.feed.heard.mid), w.feed.heard.at - at], ['50010', 60 * SECOND]);
});

test('the state says by whom a price is, when one was typed, and what it jumped from', async (t) => {
	const w = world(t);
	w.feed.need();
	await w.settle();
	assert.deepEqual([w.feed.state().from, w.feed.state().typedAt, w.feed.state().waits], [['kraken', 'coinbase', 'bitfinex'], null, null]);
	w.says = { ...w.says, kraken: '60000' };
	await w.pass(30 * SECOND);
	assert.deepEqual([w.feed.state().price, w.feed.state().from], ['50020', ['coinbase', 'bitfinex']], 'one that says something else is not named for it');
	w.says = { ...w.says, kraken: '50000' };
	await w.pass(30 * SECOND);
	w.all('60000');
	await w.pass(30 * SECOND);
	const { why, waits, last, from } = w.feed.state();
	assert.deepEqual([why, waits, last, from], ['waits', '60000', '50010', []]);
	w.feed.choose(typePrice('48000', w.clock));
	assert.equal(w.feed.state().typedAt, w.clock.now());
});

test('two that are alone after a start have nothing before them', async (t) => {
	const w = world(t, { says: { kraken: '50000', coinbase: '50010', bitfinex: 'slow' } });
	w.feed.need();
	await w.settle();
	assert.deepEqual([w.feed.state().why, w.feed.state().waits, w.feed.state().last], ['waits', '50005', null]);
});
