/**
 * Run with: npm test (from manager/ui).
 *
 * An asset exchange that trades, on its dialog: what is typed and what that
 * comes to before the press, the price, the two stops, the warnings with what
 * ends each, and the wallets behind it with the end of their channels.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { click, render, settle, type } from '../../test/render.mjs';
import { manager } from '../api.js';
import { ToastProvider } from './Toast.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';

const ID = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const [ANNA, BEN] = ['11', '22'].map((two) => '02' + two.repeat(32));
const NONE = { state: 'none', wallet: null, runs: false, sats: null, here: null, there: null, txid: null, note: null, half: null, even: null };
const USDX = { assetId: ID, name: 'USDX', decimals: 2 };
const STOCK = { bitcoin: { freeSats: 900000, comingSats: 0, keeps: true, keep: { wallets: 2, sats: 200000, satPerVbyte: 10, needsSats: 1, missingSats: 0, enoughFor: 2, split: null, reason: null, waits: null, lastDay: null } },
	units: [{ ...USDX, asked: true, pieces: ['50000'], worn: 0, coming: '0', onChain: '50000', inChannels: '0' }], waiting: [] };
const SUGGESTED = { assetId: null, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '200000', most: '400000' };
const FORM = { ...SUGGESTED, assetId: ID };
const OFFER = { ...USDX, worth: { dollars: '1' }, earn: '1', largestSats: 200000, mostSats: 400000, selling: true, revision: 3, counts: true, missing: null };
const PRICE = { why: null, price: '100000', market: 'usd', typed: false, typedAt: null, until: null, ageMs: 4000, from: ['Kraken', 'Coinbase', 'Bitfinex'], waits: null, last: null, waitsUntil: null, fault: null,
	sources: [{ name: 'Kraken', price: '100000.5', error: null }, { name: 'Coinbase', price: '100000', error: null }, { name: 'Bitfinex', price: null, error: { code: 'slow' } }] };
const side = (used, usedSats, leftSats, quoted = '0') => ({ used, left: '1', usedSats, leftSats, quoted });
const TODAY = { endsAt: Date.now() + 3600000, out: side('19800', 200000, 200000), in: side('0', 0, 400000) };
const NUMBERS = { units: '19800', dayUnits: '39600', earnSats: 2000, unitSats: '1000', there: 2, back: 1, spareSats: 100000, fallPercent: 25, name: 'USDX', decimals: 2 };
/** What a wrong number costs in a day, with a most of 400,000 sats. */
const RISKS = { wrongSats: 40000, hardSats: 440000, worthSats: 44445, twiceSats: 400000, tenfoldSats: 3600000 };
const SAID = { problem: null, numbers: NUMBERS, price: { dollars: '100000', typed: false, from: ['Kraken'], ageMs: 0 }, far: null, risks: RISKS, revision: 3 };
const NEW = { id: 'one', name: 'Asset exchange', network: 'regtest', electrum: { host: '10.0.0.2', port: 60401, tls: false }, phrasePending: false, createdAt: '2026-12-29T00:00:00.000Z', wanted: true,
	running: true, ready: true, reason: null, trading: { state: 'none' }, offer: null, form: SUGGESTED, price: null, today: null, link: null, linkProblem: null, wallets: [], warnings: [], stock: STOCK, channel: NONE };
const TRADES = { ...NEW, trading: { state: 'trades' }, offer: OFFER, form: FORM, price: PRICE, today: TODAY };
const refusal = (code, message) => Object.assign(new Error(message), { code, status: 409 });

