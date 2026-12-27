'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * When the answers make a price: the middle one of those at most 60 seconds
 * old, if two agree within half a percent; and a jump, or the first price after
 * a start, only once it has held. Then long random runs, with exchanges that
 * lie, lag and stop and a wall clock that jumps, held against the rule written
 * down a second time, in another way.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const { ageOf } = require('./clock');
const { judge, PriceRule } = require('./rule');
const { parse, readAnswer } = require('./sources');
const { BODY, TABLE, dice, handClock } = require('./stand-ins');

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Answers as the rule takes them, from `{ kraken: '50000' }` or `{ kraken: ['50000', ageMs] }`. */
function answers(clock, given) {
	return new Map(
		Object.entries(given).map(([id, g]) => {
			const [text, age] = Array.isArray(g) ? g : [g, 0];
			return [id, { mid: decimal.read(text), at: clock.now() - age, up: clock.uptime() - age }];
		})
	);
}

/** What `judge` says of these answers, with its price as text. */
function of(given, clock = handClock()) {
	const v = judge(answers(clock, given), clock);
	return v.why ? v.why : decimal.write(v.mid);
}

test('three that agree make the middle one the price', () => {
	assert.equal(of({ kraken: '50010', coinbase: '50000', bitstamp: '50020' }), '50010');
	assert.equal(of({ kraken: '50000', coinbase: '50000', bitstamp: '50000' }), '50000');
});

test('one that lies cannot move the price out of the two honest answers', () => {
	const honest = { kraken: '50000', coinbase: '50100' };
	for (const lie of ['0.00000001', '49999', '50050', '50101', '51000', '999999999']) {
		const price = Number(of({ ...honest, bitstamp: lie }));
		assert.ok(price >= 50000 && price <= 50100, `${lie} made ${price}`);
	}
	assert.equal(of({ ...honest, bitstamp: '1' }), '50000');
	assert.equal(of({ ...honest, bitstamp: '90000' }), '50100');
});

test('one that lies while another is silent makes no price, or one at most a quarter of a percent off', () => {
	assert.equal(of({ kraken: '50000', bitstamp: '55000' }), 'apart');
	assert.equal(of({ kraken: '50000', bitstamp: '50250' }), '50125');
});

test('two that lie together make the price, which is the limit of the rule', () => {
	assert.equal(of({ kraken: '50000', coinbase: '51000', bitstamp: '51010' }), '51000');
});

test('one answer, or none, is no price', () => {
	assert.equal(of({}), 'few');
	assert.equal(of({ coinbase: '50000' }), 'few');
	assert.equal(of({ kraken: '50000', coinbase: ['50000', 61 * SECOND], bitstamp: ['50000', 61 * SECOND] }), 'few');
});

test('all apart is no price', () => {
	assert.equal(of({ kraken: '50000', coinbase: '50300', bitstamp: '50600' }), 'apart');
});

test('half a percent is measured on the lower price and includes the limit', () => {
	assert.equal(of({ kraken: '50000', coinbase: '50250' }), '50125');
	assert.equal(of({ kraken: '50000', coinbase: '50250.00000001' }), 'apart');
	assert.equal(of({ kraken: '50250.00000001', coinbase: '50000' }), 'apart');
	assert.equal(of({ kraken: '40000', coinbase: '50000', bitstamp: '50250' }), '50000');
	assert.equal(of({ kraken: '40000', coinbase: '50000', bitstamp: '50250.00000001' }), 'apart');
	assert.equal(of({ kraken: '50000', coinbase: '50250', bitstamp: '60000' }), '50250');
});

test('the mean of two is exact', () => {
	assert.equal(of({ kraken: '50000.00000001', coinbase: '50000.00000002' }), '50000.000000015');
});

