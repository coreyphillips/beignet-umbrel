/**
 * Run with: npm test (from manager/ui).
 *
 * An asset exchange on a network that limits how much may be at stake, on its
 * dialog: the wallets that it sells to, by name, the asset that it can sell,
 * and how much one wallet has to have to change.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { click, render, settle, type } from '../../test/render.mjs';
import { manager } from '../api.js';
import { ToastProvider } from './Toast.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';

const [ID, OTHER] = ['ab', 'cd'].map((two) => two.repeat(32));
const [ANNA, BEN] = ['11', '22'].map((two) => '02' + two.repeat(32));
const LIMITS = { leastSats: 100000, mostSats: 1000000, walletsSats: 5000000, assets: 1, mintedSince: { height: 978493, time: 1796229686000 } };
const NONE = { state: 'none', wallet: null, runs: false, sats: null, here: null, there: null, txid: null, note: null, half: null, even: null };
const EMPTY = { bitcoin: { freeSats: 0, comingSats: 0, keeps: true, keep: null }, units: [], waiting: [] };
const USDX = { assetId: ID, name: 'USDX', decimals: 2, asked: true, pieces: ['50000'], worn: 0, coming: '0', onChain: '50000', inChannels: '0' };
const STOCK = { ...EMPTY, bitcoin: { ...EMPTY.bitcoin, freeSats: 900000 }, units: [USDX] };
const UNNAMED = { code: 'WALLET_NOT_NAMED', message: 'None yet, so no wallet can change to an asset.', press: 'named', first: false };
const READY = { id: 'one', name: 'Asset exchange', network: 'mainnet', electrum: { host: '10.0.0.2', port: 50001, tls: false }, phrasePending: false, createdAt: '2026-12-29T00:00:00.000Z', wanted: true,
	running: true, ready: true, reason: null, trading: { state: 'none' }, offer: null, form: { assetId: null, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '1000000', most: '2000000' }, price: null, today: null,
	link: null, linkProblem: null, limits: LIMITS, named: [], wallets: [], warnings: [UNNAMED], stock: STOCK, channel: NONE };
const NAMED = [{ nodeId: ANNA, name: 'Anna' }, { nodeId: BEN, name: null }];
const refusal = (code, message) => Object.assign(new Error(message), { code, status: 409 });

/** The dialog over an app that answers `state`, and everything that it was asked for. */
async function open(t, more = {}) {
	const before = { ...manager };
	const app = { state: { ...READY, ...more }, asked: [], refuses: null, held: [], next: {} };
	const change = (name) => async (id, ...given) => {
		app.asked.push([name, ...given]);
		if (app.refuses) throw app.refuses;
		return (app.state = { ...app.state, ...app.next });
	};
	Object.assign(manager, {
		assetExchange: async () => ({ ...app.state }),
		assetExchangeAssets: async () => ({ assets: app.held }),
		assetExchangeUnitAddresses: change('units'),
		assetExchangeOfferNumbers: async () => ({ problem: null, numbers: { units: '99000', dayUnits: '198000', earnSats: 10000, unitSats: '1000', there: 2, back: 1, spareSats: 500000, fallPercent: 25, name: 'USDX', decimals: 2 },
			price: { dollars: '100000', typed: false, from: ['Kraken'], ageMs: 0 }, far: null, risks: null, revision: 0 }),
		nameAssetExchangeWallet: change('name'),
		dropAssetExchangeWallet: change('drop'),
		assetExchangeChannelOffers: async (_, sats) => ({ sats, halfSats: sats / 2, wallets: [{ id: 'hub', name: 'Hub', provider: false, freeSats: 9000000, feeSats: 400, satsPerVbyte: 2, keepsSats: 9000000 - sats - 400, problem: null }] })
	});
	const r = await render(ToastProvider, { children: createElement(AssetExchangeModal, { id: 'one', network: 'mainnet', config: {}, onClose: () => {} }) });
	t.after(async () => {
		await r.unmount();
		Object.assign(manager, before);
	});
	await settle(10);
	const buttons = (label) => r.$$('button').filter((b) => b.textContent.trim() === label);
	const field = (id) => r.$(`[data-testid="${id}"]`);
	return { ...r, app, field, buttons,
		rows: (id) => r.$$(`[data-testid="${id}"]`).map((one) => one.textContent.replace(/\s+/g, ' ')),
		says: (text) => assert.ok(r.text().includes(text), `"${text}" is not in: ${r.text()}`),
		silent: (text) => assert.ok(!r.text().includes(text), `"${text}" is in: ${r.text()}`),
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
		press: async (label, nth = 0) => {
			const button = buttons(label)[nth];
			assert.ok(button, `there is no button "${label}" in: ${r.text()}`);
			assert.equal(button.disabled, false, `"${label}" cannot be pressed`);
			await click(button);
			await settle(10);
		}
	};
}

