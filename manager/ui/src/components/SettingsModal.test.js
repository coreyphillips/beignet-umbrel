/**
 * Run with: npm test (from manager/ui).
 *
 * The settings dialog's row for the price sources: it asks nobody, not even
 * when its own dialog opens, and that dialog closes without taking the
 * settings, and what was typed into them, along.
 *
 * And its row for the asset exchange, which is there only on a box that can
 * have one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { click, render, select, settle } from '../../test/render.mjs';
import { manager } from '../api.js';
import { mockRequest } from '../mock/mockApi.js';
import { ToastProvider } from './Toast.jsx';
import SettingsModal from './SettingsModal.jsx';

test('the price sources open over the settings, ask nobody, and close alone', async () => {
	const config = { ...(await mockRequest('/api/config')), priceSources: ['One', 'Another', 'A Third'] };
	const asked = [];
	const before = { ...manager };
	Object.assign(manager, {
		listWallets: async () => [],
		guardianCandidates: async () => [],
		discoverElectrum: async () => ({ servers: [] }),
		testPriceSources: async () => asked.push('price')
	});
	let closed = 0;
	const r = await render(ToastProvider, {
		children: createElement(SettingsModal, { config, onClose: () => (closed += 1), onSaved: () => {} })
	});
	const dialogs = () => r.$$('[role="dialog"] h3').map((h) => h.firstChild.textContent);
	try {
		const row = r.$('[data-section="bitcoin-price"]');
		assert.match(row.textContent, /whether One, Another and A Third tell/, 'whoever the manager says it asks');
		assert.match(row.textContent, /Nobody is asked until you start the test/);
		await select(r.$('[data-section="network"] select'), 'testnet');

		await click(r.$('[data-testid="settings-price"]'));
		assert.deepEqual(dialogs(), ['Settings', 'Test price sources']);
		assert.match(r.text(), /This asks One, Another and A Third once/);
		assert.deepEqual(asked, []);

		// A press beside the dialog, the way a mouse makes it, closes it alone.
		await act(async () => {
			r.$$('.modal')[1].dispatchEvent(new globalThis.window.MouseEvent('mousedown', { bubbles: true }));
		});
		await settle(400);
		assert.deepEqual(dialogs(), ['Settings']);
		assert.equal(closed, 0);
		assert.equal(r.$('[data-section="network"] select').value, 'testnet');
	} finally {
		await r.unmount();
		Object.assign(manager, before);
	}
});

const EXCHANGE = { id: 'one', name: 'Asset exchange', network: 'regtest', phrasePending: false, ready: true, reason: null };
const LISTS = [
	['nothing on a box that can make none', 'mainnet', { networks: [], exchanges: [] }, null],
	['nothing while the default network has none', 'mainnet', { networks: ['regtest'], exchanges: [] }, null],
	['nothing when the app does not know of it', 'regtest', new Error('Request failed (404)'), null],
	['a way to make one', 'regtest', { networks: ['regtest'], exchanges: [] }, /A wallet of its own that asset wallets connect to.*Set up$/],
	['the one that is here', 'regtest', { networks: ['regtest'], exchanges: [EXCHANGE] }, /Asset exchange \(regtest\): It runs\.Open/],
	['also on another default network', 'mainnet', { networks: [], exchanges: [{ ...EXCHANGE, ready: false, reason: { message: 'You turned it off.' } }] }, /Asset exchange \(regtest\): You turned it off\.Open/],
	['that its words are not confirmed', 'regtest', { networks: ['regtest'], exchanges: [{ ...EXCHANGE, phrasePending: true }] }, /Asset exchange \(regtest\): Its words are not confirmed yet\.Open/],
	['a list that cannot be read', 'mainnet', Object.assign(new Error('The list of asset exchanges on this Umbrel could not be read.'), { code: 'REGISTRY_UNREADABLE', status: 409 }), /could not be read\.$/]
];
for (const [what, defaultNetwork, list, expected] of LISTS) test('the row of the asset exchange: ' + what, async () => {
	const config = { ...(await mockRequest('/api/config')), defaultNetwork };
	const before = { ...manager };
	Object.assign(manager, {
		listWallets: async () => [],
		guardianCandidates: async () => [],
		discoverElectrum: async () => ({ servers: [] }),
		assetExchanges: async () => {
			if (list instanceof Error) throw list;
			return list;
		},
		assetExchange: async () => ({ ...EXCHANGE, electrum: { host: 'x', port: 1 }, wanted: true, link: null, linkProblem: null, wallets: [], warnings: [] })
	});
	const r = await render(ToastProvider, { children: createElement(SettingsModal, { config, onClose: () => {}, onSaved: () => {} }) });
	try {
		await settle(10);
		await click(r.$('[data-section="backup"] .help-btn'));
		assert.match(document.querySelector('.help-pop').textContent, list.exchanges?.length
			? /needs to become this one, but for the asset exchange, which is never in it\.$/ : /needs to become this one\.$/);
		const row = r.$('[data-section="asset-exchange"]');
		if (!expected) return assert.ok(!row);
		assert.match(row.textContent, expected);
		const button = row.querySelector('button.btn');
		if (list instanceof Error) return assert.ok(!button);
		await click(button);
		assert.deepEqual(r.$$('[role="dialog"] h3').map((h) => h.firstChild.textContent), ['Settings', 'Asset exchange (regtest)']);
	} finally {
		await r.unmount();
		Object.assign(manager, before);
	}
});
