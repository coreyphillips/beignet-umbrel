/**
 * Run with: npm test (from manager/ui).
 *
 * The settings dialog's row for the price sources: it asks nobody, not even
 * when its own dialog opens, and that dialog closes without taking the
 * settings, and what was typed into them, along.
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
