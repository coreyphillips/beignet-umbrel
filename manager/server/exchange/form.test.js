'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What an owner can type for an offer, and each sentence with which that is
 * refused.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { bidOf } = require('./amounts');
const { boundsOf, readForm, refuseOffer } = require('./form');
const { MAKES_ON } = require('./maker');

const [ASSET, OTHER] = ['a1', 'b2'].map((two) => two.repeat(32));
const FORM = { assetId: ASSET, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '200000', most: '400000' };
const about = { assetId: ASSET, name: 'USDX', decimals: 2 };
const none = { units: '0', sats: 0 };
/** An asset of which the module has so many units for a switch, and these wallets. */
const asset = (more = {}) => ({ assetId: ASSET, unit: { ticker: 'USDX' }, units: { inChannels: '0', switchable: '1000000' }, wallets: [], underWay: { out: none, in: none }, quoted: { out: '0', in: '0' }, ...more });
const KEEP = { wallets: 3, sats: 200000, enoughFor: 1, missingSats: 0, reason: null };
/** 100,000 dollars for a bitcoin, and 1% earned. */
const RATE = '10000000';

function refused(given, { rate = RATE, before = null, assets = [asset()], keep = KEEP, info = null } = {}) {
	const { fields, problem } = readForm({ ...FORM, ...given });
	return problem ?? refuseOffer(fields, { bid: bidOf(rate, fields.earnPpm), before, primary: { assets, coins: { keep } }, asset: about, bounds: boundsOf(info) });
}

test('a form reads as it is written, or not at all', () => {
	assert.deepEqual(readForm({ ...FORM, largest: '200,000', most: ' 1,000,000 ', earn: '1.25' }), {
		fields: { assetId: ASSET, worth: { dollars: '1' }, earnPpm: 12500, largestSats: 200000, mostSats: 1000000 }, problem: null
	});
	assert.deepEqual(readForm({ ...FORM, worth: { kind: 'usdt', amount: 'x' } }).fields.worth, { token: 'usdt' });
	assert.deepEqual(readForm({ ...FORM, worth: { kind: 'sats', amount: '100.5' } }).fields.worth, { sats: '100.5' });
	const wrong = [
		['asset', { assetId: undefined }], ['asset', { assetId: ASSET.slice(1) }], ['asset', { assetId: ASSET.toUpperCase() }], ['asset', { assetId: [ASSET] }],
		['worth', { worth: undefined }], ['worth', { worth: { kind: 'euros', amount: '1' } }], ['worth', { worth: { kind: 'toString', amount: '1' } }], ['worth', { worth: { kind: 'dollars', amount: '' } }],
		['worth', { worth: { kind: 'dollars', amount: '1.000' } }], ['worth', { worth: { kind: 'dollars', amount: '1,5' } }], ['worth', { worth: { kind: 'dollars', amount: '0' } }], ['worth', { worth: { kind: 'dollars', amount: 1 } }],
		...['', '0', '0.49', '10.01', '1,5', '1.234', '1%', '-1', 1, null].map((earn) => ['earn', { earn }]),
		...['', '200.000', '200,00', '1,5', '2e5', '-200000', '0200000', '200 000', 200000, '99999999999999999999'].map((largest) => ['largest', { largest }]),
		...['', '400.000', '40,0000', '1.5', '99999999999999999999', undefined].map((most) => ['most', { most }])
	];
	for (const [field, given] of wrong) assert.equal(readForm({ ...FORM, ...given }).problem?.field, field, JSON.stringify(given));
	assert.equal(readForm({ ...FORM, largest: '1,5' }).problem.message, 'Type whole sats, such as 200000 or 200,000.');
	assert.equal(readForm({ ...FORM, earn: '0.4' }).problem.message, 'Type a percentage from 0.5 to 10, such as 1 or 1.25.');
	assert.deepEqual(readForm({}).problem.field, 'asset');
});