test('the wallets that it sells to are one of the things to do, and one is named by its ID with a name', async (t) => {
	const page = await open(t, { stock: EMPTY });
	page.says('Five things to do, from the top: bitcoin, units, an offer, the wallets it sells to, a channel to the network.');
	const labels = page.$$('.detail-row').map((row) => row.firstElementChild.textContent);
	assert.deepEqual(labels.slice(0, 5), ['Bitcoin', 'Units', 'Offer', 'Wallets it sells to', 'Channel to the network'], 'in that order');
	page.says('None yet, so no wallet can change to an asset.');
	page.silent('One that you take off');
	await page.press('Name a wallet');
	page.says('It sells only to the wallets that you name. The wallet\'s own app shows its ID, with a button to copy it.');
	page.says('Only you see it.');
	assert.equal(page.buttons('Add it')[0].disabled, true, 'nothing is typed yet');
	await page.write('named-wallet', ANNA);
	assert.equal(page.buttons('Add it')[0].disabled, true, 'nor a name');
	await page.write('named-name', 'Anna');
	page.app.refuses = refusal('OWN_WALLET', 'That is the ID of this exchange. Use the one that the wallet\'s own app shows.');
	await page.press('Add it');
	page.says('That is the ID of this exchange.');
	assert.equal(page.field('named-wallet').value, ANNA, 'what was typed stays');
	page.app.refuses = null;
	page.app.next = { named: [NAMED[0]], warnings: [] };
	await page.press('Add it');
	assert.deepEqual(page.app.asked, [['name', { wallet: ANNA, name: 'Anna' }], ['name', { wallet: ANNA, name: 'Anna' }]]);
	assert.deepEqual(page.rows('exchange-named'), ['Anna 021111…111111 Take it off the list']);
	page.silent('None yet, so no wallet');
	page.says('One that you take off can no longer change to an asset. It can still pay, be paid and change back.');
	assert.ok(page.buttons('Name a wallet').length === 1, 'the next one is named in the same way');
	await page.press('Name a wallet');
	await page.press('Back');
	assert.deepEqual(page.rows('exchange-named').length, 1);
});

test('one is taken off the list with one press', async (t) => {
	const page = await open(t, { named: NAMED, warnings: [] });
	assert.deepEqual(page.rows('exchange-named'), ['Anna 021111…111111 Take it off the list', '022222…222222 Take it off the list']);
	page.app.refuses = refusal('LIST_UNREAD', 'Nothing was changed: the list cannot be read now. Try again in a minute.');
	await page.press('Take it off the list', 1);
	page.says('Nothing was changed: the list cannot be read now. Try again in a minute.');
	page.app.refuses = null;
	page.app.next = { named: [NAMED[0]] };
	await page.press('Take it off the list', 1);
	assert.deepEqual(page.app.asked, [['drop', BEN], ['drop', BEN]]);
	assert.equal(page.rows('exchange-named').length, 1);
});

const channel = (more) => ({ channelId: 'c', sats: 1000000, closing: false, asset: null, theirSats: 500000, ...more });
const wallet = (nodeId, more) => ({ nodeId, connected: true, channel: true, seenAt: Date.now(), name: null, named: true, channels: [channel()], ...more });

test('a wallet with a channel that is not on the list is told apart, and one press leads to naming it', async (t) => {
	const page = await open(t, { named: [NAMED[0]], warnings: [], wallets: [wallet(ANNA, { name: 'Anna' }), wallet(BEN, { named: false, channels: [channel({ theirSats: 5 })] }), wallet('02' + '99'.repeat(32), { named: false, channel: false, channels: [] })] });
	const [anna, ben, stranger] = page.rows('exchange-wallet');
	assert.equal(anna, 'Anna 021111…111111 connectedA channel of 1,000,000 sats.Close this channel');
	assert.equal(ben, '022222…222222 connectedA channel of 1,000,000 sats.Close this channelIt is not on your list, so it cannot change to an asset. It can still pay, be paid and change back. Add it to the list');
	assert.equal(stranger, '029999…999999 connected, without a channel', 'anybody can connect to it');
	await page.press('Add it to the list');
	assert.deepEqual([page.field('named-wallet').value, page.field('named-name').value], [BEN, '']);
	await page.write('named-name', 'Ben');
	page.app.next = { wallets: [wallet(BEN, { name: 'Ben' })] };
	await page.press('Add it');
	assert.deepEqual(page.app.asked, [['name', { wallet: BEN, name: 'Ben' }]]);
	assert.deepEqual(page.rows('exchange-wallet'), ['Ben 022222…222222 connectedA channel of 1,000,000 sats.Close this channel']);
});

