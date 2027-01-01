/**
 * Run with: npm test (from manager/ui).
 *
 * The dialog of an asset exchange. What it can lose stands at its top in every
 * state. Its words come before anything else. Each press asks the app for one
 * thing, and what the app refuses, or does not answer, is said.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { click, render, settle, type } from '../../test/render.mjs';
import { manager } from '../api.js';
import { ToastProvider } from './Toast.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';

const WARNING =
	'Its channels and its units live on this one disk. If the disk is lost, or you uninstall the app, move it or restore Umbrel from a backup, they are gone, and the wallets behind it have to close the slow way. The words bring back only bitcoin on the chain. Do not leave this Umbrel or the exchange off for more than a few hours, and never while a payment is under way. Never put an older copy of the disk back while a channel is open. Put in only what you can lose.';
const WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const NODE = '02' + 'ab'.repeat(31) + 'cd';
const LINK = `${NODE}@iroh:${'ab'.repeat(32)}?relay=https%3A%2F%2Frelay.example%2F`;
const SERVER = { host: '10.0.0.2', port: 60401, tls: false };
const READY = {
	id: 'one', name: 'Asset exchange', network: 'regtest', electrum: SERVER, phrasePending: false, createdAt: '2026-12-29T00:00:00.000Z', wanted: true,
	running: true, ready: true, reason: null, link: LINK, linkProblem: null, wallets: [], warnings: []
};
// The app answers an act as it answers a look, and says nothing of these four before the words are confirmed or while it is not ready.
const UNSAID = { link: null, linkProblem: null, wallets: null, warnings: null };
const PENDING = { ...READY, phrasePending: true, ...UNSAID };
const RELAY = /Wallets reach it over a relay, a server on the internet that the company n0 runs\. The relay sees this Umbrel's IP address, whatever network mode your wallets are in\./;
const config = { defaultNetwork: 'regtest', defaultElectrum: SERVER, electrumPresets: [], electrumPublicServers: [] };
const not = (code, message, retrying = true) => ({ ready: false, running: false, ...UNSAID, reason: { code, message, retrying } });
const refusal = (code, message) => Object.assign(new Error(message), { code, status: 409 });

/** The dialog over an app that answers `state`, and everything that it was asked to do. */
async function open(t, first, props = {}) {
	const before = { ...manager };
	const app = { state: first, asked: 0, done: [], closed: 0, refuses: null };
	const act = (name, change = {}) => async (...given) => {
		app.done.push([name, ...given]);
		if (app.refuses) throw app.refuses;
		app.state = { ...app.state, ...change };
		return app.state;
	};
	Object.assign(manager, {
		discoverElectrum: async () => ({ servers: [] }),
		assetExchange: async () => {
			app.asked += 1;
			if (app.gone) throw Object.assign(new Error('Asset exchange not found'), { code: 'NOT_FOUND', status: 404 });
			return app.state;
		},
		makeAssetExchange: async (body) => {
			app.done.push(['make', body]);
			if (app.refuses) throw app.refuses;
			app.state = PENDING;
			return { exchange: app.state, made: true };
		},
		changeAssetExchange: act('change'),
		assetExchangePhrase: async (id) => {
			app.done.push(['phrase', id]);
			if (app.refuses) throw app.refuses;
			return { mnemonic: WORDS };
		},
		assetExchangePhraseSaved: act('saved', { phrasePending: false, link: LINK, wallets: [], warnings: [] }),
		startAssetExchange: act('start', { wanted: true, ...not('STARTING', 'It is starting.') }),
		stopAssetExchange: act('stop', { wanted: false, ...not('STOPPED', 'You turned it off.', false) }),
		removeAssetExchange: async (id, name) => {
			app.done.push(['remove', id, name]);
			if (app.refuses) throw app.refuses;
			return { deleted: true };
		}
	});
	const r = await render(ToastProvider, {
		children: createElement(AssetExchangeModal, { id: first ? 'one' : null, network: 'regtest', config, onClose: () => { app.closed += 1; }, ...props })
	});
	t.after(async () => {
		await r.unmount();
		Object.assign(manager, before);
	});
	await settle(10);
	const button = (label) => r.$$('button').find((b) => b.textContent.trim() === label);
	return { ...r, app, button, press: async (label) => {
		assert.ok(button(label), `there is no button "${label}" in: ${r.text()}`);
		await click(button(label));
		await settle(10);
	} };
}