test('an offer that could lock a wallet in, cost money by itself or not be kept is refused, and the sentence says what is missing', () => {
	assert.equal(refused({}), null);
	const day = 'A full one holds up to one and a half times what it changed, and all of that has to fit into one day, or it could not change back.';
	const wallets = (units) => [asset({ wallets: [{ units: '9900' }, { units }] })];
	const before = { assetId: ASSET, largestSats: 200000 };
	const cases = [
		[{ most: '329999' }, {}, 'MOST_LOW', 'most', `The most a day has to be at least 330,000 sats for a wallet of 200,000. ${day}`],
		[{ earn: '0.7', largest: '100000' }, {}, 'EARN_LOW', 'earn', 'Earn at least 0.71%. With less, a payment of 50,000 sats that comes in two parts costs you money.'],
		[{ earn: '0.7', largest: '100001' }, {}, 'EARN_LOW', 'earn', 'Earn at least 0.71%. With less, a payment of 50,000 sats that comes in two parts costs you money.'],
		[{ largest: '99999' }, {}, 'BAD_LARGEST', 'largest', 'The largest wallet can have from 100,000 to 1,000,000,000 sats.'],
		[{ largest: '1000000001', most: '9000000000' }, {}, 'BAD_LARGEST', 'largest', 'The largest wallet can have from 100,000 to 1,000,000,000 sats.'],
		[{ largest: '300000', most: '600000' }, { info: { limits: { leastSats: 150000, mostSats: 200000 } } }, 'BAD_LARGEST', 'largest', 'The largest wallet can have from 150,000 to 200,000 sats.'],
		[{ largest: '400000', most: '800000' }, {}, 'BITCOIN_KEPT_SMALL', 'largest', 'It keeps its bitcoin for wallets of 200,000 sats. Change that first, under "Add bitcoin".'],
		[{}, { keep: null }, 'NO_BITCOIN_KEPT', 'largest', 'It is not said yet for how many wallets it keeps bitcoin. Change that first, under "Add bitcoin".'],
		[{}, { keep: { ...KEEP, enoughFor: 0, missingSats: 26000 } }, 'NO_BITCOIN', null, 'It has bitcoin for no wallet yet. Add 26,000 sats.'],
		[{}, { keep: { ...KEEP, enoughFor: 0, reason: 'COINS_UNCONFIRMED' } }, 'NO_BITCOIN', null, 'It has bitcoin for no wallet yet. The bitcoin that came in waits for its block. After that it is split into coins of the right size.'],
		[{}, { keep: { ...KEEP, enoughFor: null } }, 'NO_BITCOIN', null, 'It has bitcoin for no wallet yet. Look again in a minute.'],
		[{}, { assets: [asset({ units: { inChannels: '0', switchable: '19800' } })] }, 'UNITS_SHORT', null, 'Not enough "USDX" for a wallet of 200,000 sats. Add 99.00.'],
		[{}, { assets: [asset({ units: { inChannels: '0', switchable: '29699' } })] }, 'UNITS_SHORT', null, 'Not enough "USDX" for a wallet of 200,000 sats. Add 0.01.'],
		[{}, { assets: [asset({ units: { switchable: null } })] }, 'UNREAD', null, 'What it has of the asset cannot be read now. Try again in a minute.'],
		[{}, { assets: [asset({ wallets: null })] }, 'UNREAD', null, 'What the wallets behind it hold cannot be read now. Try again in a minute.'],
		[{}, { assets: wallets('36001'), before }, 'MOST_LOW', 'most', 'A wallet behind it has 360.01 "USDX" in its channel. The most a day has to be at least 400,012 sats, or it could not change back.'],
		[{}, { rate: '0.0001' }, 'UNITS_TOO_LARGE', 'worth', 'At this price 200,000 sats do not buy the smallest unit.'],
		[{}, { rate: '5' + '0'.repeat(22) }, 'TOO_MANY_UNITS', 'most', 'That is more units than an offer can hold.']
	];
	for (const [given, options, code, field, message] of cases) assert.deepEqual(refused(given, options), { code, field, message }, code);
	assert.equal(refused({}, { assets: [asset({ units: { switchable: '29700' } })] }), null, 'as many as a switch takes are enough');
	assert.equal(refused({}, { assets: wallets('35999'), before }), null, 'and one that still fits');
	assert.equal(refused({ largest: '300000', most: '600000' }, { keep: { ...KEEP, sats: 300000 }, info: { limits: null } }), null, 'without a bound of the module, that of this app holds');
	assert.deepEqual(boundsOf({ limits: { leastSats: 1, mostSats: 2e12 } }), { leastSats: 100000, mostSats: 1000000000 }, 'a module can only make them narrower');
	assert.deepEqual(Object.keys(MAKES_ON), ['regtest', 'mainnet'], 'and nothing here opens another network');
});

test('with wallets behind it an offer goes on, also when it lacks what a new wallet would take', () => {
	const before = { assetId: ASSET, largestSats: 200000 };
	const short = { keep: null, assets: [asset({ units: { switchable: '0' }, wallets: [{ units: '29700' }] })] };
	for (const given of [{}, { largest: '150000' }, { most: '1000000' }, { earn: '2' }]) assert.equal(refused(given, { ...short, before }), null, JSON.stringify(given));
	assert.equal(refused({ largest: '200001' }, { ...short, before }).code, 'NO_BITCOIN_KEPT', 'but not for a larger one');
	assert.equal(refused({}, { ...short, before: { assetId: OTHER, largestSats: 200000 } }).code, 'NO_BITCOIN_KEPT');
});

test('another asset waits until nobody has anything of the first', () => {
	const out = (more) => [asset(), { ...asset(more), assetId: OTHER, unit: { ticker: null, name: 'Old one' } }];
	const some = { units: '1', sats: 1 };
	const held = 'A wallet still holds "Old one". You can offer another asset when every wallet has changed back or closed its channel.';
	assert.equal(refused({}, { assets: out({}) }), null);
	for (const more of [{ wallets: [{ units: '0' }] }, { wallets: null }, { units: { inChannels: '1' } }, { underWay: { out: some, in: none } }, { underWay: { out: none, in: some } }, { underWay: null }, { quoted: { out: '1', in: '0' } }, { quoted: null }])
		assert.deepEqual(refused({}, { assets: out(more) }), { code: 'OTHER_ASSET', field: 'asset', message: held }, JSON.stringify(more));
	assert.equal(refused({ most: '1' }, { assets: out({ wallets: null }) }).code, 'OTHER_ASSET', 'whatever else is wrong');
});