test('one that has too little or too much on its side to change says so in its row', async (t) => {
	const page = await open(t, { named: NAMED, warnings: [], wallets: [wallet(ANNA, { channels: [channel({ theirSats: 60000 })] }), wallet(BEN, { channels: [channel({ sats: 1500000, theirSats: 1200000 })] })] });
	page.says('It has 60,000 sats on its side. A change to an asset takes at least 100,000, so it has to be paid first.');
	page.says('It has 1,200,000 sats on its side, and a part of that stays in the channel. One change takes at most 1,000,000, so it may have to pay some out first.');
});

test('which asset it can sell stands there before one is chosen, and one that it cannot is not asked for', async (t) => {
	const problem = '"OLD" was issued before December 2, 2026, so this exchange cannot sell it. Choose another one.';
	const held = (assetId, name, more) => ({ assetId, name, decimals: 2, units: '100000', wallets: ['Hub'], problem: null, ...more });
	const page = await open(t, { stock: EMPTY });
	page.app.held = [held(OTHER, 'OLD', { problem }), held(ID, 'USDX')];
	await page.press('Add units');
	page.says('It can sell one asset here: one that was issued since December 2, 2026 and cannot be re-issued. Units of any other would stay in it.');
	assert.equal(page.field('exchange-asset').value, ID, 'one that it can sell comes first');
	await page.write('exchange-units', '300');
	assert.equal(page.buttons('Show the addresses')[0].disabled, false);
	await page.choose('exchange-asset', OTHER);
	page.says(problem);
	assert.equal(page.buttons('Show the addresses')[0].disabled, true);
	await page.press('Back');

	page.app.state = { ...page.app.state, stock: STOCK };
	await settle(3200);
	await page.press('Make an offer');
	await settle(350);
	page.says('It can sell one asset here: one that was issued since December 2, 2026 and cannot be re-issued.');
	page.silent('Units of any other would stay in it.');
	page.says('A wallet changes at once all that it has, but for a small part that stays in its channel: at least 100,000 and at most 1,000,000 sats.');
	page.says('Before a wallet changes, all of its channel has to fit into what is left of the most a day, also the part that does not change.');
	page.silent('cannot change at the same time');
	page.says("All wallets together can hold 5,000,000 sats' worth. After that none can change until another has changed back.");
	page.says('Where the network fee is more than a tenth of what a wallet changes, its owner has to agree to it first.');
});

test('the channel to the network can be as large as all wallets want it, also where theirs are limited', async (t) => {
	const keep = { wallets: 4, sats: 1000000, satPerVbyte: 2, needsSats: 4100000, missingSats: 0, enoughFor: 4, split: null, reason: null, waits: null };
	const page = await open(t, { named: NAMED, warnings: [], stock: { ...STOCK, bitcoin: { ...STOCK.bitcoin, keep } } });
	await page.press('Open one');
	assert.equal(page.field('exchange-channel-size').value, '8000000');
	page.says('From 100,000 sats. Twice what the wallets behind it have together is a good size.');
	assert.equal(page.buttons('Open the channel')[0].disabled, false);
});

test('a chain server that does not answer can be changed from its warning', async (t) => {
	const page = await open(t, { named: NAMED, warnings: [{ code: 'CHAIN_NO_ANSWER', press: 'server', first: true, message: `Since {{${Date.now()}}} its Electrum server has not answered, or has given too little to check a block.` }] });
	page.silent('{{');
	await page.press('Use another server');
	assert.ok(page.buttons('Use this server').length === 1);
});

test('where nothing is limited nothing of it is there', async (t) => {
	const page = await open(t, { limits: null, named: null, warnings: [], stock: EMPTY, wallets: [{ nodeId: ANNA, connected: true, channel: true, seenAt: 1, channels: [{ channelId: 'c', sats: 200000, closing: false, asset: null }] }] });
	page.says('Four things to do, from the top: bitcoin, units, an offer, a channel to the network.');
	for (const absent of ['Wallets it sells to', 'on your list', 'on its side']) page.silent(absent);
	assert.equal(page.buttons('Name a wallet').length, 0);
	await page.press('Add units');
	page.silent('It can sell one asset here');
});
