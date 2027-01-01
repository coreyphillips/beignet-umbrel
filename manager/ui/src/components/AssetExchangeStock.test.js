/**
 * Run with: npm test (from manager/ui).
 *
 * What comes into an asset exchange, on its dialog: bitcoin, units and the
 * channel to the network. What a press does and what it costs stand there
 * before it, and the press says to the app what stood there.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act } from 'react';
import { createRequire } from 'node:module';
import { click, render, settle, type } from '../../test/render.mjs';
import { manager } from '../api.js';
import { ToastProvider } from './Toast.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';

const { SUGGESTED } = createRequire(import.meta.url)('../../../server/exchange/limits.js');
const ID = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const SERVER = { host: '10.0.0.2', port: 60401, tls: false };
const KEEP = { wallets: 2, sats: 200000, satPerVbyte: 10, needsSats: 311234, missingSats: 0, enoughFor: 2, split: null, reason: null, waits: null, lastDay: { splits: 0, feeSats: 0 } };
const NONE = { state: 'none', wallet: null, runs: false, sats: null, here: null, there: null, txid: null, note: null, half: null, even: null };
const OPEN = { ...NONE, state: 'open', wallet: 'Hub', runs: true, sats: 800000, here: 400000, there: 400000 };
const stock = (bitcoin, more) => ({ bitcoin: { freeSats: 0, comingSats: 0, keeps: true, keep: null, ...bitcoin }, units: [], waiting: [], ...more });
const BITA = { assetId: ID, name: 'BITA', decimals: 2, asked: true, pieces: [], worn: 0, coming: '0', onChain: '0', inChannels: '0' };
const READY = { id: 'one', name: 'Asset exchange', network: 'regtest', electrum: SERVER, phrasePending: false, createdAt: '2026-12-29T00:00:00.000Z', wanted: true,
	running: true, ready: true, reason: null, link: null, linkProblem: null, wallets: [], warnings: [], stock: stock(), channel: NONE };
const short = (code, press, message = code) => ({ code, message, press });
const HUB = { id: 'hub', name: 'Hub', provider: true, freeSats: 2050000, heldSats: 0, mostSats: 2048725, satsPerVbyte: 5, feeSats: 875, keepsSats: 1249125, problem: null };
const BIG = { ...HUB, id: 'big', name: 'Big', provider: false, feeSats: 1275, keepsSats: 5 };
const SMALL = { ...HUB, id: 'small', name: 'Small', provider: false, feeSats: null, keepsSats: null, problem: 'It has 500 sats free. That is too little for a channel.' };
const ADDRESSES = ['one', 'two'].map((end) => 'tapbcrt1' + '0'.repeat(200) + end);
const refusal = (code, message) => Object.assign(new Error(message), { code, status: 409 });

/** The dialog over an app that answers `state`, and everything that it was asked for. */
async function open(t, more = {}) {
	const before = { ...manager };
	const app = { state: { ...READY, ...more }, asked: [], refuses: null, addresses: ['bcrt1qfirst', 'bcrt1qsecond'], offers: [SMALL, BIG, HUB], held: [],
		quote: { channelId: 'c1', feeSats: 760, paidBy: 'wallet', exchangeSats: 400000, walletSats: 399240 }, next: {} };
	const say = (name, answer) => async (...given) => {
		app.asked.push([name, ...given]);
		if (app.refuses) throw app.refuses;
		return answer(...given);
	};
	const change = (name) => say(name, () => (app.state = { ...app.state, ...app.next }));
	Object.assign(manager, {
		assetExchange: async () => {
			if (app.away) throw new Error('no answer');
			return { ...app.state };
		},
		assetExchangeWallets: change('wallets'),
		assetExchangeBitcoinAddress: say('address', () => ({ address: app.addresses[0] })),
		assetExchangeAssets: say('assets', () => ({ assets: app.held })),
		assetExchangeUnitAddresses: change('units'),
		forgetAssetExchangeUnitAddress: change('forget'),
		assetExchangeChannelOffers: say('offers', (id, sats) => ({ sats, halfSats: sats / 2, wallets: app.offers })),
		openAssetExchangeChannel: change('open'),
		evenAssetExchangeChannel: change('even'),
		assetExchangeChannelClosing: say('closing', () => app.quote),
		closeAssetExchangeChannel: change('close')
	});
	const r = await render(ToastProvider, { children: createElement(AssetExchangeModal, { id: 'one', network: 'regtest', config: {}, onClose: () => {} }) });
	t.after(async () => {
		await r.unmount();
		Object.assign(manager, before);
	});
	await settle(10);
	const button = (label) => r.$$('button').find((b) => b.textContent.trim() === label);
	const field = (id) => r.$(`[data-testid="${id}"]`);
	return { ...r, app, button, field,
		says: (text) => assert.ok(r.text().includes(text), `"${text}" is not in: ${r.text()}`),
		silent: (text) => assert.ok(!r.text().includes(text), `"${text}" is in: ${r.text()}`),
		asked: (name) => app.asked.filter(([what]) => what === name).map(([, ...given]) => given),
		write: async (id, text) => {
			await type(field(id), text);
			await settle(10);
		},
		choose: async (id, value) => {
			await act(async () => {
				field(id).value = value;
				field(id).dispatchEvent(new globalThis.window.Event('change', { bubbles: true }));
			});
			await settle(10);
		},
		press: async (label) => {
			assert.ok(button(label), `there is no button "${label}" in: ${r.text()}`);
			assert.equal(button(label).disabled, false, `"${label}" cannot be pressed`);
			await click(button(label));
			await settle(10);
		}
	};
}

