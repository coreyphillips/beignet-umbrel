import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { LazyMotion, domMax } from 'motion/react';
import { click, render } from '../../test/render.mjs';
import { AmountField, Stat, StatAmount } from './ui.jsx';
import WalletHero from './WalletHero.jsx';
import { setUnit } from '../lib/units.js';

const page = (...children) => render(LazyMotion, { features: domMax, strict: true, children: h('div', null, ...children) });
const words = (element) => element.textContent.replace(/\s+/g, ' ').trim();

test.afterEach(() => setUnit('sats'));

test('pressing the total takes every amount beside it through the units', async () => {
	const view = await page(
		h(WalletHero, { id: 'w', label: 'Total', num: 1234567, onchain: 1000000, lightning: 234567 }, [
			h(Stat, { key: 'on', label: 'On-chain', num: 1000000, sats: true }),
			h(Stat, { key: 'ch', label: 'Channels', num: 4 }),
			h(Stat, { key: 'fee', label: 'Fee', value: h(StatAmount, { n: 100 }) }),
			h(Stat, { key: 'ppm', label: 'Rate', value: h(StatAmount, { n: 1000, unit: 'ppm' }) })
		])
	);
	const now = () => [words(view.$('.total')), ...view.$$('.hero-stats .stat-value').map(words)];
	try {
		const total = view.$('button.total');
		assert.deepEqual(now(), ['1,234,567sats', '1,000,000sats', '4', '100sats', '1,000ppm']);
		assert.equal(total.title, 'Show amounts in ₿');
		await click(total);
		assert.deepEqual(now(), ['₿1,234,567', '₿1,000,000', '4', '₿100', '1,000ppm']);
		assert.equal(total.title, 'Show amounts in BTC');
		await click(total);
		assert.deepEqual(now(), ['0.01234567BTC', '0.01000000BTC', '4', '0.00000100BTC', '1,000ppm']);
		assert.equal(localStorage.getItem('beignet-unit'), 'btc');
		await click(total);
		assert.deepEqual(now(), ['1,234,567sats', '1,000,000sats', '4', '100sats', '1,000ppm']);
	} finally {
		await view.unmount();
	}
});

test('the digits of a total stay where they are when its unit changes', async () => {
	const view = await page(h(Stat, { hero: true, label: 'Total', num: 1234567 }));
	const cells = () => view.$$('.roll-cell');
	try {
		const before = cells();
		await click(view.$('.total'));
		await click(view.$('.total'));
		assert.equal(cells().length, 9, 'a whole bitcoin and eight decimals');
		assert.deepEqual(cells().slice(-7), before);
	} finally {
		await view.unmount();
	}
});

test('a total that is not known yet is nothing to press', async () => {
	const view = await page(h(Stat, { hero: true, label: 'Total', num: null }));
	try {
		assert.equal(view.$('button'), null);
		assert.equal(words(view.$('.stat-value')), '-');
	} finally {
		await view.unmount();
	}
});

test('a field typed in sats is measured in sats', async () => {
	setUnit('btc');
	const view = await page(h(AmountField, { label: 'Amount (sats)', value: '', max: 50000, onChange() {}, onMax() {} }));
	try {
		assert.match(words(view.$('.amount-scale')), /50,000 sats$/);
	} finally {
		await view.unmount();
	}
});