test('with the one in reserve, two pairs that agree each for itself are no price', () => {
	assert.equal(of({ kraken: '100', coinbase: '100.1', bitstamp: '110', bitfinex: '110.1' }), 'apart');
	assert.equal(of({ kraken: '90', coinbase: '100', bitstamp: '100.2', bitfinex: '120' }), '100.1');
});

test('an answer counts for 60 seconds, by either clock', () => {
	const clock = handClock();
	const two = answers(clock, { kraken: '50000', coinbase: '50010' });
	clock.pass(60 * SECOND);
	assert.equal(judge(two, clock).why, null);
	clock.pass(1);
	assert.equal(judge(two, clock).why, 'few');

	const forward = handClock();
	const set = answers(forward, { kraken: '50000', coinbase: '50010' });
	forward.set(61 * SECOND);
	assert.equal(judge(set, forward).why, 'few', 'the wall clock says old');
	const back = handClock();
	const kept = answers(back, { kraken: '50000', coinbase: '50010' });
	back.pass(61 * SECOND);
	back.set(-61 * SECOND);
	assert.equal(judge(kept, back).why, 'few', 'setting the wall clock back makes nothing young');
});

test('a price is as old as the oldest answer in it, also one that lies far off', () => {
	const clock = handClock();
	const given = answers(clock, { kraken: ['50000', 2 * SECOND], coinbase: ['50010', 9 * SECOND], bitstamp: ['70000', 44 * SECOND] });
	const v = judge(given, clock);
	assert.deepEqual([v.at, v.up], [clock.now() - 44 * SECOND, clock.uptime() - 44 * SECOND]);
	assert.deepEqual(v.from, ['kraken', 'coinbase', 'bitstamp']);
	assert.deepEqual(v.near, ['kraken', 'coinbase'], 'and it says who agrees');
});

// --- a jump, and a start ---

/** A rule that looks every 30 seconds at the same three (or fewer) answers. */
function looker(clock = handClock()) {
	const rule = new PriceRule();
	const look = (given, after = 30 * SECOND) => {
		clock.pass(after);
		const v = rule.look(answers(clock, given), clock);
		return v.why || decimal.write(v.mid);
	};
	const all = (text) => ({ kraken: text, coinbase: text, bitstamp: text });
	const two = (text) => ({ kraken: text, coinbase: text });
	return { rule, clock, look, all, two };
}

test('up to 3% from every good price of the last 5 minutes counts at once, a hair more waits', () => {
	for (const [next, says] of [
		['51500', '51500'],
		['51500.00000001', 'waits'],
		['48500', '48500'],
		['48499.99999999', 'waits']
	]) {
		const { look, all } = looker();
		assert.equal(look(all('50000')), '50000');
		assert.equal(look(all(next)), says, next);
	}
});

test('a jump counts once it has held for 5 minutes', () => {
	const { rule, look, all, clock } = looker();
	look(all('50000'));
	const began = clock.uptime() + 30 * SECOND;
	for (let i = 0; i < 10; i += 1) assert.equal(look(all('55000')), 'waits', `look ${i}`);
	assert.equal(rule.waitsUntil(), began + 5 * MINUTE);
	assert.equal(look(all('55100')), '55100', 'exactly 5 minutes after it began');
	assert.equal(look(all('55000')), '55000');
	assert.equal(rule.waitsUntil(), null);
});

