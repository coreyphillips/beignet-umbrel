import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtDay, fmtTime } from './format.js';
import { signedSats } from './activity-history.js';

const at = (y, mo, d, h = 12) => new Date(y, mo - 1, d, h).getTime();
const NOW = at(2026, 12, 25, 9);

test('a day is named the way someone would say it', () => {
	assert.equal(fmtDay(at(2026, 12, 25, 0), NOW), 'Today');
	// Ten hours ago, and still yesterday.
	assert.equal(fmtDay(at(2026, 12, 24, 23), NOW), 'Yesterday');
	assert.equal(fmtDay(at(2026, 12, 22), NOW), 'Tuesday');
	// A week back the weekday would read as this week's.
	assert.doesNotMatch(fmtDay(at(2026, 12, 18), NOW), /Friday/);
	assert.match(fmtDay(at(2025, 12, 18), NOW), /2025/);
	assert.doesNotMatch(fmtDay(at(2026, 7, 1), NOW), /2026/);
});

test('a time that is not known is not made up', () => {
	assert.equal(fmtDay(null, NOW), 'No date yet');
	assert.equal(fmtDay('nonsense', NOW), 'No date yet');
	assert.equal(fmtTime(undefined), '-');
});

test('an amount says which way it went, and nothing went no way', () => {
	assert.equal(signedSats(1500, 'received'), '+1,500 sats');
	assert.equal(signedSats(1500, 'sent'), '\u22121,500 sats');
	assert.equal(signedSats(0, 'sent'), '0 sats');
	assert.equal(signedSats(null, 'sent'), '-');
});