test('it says what it is short of and what can be pressed for each, and of a new one what to do first', async (t) => {
	const page = await open(t, { warnings: [short('BITCOIN_MISSING', 'bitcoin', 'No coin.'), short('NO_UNITS', 'units', 'No units.'), short('NO_NETWORK_CHANNEL', 'channel', 'No way out.'), { code: 'X', message: 'Something else.' }] });
	const steps = 'Four things to do, from the top: bitcoin, units, an offer, a channel to the network.';
	const tones = () => ['BITCOIN_MISSING', 'NO_UNITS', 'NO_NETWORK_CHANNEL', 'X'].map((code) => page.$(`[data-code="${code}"]`).className);
	const first = () => ['Add bitcoin', 'Add units', 'Make an offer', 'Open one'].filter((label) => page.button(label).className.includes('primary'));
	page.says(steps);
	assert.deepEqual([tones(), first()], [['info-note', 'info-note', 'info-note', 'error-note'], ['Add bitcoin']], 'nothing is wrong yet');
	page.app.state = { ...page.app.state, stock: stock({ comingSats: 5 }) };
	await settle(3200);
	page.silent(steps);
	assert.deepEqual([tones(), first()], [Array(4).fill('error-note'), ['Add bitcoin', 'Add units', 'Make an offer', 'Open one']]);
	for (const text of ['There is none yet, so nothing is traded.', 'No coin.', 'No units.', 'No way out.', 'Something else.', 'There is none yet.']) page.says(text);
	assert.equal(page.text().split('No coin.').length, 2, 'each stands there once');
	for (const label of ['Add bitcoin', 'Add units', 'Open one']) assert.ok(page.button(label), label);
	for (const label of ['Even it out', 'Close it']) assert.equal(!!page.button(label), false, label);
	assert.deepEqual(page.app.asked, [], 'nothing is asked of it before a press');
});

test('before its words are confirmed, and while it is not ready, there is nothing to put in', async (t) => {
	const unsaid = { stock: null, channel: null, wallets: null, warnings: null };
	const page = await open(t, { ...unsaid, ready: false, reason: { code: 'STARTING', message: 'It is starting.', retrying: true } });
	for (const label of ['Add bitcoin', 'Add units', 'Open one']) assert.equal(!!page.button(label), false, label);
	const early = await open(t, { ...unsaid, phrasePending: true });
	assert.equal(!!early.button('Add bitcoin'), false);
});

test('for how many wallets comes first, then the address, which is another one after each payment', async (t) => {
	const page = await open(t);
	await page.press('Add bitcoin');
	assert.deepEqual(page.asked('address'), [], 'no address before that');
	page.silent('cannot send bitcoin out again');
	assert.equal(page.field('exchange-wallets').value, '2');
	for (const wrong of ['0', '11', '', '1.5', 'x']) {
		await page.write('exchange-wallets', wrong);
		assert.equal(page.button('Save').disabled, true, wrong);
	}
	await page.write('exchange-wallets', '3');
	await page.write('exchange-size', '99999');
	assert.equal(page.button('Save').disabled, true);
	await page.write('exchange-size', '250,000');
	page.app.next = { stock: stock({ keep: { ...KEEP, missingSats: 311234, enoughFor: 0 } }), warnings: [short('BITCOIN_MISSING', 'bitcoin', "Add 311,234 sats in one payment, at today's fees.")] };
	await page.press('Save');
	assert.deepEqual(page.asked('wallets'), [['one', { wallets: 3, sats: 250000 }]]);
	page.says("Add 311,234 sats in one payment, at today's fees.");
	page.says('bcrt1qfirst');
	page.says('This version of the app cannot send bitcoin out again. Only the words can.');
	page.app.addresses = ['bcrt1qsecond'];
	page.app.state = { ...page.app.state, stock: stock({ comingSats: 311234, keep: KEEP }), warnings: [] };
	await settle(3200);
	page.says('bcrt1qsecond');
	page.silent('bcrt1qfirst');
	page.says('311,234 sats more wait for their block.');
	assert.equal(page.asked('address').length, 2);
});

