/**
 * Run with: npm test (from manager/ui).
 *
 * A payment that was meant to be a direct funding and is not looks like every
 * other send: same shape, same change output, same row. The reason exists in
 * the answer the payer's daemon gave and nowhere else, so the row is where it
 * has to be readable afterwards (umbrel #121).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { click, render, settle } from '../../../test/render.mjs';
import { ToastProvider } from '../../components/Toast.jsx';
import ActivityTab from './ActivityTab.jsx';

const FELL_BACK = 'a'.repeat(64);
const ORDINARY = 'b'.repeat(64);
const NODE = '02' + 'cd'.repeat(32);

const TXS = [
	{
		txid: FELL_BACK,
		type: 'sent',
		valueSats: -50_000,
		feeSats: 300,
		satsPerVbyte: 3,
		address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
		confirmed: false,
		height: null,
		timestamp: Date.now() - 60_000
	},
	{
		txid: ORDINARY,
		type: 'sent',
		valueSats: -20_000,
		feeSats: 200,
		satsPerVbyte: 2,
		address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
		confirmed: true,
		height: 908_000,
		timestamp: Date.now() - 3_600_000
	}
];

const FALLBACK = {
	timestamp: Date.now() - 59_000,
	reason: 'receiver declined the offer',
	address: TXS[0].address,
	amountSats: 50_000,
	nodeId: NODE,
	requestId: 'd'.repeat(32),
	txid: FELL_BACK,
	steps: [
		{ timestamp: Date.now() - 180_000, action: 'df_send_started', data: { requestId: 'd'.repeat(32) } },
		{ timestamp: Date.now() - 150_000, action: 'df_lane_skipped', data: { transportType: 2, reason: 'lane_not_established' } },
		{ timestamp: Date.now() - 60_000, action: 'df_send_refused', data: { reason: 'receiver declined the offer' } }
	]
};

const realFetch = globalThis.fetch;
test.beforeEach(() => {
	// The fallbacks come from the manager, not the daemon: the daemon was asked
	// for an ordinary send and made one.
	globalThis.fetch = async (url) => ({
		ok: true,
		status: 200,
		json: async () => ({
			ok: true,
			result: String(url).endsWith('/direct-funding/fallbacks') ? [FALLBACK] : []
		})
	});
});
test.afterEach(() => {
	globalThis.fetch = realFetch;
});

const api = {
	get: async (path) => {
		if (path === '/transactions') return TXS;
		return [];
	},
	post: async () => ({})
};

async function mount(walletApi = api) {
	const view = await render(ToastProvider, {
		children: createElement(ActivityTab, {
			id: 'w1',
			api: walletApi,
			info: { blockHeight: 908_214 },
			rec: { network: 'mainnet' },
			tick: 0,
			bump: () => {}
		})
	});
	await settle(50);
	return view;
}

test('the row of a payment that was meant to be a direct funding says so', async () => {
	const view = await mount();
	try {
		const rows = view.$$('tbody tr');
		assert.match(rows[0].textContent, /direct funding not taken/);
		assert.doesNotMatch(rows[1].textContent, /direct funding not taken/, 'an ordinary send is left alone');
	} finally {
		await view.unmount();
	}
});

test('opening it gives the reason, and which request was being paid', async () => {
	const view = await mount();
	try {
		await click(view.$$('tbody tr')[0]);
		await settle(20);
		const text = view.text();
		assert.match(text, /meant to be a direct funding/);
		assert.match(text, /That did not happen \(receiver declined the offer\)/);
		assert.match(text, /recipient node 02cdcd…cdcdcd/);
		assert.match(text, /request dddddd…dddddd/);
		// Where the time went before it fell back (umbrel #147).
		assert.deepEqual(
			view.$$('ol[aria-label="Direct funding steps"] li').map((li) => li.textContent.replace(/^.*? s /, '')),
			['Offer sent', 'Route skipped: onion message (could not connect)', 'Refused (receiver declined the offer)']
		);
	} finally {
		await view.unmount();
	}
});

test('bumping the fee by RBF carries the reason to the replacement', async () => {
	const REPLACEMENT = 'e'.repeat(64);
	const posted = [];
	const listing = globalThis.fetch;
	globalThis.fetch = async (url, init = {}) => {
		if (init.method !== 'POST') return listing(url, init);
		posted.push({ url: String(url), body: JSON.parse(init.body) });
		return { ok: true, status: 200, json: async () => ({ ok: true, result: { persisted: true } }) };
	};
	const boostApi = {
		get: async (path) => {
			if (path === '/transactions') return TXS;
			if (path === '/transactions/boostable') return { rbf: [{ txid: FELL_BACK }], cpfp: [] };
			return [];
		},
		post: async (path) =>
			path === '/tx/boost'
				? { txid: REPLACEMENT, boostType: 'rbf', feeSats: 900, originalTxid: FELL_BACK }
				: {}
	};
	const view = await mount(boostApi);
	try {
		await click(view.$$('tbody tr button').find((button) => button.textContent.trim() === 'Bump fee'));
		await settle(20);
		await click(view.$$('button').filter((b) => b.textContent.trim() === 'Bump fee').pop());
		await settle(20);
		// RBF replaces the transaction the reason was recorded against, and the
		// row it would be shown on goes with it.
		const note = posted.find((p) => p.url.endsWith('/direct-funding/fallbacks'));
		assert.ok(note, 'the reason followed the replacement');
		assert.equal(note.body.txid, REPLACEMENT);
		assert.equal(note.body.reason, FALLBACK.reason);
		assert.equal(note.body.nodeId, NODE);
	} finally {
		await view.unmount();
	}
});

test('a transaction with no fallback against it is shown as it always was', async () => {
	const view = await mount();
	try {
		await click(view.$$('tbody tr')[1]);
		await settle(20);
		assert.doesNotMatch(view.text(), /meant to be a direct funding/);
	} finally {
		await view.unmount();
	}
});

test('All interleaves both rails by the displayed date and keeps their detail views and filters', async () => {
	const hash = 'f'.repeat(64);
	const txs = [
		{ ...TXS[0], timestamp: 5000 },
		{ ...TXS[1], timestamp: 1000, confirmTimestamp: 9000 }
	];
	const payment = { paymentHash: hash, direction: 'INCOMING', status: 'COMPLETED', amountSats: 1200, createdAt: 2000, completedAt: 8000 };
	const api = {
		get: async (path) => {
			if (path === '/transactions') return txs;
			if (path === '/payments') return [payment, { ...payment, paymentHash: 'asset-payment', auxiliary: true }];
			if (path === '/utxos') return [{ txid: 'unspent', vout: 1, valueSats: 50 }];
			return [];
		}
	};
	const view = await mount(api);
	const ids = () => view.$$('tbody td.mono[title]').map((cell) => cell.title);
	const pick = (label) => click(view.$$('.pill').find((pill) => pill.textContent.trim() === label));
	try {
		assert.equal(view.$('.pill[aria-pressed="true"]').textContent, 'All');
		assert.deepEqual(ids(), [ORDINARY, hash, FELL_BACK]);
		assert.deepEqual(view.$$('tbody td:first-child .wallet-meta').map((rail) => rail.textContent), ['On-chain', 'Lightning', 'On-chain']);
		await pick('On-chain');
		assert.deepEqual(ids(), [FELL_BACK, ORDINARY]);
		await pick('Lightning');
		assert.deepEqual(ids(), [hash]);
		await pick('Coins');
		assert.match(view.text(), /Unspent outputs/);
		await pick('All');
		assert.deepEqual(ids(), [ORDINARY, hash, FELL_BACK]);
		await click(view.$$('tbody button[aria-haspopup="dialog"]')[1]);
		assert.match(view.$('[role="dialog"]').textContent, /Lightning payment/);
	} finally {
		await view.unmount();
	}
});

test('All initially shows the newest 50 entries and can reveal the remaining history', async () => {
	const payments = Array.from({ length: 51 }, (_, i) => ({
		paymentHash: `payment-${i}`,
		direction: 'INCOMING',
		status: 'PENDING',
		amountSats: 100,
		createdAt: 2000 + i
	}));
	const view = await mount({
		get: async (path) => {
			if (path === '/payments') return payments;
			if (path === '/transactions') return [{ ...TXS[0], timestamp: 1000 }];
			return [];
		}
	});
	const ids = () => view.$$('tbody td.mono[title]').map((cell) => cell.title);
	const more = () => view.$$('button').find((button) => button.textContent.trim() === 'Show more');
	try {
		const newest = payments.map((p) => p.paymentHash).reverse();
		assert.deepEqual(ids(), newest.slice(0, 50));
		await click(more());
		assert.deepEqual(ids(), [...newest, FELL_BACK]);
		assert.equal(more(), undefined);
		await click(view.$$('tbody button[aria-haspopup="dialog"]').at(-1));
		assert.match(view.$('[role="dialog"]').textContent, /receiver declined the offer/);
	} finally {
		await view.unmount();
	}
});
