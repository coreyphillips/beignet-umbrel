import test from 'node:test';
import assert from 'node:assert/strict';
import { paletteEntries, readPayment } from './palette.js';

const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const wallet = (id, name, more = {}) => ({ id, name, network: 'mainnet', status: 'running', ...more });
const WALLETS = [
	wallet('a', 'Main'),
	wallet('b', 'Savings', { onchainOnly: true }),
	wallet('c', 'Stopped', { status: 'stopped' }),
	wallet('d', 'Playground', { network: 'testnet' })
];
const labels = (groups) => groups.flatMap((g) => g.entries.map((e) => e.label));

test('an address is something to pay, and a word is not', () => {
	assert.deepEqual(readPayment(` ${ADDR} `), { kind: 'onchain', label: 'Bitcoin address', text: ADDR });
	assert.equal(readPayment('savings'), null);
	assert.equal(readPayment('logs'), null);
	assert.equal(readPayment(''), null);
});

test('a long string that is a broken payment says so, and a sentence is left alone', () => {
	const broken = readPayment(`${ADDR.slice(0, -1)}5`);
	assert.ok(broken?.refusal, 'the parser has a reason');
	assert.equal(readPayment('where do I find the channel I opened last week'), null);
});

test('a payment is offered from the open wallet first, and never from a stopped one', () => {
	const groups = paletteEntries({ text: ADDR, payment: readPayment(ADDR), wallets: WALLETS, here: 'b' });
	assert.equal(groups.length, 1);
	assert.deepEqual(labels(groups), ['Pay from Savings', 'Pay from Main', 'Pay from Playground']);
	assert.deepEqual(groups[0].entries[0].state, { pay: ADDR });
	assert.equal(groups[0].entries[0].to, '/w/b/send');
	assert.equal(groups[0].entries[2].note, 'testnet');
});

test('an asset address goes to the Assets tab', () => {
	const groups = paletteEntries({ payment: { kind: 'tap', label: 'x', text: 'tapbc1x' }, wallets: WALLETS, here: 'a' });
	assert.equal(groups[0].entries[0].to, '/w/a/assets?view=send');
});

test('the places of the open wallet leave out Lightning when it has none', () => {
	const main = labels(paletteEntries({ text: '', wallets: WALLETS, here: 'a' }));
	const savings = labels(paletteEntries({ text: '', wallets: WALLETS, here: 'b' }));
	assert.ok(main.includes('Channels'));
	assert.ok(!savings.includes('Channels') && !savings.includes('Peers') && !savings.includes('Offers'));
	assert.ok(savings.includes('Activity'));
	// A wallet that is not running has nothing to open.
	assert.ok(!labels(paletteEntries({ text: '', wallets: WALLETS, here: 'c' })).includes('Activity'));
});

test('words narrow it, also by what an entry is besides its name', () => {
	assert.deepEqual(labels(paletteEntries({ text: 'seed', wallets: WALLETS })), ['Import a wallet']);
	assert.deepEqual(labels(paletteEntries({ text: 'testnet', wallets: WALLETS })), ['Playground']);
	assert.deepEqual(paletteEntries({ text: 'zzz', wallets: WALLETS }), []);
});

test('the background is found by the words people use for it', () => {
	for (const text of ['background', 'wallpaper'])
		assert.ok(labels(paletteEntries({ text, wallets: WALLETS })).includes('Change background'), text);
});