test('a jump that goes back, breaks off or moves on starts its wait again', () => {
	// Back: the last good price stands again at once, and the next jump waits anew.
	const back = looker();
	back.look(back.all('50000'));
	for (let i = 0; i < 9; i += 1) back.look(back.all('55000'));
	assert.equal(back.look(back.all('50100')), '50100');
	for (let i = 0; i < 10; i += 1) assert.equal(back.look(back.all('55000')), 'waits');
	assert.equal(back.look(back.all('55000')), '55000');

	// One look without a price.
	for (const [gap, why] of [
		[{ kraken: '55000' }, 'few'],
		[{ kraken: '55000', coinbase: '56000' }, 'apart']
	]) {
		const broken = looker();
		broken.look(broken.all('50000'));
		for (let i = 0; i < 9; i += 1) broken.look(broken.all('55000'));
		assert.equal(broken.look(gap), why);
		for (let i = 0; i < 10; i += 1) assert.equal(broken.look(broken.all('55000')), 'waits');
		assert.equal(broken.look(broken.all('55000')), '55000');
	}

	// On: over 3% from where the wait began.
	const on = looker();
	on.look(on.all('50000'));
	for (let i = 0; i < 9; i += 1) assert.equal(on.look(on.all('55000')), 'waits');
	assert.equal(on.look(on.all('56650')), 'waits', '3% on is still the same price');
	assert.equal(on.look(on.all('56650')), '56650');
	const off = looker();
	off.look(off.all('50000'));
	for (let i = 0; i < 9; i += 1) off.look(off.all('55000'));
	for (let i = 0; i < 10; i += 1) assert.equal(off.look(off.all('56650.01')), 'waits');
	assert.equal(off.look(off.all('56650.01')), '56650.01');

	// On by small steps: each is near the last, and the fourth is not near the first.
	const walks = looker();
	walks.look(walks.all('50000'));
	for (const price of ['55000', '55600', '56200']) assert.equal(walks.look(walks.all(price)), 'waits');
	for (let i = 0; i < 10; i += 1) assert.equal(walks.look(walks.all('56800')), 'waits', `look ${i} after the wait began again`);
	assert.equal(walks.look(walks.all('56800')), '56800');
});

test('nobody looking is not holding: a gap of over 60 seconds starts the wait again', () => {
	const { look, all } = looker();
	look(all('50000'));
	look(all('55000'));
	assert.equal(look(all('55000'), 10 * MINUTE), 'waits', 'two looks ten minutes apart prove nothing');
	for (let i = 0; i < 4; i += 1) assert.equal(look(all('55000'), 60 * SECOND), 'waits');
	assert.equal(look(all('55000'), 60 * SECOND), '55000', 'a minute apart is enough');
});

test('setting the wall clock does not shorten the wait', () => {
	const { look, all, clock } = looker();
	look(all('50000'));
	look(all('55000'));
	clock.set(60 * MINUTE);
	assert.equal(look(all('55000')), 'waits');
	clock.set(-120 * MINUTE);
	for (let i = 0; i < 8; i += 1) assert.equal(look(all('55000')), 'waits');
	assert.equal(look(all('55000')), '55000');
});

test('after a start three that agree count at once, and two have to hold for 5 minutes', () => {
	const three = looker();
	assert.equal(three.look(three.all('50000')), '50000');

	const two = looker();
	for (let i = 0; i < 10; i += 1) assert.equal(two.look(two.two('50000')), 'waits');
	assert.equal(two.look(two.two('50000')), '50000');

	const joined = looker();
	assert.equal(joined.look(joined.two('50000')), 'waits');
	assert.equal(joined.look(joined.all('50000')), '50000', 'the third one settles it');

	const far = looker();
	assert.equal(far.look({ kraken: '50000', coinbase: '50010', bitstamp: '50600' }), 'waits', 'a third one that is far off does not');
	assert.equal(far.look({ kraken: '50000', coinbase: '50010', bitstamp: '50250' }), '50010');
});

test('small steps are no way around the wait: 3% in 5 minutes, however many looks it takes', () => {
	const { look, all, clock } = looker();
	const story = [];
	let price = 50000;
	const step = (by) => {
		price = Math.floor(price * by);
		const says = look(all(String(price)));
		if (says !== 'waits') story.push({ up: clock.uptime(), price });
		return says;
	};
	assert.equal(step(1), '50000');
	assert.equal(step(1.03), '51500');
	assert.equal(step(1.001), 'waits', '3.1% over the price of a minute ago');
	// An hour of steps that each stay under 3%.
	for (let i = 0; i < 120; i += 1) step(1 + (i % 7) / 1000);
	assert.ok(story.length > 10, `${story.length} prices`);
	for (const a of story) {
		for (const b of story) if (b.up > a.up && b.up - a.up <= 5 * MINUTE) assert.ok(100 * Math.abs(b.price - a.price) <= 3 * a.price, `${a.price} and ${b.price}`);
	}
});