/** The dialog over an app that answers `state`, and everything that it was asked for. */
async function open(t, state = TRADES) {
	const before = { ...manager };
	const app = { state, asked: [], refuses: {}, says: SAID, compared: { dollars: '99000', compared: { dollars: '100000', ageMs: 0, lower: true, percent: '1', far: false }, risks: SAID.risks, revision: 3 }, next: {}, waits: {},
		closing: { channelId: 'c-anna', nodeId: ANNA, connected: true, auxiliary: true, asset: { ...USDX, units: '29700', own: '9900' },
			together: { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1000 }, force: { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1900 } } };
	const say = (name, answer) => async (...given) => {
		app.asked.push([name, ...given.slice(1)]);
		await app.waits[name];
		if (app.refuses[name]) throw app.refuses[name];
		return answer(...given);
	};
	const change = (name) => say(name, () => (app.state = { ...app.state, ...(typeof app.next === 'function' ? app.next(name) : app.next) }));
	Object.assign(manager, {
		assetExchange: async () => {
			if (app.away) throw new Error('no answer');
			return { ...app.state };
		},
		assetExchangeOfferNumbers: say('numbers', () => app.says),
		setAssetExchangeOffer: change('offer'),
		raiseAssetExchangeOffer: change('raise'),
		assetExchangeTypedPrice: say('typed', () => app.compared),
		setAssetExchangePrice: change('price'),
		assetExchangeSelling: change('selling'),
		stopAssetExchangeTrading: change('stop'),
		startAssetExchangeTrading: change('start'),
		stopAssetExchange: change('off'),
		assetExchangeWalletClosing: say('closing', () => app.closing),
		closeAssetExchangeWalletChannel: change('close')
	});
	const r = await render(ToastProvider, { children: createElement(AssetExchangeModal, { id: 'one', network: 'regtest', config: {}, onClose: () => {} }) });
	t.after(async () => {
		await r.unmount();
		Object.assign(manager, before);
	});
	await settle(10);
	const button = (label) => r.$$('button').find((b) => b.textContent.trim() === label);
	const field = (id) => r.$(`[data-testid="${id}"]`);
	const choose = async (id, value) => {
		await act(async () => {
			field(id).value = value;
			field(id).dispatchEvent(new globalThis.window.Event('change', { bubbles: true }));
		});
		await settle(350);
	};
	return { ...r, app, button, field, choose,
		has: (label) => !!button(label),
		can: (label) => button(label)?.disabled === false,
		says: (text) => assert.ok(r.text().includes(text), `"${text}" is not in: ${r.text()}`),
		silent: (text) => assert.ok(!r.text().includes(text), `"${text}" is in: ${r.text()}`),
		line: () => (field('exchange-trading')?.textContent ?? '').replace(/\s/g, ' '),
		asked: (name) => app.asked.filter(([what]) => what === name).map(([, ...given]) => given),
		write: async (id, text) => {
			await type(field(id), text);
			await settle(350);
		},
		press: async (label) => {
			assert.ok(button(label), `there is no button "${label}" in: ${r.text()}`);
			assert.equal(button(label).disabled, false, `"${label}" cannot be pressed`);
			await click(button(label));
			await settle(10);
		}
	};
}

test('an offer is typed, what it comes to stands there before the press, and that is what is pressed', async (t) => {
	const page = await open(t, NEW);
	assert.equal(page.line(), 'Nothing is offered yet, so no wallet can change bitcoin into an asset.');
	for (const absent of ['Stop everything', 'Stop selling', 'Start again']) assert.equal(page.has(absent), false, absent);
	await page.press('Make an offer');
	await settle(350);
	page.says('Choose it by its whole ID. Anybody can give an asset any name.');
	assert.ok(page.$$('.mono').some((one) => one.textContent === ID), 'the one that is here, with its whole ID');
	assert.deepEqual(['offer-amount', 'offer-earn', 'offer-largest', 'offer-most'].map((id) => page.field(id).value), ['1', '1', '200000', '400000']);
	assert.deepEqual(page.asked('numbers'), [[FORM]]);
	page.says("If bitcoin's price is wrong by 10% for a day, that costs you up to 40,000 sats. However wrong it gets, the first day costs at most 440,000 sats on each side.");
	page.says('Nothing checks this number. Half of the real worth would cost you up to 400,000 sats a day, and a tenth of it up to 3,600,000 sats.');
	page.says('At 100,000 dollars for one bitcoin a wallet of 200,000 sats gets up to 198.00 USDX, and you earn about 2,000 sats. One USDX is worth 1,000 sats.');
	assert.equal(page.field('offer-means').open, true, 'one full wallet a day is the least');
	page.says('At this price 2 such wallets a day can change to USDX, and 1 can change back.');

	// Another number: until its answer is there, nothing can be pressed.
	let arrive;
	page.app.waits.numbers = new Promise((resolve) => { arrive = resolve; });
	page.app.says = { ...SAID, numbers: { ...NUMBERS, dayUnits: '79200', there: 4, back: 2, fallPercent: 62 }, risks: { ...RISKS, wrongSats: 80000, hardSats: 880000 } };
	assert.equal(page.can('Offer it'), true);
	await type(page.field('offer-most'), '800,000');
	assert.equal(page.can('Offer it'), false, 'what stands there is about the number before');
	await settle(350);
	assert.equal(page.can('Offer it'), false);
	arrive();
	await settle(10);
	assert.equal(page.can('Offer it'), true);
	page.says('that costs you up to 80,000 sats');
	assert.equal(page.field('offer-means').open, false, 'and now it is read by whoever wants to');
	page.app.next = { trading: { state: 'trades' }, offer: { ...OFFER, mostSats: 800000 }, form: FORM, price: PRICE, today: TODAY };
	await page.press('Offer it');
	assert.deepEqual(page.asked('offer'), [[{ ...FORM, most: '800,000', shown: { units: '19800', revision: 3 } }]]);
	assert.equal(page.line(), 'It trades: wallets can change bitcoin to USDX and back, and pay.');
	page.says('You earn 1%. The largest wallet is 200,000 sats, and the most a day 800,000 sats each way.');
});

