'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The rate handed over by a file: a reader finds the last one whole or none,
 * and can never take an old price for a new one, whatever happens to the disk,
 * the wall clock or the process that writes.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { clearRate, readRate, writeRate } = require('./file');
const { typePrice } = require('./typed');
const { dice, handClock } = require('./stand-ins');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const ASSET = 'a1'.repeat(32);

function folder(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-file-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** A rate from two exchanges, whose oldest answer is `age` ms old. */
const asked = (clock, rate = '5028848.5', age = 0, more = {}) => ({
	asset: ASSET,
	rate,
	price: '50288.485',
	market: 'usd',
	from: ['kraken', 'bitfinex'],
	typed: null,
	at: clock.now() - age,
	up: clock.uptime() - age,
	...more
});

/** The same from a price typed by hand, as it is written now. */
const byHand = (clock, typed, rate = '5000000') => asked(clock, rate, 0, { price: typed.price, from: [], typed });

/** A full disk, for the calls named. */
function fullDisk(t, ...calls) {
	const mocks = calls.map((call) =>
		t.mock.method(fs, call, () => {
			throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
		})
	);
	return () => mocks.forEach((m) => m.mock.restore());
}

test('what is written is read back as the host asks for it: a number, and the time it was true', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'deeper', 'rate.json');
	const given = asked(clock, '16666.666666666666666666', 7 * SECOND);
	writeRate(file, given, clock);
	assert.deepEqual(readRate(file, ASSET, clock), { why: null, rate: 16666.666666666668, time: clock.now() - 7 * SECOND, typed: false });
	assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, ...given, boot: clock.boot() }, 'and in the file it is exact, with its price and its sources');
	assert.equal(fs.statSync(file).mode & 0o077, 0, 'nobody else on the box reads it');
	assert.deepEqual(fs.readdirSync(path.dirname(file)), ['rate.json'], 'and nothing is left beside it');
});

test('no file is no price', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	assert.deepEqual(readRate(file, ASSET, clock), { why: 'none' });
	writeRate(file, asked(clock), clock);
	clearRate(file);
	assert.equal(readRate(file, ASSET, clock).why, 'none');
	clearRate(file);
});

test('a price is good for 120 seconds and no longer, and reading it does not renew it', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	writeRate(file, asked(clock, '5000000', 40 * SECOND), clock);
	const { time } = readRate(file, ASSET, clock);
	assert.equal(time, clock.now() - 40 * SECOND);
	clock.pass(30 * SECOND);
	assert.equal(readRate(file, ASSET, clock).time, time);
	clock.pass(50 * SECOND);
	assert.deepEqual(readRate(file, ASSET, clock), { why: null, rate: 5_000_000, time, typed: false });
	clock.pass(1);
	assert.equal(readRate(file, ASSET, clock).why, 'old');
});

test('a wall clock that jumps never makes an old price new', (t) => {
	const file = path.join(folder(t), 'rate.json');
	// Set back by as much as went by: only the uptime knows.
	const back = handClock();
	writeRate(file, asked(back), back);
	back.pass(3 * HOUR);
	back.set(-3 * HOUR + SECOND);
	assert.equal(readRate(file, ASSET, back).why, 'old');
	// Set back at once: its time lies ahead, and once it does not, it is old.
	const ahead = handClock();
	writeRate(file, asked(ahead), ahead);
	ahead.set(-10 * MINUTE);
	assert.equal(readRate(file, ASSET, ahead).why, 'ahead');
	ahead.pass(10 * MINUTE);
	assert.equal(readRate(file, ASSET, ahead).why, 'old');
	// Set forward: dropped early, which costs a round.
	const forward = handClock();
	writeRate(file, asked(forward), forward);
	forward.set(121 * SECOND);
	assert.equal(readRate(file, ASSET, forward).why, 'old');
	// Set back a little: the time handed on is counted from now, so that whoever takes it does not think it younger.
	const little = handClock();
	writeRate(file, asked(little), little);
	little.pass(100 * SECOND);
	little.set(-90 * SECOND);
	assert.equal(readRate(file, ASSET, little).time, little.now() - 100 * SECOND);
});