test('what it can lose stands at the top, word for word, in every state, and cannot be closed', async (t) => {
	const states = {
		none: null,
		'words not confirmed': PENDING,
		ready: READY,
		stopped: { ...READY, wanted: false, ...not('STOPPED', 'You turned it off.', false) },
		'never again': { ...READY, ...not('CANNOT_START_HERE', 'It can never start here again.', false) }
	};
	for (const [name, state] of Object.entries(states)) await t.test(name, async (t) => {
		const r = await open(t, state);
		const check = () => {
			const warning = r.$('[data-testid="exchange-warning"]');
			assert.equal(warning.textContent, WARNING);
			assert.ok(!warning.querySelector('button'));
			assert.ok(r.$('.modal-body').firstElementChild === warning);
		};
		check();
		for (const label of ['Show the words', 'Change', 'Remove']) {
			if (!r.button(label)) continue;
			await r.press(label);
			check();
			if (r.button('Back')) await r.press('Back');
		}
	});
});

test('without one it says what it is, and makes it with the server that is typed', async (t) => {
	const r = await open(t, null);
	assert.match(r.text(), /a wallet of its own on this Umbrel/);
	assert.match(r.text(), /your other wallets stay as they are/);
	assert.match(r.text(), RELAY, 'before it is made');
	assert.match(r.text(), /It trades nothing before you have made an offer: which asset, at which price, and how much of it a day\./);
	assert.deepEqual(r.app.done, []);
	r.app.refuses = refusal('ELECTRUM_UNREACHABLE', 'The Electrum server at 10.0.0.2:60401 does not answer.');
	await r.press('Make it');
	assert.equal(r.$('[role="alert"]').textContent, 'The Electrum server at 10.0.0.2:60401 does not answer.');
	assert.ok(r.button('Make it'), 'and it can be tried again');
	r.app.refuses = null;
	await type(r.$('input'), '10.0.0.9');
	await r.press('Make it');
	assert.deepEqual(r.app.done.at(-1), ['make', { network: 'regtest', electrum: { ...SERVER, host: '10.0.0.9' } }]);
	assert.ok(r.button('Show the words'), 'then its words come first');
	assert.ok(!r.$('[role="alert"]'));
});

test('on mainnet the warning is read first, and then one press makes it', async (t) => {
	const r = await open(t, null, { network: 'mainnet' });
	assert.match(r.text(), /Asset exchange \(mainnet\)/);
	assert.equal(r.$('[data-testid="exchange-warning"]').textContent, WARNING);
	assert.deepEqual(r.$$('input[type="checkbox"]').map((box) => box.closest('label').textContent.trim()), ['Use TLS'], 'nothing to tick but how its server is reached');
	await r.press('Make it');
	assert.deepEqual(r.app.done, [['make', { network: 'mainnet', electrum: SERVER }]]);
});

test('while it is being made there is nothing to press twice', async (t) => {
	const r = await open(t, null);
	let arrive;
	manager.makeAssetExchange = () => new Promise((resolve) => { arrive = () => resolve({ exchange: PENDING, made: true }); });
	await r.press('Make it');
	assert.match(r.text(), /It is being made\. This can take a minute\./);
	assert.equal(r.$$('.modal-body button').filter((b) => /Make/.test(b.textContent)).every((b) => b.disabled), true);
	arrive();
	await settle(10);
	assert.ok(r.button('Show the words'));
});

test('its words come before anything else, and only when they are asked for', async (t) => {
	const r = await open(t, PENDING);
	for (const absent of ['Turn off', 'Change', 'Remove']) assert.ok(!r.button(absent), absent);
	assert.ok(!r.$('[role="img"]'));
	assert.match(r.text(), /bring back the bitcoin of this exchange that is on the chain, and nothing else/);
	assert.match(r.text(), /Units of an asset and money in channels do not come back with them/);
	assert.ok(!r.$('[data-testid="seed-words"]'));
	assert.ok(!r.button('I have written them down'), 'nobody confirms what he has not seen');
	assert.deepEqual(r.app.done, []);
	await r.press('Show the words');
	assert.deepEqual(r.app.done, [['phrase', 'one']]);
	assert.equal(r.$$('.seed-word').length, 12);
	await r.press('I have written them down');
	assert.deepEqual(r.app.done.at(-1), ['saved', 'one']);
	assert.ok(!r.$('[data-testid="seed-words"]'));
	assert.ok(r.$('[role="img"]'), 'then its link');
});

