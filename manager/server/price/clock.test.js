'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * How old something is, by two clocks: whichever says it is older is right.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ageOf, systemClock } = require('./clock');
const { handClock } = require('./stand-ins');

test('the older of the two ages counts', () => {
	const clock = handClock();
	const stamp = { at: clock.now(), up: clock.uptime() };
	clock.pass(1000);
	assert.equal(ageOf(stamp, clock), 1000);
	clock.set(500);
	assert.equal(ageOf(stamp, clock), 1500);
	clock.set(-9000);
	assert.equal(ageOf(stamp, clock), 1000);
});

test("this box's own clock: the uptime is the machine's, so every process reads the same", () => {
	const { execFileSync } = require('node:child_process');
	const script = `const { systemClock } = require(${JSON.stringify(require.resolve('./clock'))}); process.stdout.write(JSON.stringify([systemClock.uptime(), systemClock.boot(), systemClock.now()]))`;
	const before = [systemClock.uptime(), systemClock.now()];
	const [up, boot, now] = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
	assert.ok(up >= before[0] && up <= systemClock.uptime(), 'another process reads the same uptime');
	assert.ok(now >= before[1] && now <= systemClock.now());
	assert.equal(boot, systemClock.boot());
	assert.ok(typeof boot === 'string' && boot.length > 0);
	if (process.platform === 'linux') assert.match(boot, /^[0-9a-f-]{36}$/);
});