test('a price from before the box restarted is refused, also when both clocks make it look young', (t) => {
	const clock = handClock({ uptime: 10 * SECOND });
	const file = path.join(folder(t), 'rate.json');
	writeRate(file, asked(clock), clock);
	// The box was off for hours, and has no clock that ran on meanwhile.
	clock.reboot(0);
	clock.pass(15 * SECOND);
	assert.equal(readRate(file, ASSET, clock).why, 'restarted');
	// And one whose uptime has not come yet, whatever the wall clock says of it.
	writeRate(file, asked(clock, '5028848.5', 0, { up: clock.uptime() + SECOND }), clock);
	assert.equal(readRate(file, ASSET, clock).why, 'ahead');
});

test("another asset's rate is no rate for this one", (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	writeRate(file, asked(clock), clock);
	assert.equal(readRate(file, 'b2'.repeat(32), clock).why, 'wrong-asset');
});

test('a typed price is as new as each reading, for 24 hours and while it is written again', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	const typed = typePrice('50000', clock);
	writeRate(file, byHand(clock, typed), clock);
	clock.pass(20 * SECOND);
	assert.deepEqual(readRate(file, ASSET, clock), { why: null, rate: 5_000_000, time: clock.now(), typed: true });
	clock.pass(100 * SECOND + 1);
	assert.equal(readRate(file, ASSET, clock).why, 'old', 'whoever wrote it has stopped');

	clock.pass(24 * HOUR - 120 * SECOND - 2);
	writeRate(file, byHand(clock, typed), clock);
	assert.equal(readRate(file, ASSET, clock).why, null);
	clock.pass(1);
	assert.equal(readRate(file, ASSET, clock).why, 'ended', 'to the millisecond');
	writeRate(file, byHand(clock, typed), clock);
	assert.equal(readRate(file, ASSET, clock).why, 'ended', 'and writing it again does not stretch it');
	clock.set(-5 * HOUR);
	writeRate(file, byHand(clock, typed), clock);
	assert.equal(readRate(file, ASSET, clock).why, 'ended', 'nor does a clock that is set back');
});

test('the file says whether a price was typed, and never both ways', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	const typed = typePrice('50000', clock);
	writeRate(file, { ...byHand(clock, typed), from: ['kraken', 'bitfinex'] }, clock);
	assert.equal(readRate(file, ASSET, clock).why, 'unreadable', 'an asked price that is marked as typed is not renewed');
	const { typed: gone, ...unsaid } = byHand(clock, typed);
	writeRate(file, unsaid, clock);
	assert.equal(readRate(file, ASSET, clock).why, 'unreadable', 'nor is one that does not say');
});

test('a full disk leaves the last price as it was, and it ends by its age', (t) => {
	const clock = handClock();
	const dir = folder(t);
	const file = path.join(dir, 'rate.json');
	writeRate(file, asked(clock, '5000000'), clock);
	for (const call of ['writeFileSync', 'renameSync']) {
		clock.pass(30 * SECOND);
		const free = fullDisk(t, call);
		assert.throws(() => writeRate(file, asked(clock, '6000000'), clock), { code: 'ENOSPC' }, call);
		free();
		assert.equal(readRate(file, ASSET, clock).rate, 5_000_000, call);
		assert.deepEqual(fs.readdirSync(dir), ['rate.json'], 'the half-written one is cleared away');
	}
	clock.pass(60 * SECOND + 1);
	assert.equal(readRate(file, ASSET, clock).why, 'old');
});

test('a write that was cut off beside the file is never read', (t) => {
	const clock = handClock();
	const dir = folder(t);
	const file = path.join(dir, 'rate.json');
	writeRate(file, asked(clock, '5000000'), clock);
	fs.writeFileSync(`${file}.tmp`, fs.readFileSync(file, 'utf8').replace('5000000', '1').slice(0, 30));
	assert.equal(readRate(file, ASSET, clock).rate, 5_000_000);
	fs.rmSync(file);
	assert.equal(readRate(file, ASSET, clock).why, 'none');
	writeRate(file, asked(clock, '5000100'), clock);
	assert.equal(readRate(file, ASSET, clock).rate, 5_000_100);
});