test('the forms begin with two wallets of the suggested size, and with a channel to the network for both', async (t) => {
	const page = await open(t);
	await page.press('Add bitcoin');
	assert.deepEqual(['exchange-wallets', 'exchange-size'].map((id) => page.field(id).value), ['2', String(SUGGESTED.walletSats)]);
	await page.press('Back');
	await page.press('Open one');
	const size = Number(page.field('exchange-channel-size').value);
	assert.deepEqual([SUGGESTED.walletSats, size], [1000000, 2 * 2 * SUGGESTED.walletSats], 'twice all wallets, as it is once their number is saved');
});

test('a comma between other than thousands is no whole number, in every field that takes one', async (t) => {
	const page = await open(t, { stock: stock({ keep: KEEP }) });
	page.app.held = [{ assetId: OTHER, name: 'Bit B', decimals: 2, units: '100000', wallets: ['Hub'] }];
	await page.press('Add bitcoin');
	for (const [id, wrong] of [['exchange-wallets', '1,0'], ['exchange-size', '2500,00']]) {
		const { value } = page.field(id);
		await page.write(id, wrong);
		assert.equal(page.button('Save').disabled, true, wrong);
		await page.write(id, value);
		assert.equal(page.button('Save').disabled, false, value);
	}
	await page.press('Back');
	await page.press('Add units');
	await page.write('exchange-units', '300');
	assert.equal(page.button('Show the addresses').disabled, false);
	await page.write('exchange-pieces', '1,5');
	assert.equal(page.button('Show the addresses').disabled, true, 'one and a half is not fifteen');
	await page.press('Back');
	await page.press('Open one');
	const asked = page.asked('offers').length;
	await page.write('exchange-channel-size', '9000,00');
	assert.deepEqual([page.asked('offers').length, page.button('Open the channel').disabled], [asked, true]);
	await page.write('exchange-channel-size', '900,000');
	assert.equal(page.asked('offers').at(-1)[1], 900000);
});

test('where the exchange does not keep the coins, the page says so and still gives an address', async (t) => {
	const page = await open(t, { stock: stock({ keeps: false }) });
	page.says('This version of the app does not keep them in coins of the right size.');
	await page.press('Add bitcoin');
	page.says('bcrt1qfirst');
	assert.equal(!!page.field('exchange-wallets'), false);
	await page.press('Back');
	assert.ok(page.button('Add units'));
});

test('units are asked for by piece, of an asset that a wallet here holds or by its whole ID', async (t) => {
	const page = await open(t, { stock: stock({ keep: KEEP }) });
	page.app.held = [{ assetId: OTHER, name: 'Bit B', decimals: 2, units: '100000', wallets: ['Hub', 'Small'] }];
	await page.press('Add units');
	page.says("Units leave this exchange only when a wallet buys them, and they are gone with this Umbrel's disk.");
	page.says('There are 1,000.00 Bit B in Hub, Small.');
	assert.equal(page.field('exchange-pieces').value, '3', 'one for each wallet and one to spare');
	assert.equal(page.button('Show the addresses').disabled, true);
	await page.write('exchange-units', '300');
	page.app.next = { stock: stock({ keep: KEEP }, { units: [{ ...BITA, assetId: OTHER }], waiting: [{ assetId: OTHER, units: '30000', address: ADDRESSES[0], at: 1 }, { assetId: OTHER, units: '30001', address: ADDRESSES[1], at: 1 }] }) };
	await page.press('Show the addresses');
	assert.deepEqual(page.asked('units'), [['one', { assetId: OTHER, units: '30000', pieces: 3 }]]);
	for (const text of ['300.00 BITA', '300.01 BITA', 'tapbcr…000one', 'tapbcr…000two', 'Send to each address once.', 'Units that are sent to it once the exchange is removed are lost.']) page.says(text);
	assert.equal(page.field('exchange-pieces').value, '1', 'two are on their way');
	await page.choose('exchange-asset', 'other');
	page.says('In the smallest unit of the asset');
	await page.write('exchange-units', '7');
	await page.write('exchange-asset-id', ID.slice(1));
	assert.equal(page.button('Show the addresses').disabled, true);
	await page.write('exchange-asset-id', ` ${ID.toUpperCase()} `);
	page.app.refuses = refusal('COLLECTIBLE', 'That is a collectible.');
	await page.press('Show the addresses');
	assert.deepEqual(page.asked('units')[1], ['one', { assetId: ID, units: '7', pieces: 3 }]);
	page.says('That is a collectible.');
	page.app.refuses = null;
	await page.press('Take it off the list');
	assert.deepEqual(page.asked('forget'), [['one', ADDRESSES[0]]]);
});