test('what the app refuses stands there and cannot be pressed, and what was typed stays', async (t) => {
	const page = await open(t);
	await page.press('Change the offer');
	await settle(350);
	page.app.says = { ...SAID, problem: { code: 'BAD_EARN', field: 'earn', message: 'Type a percentage from 0.5 to 10, such as 1 or 1.25.' }, numbers: null };
	await page.write('offer-earn', '1,5');
	assert.equal(page.field('offer-problem').textContent, 'Type a percentage from 0.5 to 10, such as 1 or 1.25.');
	assert.equal(page.can('Offer it'), false);
	page.silent('a wallet of 200,000 sats gets');
	// The page asks the app how it is every few seconds, and that types nothing over.
	page.app.state = { ...page.app.state, form: { ...FORM, earn: '2' } };
	await settle(3100);
	assert.equal(page.field('offer-earn').value, '1,5');
	page.app.says = SAID;
	await page.write('offer-earn', '1.5');
	page.app.refuses.offer = refusal('CHANGED', 'The price or the offer has changed since these numbers were shown. Look at them again.');
	await page.press('Offer it');
	page.says('The price or the offer has changed since these numbers were shown. Look at them again.');
	assert.equal(page.field('offer-earn').value, '1.5');
	assert.ok(page.asked('numbers').length >= 4, 'and they are asked for again');
	// Another window made another offer meanwhile.
	page.app.refuses = {};
	page.app.says = { ...SAID, revision: 4 };
	await page.write('offer-earn', '1.6');
	page.says('The offer was changed in another window since you opened this. Go back and open it again.');
	assert.equal(page.can('Offer it'), false);
	assert.equal(page.asked('offer').length, 1);
});