test('a market that moves less than 3% in 5 minutes never waits', () => {
	const { look, all } = looker();
	let price = 50000;
	for (let i = 0; i < 120; i += 1) {
		price = Math.floor(price * 1.0028);
		assert.equal(look(all(String(price))), String(price), `look ${i}`);
	}
	assert.ok(price > 69_000, 'and is followed as far as it goes');
});

test('a wait ends before its 5 minutes once every good price of the last 5 is near again', () => {
	const { rule, look, all } = looker();
	for (const price of ['50000', '50500', '51000', '51400']) assert.equal(look(all(price)), price);
	assert.equal(look(all('51600')), 'waits', '3.2% over the first one');
	assert.ok(rule.waitsUntil());
	// The first look was 2 minutes ago. It counts for 3 more, and to the end of them.
	for (let i = 0; i < 6; i += 1) assert.equal(look(all('51600')), 'waits', `look ${i}`);
	assert.equal(look(all('51600')), '51600');
	assert.equal(rule.waitsUntil(), null);
});

test('after a silence of any length the last good price is what a jump is measured from', () => {
	for (const [next, says] of [
		['51500', '51500'],
		['51500.01', 'waits']
	]) {
		const { look, all } = looker();
		look(all('49000'));
		look(all('50000'));
		for (let i = 0; i < 120; i += 1) assert.equal(look({}), 'few');
		assert.equal(look(all(next)), says, next);
	}
});

test('known limit: two that lie together get 3% in 5 minutes, and any price after them', () => {
	const walk = looker();
	walk.look(walk.all('50000'));
	assert.equal(walk.look({ ...walk.two('51500'), bitstamp: '50000' }), '51500');
	assert.equal(walk.look({ ...walk.two('53000'), bitstamp: '50000' }), 'waits');

	const wait = looker();
	wait.look(wait.all('50000'));
	for (let i = 0; i < 10; i += 1) assert.equal(wait.look({ ...wait.two('500000'), bitstamp: '50000' }), 'waits');
	assert.equal(wait.look({ ...wait.two('500000'), bitstamp: '50000' }), '500000');
});

// --- random runs ---

/** A text of `n` hundred-millionths. */
const text = (n) => `${n / 100_000_000n}.${String(n % 100_000_000n).padStart(8, '0')}`;
const scaled = (n, by) => (n * BigInt(Math.round(by * 1e9))) / 1_000_000_000n;

/** What makes a price, written down again: every pair looked at, and the median by counting who lies below. */
function expected(taken, clock) {
	const live = [...taken.values()].filter((a) => clock.now() - a.at <= MINUTE && clock.uptime() - a.up <= MINUTE);
	if (live.length < 2) return { why: 'few' };
	const pair = live.some((a, i) => live.some((b, j) => i < j && 1000n * (a.mid > b.mid ? a.mid - b.mid : b.mid - a.mid) <= 5n * (a.mid < b.mid ? a.mid : b.mid)));
	if (!pair) return { why: 'apart' };
	const rank = (x) => live.filter((a) => a.mid < x.mid).length;
	const same = (x) => live.filter((a) => a.mid === x.mid).length;
	const at = (k) => live.find((x) => rank(x) <= k && k < rank(x) + same(x)).mid;
	const mid = live.length === 3 ? at(1) : (at(0) + at(1)) / 2n;
	return {
		why: null,
		mid,
		at: Math.min(...live.map((a) => a.at)),
		up: Math.min(...live.map((a) => a.up)),
		near: live.filter((a) => 1000n * (a.mid > mid ? a.mid - mid : mid - a.mid) <= 5n * (a.mid < mid ? a.mid : mid)).length,
		n: live.length
	};
}