test('a file cut off anywhere, or with any field missing or of another form, is no price', (t) => {
	const clock = handClock();
	const file = path.join(folder(t), 'rate.json');
	writeRate(file, asked(clock), clock);
	const text = fs.readFileSync(file, 'utf8');
	for (let n = 0; n < text.length; n += 1) {
		fs.writeFileSync(file, text.slice(0, n));
		assert.equal(readRate(file, ASSET, clock).why, 'unreadable', `the first ${n} characters`);
	}
	const record = JSON.parse(text);
	const wrong = {
		version: [undefined, 0, 2, '1'],
		asset: [undefined, null, 7],
		rate: [undefined, null, 5028848.5, '', '0', '-5', '5e4', '50,000'],
		at: [undefined, null, String(record.at), 1.5],
		up: [undefined, null, String(record.up), 1.5],
		boot: [undefined, null, '', 7],
		from: [undefined, null, 'kraken'],
		typed: [undefined, false, true, '50000']
	};
	for (const [key, values] of Object.entries(wrong)) {
		for (const value of values) {
			fs.writeFileSync(file, JSON.stringify({ ...record, [key]: value }));
			assert.equal(readRate(file, ASSET, clock).why, 'unreadable', `${key}: ${JSON.stringify(value)}`);
		}
	}
	for (const other of ['null', '[]', '7', '"rate"', 'x'.repeat(100_000)]) {
		fs.writeFileSync(file, other);
		assert.equal(readRate(file, ASSET, clock).why, 'unreadable');
	}
	fs.writeFileSync(file, text);
	assert.equal(readRate(file, ASSET, clock).why, null);
});

test('random runs: a price is never handed on as younger than it is, nor when it is over 120 seconds old', (t) => {
	const dir = folder(t);
	const tally = {};
	for (let seed = 1; seed <= 6; seed += 1) {
		const d = dice(seed);
		const file = path.join(dir, `rate-${seed}.json`);
		const clock = handClock();
		let real = 0; // the time that truly went by
		const pass = (ms) => {
			real += ms;
			clock.pass(ms);
		};
		const born = new Map(); // a rate -> when it was true, or when it was typed
		let typed = null;
		let typedReal = 0;
		let writes = true;
		let full = false;
		for (let step = 1; step <= 1500; step += 1) {
			pass(Math.round(d.between(0, 45) * SECOND));
			if (d.chance(0.05)) clock.set(Math.round(d.pick([-1, 1]) * d.pick([1, 100, 7200, 400_000]) * SECOND * d.next()));
			if (d.chance(0.01)) {
				// Off for a while; the wall clock comes back right, late or where it stopped.
				const off = Math.round(d.between(10, 20_000) * SECOND);
				real += off;
				clock.reboot(d.pick([off, 0, Math.round(off * d.next())]));
				pass(Math.round(d.between(5, 60) * SECOND));
			}
			if (d.chance(0.01)) pass(Math.round(d.between(20, 30) * HOUR));
			if (d.chance(0.1)) writes = !writes;
			if (d.chance(0.1)) full = !full;
			if (d.chance(0.05)) {
				typed = typed ? null : typePrice('50000', clock);
				typedReal = real;
			}
			if (writes) {
				const rate = `${seed}${String(step).padStart(4, '0')}`;
				const age = Math.round(d.between(0, 60) * SECOND);
				const free = full ? fullDisk(t, d.pick(['writeFileSync', 'renameSync'])) : () => {};
				try {
					writeRate(file, typed ? byHand(clock, typed, rate) : asked(clock, rate, age), clock);
				} catch (e) {
					assert.equal(e.code, 'ENOSPC');
				}
				free();
				born.set(Number(rate), typed ? { typed: typedReal } : { real: real - age });
			}
			const got = readRate(file, ASSET, clock);
			const was = born.get(got.rate);
			const what = got.why || (was.typed === undefined ? 'asked' : 'typed');
			tally[what] = (tally[what] || 0) + 1;
			if (got.why) continue;
			const said = clock.now() - got.time;
			const where = `seed ${seed}, step ${step}`;
			if (was.typed !== undefined) {
				assert.ok(said === 0 && real - was.typed < 24 * HOUR, where);
			} else {
				assert.ok(said >= real - was.real && said <= 120 * SECOND, where);
			}
		}
	}
	for (const what of ['asked', 'typed', 'old', 'ahead', 'restarted', 'ended']) assert.ok(tally[what] > 20, `${what}: ${tally[what]}`);
});
