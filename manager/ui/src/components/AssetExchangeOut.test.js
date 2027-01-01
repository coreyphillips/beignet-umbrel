/**
 * Run with: npm test (from manager/ui).
 *
 * What goes out of an asset exchange, on its dialog: an address, then what
 * arrives there, what that costs and what stays, then the press. A look holds
 * the bitcoin of the exchange, so whoever leaves it takes it back.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { click, render, settle, type } from '../../test/render.mjs';
import { manager } from '../api.js';
import { ToastProvider } from './Toast.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';

const TO = 'bcrt1qsomebodyelse';
const TXID = 'ab'.repeat(32);
const NONE = { state: 'none', wallet: null, runs: false, sats: null, here: null, there: null, txid: null, note: null, half: null, even: null };
const stock = (freeSats) => ({ bitcoin: { freeSats, comingSats: 0, keeps: true, keep: null }, units: [], waiting: [] });
const READY = { id: 'one', name: 'Asset exchange', network: 'regtest', electrum: { host: '10.0.0.2', port: 60401, tls: false }, phrasePending: false, createdAt: '2026-12-29T00:00:00.000Z', wanted: true,
	running: true, ready: true, reason: null, link: null, linkProblem: null, wallets: [], warnings: [], stock: stock(730000), channel: NONE, sending: null };
const PAYMENT = { requestId: 'r1', address: TO, amountSats: 699110, feeSats: 890, satsPerVbyte: 5.028248587570621, txid: TXID };
const STAYS = '30,000 sats stay for later fees of its channel. That takes at least 25,000 sats, and a coin goes whole or not at all.';
const WARNING = 'After that no wallet can change to an asset or back until bitcoin comes in again.';
const REVIEW = { ...PAYMENT, status: 'review', stays: [STAYS], warning: WARNING };
const refusal = (code, message) => Object.assign(new Error(message), { code, status: 409 });

/** The dialog over an app that answers `state`, and everything that it was asked for. An act answers what `next` makes of the state. */
async function open(t, more = {}) {
	const before = { ...manager };
	const app = { state: { ...READY, ...more }, asked: [], next: {} };
	const change = (name) => async (...given) => {
		app.asked.push([name, ...given]);
		const next = app.next[name];
		if (next instanceof Error) throw next;
		await next?.wait;
		return (app.state = { ...app.state, ...next?.state });
	};
	Object.assign(manager, {
		assetExchange: async () => ({ ...app.state }),
		lookAtAssetExchangeSending: change('look'),
		confirmAssetExchangeSending: change('send'),
		cancelAssetExchangeSending: change('cancel')
	});
	const r = await render(ToastProvider, { children: createElement(AssetExchangeModal, { id: 'one', network: 'regtest', config: {}, onClose: () => {} }) });
	let here = true;
	const leave = async () => {
		if (here) await r.unmount();
		here = false;
	};
	t.after(async () => {
		await leave();
		Object.assign(manager, before);
	});
	await settle(10);
	const button = (label) => r.$$('button').find((b) => b.textContent.trim() === label);
	const field = () => r.$('[data-testid="exchange-out-address"]');
	return { ...r, app, button, field, leave,
		says: (...all) => all.forEach((text) => assert.ok(r.text().includes(text), `"${text}" is not in: ${r.text()}`)),
		silent: (...all) => all.forEach((text) => assert.ok(!r.text().includes(text), `"${text}" is in: ${r.text()}`)),
		asked: (name) => app.asked.filter(([what]) => what === name).map(([, ...given]) => given),
		write: async (text) => {
			await type(field(), text);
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

/** The same with a look on the page. */
async function looked(t) {
	const page = await open(t);
	page.app.next = { look: { state: { sending: REVIEW } }, cancel: { state: { sending: null } } };
	await page.press('Send bitcoin out');
	await page.write(TO);
	await page.press('Look at it');
	return page;
}

test('the row of its bitcoin sends it out once there is some, and says what is on its way', async (t) => {
	const page = await open(t, { stock: stock(0) });
	const shows = async (next, line, ...more) => {
		page.app.state = { ...page.app.state, ...next };
		await settle(3200);
		if (line) page.says(line, ...more);
		return !!page.button('Send bitcoin out');
	};
	assert.equal(!!page.button('Send bitcoin out'), false, 'of nothing nothing goes');
	assert.equal(await shows({ stock: stock(5) }), true);
	assert.equal(await shows({ stock: stock(null) }), true, 'unknown is not none');
	const waits = 'are on their way out and wait for their block.';
	assert.equal(await shows({ stock: stock(0), sending: { ...PAYMENT, status: 'sent' } }, `699,110 sats ${waits}`, TXID), true);
	assert.equal(await shows({ sending: { ...PAYMENT, status: 'waiting' } }, 'The network has not said yet that it took this payment of 699,110 sats. The app offers the same one again until it does.', TXID), true);
	page.silent(waits);
	assert.equal(await shows({ sending: REVIEW }, '700,000 sats are held for a payment that was looked at and not sent, for ten minutes at most.'), true);
	page.silent(TXID);
	assert.equal(await shows({ sending: { status: 'unread' } }, 'Whether a payment out of it is under way cannot be read now.'), true);
	assert.equal(await shows({ sending: { ...PAYMENT, status: 'confirmed' } }), true, 'it can be looked up');
	page.silent(waits, TXID);
	assert.deepEqual(page.app.asked, []);
});

test('an address, then what arrives, what it costs and what stays, then the press', async (t) => {
	const page = await open(t);
	await page.press('Send bitcoin out');
	page.says('All bitcoin that is free goes out, in one payment. Before anything is sent you see what arrives, what it costs and what stays.');
	for (const empty of ['', '  ']) {
		await page.write(empty);
		assert.equal(page.button('Look at it').disabled, true);
	}
	await page.write(` ${TO} `);
	page.app.next = { look: refusal('NO_COINS', 'Nothing can go now.') };
	await page.press('Look at it');
	page.says('Nothing can go now.');
	page.app.next = { look: { state: { sending: REVIEW } }, send: refusal('NO_ANSWER', 'It is not known whether this was sent.') };
	await page.press('Look at it');
	assert.deepEqual(page.asked('look'), [['one', TO], ['one', TO]]);
	const stands = () => page.says('Arrives699,110 sats', `At${TO}`, 'Network fee890 sats (5 sat/vB)', `Stays${STAYS}`, WARNING, 'While this stands here, the exchange cannot use this bitcoin, for ten minutes at most.');
	stands();
	page.silent('Nothing can go now.', TXID);
	assert.equal(!!page.field(), false, 'what is pressed is what stands here');

	await page.press('Send it');
	page.says('It is not known whether this was sent.');
	stands();
	page.app.next = { send: { state: { sending: { ...PAYMENT, status: 'sent' }, stock: stock(30000) } } };
	await page.press('Send it');
	assert.deepEqual(page.asked('send'), [['one', 'r1'], ['one', 'r1']]);
	page.says('699,110 sats are on their way out and wait for their block. More can go once they have it.', `At${TO}`, `Transaction${TXID}`);
	page.silent(STAYS, 'While this stands here');
	assert.deepEqual([!!page.button('Send it'), !!page.field()], [false, false]);
	await page.press('Back');
	page.says('699,110 sats are on their way out', TXID);
	await page.leave();
	assert.deepEqual(page.asked('cancel'), [], 'what is out is not taken back');
});

test('where all that is free goes, it says that none of it stays', async (t) => {
	const page = await open(t, { sending: { ...REVIEW, stays: [], warning: null } });
	await page.press('Send bitcoin out');
	page.says('StaysNo free bitcoin stays in it.');
	page.silent(WARNING);
});

test('leaving a look takes it back, and a press does not', async (t) => {
	const page = await looked(t);
	await page.press('Back');
	assert.deepEqual([page.asked('cancel'), page.field().value], [[['one', 'r1']], TO], 'the address is still there');
	await page.press('Back');
	assert.ok(page.button('Send bitcoin out'));
	await page.leave();
	assert.equal(page.asked('cancel').length, 1, 'once');

	const closed = await looked(t);
	await closed.leave();
	assert.deepEqual(closed.asked('cancel'), [['one', 'r1']], 'the dialog is closed');

	const gone = await looked(t);
	await act(async () => { globalThis.window.dispatchEvent(new globalThis.window.Event('pagehide')); });
	assert.deepEqual(gone.asked('cancel'), [['one', 'r1']], 'the browser goes to another page');

	// It is answered only after the dialog was closed.
	const late = await open(t);
	let answer;
	late.app.next = { look: { wait: new Promise((resolve) => { answer = resolve; }), state: { sending: REVIEW } } };
	await late.press('Send bitcoin out');
	await late.write(TO);
	await late.press('Look at it');
	await late.leave();
	assert.deepEqual(late.asked('cancel'), []);
	answer();
	await settle(10);
	assert.deepEqual(late.asked('cancel'), [['one', 'r1']]);

	const pressed = await looked(t);
	pressed.app.next.send = { wait: new Promise(() => {}) };
	await pressed.press('Send it');
	assert.equal(pressed.button('Back').disabled, true);
	await pressed.leave();
	assert.deepEqual(pressed.asked('cancel'), [], 'it may be on its way');

	const refused = await looked(t);
	refused.app.next.send = refusal('REVIEW_OLD', 'This is older than ten minutes. Look at it again.');
	await refused.press('Send it');
	await refused.leave();
	assert.deepEqual(refused.asked('cancel'), [['one', 'r1']]);
});

test('a look that the app has taken back says why, with the address still there', async (t) => {
	const page = await looked(t);
	page.app.next = { send: refusal('REVIEW_OLD', 'This is older than ten minutes. Look at it again.') };
	await page.press('Send it');
	page.app.state = { ...page.app.state, sending: null };
	await settle(3200);
	page.says('This is older than ten minutes. Look at it again.');
	assert.deepEqual([page.field().value, page.button('Look at it').disabled], [TO, false]);
});

test('the last payment can be looked up once it is confirmed, and one that cannot be read is no other one', async (t) => {
	const page = await open(t, { sending: { ...PAYMENT, status: 'confirmed' } });
	await page.press('Send bitcoin out');
	page.says('The last payment out is confirmed: 699,110 sats.', `At${TO}`, `Transaction${TXID}`);
	assert.ok(page.field());
	const unread = await open(t, { sending: { status: 'unread' } });
	await unread.press('Send bitcoin out');
	unread.says('That cannot be read now.');
	assert.equal(!!unread.field(), false);
});

test('what it says of a removal names the payment out as well', async (t) => {
	const page = await open(t);
	await page.press('Remove');
	page.says('no units and less than 1,000 sats are left in it, and what it sent out is confirmed.');
});
