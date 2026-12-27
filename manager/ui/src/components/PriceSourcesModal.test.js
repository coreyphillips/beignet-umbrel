/**
 * Run with: npm test (from manager/ui).
 *
 * The dialog behind Settings, "Test price sources". It says who will be asked
 * and what they see before it asks anybody; one press asks each of them once;
 * then each has its price, its age and its time, or the reason it has none.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { click, render, settle } from '../../test/render.mjs';
import { manager } from '../api.js';
import PriceSourcesModal from './PriceSourcesModal.jsx';

const NAMES = ['Kraken', 'Coinbase', 'Bitstamp'];
const GOOD = {
	market: 'usd',
	price: '50025',
	why: null,
	agreePercent: 0.5,
	sources: [
		{ id: 'kraken', name: 'Kraken', price: '50005', ageMs: 850, tookMs: 1240, near: true, error: null },
		{ id: 'coinbase', name: 'Coinbase', price: '50025', ageMs: 3100, tookMs: 960, near: true, error: null },
		{ id: 'bitstamp', name: 'Bitstamp', price: null, ageMs: null, tookMs: 20_003, near: false, error: { code: 'slow' } }
	]
};

function stub(fn) {
	const before = manager.testPriceSources;
	manager.testPriceSources = fn;
	return () => {
		manager.testPriceSources = before;
	};
}

const mount = (props = {}) => render(PriceSourcesModal, { names: NAMES, torAvailable: true, onClose: () => {}, ...props });
const ask = (r) => r.$('[data-testid="price-test"]');

test('it says who will be asked and what they see, and asks nobody', async () => {
	let asked = 0;
	const restore = stub(async () => (asked += 1));
	const r = await mount();
	try {
		assert.match(r.text(), /asks Kraken, Coinbase and Bitstamp once/i);
		assert.match(r.text(), /a Tor exit, not your home/);
		assert.match(r.text(), /nothing about you, your wallets or this app/);
		assert.equal(ask(r).textContent, 'Ask them now');
		assert.equal(r.$$('.detail-row').length, 0);
		await settle(50);
		assert.equal(asked, 0);
	} finally {
		await r.unmount();
		restore();
	}
});

test('one press asks once; each then has its price, its age and its time, or what failed', async () => {
	let asked = 0;
	let arrive;
	const restore = stub(() => {
		asked += 1;
		return new Promise((resolve) => {
			arrive = () => resolve(GOOD);
		});
	});
	const r = await mount();
	try {
		await click(ask(r));
		assert.equal(asked, 1);
		assert.equal(ask(r).disabled, true, 'a second press has to wait');
		assert.match(r.text(), /Asking over Tor/);
		assert.deepEqual(r.$$('.detail-label').map((l) => l.textContent), NAMES);
		arrive();
		await settle(20);
		assert.deepEqual(
			r.$$('.detail-row').map((row) => row.textContent),
			[
				'Kraken$50,005.00Less than a second old. Answered in 1.2 seconds.',
				'Coinbase$50,025.003 seconds old. Answered in 1.0 seconds.',
				'BitstampIt did not answer in time.'
			]
		);
		assert.equal(
			r.$('[data-testid="price-verdict"]').textContent,
			'A bitcoin costs $50,025.00. Kraken and Coinbase are within 0.5% of that, and two are enough.'
		);
		assert.equal(ask(r).textContent, 'Ask again');
		await click(ask(r));
		assert.equal(asked, 2);
		assert.equal(r.$('[data-testid="price-verdict"]'), null, 'the last answers are gone while they are asked again');
		arrive();
		await settle(20);
	} finally {
		await r.unmount();
		restore();
	}
});

test('when it makes no price, none is shown', async () => {
	const restore = stub(async () => ({ ...GOOD, price: null, why: 'few', sources: GOOD.sources.map((s, i) => (i ? { ...s, price: null, near: false, error: { code: 'refused', status: 403 } } : { ...s, near: false })) }));
	const r = await mount();
	try {
		await click(ask(r));
		await settle(20);
		const said = r.$('[data-testid="price-verdict"]').textContent;
		assert.equal(said, 'Only Kraken gave a price. Two have to agree, so there is no price.');
		assert.equal(r.$$('.detail-row')[1].textContent, 'CoinbaseIt refuses the Tor exit it was asked from. The next try takes another one.');
	} finally {
		await r.unmount();
		restore();
	}
});

test('without Tor the button is off, and it says that nobody is asked another way', async () => {
	let asked = 0;
	const restore = stub(async () => (asked += 1));
	const r = await mount({ torAvailable: false });
	try {
		assert.match(r.text(), /Tor is not available on this Umbrel, and they are never asked without it/);
		assert.equal(ask(r).disabled, true);
		await click(ask(r));
		assert.equal(asked, 0);
	} finally {
		await r.unmount();
		restore();
	}
});

test('a manager that cannot be reached is said in plain words, and it can be tried again', async () => {
	const failures = [
		[new TypeError('Failed to fetch'), 'The app did not answer. Try again in a moment.'],
		[Object.assign(new Error('Request failed (500)'), { status: 500 }), 'Request failed (500)']
	];
	for (const [failure, said] of failures) {
		const restore = stub(async () => {
			throw failure;
		});
		const r = await mount();
		try {
			await click(ask(r));
			await settle(20);
			assert.equal(r.$('.error-note').textContent, said);
			assert.equal(ask(r).disabled, false);
			assert.equal(r.$$('.detail-row').length, 0);
		} finally {
			await r.unmount();
			restore();
		}
	}
});
