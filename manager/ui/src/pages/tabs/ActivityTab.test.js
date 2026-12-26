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
import { click, render, select, settle } from '../../../test/render.mjs';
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

const activityIds = (view) => view.$$('tbody td.mono[title]').map((cell) => cell.title);
const sortHeading = (view, label) => view.$$('thead th').find((th) => th.textContent.includes(label));

test('the row of a payment that was meant to be a direct funding says so', async () => {
	const view = await mount();
	try {
		const rows = view.$$('tbody tr.row-clickable');
		assert.match(rows[0].textContent, /direct funding not taken/);
		assert.doesNotMatch(rows[1].textContent, /direct funding not taken/, 'an ordinary send is left alone');
	} finally {
		await view.unmount();
	}
});

test('opening it gives the reason, and which request was being paid', async () => {
	const view = await mount();
	try {
		await click(view.$$('tbody tr.row-clickable')[0]);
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
		await click(view.$$('tbody tr.row-clickable button').find((button) => button.textContent.trim() === 'Bump fee'));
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
		await click(view.$$('tbody tr.row-clickable')[1]);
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
	const pick = (label) => click(view.$$('.pill').find((pill) => pill.textContent.trim() === label));
	try {
		assert.equal(view.$('.pill[aria-pressed="true"]').textContent, 'All');
		assert.equal(sortHeading(view, 'When').getAttribute('aria-sort'), 'descending');
		assert.deepEqual(activityIds(view), [ORDINARY, hash, FELL_BACK]);
		const rails = view.$$('tbody tr.row-clickable').map((row) => row.cells[0].querySelector('svg[role="img"]'));
		assert.deepEqual(rails.map((icon) => icon?.getAttribute('aria-label')), ['On-chain', 'Lightning', 'On-chain']);
		assert.deepEqual(view.$$('tbody tr.row-clickable').map((row) => row.cells[1].querySelector('button').textContent), ['sent', 'received', 'sent']);
		await pick('On-chain');
		assert.deepEqual(activityIds(view), [FELL_BACK, ORDINARY]);
		await pick('Lightning');
		assert.deepEqual(activityIds(view), [hash]);
		await pick('Coins');
		assert.match(view.text(), /Unspent outputs/);
		await pick('All');
		assert.deepEqual(activityIds(view), [ORDINARY, hash, FELL_BACK]);
		await click(view.$$('tbody button[aria-haspopup="dialog"]')[1]);
		assert.match(view.$('[role="dialog"]').textContent, /Lightning payment/);
	} finally {
		await view.unmount();
	}
});

test('All sorts each column in both directions using the displayed values and full IDs', async () => {
	// The shortened IDs look identical. Their middle digits determine the order.
	const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((letter) => '123abc' + letter.repeat(52) + '000def');
	const txs = [
		{ ...TXS[0], txid: a, valueSats: -11000, feeSats: 10, timestamp: 2000 },
		{ ...TXS[1], txid: b, type: 'received', valueSats: 400, feeSats: 0, timestamp: 4000 }
	];
	const payments = [
		{ paymentHash: c, direction: 'OUTGOING', status: 'FAILED', amountSats: 20000, feeSats: null, createdAt: 3000 },
		{ paymentHash: d, direction: 'INCOMING', status: 'COMPLETED', amountSats: 300, feeSats: 50, createdAt: 1000 }
	];
	const view = await mount({ get: async (path) => ({ '/transactions': txs, '/payments': payments })[path] || [] });
	try {
		for (const [label, direction, first, second] of [
			['Rail', 'ascending', [c, d, b, a], [b, a, c, d]],
			['Direction', 'ascending', [b, d, c, a], [c, a, b, d]],
			['Amount', 'descending', [c, a, b, d], [d, b, a, c]],
			['Fee', 'descending', [d, a, b, c], [b, a, d, c]],
			['Status', 'ascending', [d, b, c, a], [a, c, b, d]],
			['ID', 'ascending', [a, b, c, d], [d, c, b, a]],
			['When', 'descending', [b, c, a, d], [d, a, c, b]]
		]) {
			const heading = sortHeading(view, label);
			const button = heading.querySelector('button');
			await click(button);
			assert.equal(heading.getAttribute('aria-sort'), direction, label);
			assert.deepEqual(activityIds(view), first, label);
			await click(button);
			assert.equal(heading.getAttribute('aria-sort'), direction === 'ascending' ? 'descending' : 'ascending', label);
			assert.deepEqual(activityIds(view), second, label);
			assert.equal(view.$$('th[aria-sort]').length, 1);
		}

		const picker = view.$$('label').find((label) => label.textContent.includes('Sort by')).control;
		const directionButton = (name) => view.$$('button').find((button) => button.textContent.startsWith(name));
		assert.equal(picker.selectedOptions[0].textContent, 'When');
		assert.ok(directionButton('Ascending'), 'the picker reflects the last header click');
		await select(picker, 'fee');
		assert.equal(sortHeading(view, 'Fee').getAttribute('aria-sort'), 'descending');
		assert.deepEqual(activityIds(view), [d, a, b, c]);
		await click(directionButton('Descending'));
		assert.ok(directionButton('Ascending'));
		assert.equal(sortHeading(view, 'Fee').getAttribute('aria-sort'), 'ascending');
		assert.deepEqual(activityIds(view), [b, a, d, c]);
	} finally {
		await view.unmount();
	}
});

test('All sorts the entire history before paging and opens details from the sorted rows', async () => {
	const payments = Array.from({ length: 51 }, (_, i) => ({
		paymentHash: `payment-${i}`,
		direction: 'INCOMING',
		status: 'PENDING',
		amountSats: 100 + i,
		createdAt: 2000 + i
	}));
	const view = await mount({
		get: async (path) => {
			if (path === '/payments') return payments;
			if (path === '/transactions') return [{ ...TXS[0], timestamp: 1000 }];
			return [];
		}
	});
	const more = () => view.$$('button').find((button) => button.textContent.trim() === 'Show more');
	try {
		const newest = payments.map((p) => p.paymentHash).reverse();
		assert.deepEqual(activityIds(view), newest.slice(0, 50));
		const amountSort = sortHeading(view, 'Amount').querySelector('button');
		await click(amountSort);
		assert.deepEqual(activityIds(view), [FELL_BACK, ...newest.slice(0, 49)]);
		await click(more());
		assert.deepEqual(activityIds(view), [FELL_BACK, ...newest]);
		await click(amountSort);
		assert.deepEqual(activityIds(view), [...payments.map((p) => p.paymentHash), FELL_BACK]);
		assert.equal(more(), undefined);
		await click(view.$$('tbody button[aria-haspopup="dialog"]').at(-1));
		assert.match(view.$('[role="dialog"]').textContent, /receiver declined the offer/);
	} finally {
		await view.unmount();
	}
});