test('what is worth sats or trades as USDT is typed as such, and without a price one can be typed', async (t) => {
	const page = await open(t, NEW);
	await page.press('Make an offer');
	await settle(350);
	await page.choose('offer-worth', 'usdt');
	page.says('Only if it is USDT. A price that you type then counts one USDT as one dollar.');
	assert.equal(!!page.field('offer-amount'), false);
	assert.deepEqual(page.asked('numbers').at(-1)[0].worth, { kind: 'usdt', amount: null });
	page.app.says = { ...SAID, problem: { code: 'NO_PRICE', field: 'typed', message: 'There is no price now, so nobody can say what these numbers come to. Type a price, or wait for the exchanges.' }, numbers: null, price: null };
	await page.choose('offer-worth', 'dollars');
	assert.equal(!!page.field('offer-price'), true);
	const byHand = 'If a price that you type is wrong by 10%, that costs you up to 40,000 sats a day. Twice the real price costs up to 400,000 sats, and ten times up to 3,600,000 sats.';
	page.says(byHand);
	page.silent('However wrong it gets');
	await page.write('offer-amount', '1');
	page.says('Type a price, or wait for the exchanges.');
	const far = 'No exchange says a price now, so nothing can be held against the one that you typed. If this is wrong, whoever trades with you gains the difference.';
	page.app.says = { ...SAID, far };
	await page.write('offer-price', '100000');
	assert.equal(page.asked('numbers').at(-1)[0].typed, '100000');
	page.says(far);
	page.says(byHand);
	assert.equal(page.has('Offer it'), false);
	await page.press('Offer it all the same');
	assert.deepEqual([page.asked('offer')[0][0].sure, page.asked('offer')[0][0].typed], [true, '100000']);

	// The offer goes by a price that was typed under "Price".
	const typed = await open(t);
	typed.app.says = { ...SAID, price: { ...SAID.price, typed: true } };
	await typed.press('Change the offer');
	await settle(350);
	assert.equal(!!typed.field('offer-price'), false);
	typed.says(byHand);

	const sats = await open(t, NEW);
	await sats.press('Make an offer');
	await sats.choose('offer-worth', 'sats');
	sats.app.says = { ...SAID, price: null };
	await sats.write('offer-amount', '100');
	sats.says('How many satsNothing checks this number. Half of the real worth would cost you up to 400,000 sats a day, and a tenth of it up to 3,600,000 sats.');
	sats.says('If what one unit is worth is wrong by 10%, that costs you up to 44,445 sats a day.');
	sats.says('In a day 2 such wallets can change to USDX');
	for (const absent of ['However wrong', 'If bitcoin', 'dollars for one bitcoin']) sats.silent(absent);
});

test('with more than one asset here one is chosen, and with none nothing can be offered', async (t) => {
	const two = await open(t, { ...NEW, stock: { ...STOCK, units: [...STOCK.units, { ...STOCK.units[0], assetId: OTHER }, { ...STOCK.units[0], assetId: 'ef'.repeat(32), asked: false }] } });
	await two.press('Make an offer');
	await settle(350);
	assert.deepEqual([two.field('offer-asset').value, two.field('offer-asset').querySelectorAll('option').length, two.can('Offer it'), two.asked('numbers')], ['', 3, false, []]);
	await two.choose('offer-asset', OTHER);
	assert.equal(two.asked('numbers').at(-1)[0].assetId, OTHER);
	const none = await open(t, { ...NEW, stock: { ...STOCK, units: [] } });
	await none.press('Make an offer');
	await settle(350);
	none.says('It has no units yet. Press "Add units" first: only an asset that is here can be offered.');
	assert.equal(none.can('Offer it'), false);
});

const STOPS = ['Stop everything', 'Stop selling', 'Start again', 'Sell again'];