test('the press that opens the channel says who pays what, what it keeps, what moves and who can see it', async (t) => {
	const page = await open(t, { stock: stock({ keep: KEEP }) });
	await page.press('Open one');
	assert.equal(page.field('exchange-channel-size').value, '800000', 'twice all wallets');
	assert.equal(page.field('exchange-channel-wallet').value, 'hub', 'the one that serves others');
	assert.equal(page.field('exchange-channel-cost').textContent, 'Hub opens a channel of 800,000 sats with this exchange from its own bitcoin, and pays a network fee of 875 sats (5 sat/vB). Once it is open, half of it, 400,000 sats, moves to the exchange, so that payments can go both ways. That costs nothing. Everybody can see on the network that these two nodes belong together.');
	page.says('Hub keeps 1,249,125 sats free. It also opens channels for the wallets behind it out of them.');
	page.says('What has moved belongs to the exchange from then on. Only "Even it out" can bring some of it back. When the channel is closed, it stays in the exchange, which cannot send bitcoin out yet.');
	page.says('Small cannot. It has 500 sats free. That is too little for a channel.');
	await page.choose('exchange-channel-wallet', 'big');
	page.says('Big keeps 5 sats free.');
	page.silent('wallets behind it out of them');
	page.app.refuses = refusal('DEARER', 'It costs more now.');
	await page.press('Open the channel');
	page.says('It costs more now.');
	page.app.refuses = null;
	await page.write('exchange-channel-size', '900000');
	page.app.next = { channel: { ...NONE, state: 'asked', wallet: 'Big', runs: true, sats: 900000 } };
	await page.press('Open the channel');
	assert.deepEqual(page.asked('open'), [['one', { walletId: 'big', sats: 800000, satsPerVbyte: 5, feeSats: 1275 }], ['one', { walletId: 'big', sats: 900000, satsPerVbyte: 5, feeSats: 1275 }]]);
	page.says('One of 900,000 sats is being opened by Big.');
	for (const label of ['Open one', 'Open the channel', 'Close it']) assert.equal(!!page.button(label), false, label);
});

for (const [title, choose, pays] of [['the one that was chosen', 'big', 'big'], ['the one that stood there first', null, 'hub']]) {
	test(`the wallet that pays stays ${title}, also when it can no longer pay`, async (t) => {
		const { now } = Date;
		t.after(() => { Date.now = now; });
		const page = await open(t);
		await page.press('Open one');
		if (choose) await page.choose('exchange-channel-wallet', choose);
		assert.equal(page.field('exchange-channel-wallet').value, pays);
		const all = page.app.offers;
		page.app.offers = all.map((one) => (one.id === pays ? { ...one, feeSats: null, keepsSats: null, problem: 'It does not run.' } : one));
		Date.now = () => now() + 31000;
		await settle(3200);
		assert.deepEqual([page.field('exchange-channel-wallet').value, !!page.field('exchange-channel-cost'), page.button('Open the channel').disabled], ['', false, true]);
		page.says('Choose one');
		page.says(`${all.find(({ id }) => id === pays).name} cannot. It does not run.`);
		page.app.offers = all;
		Date.now = () => now() + 62000;
		await settle(3200);
		await page.press('Open the channel');
		assert.deepEqual(page.asked('open').map(([, { walletId }]) => walletId), [pays]);
	});
}

