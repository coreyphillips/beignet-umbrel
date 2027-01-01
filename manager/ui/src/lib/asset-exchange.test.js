/**
 * Run with: npm test (from manager/ui).
 *
 * The sentences about what an asset exchange holds. Each figure in them is one
 * that the app gave, and what it did not give is said to be unknown.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assetAmount, bitcoinLines, channelLines, isEmpty, unitLines } from './asset-exchange.js';

const ID = 'ab'.repeat(32);
const NOTHING = { freeSats: 0, comingSats: 0, keeps: true, keep: null };
const KEEP = { wallets: 2, sats: 200000, satPerVbyte: 10, needsSats: 311234, missingSats: 0, enoughFor: 2, split: null, reason: null, waits: null, lastDay: { splits: 0, feeSats: 0 } };
const bitcoin = (keep, more) => bitcoinLines({ ...NOTHING, freeSats: 350000, keep: keep && { ...KEEP, ...keep }, ...more });

test('bitcoin is counted in wallets, and why more than enough can be too little is said', () => {
	assert.deepEqual(bitcoinLines(NOTHING), ['0 sats are free.', 'Say for how many wallets it has to be enough, and it keeps them in coins of the right size.']);
	assert.deepEqual(bitcoin({}), ['Bitcoin for 2 wallets of 200,000 sats.', '350,000 sats are free.']);
	assert.deepEqual(bitcoin({}, { freeSats: 307654 }), ['Bitcoin for 2 wallets of 200,000 sats.', '307,654 sats are free.'], 'what a split has cost is not missing afterwards');
	assert.deepEqual(bitcoin({ wallets: 1, enoughFor: 1 })[0], 'Bitcoin for 1 wallet of 200,000 sats.');
	assert.deepEqual(bitcoin({ missingSats: 5, enoughFor: 1 }, { freeSats: 311233 }), ['311,233 sats are free.'], 'what is missing is a warning of the app');
	const apart = 'That would be enough in one coin. It lies in smaller ones, and they are never joined.';
	assert.deepEqual(bitcoin({ missingSats: 5, enoughFor: 0 }, { freeSats: 311234 }), ['311,234 sats are free.', apart]);
	assert.deepEqual(bitcoin({ missingSats: 5, enoughFor: 0 }, { freeSats: 200000, comingSats: 111234 }), ['200,000 sats are free.', '111,234 sats more wait for their block.', apart]);
	for (const unknown of [[{ missingSats: 5, needsSats: null }], [{ missingSats: 5 }, { freeSats: null, comingSats: null }]]) assert.equal(bitcoin(...unknown).includes(apart), false);
	assert.deepEqual(bitcoin({ enoughFor: 1 }), ['Bitcoin for 1 of 2 wallets of 200,000 sats.', '350,000 sats are free.', 'They are split into coins of the right size next.']);
	assert.equal(bitcoin({ enoughFor: 1, waits: 'Fees are high now.' }).length, 3, 'or why not');
	assert.equal(bitcoin({ enoughFor: 1, missingSats: null }).length, 2, 'what is not known is not said');
	assert.deepEqual(bitcoin({ missingSats: null, enoughFor: null, needsSats: null }), ['For 2 wallets of 200,000 sats. Whether it is enough is not known now.', '350,000 sats are free.']);
	assert.deepEqual(bitcoin(null, { freeSats: null, comingSats: null })[0], 'What it has cannot be read now.');
	assert.equal(bitcoin({}, { comingSats: 5000 })[2], '5,000 sats more wait for their block.');
	assert.equal(bitcoin({}, { closingSats: 60000 })[2], '60,000 sats more are on their way back from channels that are closing. After a close by force that takes about a day.');
	for (const none of [0, null]) assert.equal(bitcoin({}, { closingSats: none }).length, 2);
	assert.equal(bitcoin({}, { closingSats: 60000, closingWaits: true })[3], 'Blocks cost much now, so what comes back from a close by force waits until they cost less.');
	// About a thousand sats lie under any piece. What a close by force has brought is more, and is not lost.
	assert.equal(bitcoin({}, { underUnits: { count: 6, sats: 192635 } })[2], '192,635 sats more lie under its units. They can be used again once a wallet takes those.');
	for (const usual of [{ count: 3, sats: 3000 }, { count: 0, sats: 0 }, null]) assert.equal(bitcoin({}, { underUnits: usual }).length, 2);
	assert.deepEqual(bitcoin(null, { keeps: false }), ['350,000 sats are free.', 'This version of the app does not keep them in coins of the right size.']);
});

test('a split under way says what it costs and how far it is, and what waits says why', () => {
	const split = (confirmations) => bitcoin({ split: { txid: ID, feeSats: 3580, at: 1, confirmations, needed: 6 } }).slice(2);
	assert.deepEqual(split(0), ['Making coins of the right size. That takes about an hour and costs 3,580 sats.',
		'It waits for its first block. If fees have risen since, that takes until they fall.']);
	assert.equal(split(2)[1], '2 of 6 blocks are there.');
	assert.equal(bitcoin({ waits: 'Fees are high now.' }).at(-1), 'Fees are high now.');
});

test('units are counted in pieces, without a word about what they are worth', () => {
	const none = { assetId: ID, name: 'BITA', decimals: 2, asked: true, pieces: [], worn: 0, coming: '0', onChain: '0', inChannels: '0' };
	const lines = (units, waiting = []) => unitLines({ units: units.map((one) => ({ ...none, ...one })), waiting });
	assert.deepEqual(lines([]), []);
	assert.deepEqual(lines([{}]), []);
	assert.deepEqual(lines([{ pieces: ['30002', '30001', '30000'] }]), ['3 pieces of BITA, between 300.00 and 300.02 each.']);
	assert.deepEqual(lines([{ pieces: ['30000', '30000'] }]), ['2 pieces of BITA, 300.00 each.']);
	assert.deepEqual(lines([{ pieces: ['30002', '30000'], decimals: null }]), ['2 pieces of BITA, between 30,000 and 30,002 smallest units each.']);
	assert.deepEqual(lines([{ pieces: ['30000'], worn: 1, inChannels: '500', coming: '7' }]), ['1 piece of BITA: 300.00 BITA.', '1 more piece of BITA went through too many hands for a switch.',
		'5.00 BITA are in channels with wallets.', '0.07 BITA are on their way to it.']);
	assert.deepEqual(unitLines({ units: [{ ...none, coming: '1200' }], waiting: [] }, true), ['12.00 BITA are on their way to it. They count once they have six blocks, in about an hour.'], 'by the rules of mainnet');
	assert.deepEqual(lines([{ pieces: null, coming: null, onChain: null, inChannels: null }]), ['What it has of BITA cannot be read now.']);
	assert.deepEqual(lines([{ asked: false, onChain: '50000', pieces: ['50000'] }]), ['Not asked for here: 500.00 BITA. It is kept, and nothing is traded with it.']);
	assert.deepEqual(lines([{ asked: false, onChain: null }]), ['Not asked for here: BITA. It is kept, and nothing is traded with it.']);
	assert.deepEqual(lines([], [{}]), ['One address waits for units.']);
	assert.deepEqual(lines([], [{}, {}]), ['2 addresses wait for units.']);
	assert.equal(assetAmount('9007199254740993', { assetId: ID, name: null, decimals: null }), '9,007,199,254,740,993 smallest units of ababab…ababab');
	assert.equal(assetAmount('5', { assetId: ID, name: 'sats', decimals: 0 }), '5 "sats" asset', 'a name that reads as bitcoin');
});

test('the way to the network says how it stands, and what of it is not known', () => {
	const base = { state: 'open', wallet: 'Hub', runs: true, sats: 800000, here: 400000, there: 400000, txid: ID, note: null, half: null, even: null };
	const lines = (more) => channelLines({ ...base, ...more });
	const due = { state: 'due', sats: 400000, to: 'exchange' };
	const empty = { sats: null, here: null, there: null, wallet: null };
	assert.deepEqual(lines({}), ['One of 800,000 sats with Hub: 400,000 sats on this side, 400,000 sats on the other.']);
	assert.deepEqual(lines({ ...empty, state: 'none' }), ['There is none yet.']);
	assert.deepEqual(lines({ ...empty, state: 'none', note: 'NOT_OPENED' }), ['The channel was not opened, and nothing was paid.']);
	assert.deepEqual(lines({ ...empty, state: 'none', note: 'CLOSED' }), ['It was closed.']);
	assert.deepEqual(lines({ ...empty, state: 'unknown' }), ['It cannot be read now.']);
	assert.deepEqual(lines({ ...empty, wallet: 'Hub', sats: 800000, state: 'asked', runs: false }), ['One of 800,000 sats is being opened by Hub.', 'That wallet does not run now, so whether it has opened it is not known.']);
	assert.deepEqual(lines({ state: 'opening', here: 0, half: due }), ['One of 800,000 sats, opened by Hub. It can be used once it has a few blocks, in about half an hour.', 'After that, 400,000 sats move to the exchange.']);
	assert.deepEqual(lines({ state: 'opening', runs: false, here: 0, half: due }), ['One of 800,000 sats, opened by Hub. It can be used once it has a few blocks and that wallet runs again.', 'After that, 400,000 sats move to the exchange.']);
	assert.deepEqual(lines({ here: 0, half: due })[1], 'Next, 400,000 sats move to the exchange.');
	assert.deepEqual(lines({ here: 0, half: { ...due, state: 'asked' } })[1], '400,000 sats are on their way to the exchange.');
	assert.deepEqual(lines({ here: 0, half: { ...due, state: 'stuck' } })[1], 'Half of it has not moved over yet.');
	assert.deepEqual(lines({ half: { state: 'stuck', sats: 300000, to: 'wallet' } })[1], '300,000 sats have not moved over yet.');
	assert.deepEqual(lines({ state: 'away' }), ['One of 800,000 sats with Hub. The two do not reach each other now.']);
	assert.deepEqual(lines({ state: 'away', runs: false, half: due }), ['One of 800,000 sats with Hub. The two do not reach each other now, because that wallet does not run.', 'Once they do, 400,000 sats move to the exchange.']);
	assert.deepEqual(lines({ state: 'closing' }), ['The one with Hub is being closed.']);
	assert.deepEqual(lines({ state: 'broken', wallet: null }), ['The one with a wallet that this app no longer has is broken and carries no payments. Close it on the page of that wallet.']);
});

test('nothing has come in until there is bitcoin, a unit or a channel, or one of them cannot be read', () => {
	const none = { bitcoin: { freeSats: 0, comingSats: 0 }, units: [], waiting: [{}] };
	const unit = { onChain: '0', coming: '0', inChannels: '0' };
	const empty = (stock, state = 'none') => isEmpty({ stock: stock && { ...none, ...stock }, channel: { state } });
	assert.equal(empty({}), true);
	assert.equal(empty({ units: [unit] }), true, 'asked for is not there');
	for (const some of [{ bitcoin: { freeSats: 1, comingSats: 0 } }, { bitcoin: { freeSats: 0, comingSats: 1 } }, { bitcoin: { freeSats: null, comingSats: null } },
		{ units: [{ ...unit, onChain: '1' }] }, { units: [{ ...unit, coming: '1' }] }, { units: [{ ...unit, inChannels: '1' }] }, { units: [{ ...unit, onChain: null }] }, null]) assert.equal(empty(some), false, JSON.stringify(some));
	for (const state of ['asked', 'opening', 'open', 'unknown']) assert.equal(empty({}, state), false, state);
});
