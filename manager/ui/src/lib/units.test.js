import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS, setUnit, unit, unitAfter } from './units.js';
import { fmtSats, fmtSatsAgain } from './format.js';
import { signedSats } from './activity-history.js';

const inEach = (write) =>
	UNITS.map(({ id }) => {
		setUnit(id);
		return write();
	});

test.afterEach(() => setUnit('sats'));

test('sats are the unit until another is picked, and an unknown one is sats', () => {
	assert.equal(unit(), 'sats');
	setUnit('furlongs');
	assert.equal(unit(), 'sats');
});

test('a pick is remembered', () => {
	setUnit('btc');
	assert.equal(unit(), 'btc');
	assert.equal(localStorage.getItem('beignet-unit'), 'btc');
});

test('each press moves on, from sats to the bitcoin sign to BTC and round again', () => {
	assert.deepEqual(['sats', 'symbol', 'btc'].map((id) => unitAfter(id).id), ['symbol', 'btc', 'sats']);
});

test('an amount is written in the unit that is picked', () => {
	assert.deepEqual(inEach(() => fmtSats(1234567)), ['1,234,567 sats', '₿1,234,567', '0.01234567 BTC']);
	assert.deepEqual(inEach(() => fmtSats('2000')), ['2,000 sats', '₿2,000', '0.00002000 BTC']);
	assert.deepEqual(inEach(() => fmtSats(0)), ['0 sats', '₿0', '0.00000000 BTC']);
	assert.deepEqual(inEach(() => fmtSats(null)), ['-', '-', '-']);
	assert.deepEqual(inEach(() => fmtSatsAgain(141)), ['141', '₿141', '0.00000141']);
});

test('BTC keeps every digit, from one sat to all there will ever be', () => {
	assert.equal(fmtSats(1, 'btc'), '0.00000001 BTC');
	assert.equal(fmtSats(100_000_000, 'btc'), '1.00000000 BTC');
	assert.equal(fmtSats(123_456_789_012, 'btc'), '1,234.56789012 BTC');
	assert.equal(fmtSats(2_099_999_997_690_000, 'btc'), '20,999,999.97690000 BTC');
});

test('a minus goes in front of the sign', () => {
	assert.deepEqual(inEach(() => fmtSats(-5)), ['-5 sats', '-₿5', '-0.00000005 BTC']);
	assert.deepEqual(inEach(() => signedSats(1500, 'sent')), ['\u22121,500 sats', '\u2212₿1,500', '\u22120.00001500 BTC']);
	assert.deepEqual(inEach(() => signedSats(1500, 'received')), ['+1,500 sats', '+₿1,500', '+0.00001500 BTC']);
});

test('the limits of a field typed in sats stay in sats', () => {
	assert.deepEqual(inEach(() => fmtSats(20000, 'sats')), ['20,000 sats', '20,000 sats', '20,000 sats']);
});