/** Whether `a` is over 3% from `b`. */
const far = (a, b) => 100n * (a > b ? a - b : b - a) > 3n * b;

/** When a price counts, written down again: from the whole story of looks. */
function counts(story) {
	const good = story.findLastIndex((l) => l.good);
	const now = story.at(-1);
	const near = (l, i) => !l.good || (i !== good && now.up - l.up > 5 * MINUTE) || !far(now.mid, l.mid);
	if (good < 0 ? now.near >= 3 : story.every(near)) return true;
	let from = null;
	for (let i = good + 1; i < story.length; i += 1) {
		const l = story[i];
		if (l.mid === null) from = null;
		else if (from === null || l.up - story[i - 1].up > MINUTE || far(l.mid, from.mid)) from = l;
	}
	return now.up - from.up >= 5 * MINUTE;
}

/** One run of `steps` looks. `liars` is how many may lie at the same time. */
function run(seed, steps, { liars }) {
	const d = dice(seed);
	const clock = handClock();
	const table = TABLE.filter((s) => s.on);
	const rule = new PriceRule();
	const taken = new Map();
	const story = [];
	const tally = { prices: 0, few: 0, apart: 0, waits: 0, refused: 0, jumps: 0, sets: 0 };
	let truth = 5_000_000_000_000n; // 50,000 dollars, in hundred-millionths
	const mood = Object.fromEntries(table.map((s) => [s.id, 'honest']));
	let lie = 1;
	let drift = 1; // what the truth is multiplied by from one step to the next
	const lied = new Map();
	for (let step = 0; step < steps; step += 1) {
		clock.pass(Math.round(d.chance(0.03) ? d.between(30, 400) * SECOND : d.between(5, 40) * SECOND));
		if (d.chance(0.02)) {
			clock.set(Math.round(d.pick([-1, 1]) * d.pick([2, 50, 3000, 90_000]) * SECOND * d.next()));
			tally.sets += 1;
		}
		if (d.chance(0.05)) drift = d.chance(0.3) ? d.between(0.98, 1.02) : 1;
		truth = scaled(truth, d.chance(0.01) ? d.between(0.93, 1.07) : drift * d.between(0.9995, 1.0005));
		if (truth < 100_000_000n || truth > 90_000_000_000_000_000n) truth = 5_000_000_000_000n;
		if (d.chance(0.05)) lie = d.pick([0.5, 0.9, 0.98, 0.996, 1.004, 1.02, 1.1, 3]);
		if (d.chance(0.08)) {
			const id = d.pick(table).id;
			const next = d.pick(['honest', 'honest', 'honest', 'silent', 'lags', 'lies', 'ahead', 'wide']);
			const lying = table.filter((s) => s.id !== id && mood[s.id] === 'lies').length;
			mood[id] = next === 'lies' && lying >= liars ? 'honest' : next;
		}
		for (const s of table) {
			const how = mood[s.id];
			if (how === 'silent' || d.chance(0.1)) continue;
			// The answer's bid, its ask and its age by this box's wall clock.
			const mid = scaled(truth, (how === 'lies' ? lie : 1) * d.between(0.999, 1.001));
			const wide = how === 'wide' ? d.pick([0.004, 0.0101, 0.3, -0.001]) : d.between(0, 0.0005);
			const bid = scaled(mid, 1 - wide / 2);
			const ask = scaled(mid, 1 + wide / 2);
			const took = Math.round(d.between(0.2, 20) * SECOND);
			const age = how === 'lags' ? Math.round(d.between(0, 120) * SECOND) : how === 'ahead' ? -Math.round(d.between(0, 12) * SECOND) : Math.round(d.between(0, 3) * SECOND);
			const body = BODY[s.id]({ bid: text(bid), ask: text(ask), at: clock.now() - age });
			// Whole seconds from Bitstamp, and no time but ours from Kraken.
			const shown = s.id === 'kraken' ? took : s.id === 'bitstamp' ? clock.now() - Math.floor((clock.now() - age) / 1000) * 1000 : age;
			const fits = bid > 0n && ask >= bid && 100n * (ask - bid) <= bid;
			const fine = fits && shown <= MINUTE && shown >= -5 * SECOND;
			let answer = null;
			try {
				answer = readAnswer(s, 'usd', parse(body), { askedUp: clock.uptime() - took, held: 0 }, clock);
			} catch (e) {
				tally.refused += 1;
				assert.equal(e.code, !fits ? 'bad-prices' : shown < 0 ? 'ahead' : 'old', `seed ${seed}, step ${step}, ${s.id}`);
			}
			assert.equal(!!answer, fine, `seed ${seed}, step ${step}, ${s.id}: ${body}`);
			if (!answer) continue;
			assert.equal(answer.mid, (bid + ask) * 50n);
			assert.equal(ageOf(answer, clock), Math.max(0, shown));
			taken.set(s.id, answer);
			lied.set(s.id, how === 'lies');
		}
		const want = expected(taken, clock);
		const got = rule.look(taken, clock);
		const at = `seed ${seed}, step ${step}`;
		story.push({ up: clock.uptime(), mid: want.why ? null : want.mid, near: want.near, good: false });
		if (!want.why && !counts(story)) want.why = 'waits';
		assert.equal(got.why, want.why, at);
		tally[got.why || 'prices'] += 1;
		if (got.why) continue;
		assert.deepEqual([got.mid, got.at, got.up, got.near.length], [want.mid, want.at, want.up, want.near], at);
		const before = story.filter((l) => l.good);
		if (before.length && far(got.mid, before.at(-1).mid)) tally.jumps += 1;
		for (const l of before) assert.ok(clock.uptime() - l.up > 5 * MINUTE || !far(got.mid, l.mid), `${at}: over 3% within five minutes`);
		story.at(-1).good = true;
		// Said without the rule: never old, and never outside what honest exchanges said.
		assert.ok(clock.uptime() - got.up <= MINUTE, at);
		const used = got.from.map((id) => ({ mid: taken.get(id).mid, lied: lied.get(id) }));
		const honest = used.filter((u) => !u.lied).map((u) => u.mid);
		if (used.length - honest.length <= 1 && honest.length) {
			const low = honest.reduce((a, b) => (a < b ? a : b));
			const high = honest.reduce((a, b) => (a > b ? a : b));
			const spare = honest.length > 1 ? 0n : low / 399n; // a quarter of a percent
			assert.ok(got.mid >= low - spare && got.mid <= high + spare, `${at}: one liar made the price`);
		}
	}
	return tally;
}

test('random runs: with one liar at a time the price is never outside the honest answers', () => {
	const sum = {};
	for (let seed = 1; seed <= 12; seed += 1) {
		for (const [key, n] of Object.entries(run(seed, 1500, { liars: 1 }))) sum[key] = (sum[key] || 0) + n;
	}
	// The runs have to have been through all of it to say anything.
	for (const key of ['prices', 'few', 'apart', 'waits', 'refused', 'jumps', 'sets']) assert.ok(sum[key] > 20, `${key}: ${sum[key]}`);
});

test('random runs: with everybody lying at will the rule still does what is written', () => {
	const sum = {};
	for (let seed = 101; seed <= 112; seed += 1) {
		for (const [key, n] of Object.entries(run(seed, 1500, { liars: 3 }))) sum[key] = (sum[key] || 0) + n;
	}
	for (const key of ['prices', 'few', 'apart', 'waits', 'refused', 'jumps', 'sets']) assert.ok(sum[key] > 20, `${key}: ${sum[key]}`);
});