test('both stops are one press away in every state, and it is said to be stopped only when its module says so', async (t) => {
	const page = await open(t);
	assert.deepEqual(STOPS.filter((label) => page.has(label)), ['Stop everything', 'Stop selling']);
	page.says('Wallets can then not pay, be paid or change back until you start it again. What it has taken on already still ends.');
	page.says('Wallets can then not change to USDX or be paid in it. They can still pay and change back. An invoice that is out stays good for up to ten minutes.');
	const off = { ready: false, running: false, reason: { code: 'STARTING', message: 'It is starting.', retrying: true }, link: null, wallets: null, warnings: null, stock: null, channel: null, today: null };
	const now = Date.now();
	for (const [name, more, buttons, line, fine = false] of [
		['no price', { trading: { state: 'waits' }, price: { ...PRICE, why: 'few', price: null } }, ['Stop everything', 'Stop selling'], /^Nothing is traded now\.$/],
		['unread', { trading: { state: 'unknown' }, today: null }, ['Stop everything', 'Stop selling'], /^Whether it trades cannot be read now\.$/],
		['it does not run', { ...off, trading: { state: 'unknown' } }, ['Stop everything', 'Stop selling'], /^Nothing is traded while it does not run\.$/],
		['an old offer', { trading: { state: 'old' }, offer: { assetId: ID, name: 'USDX', counts: false }, price: null, today: null }, ['Stop everything'], /^Nothing is traded now\.$/],
		['it sells none', { trading: { state: 'buys' }, offer: { ...OFFER, selling: false } }, ['Stop everything', 'Sell again'], /^It buys USDX back and sells none\.$/, true],
		['nothing left to sell today', { trading: { state: 'buys', until: now + 3600000 } }, ['Stop everything', 'Stop selling'], /^It buys USDX back, and sells none until .*\d [AP]M\.$/, true],
		['no units', { trading: { state: 'no-units' } }, ['Stop everything', 'Stop selling'], /^It buys USDX back, and has none now for a wallet to change to\.$/, true],
		['no way back today', { trading: { state: 'sells', until: now + 3600000 } }, ['Stop everything', 'Stop selling'], /^It sells USDX, and buys none back until .*\d [AP]M\.$/],
		['nothing left today', { trading: { state: 'used-up', until: now + 3600000 } }, ['Stop everything', 'Stop selling'], /^Nothing is traded until .*\d [AP]M\.$/],
		['no coin', { trading: { state: 'no-coin' } }, ['Stop everything', 'Stop selling'], /^No wallet can change bitcoin to USDX or back now\.$/],
		['a stop that is not saved', { trading: { state: 'buys', unwritten: 'sales' }, offer: { ...OFFER, selling: false } }, ['Stop everything', 'Sell again'], /^It buys USDX back and sells none\. That you stopped selling is not saved yet, /],
		['it has not heard', { trading: { state: 'stopping', since: now, until: now + 720000 } }, ['Stop everything', 'Stop selling', 'Start again'], /^Not stopped yet: the exchange has not confirmed it\./],
		['stopped while off', { ...off, trading: { state: 'stopping', since: now, until: now + 720000 } }, ['Stop everything', 'Stop selling'], /^Nothing is traded while it does not run\. When it runs again, it stays stopped\.$/],
		['stopped', { trading: { state: 'stopped', since: now } }, ['Stop selling', 'Start again'], /^You stopped everything (at|yesterday at) .*\. No wallet can pay, be paid or change back\.$/]
	]) {
		const seen = await open(t, { ...TRADES, ...more });
		assert.deepEqual(STOPS.filter((label) => seen.has(label)), buttons, name);
		assert.match(seen.line(), line, name);
		assert.equal(seen.field('exchange-trading').className, fine ? 'info-note' : 'error-note', name);
	}
});

test('a stop waits for nothing else that was pressed, and what was pressed before it says nothing over it', async (t) => {
	const page = await open(t);
	let arrive;
	page.app.waits.off = new Promise((resolve) => { arrive = resolve; });
	const { app } = page;
	const off = app.state;
	await page.press('Turn off');
	assert.equal(page.can('Turn off'), false, 'it is on its way');
	app.next = (name) => (name === 'stop' ? { trading: { state: 'stopped', since: Date.now() } } : {});
	await page.press('Stop everything');
	assert.deepEqual(page.asked('stop'), [[]]);
	assert.match(page.line(), /^You stopped everything/);
	// The answer to the press before it was made before it, and comes now.
	Object.defineProperty(app, 'state', { get: () => off, set: () => {}, configurable: true });
	arrive();
	await settle(10);
	assert.match(page.line(), /^You stopped everything/);
	assert.deepEqual(STOPS.filter((label) => page.has(label)), ['Stop selling', 'Start again']);
});

test('a stop that nobody answers is not said to have worked, and can be pressed again', async (t) => {
	const page = await open(t);
	page.app.refuses.stop = Object.assign(new Error('Wallet is not responding'), { code: 'WALLET_UNRESPONSIVE' });
	await page.press('Stop everything');
	page.says('The app did not answer, so it is not known whether that was done. Look again in a moment.');
	assert.equal(page.line(), 'It trades: wallets can change bitcoin to USDX and back, and pay.');
	assert.equal(page.can('Stop everything'), true);
	await page.press('Stop selling');
	assert.deepEqual(page.asked('selling'), [[false]]);
	// Nor is it said to trade once nobody has answered for a minute.
	const { now } = Date;
	t.after(() => { Date.now = now; });
	page.app.away = true;
	Date.now = () => now() + 61000;
	await settle(3200);
	assert.equal(page.line(), 'The app does not answer, so whether it trades is not known.');
	assert.equal(page.can('Stop everything'), true, 'and it can still be tried');
});

