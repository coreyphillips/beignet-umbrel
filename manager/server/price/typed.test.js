'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * A price typed by hand: read as it was typed or not at all, and over after 24
 * hours whatever the wall clock is set to.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const { typedEnd, typePrice } = require('./typed');
const { handClock } = require('./stand-ins');

const HOUR = 3_600_000;

test('dollars and cents are taken, anything that could be read two ways is not', () => {
	const clock = handClock();
	for (const text of ['50000', '50000.5', '50288.49', ' 50000 ']) {
		assert.equal(typePrice(text, clock).price, text.trim());
	}
	for (const text of ['', '0', '0.00', '-5', '50,000', '50 000', '50.000', '50.000,00', '5e4', '$50000', 'fifty', null, undefined, 50000]) {
		assert.throws(() => typePrice(text, clock), (e) => e.code === 'BAD_PRICE', String(text));
	}
});

test('it says when it was typed and until when it counts, and survives being kept', () => {
	const clock = handClock();
	const typed = JSON.parse(JSON.stringify(typePrice('50000', clock)));
	assert.equal(typed.at, clock.now());
	assert.equal(typedEnd(typed, clock), clock.now() + 24 * HOUR);
	assert.equal(decimal.write(decimal.read(typed.price)), '50000');
});

test('it ends after 24 hours, not a millisecond later', () => {
	const clock = handClock();
	const typed = typePrice('50000', clock);
	clock.pass(24 * HOUR - 1);
	assert.ok(typedEnd(typed, clock));
	clock.pass(1);
	assert.equal(typedEnd(typed, clock), null);
});

test('setting the wall clock cannot stretch it, and one that says it is over ends it', () => {
	const back = handClock();
	const typed = typePrice('50000', back);
	back.pass(20 * HOUR);
	back.set(-19 * HOUR);
	assert.ok(typedEnd(typed, back));
	assert.equal(typedEnd(typed, back) - back.now(), 4 * HOUR, 'four hours are left, whatever the clock says');
	back.pass(4 * HOUR);
	assert.equal(typedEnd(typed, back), null);

	const forward = handClock();
	const other = typePrice('50000', forward);
	forward.set(25 * HOUR);
	assert.equal(typedEnd(other, forward), null);

	const before = handClock();
	const early = typePrice('50000', before);
	before.set(-HOUR);
	assert.equal(typedEnd(early, before) - before.now(), 24 * HOUR);
});

test('it ends when the box restarts, since nothing then knows how long that took', () => {
	const clock = handClock();
	const typed = typePrice('50000', clock);
	clock.pass(HOUR);
	clock.reboot(HOUR);
	assert.equal(typedEnd(typed, clock), null);
});

test('what is no typed price does not count', () => {
	const clock = handClock();
	const typed = typePrice('50000', clock);
	for (const bad of [null, undefined, {}, [], 'typed', { ...typed, price: '0' }, { ...typed, price: 50000 }, { ...typed, at: undefined }, { ...typed, up: null }, { ...typed, boot: undefined }]) {
		assert.equal(typedEnd(bad, clock), null, JSON.stringify(bad));
	}
});