const CHANNELS = /The channel of a wallet is money that it holds together with this exchange\. Until every one is closed, you cannot turn off or remove this exchange\./;

const ADDRESS = /The link does not give away this Umbrel's IP address, but the relay behind it, a server that n0 runs, sees it\./;

test('one that runs shows its state, its link with a code, and the wallets behind it by short ID', async (t) => {
	const other = '03' + 'ef'.repeat(32);
	const r = await open(t, { ...READY, wallets: [{ nodeId: NODE, connected: true, channel: true, seenAt: 1, channels: [] }, { nodeId: other, connected: false, channel: true, seenAt: null, channels: [] }, { nodeId: '02' + '99'.repeat(32), connected: true, channel: false, seenAt: null, channels: [] }],
		warnings: [{ code: 'SPARE_COINS_LOW', message: 'It has 0 of the 4 small coins.' }] });
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'It runs.');
	assert.match(r.text(), /It has 0 of the 4 small coins\./);
	assert.equal(r.$('.copytext-value').textContent, LINK);
	assert.ok(r.$('[role="img"][aria-label="Link of the asset exchange"]'));
	assert.match(r.text(), /For an asset wallet only\. Your everyday wallet keeps its own primary\./);
	assert.deepEqual(r.$$('[data-testid="exchange-wallet"]').map((row) => row.textContent), [
		'02abab…ababcd connected', '03efef…efefef not connected', '029999…999999 connected, without a channel']);
	assert.match(r.text(), CHANNELS);
	assert.match(r.text(), ADDRESS);
	assert.match(r.text(), /10\.0\.0\.2:60401/);
});

test('without wallets, without a link and without an answer it says so', async (t) => {
	const r = await open(t, { ...READY, link: null, linkProblem: 'Its link is not ready yet.' });
	assert.match(r.text(), /No wallet is behind it now/);
	assert.match(r.text(), CHANNELS, 'before its link is given away');
	assert.match(r.text(), /Its link is not ready yet\./);
	assert.ok(!r.$('[role="img"]'));
	r.app.state = { ...READY, wallets: null };
	await settle(3100);
	assert.match(r.text(), /The wallets behind it cannot be read now/);
});

test('one that is not ready says why, and shows no link', async (t) => {
	const r = await open(t, { ...READY, ...not('ELECTRUM_UNREACHABLE', 'Its Electrum server does not answer. It starts when the server does.') });
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'Its Electrum server does not answer. It starts when the server does.');
	assert.ok(!r.$('[role="img"]'));
	assert.ok(!r.button('Try again'), 'the app does that');
	assert.doesNotMatch(r.text(), /cannot be read now/);
	r.app.state = { ...READY, ...not('MODULE_REFUSED', 'It cannot run here.', false), warnings: [{ code: 'WORDS_IN_USE', message: 'The wallet "Spending" has its words.' }] };
	await settle(3100);
	assert.match(r.text(), /The wallet "Spending" has its words\./, 'also now');
	await r.press('Try again');
	assert.deepEqual(r.app.done, [['start', 'one']]);
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'It is starting.');
});

test('turning it off and on asks for one thing each, and a refusal is said', async (t) => {
	const r = await open(t, READY);
	r.app.refuses = refusal('EXCHANGE_HAS_CHANNELS', 'It cannot be turned off while a wallet has a channel with it.');
	await r.press('Turn off');
	assert.equal(r.$('[role="alert"]').textContent, 'It cannot be turned off while a wallet has a channel with it.');
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'It runs.');
	r.app.refuses = null;
	await r.press('Turn off');
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'You turned it off.');
	assert.ok(!r.$('[role="alert"]'));
	assert.ok(!r.button('Turn off'));
	await r.press('Turn on');
	assert.deepEqual(r.app.done, [['stop', 'one'], ['stop', 'one'], ['start', 'one']]);
	assert.ok(!r.button('Turn on'));
});