test('start again and sell again ask once, and while it starts it can be stopped', async (t) => {
	const page = await open(t, { ...TRADES, trading: { state: 'stopped', since: Date.now() } });
	let arrive;
	page.app.waits.start = new Promise((resolve) => { arrive = resolve; });
	await page.press('Start again');
	assert.equal(page.can('Stop everything'), true);
	page.app.next = { trading: { state: 'waits' }, warnings: [{ code: 'PRICE_MISSING', message: `No price since {{${Date.now()}}}: it is on its way. No wallet can trade, pay or change back.`, press: 'price', first: true }] };
	arrive();
	await settle(10);
	assert.equal(page.line(), 'Nothing is traded now.');
	assert.match(page.text(), /No price since \d+:\d+ [AP]M: it is on its way\. No wallet can trade, pay or change back\./);
	page.app.next = { trading: { state: 'buys' }, offer: { ...OFFER, selling: false } };
	await page.press('Stop selling');
	page.app.next = { trading: { state: 'trades' }, offer: OFFER };
	await page.press('Sell again');
	assert.deepEqual([page.asked('start'), page.asked('selling')], [[[]], [[false], [true]]]);
});

test('what keeps a wallet from coming back stands above everything else, each with what ends it, and a raise says what it can cost', async (t) => {
	const raise = { mostSats: 460000, same: false, units: '17820', revision: 3, dollars: '90000', typed: false, ...RISKS, wrongSats: 46000, hardSats: 506000 };
	const page = await open(t, { ...TRADES, warnings: [
		{ code: 'LIMIT_LOW', side: 'in', first: true, press: 'raise', raise, message: 'The price has moved: a wallet with 297.00 "USDX" in its channel cannot change back while the most a day is 400,000 sats.' },
		{ code: 'BITCOIN_SHORT', first: true, press: 'bitcoin', message: 'If every wallet changed back now, it would be 80,000 sats short.' },
		{ code: 'SOMETHING_NEW', first: true, message: 'It reports a problem.' },
		{ code: 'CAP_NEAR', side: 'out', first: false, press: 'raise', raise: null, message: "Near today's limit for selling." },
		{ code: 'UNITS_SHORT', first: false, press: 'units', message: 'Not enough "USDX" for a wallet of 200,000 sats. Add 120.00.' }
	] });
	const order = [...page.text().matchAll(/The price has moved|it would be 80,000|It reports a problem|Price of bitcoin|Near today's limit|Not enough "USDX"/g)].map(([text]) => text);
	assert.deepEqual(order, ['The price has moved', 'it would be 80,000', 'It reports a problem', 'Price of bitcoin', "Near today's limit", 'Not enough "USDX"'], 'each once, and in this order');
	page.says("The most a day is then 460,000 sats, counted at 90,000 dollars for one bitcoin. If bitcoin's price is wrong by 10% for a day, that costs you up to 46,000 sats. However wrong it gets, the first day costs at most 506,000 sats on each side.");
	page.says('You can raise the most a day once there is a price.');
	page.app.next = { warnings: [] };
	await page.press('Raise it to 460,000 sats');
	assert.deepEqual(page.asked('raise'), [[{ mostSats: 460000, units: '17820', revision: 3 }]]);
	page.silent('The price has moved');
});

test('a raise by a price that is far above the lowest of the day says so before it is taken', async (t) => {
	const far = 'A wallet of 200,000 sats then gets up to 990.00 "USDX". At the lowest price since the count of today began it was 198.00 "USDX". If this is wrong, whoever trades with you gains the difference.';
	const raise = { mostSats: 460000, same: false, units: '99000', revision: 3, dollars: '500000', typed: false, far, ...RISKS };
	const page = await open(t, { ...TRADES, warnings: [{ code: 'CAP_NEAR', side: 'out', first: false, press: 'raise', raise, message: "Near today's limit for selling." }] });
	page.says(far);
	page.app.next = { warnings: [] };
	await page.press('Raise it to 460,000 sats');
	assert.deepEqual(page.asked('raise'), [[{ mostSats: 460000, units: '99000', revision: 3, sure: true }]]);
});

test('the price says whose it is and how old, and one that is typed is held against the others before it is used', async (t) => {
	const page = await open(t);
	page.says('One bitcoin is 100,000 dollars, by Kraken, Coinbase and Bitfinex, 4 seconds ago.');
	await page.press('Type a price');
	for (const text of ['Kraken100,000.50 dollars', 'Coinbase100,000 dollars', 'BitfinexIt did not answer in time.']) page.says(text);
	assert.equal(page.can('Use it for 24 hours'), false);
	await page.write('exchange-price', '99,000');
	assert.deepEqual(page.asked('typed'), [['99,000']]);
	page.says('You typed 99,000 dollars. The exchanges last said 100,000, now: yours is 1% lower. Nothing checks it, and it counts for 24 hours.');
	page.app.compared = { dollars: '9900', compared: { dollars: '100000', ageMs: 0, lower: true, percent: '90.1', far: true }, risks: SAID.risks, revision: 3 };
	await type(page.field('exchange-price'), '9900');
	assert.equal(page.can('Use it for 24 hours'), false, 'nothing has been held against it yet');
	await settle(350);
	page.says('If it is wrong, whoever trades with you gains the difference: up to 440,000 sats a day on each side.');
	assert.equal(page.has('Use it for 24 hours'), false);
	page.app.next = { price: { ...PRICE, price: '9900', typed: true, from: [], typedAt: Date.now(), until: Date.now() + 86400000 } };
	await page.press('Use it all the same');
	assert.deepEqual(page.asked('price'), [[{ dollars: '9900', revision: 3, sure: true }]]);
	page.says('You typed 9,900 dollars at ');
	page.says('or when this Umbrel restarts.');
	page.app.next = { price: PRICE };
	await page.press('Change the price');
	page.silent('It did not answer in time.');
	page.says('Until they agree, no wallet can trade.');
	await page.press('Use the exchanges again');
	assert.deepEqual(page.asked('price')[1], [{ dollars: null, revision: 3 }]);
	page.app.refuses.typed = refusal('BAD_PRICE', 'Type the price in dollars, with a point for the cents, such as 100000 or 100,000.50.');
	await page.press('Type a price');
	await page.write('exchange-price', '99.000,5');
	page.says('Type the price in dollars, with a point for the cents, such as 100000 or 100,000.50.');
	assert.equal(page.can('Use it for 24 hours'), false);
});

test('quotes that hold the same on both sides are said of each, and go when they are over', async (t) => {
	const day = (sold, bought) => ({ ...TODAY, out: side('19800', 200000, 200000, sold), in: side('5000', 50000, 350000, bought) });
	const r = await open(t, { ...TRADES, today: day('9900', '9900') });
	const held = () => r.text().split('Quotes that are out hold 99.00 USDX').length - 1;
	assert.equal(held(), 2);
	for (const [today, left] of [[day('0', '9900'), 1], [day('9900', '9900'), 2], [day('9900', '0'), 1], [day('0', '0'), 0]]) {
		r.app.next = { today };
		await r.press('Stop selling');
		assert.equal(held(), left, JSON.stringify(today));
	}
});

const channel = (more) => ({ channelId: 'c-anna', sats: 200000, closing: false, asset: { ...USDX, units: '29700', own: '9900' }, ...more });
const WALLETS = [{ nodeId: ANNA, connected: true, channel: true, seenAt: Date.now(), channels: [channel()] }, { nodeId: BEN, connected: false, channel: true, seenAt: Date.now() - 3 * 86400000, channels: [channel({ channelId: 'c-ben', asset: null, closing: true })] }];

test('each wallet says what it has and since when it is away, and its channel is closed together with it first', async (t) => {
	const page = await open(t, { ...TRADES, wallets: WALLETS });
	const [anna, ben] = page.$$('[data-testid="exchange-wallet"]').map((one) => one.textContent.replace(/\s+/g, ' '));
	assert.equal(anna, '021111…111111 connectedA channel of 200,000 sats with 297.00 USDX in it. 99.00 of them are on the side of the exchange.Close this channel');
	assert.match(ben, /^022222…222222 last seen on \w+ \d+ at \d+:\d+ [AP]MA channel of 200,000 sats, which is being closed\.What it waits for$/);
	await page.press('Close this channel');
	assert.deepEqual(page.asked('closing'), [['c-anna']]);
	page.says('You get back about 119,000 sats and 99.00 USDX. The wallet gets its own on the chain.');
	page.says('It costs you about 1,000 sats.');
	assert.equal(page.has('Close by force'), false);
	page.app.refuses.close = refusal('CHANGED', 'The channel was not closed: what comes back, or what that costs, has changed since it was shown. Look at it again.');
	await page.press('Close it together');
	page.says('The channel was not closed: what comes back');
	page.app.refuses = {};
	page.app.next = { wallets: [{ ...WALLETS[0], channels: [channel({ closing: true })] }] };
	await page.press('Close it together');
	assert.deepEqual(page.asked('close')[1], ['c-anna', { by: 'together', holdsSats: 120000, units: '9900', feeSats: 1000 }]);
	page.says('A channel of 200,000 sats, which is being closed.');
	assert.equal(page.has('Close this channel'), false);
	page.app.closing = { ...page.app.closing, closing: true, together: { can: false, why: 'The two are closing it together already. The wallet is not connected now. It has to be.', holdsSats: null, units: null, feeSats: null } };
	await page.press('What it waits for');
	page.says('The two are closing it together already. The wallet is not connected now. It has to be.');
	assert.equal(page.has('Close it together'), false, 'that was pressed already');
	await page.press('By force instead');
	page.says('The two are closing it together already, which costs less. Give that a day first.');
});

test('a close by force that the exchange cannot make is not offered, and why stands there', async (t) => {
	const page = await open(t, { ...TRADES, wallets: WALLETS });
	const why = 'Only the wallet can close this channel: this exchange has an older copy of it. What of it is yours is not known here.';
	const cannot = { can: false, why, holdsSats: null, units: null, feeSats: null };
	page.app.closing = { ...page.app.closing, together: cannot, force: cannot };
	await page.press('Close this channel');
	page.says(why);
	assert.deepEqual([page.can('Close it together'), page.has('By force instead')], [false, false]);
	page.silent('none of it is yours');
});

test('by force takes four presses, one of them in a box, and says first what cannot be undone', async (t) => {
	const page = await open(t, { ...TRADES, wallets: WALLETS });
	page.app.closing = { ...page.app.closing, connected: false, together: { can: false, why: 'The wallet is not connected now. It has to be.', holdsSats: null, units: null, feeSats: null } };
	await page.press('Close this channel');
	page.says('The wallet is not connected now. It has to be.');
	assert.equal(page.can('Close it together'), false);
	page.silent('It cannot be undone');
	await page.press('By force instead');
	page.says('Only for a wallet that is gone for good, or that cannot close together with you. It cannot be undone.');
	page.says("You get back about 118,100 sats and 99.00 USDX, in about a day. It costs you about 1,900 sats at today's fees.");
	page.says('These sats lie under these units then, and can be used again once a wallet takes the units.');
	page.silent('This wallet is connected now');
	assert.equal(page.can('Close by force'), false);
	await click(page.field('close-sure'));
	await settle(10);
	page.app.next = { wallets: [] };
	await page.press('Close by force');
	assert.deepEqual(page.asked('close'), [['c-anna', { by: 'force', holdsSats: 120000, units: '9900', feeSats: 1900, sure: true }]]);
	page.says('No wallet is behind it now.');

	const there = await open(t, { ...TRADES, wallets: WALLETS });
	await there.press('Close this channel');
	await there.press('By force instead');
	there.says('This wallet is connected now. Ask its owner to change back to bitcoin first, or close together: both cost less.');
	await there.press('Back');
	await there.press('Close this channel');
	assert.equal(there.has('Close by force'), false, 'and next time it begins anew');
});