test('without a wallet that can, and for a size that is none, there is nothing to press', async (t) => {
	const page = await open(t);
	page.app.offers = [SMALL];
	await page.press('Open one');
	assert.equal(page.button('Open the channel').disabled, true);
	assert.equal(!!page.field('exchange-channel-cost'), false);
	const asked = page.asked('offers').length;
	await page.write('exchange-channel-size', '99999');
	assert.deepEqual([page.asked('offers').length, page.button('Open the channel').disabled], [asked, true]);
	page.app.offers = [HUB];
	page.app.refuses = refusal('NOT_READY', 'It is starting.');
	await page.write('exchange-channel-size', '100000');
	page.says('It is starting.');
	assert.equal(page.button('Open the channel').disabled, true);
});

test('evening it out says how much goes where, and moves that', async (t) => {
	for (const [even, text, more] of [
		[{ sats: 300000, to: 'exchange' }, '300,000 sats move from Hub to the exchange over the channel between them, so that each side has half of it. That costs nothing.', 'What has moved belongs to the exchange from then on.'],
		[{ sats: 300000, to: 'wallet' }, '300,000 sats move from the exchange to Hub over the channel between them, so that each side has half of it. That costs nothing.', 'They belong to Hub from then on.']
	]) {
		const page = await open(t, { channel: { ...OPEN, even }, warnings: [short('LOW', 'even', 'Payments out will soon fail.')] });
		page.says('Payments out will soon fail.');
		await page.press('Even it out');
		page.says(text);
		page.says(more);
		page.app.state = { ...page.app.state, channel: { ...OPEN, even: { sats: 5, to: 'wallet' } } };
		await settle(3200);
		page.says(text);
		page.app.next = { channel: OPEN, warnings: [] };
		await page.press('Even it out');
		assert.deepEqual(page.asked('even'), [['one', even]], 'what stood there');
		page.says('One of 800,000 sats with Hub: 400,000 sats on this side, 400,000 sats on the other.');
	}
});

test('closing the channel says what it costs, who pays it and what goes where', async (t) => {
	const page = await open(t, { channel: OPEN });
	await page.press('Close it');
	page.says('Closing it costs a network fee of about 760 sats, which Hub pays. Hub gets about 399,240 sats back.400,000 sats go to the exchange, which cannot send bitcoin out yet.');
	page.app.next = { channel: { ...NONE, note: 'CLOSED' } };
	await page.press('Close the channel');
	assert.deepEqual(page.asked('close'), [['one', { channelId: 'c1', feeSats: 760, paidBy: 'wallet' }]]);
	page.says('It was closed.');
	assert.ok(page.button('Open one'));
	const other = await open(t, { channel: OPEN });
	other.app.quote = { channelId: 'c1', feeSats: 760, paidBy: 'exchange', exchangeSats: 399240, walletSats: 400000 };
	await other.press('Close it');
	other.says('Closing it costs a network fee of about 760 sats, which the exchange pays. Hub gets 400,000 sats back.About 399,240 sats go to the exchange');
});

test('a price that has stood there for half a minute is asked for anew', async (t) => {
	const { now } = Date;
	t.after(() => { Date.now = now; });
	const later = () => { const before = Date.now; Date.now = () => before() + 31000; };
	const page = await open(t);
	await page.press('Open one');
	await settle(3200);
	assert.equal(page.asked('offers').length, 1);
	page.app.offers = [{ ...HUB, satsPerVbyte: 6, feeSats: 1050 }];
	later();
	await settle(3200);
	page.says('a network fee of 1,050 sats (6 sat/vB)');
	page.app.refuses = refusal('NOT_READY', 'It is starting.');
	later();
	await settle(3200);
	assert.equal(page.button('Open the channel').disabled, true, 'what cannot be asked is not pressed');
	const closing = await open(t, { channel: OPEN });
	await closing.press('Close it');
	closing.app.quote = { ...closing.app.quote, feeSats: 900 };
	later();
	await settle(3200);
	closing.says('a network fee of about 900 sats');
	assert.deepEqual([page, closing].map(({ asked }) => asked('address').length), [0, 0]);
});

test('a minute after the last answer no figure stands there any more', async (t) => {
	const page = await open(t, { channel: OPEN, stock: stock({ freeSats: 350000 }) });
	page.app.away = true;
	await settle(3200);
	page.says('350,000 sats are free.');
	page.says('The app does not answer. What stands here can be old.');
	const { now } = Date;
	t.after(() => { Date.now = now; });
	Date.now = () => now() + 61000;
	await settle(3200);
	page.silent('350,000 sats');
	page.silent('800,000 sats');
	assert.equal(!!page.button('Add bitcoin'), false);
});