test('an act whose answer got lost is not said to have failed', async (t) => {
	const r = await open(t, READY);
	r.app.refuses = new TypeError('Failed to fetch');
	await r.press('Turn off');
	assert.equal(r.$('[role="alert"]').textContent, 'The app did not answer, so it is not known whether that was done. Look again in a moment.');
});

test('its Electrum server can be changed, and the old one stays until the new one is accepted', async (t) => {
	const r = await open(t, READY);
	await r.press('Change');
	assert.equal(r.$('input').value, '10.0.0.2');
	await type(r.$('input'), '10.0.0.7');
	r.app.refuses = refusal('ELECTRUM_WRONG_CHAIN', 'The Electrum server at 10.0.0.7:60401 does not say that it is on regtest.');
	await r.press('Use this server');
	assert.match(r.$('[role="alert"]').textContent, /does not say that it is on regtest/);
	assert.equal(r.$('input').value, '10.0.0.7', 'what was typed stays');
	r.app.refuses = null;
	await r.press('Use this server');
	assert.deepEqual(r.app.done.at(-1), ['change', 'one', { electrum: { ...SERVER, host: '10.0.0.7' } }]);
	assert.ok(r.button('Change'));
	await r.press('Change');
	await r.press('Back');
	assert.ok(r.button('Change'));
	assert.equal(r.app.done.length, 2);
});

test('its words can be shown again, and are gone when they are put away', async (t) => {
	const r = await open(t, READY);
	await r.press('Show the words');
	assert.match(r.text(), /Units of an asset and money in channels do not come back with them/);
	assert.deepEqual(r.app.done, [], 'not before a second press');
	await r.press('Show the words');
	assert.equal(r.$$('.seed-word').length, 12);
	assert.ok(!r.button('I have written them down'));
	await r.press('Back');
	assert.ok(!r.$('[data-testid="seed-words"]'));
	assert.equal(r.$('[data-testid="exchange-state"]').textContent, 'It runs.');
});

test('removing it says first what that means, and asks for its name', async (t) => {
	const r = await open(t, READY);
	await r.press('Remove');
	for (const said of [/can then no longer change, pay or be paid through it, and its link leads to no exchange any more/, /Its files stay on the disk/,
		/Its words still bring back bitcoin on the chain: import them as a new wallet/, /Units of an asset never come back with the words/]) assert.match(r.text(), said);
	const last = () => r.$('[data-testid="exchange-remove"]');
	assert.equal(last().disabled, true);
	await type(r.$('[data-testid="exchange-name"]'), 'asset exchange');
	assert.equal(last().disabled, true);
	await type(r.$('[data-testid="exchange-name"]'), 'Asset exchange');
	r.app.refuses = refusal('EXCHANGE_HAS_CHANNELS', 'A wallet still has a channel with it.');
	await click(last());
	await settle(10);
	assert.equal(r.$('[role="alert"]').textContent, 'A wallet still has a channel with it.');
	assert.equal(r.app.closed, 0);
	r.app.refuses = null;
	await click(last());
	await settle(400);
	assert.deepEqual(r.app.done.at(-1), ['remove', 'one', 'Asset exchange']);
	assert.equal(r.app.closed, 1);
});

test('of one that can never start here again it says what is lost', async (t) => {
	const r = await open(t, { ...READY, ...not('CANNOT_START_HERE', 'It can never start here again.', false) });
	assert.match(r.text(), /Any units in it are gone, and so is any money it has in channels\. The wallets behind it have to close their channels by force\./);
	assert.match(r.text(), /Its words still bring back bitcoin on the chain/);
	for (const vain of ['Try again', 'Turn on', 'Turn off', 'Change']) assert.ok(!r.button(vain), vain);
	assert.doesNotMatch(r.text(), /offer/);
	assert.ok(r.button('Show the words'));
	await r.press('Remove');
	assert.match(r.text(), /Any units in it are gone/);
	assert.doesNotMatch(r.text(), /can then no longer/);
});

test('one that was removed in another window says so', async (t) => {
	const r = await open(t, READY);
	r.app.gone = true;
	await settle(3100);
	assert.equal(r.app.asked, 2, 'it asks every three seconds and no more');
	assert.match(r.text(), /This asset exchange was removed\./);
	assert.ok(!r.button('Turn off'));
});
