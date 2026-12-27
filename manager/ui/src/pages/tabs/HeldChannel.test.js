/**
 * Run with: npm test (from manager/ui).
 *
 * A channel the engine holds: a splice it took in at zero confirmations lost
 * one of its coins to another transaction. The wallet's side of the whole
 * channel leaves the daemon's balance and /info says nothing of it, so each
 * page that shows a balance names the held sum, and the channel's row says why
 * it takes no payments and what its owner can do.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { click, render, settle } from '../../../test/render.mjs';
import { ToastProvider } from '../../components/Toast.jsx';
import WalletsPage from '../WalletsPage.jsx';
import ChannelsTab from './ChannelsTab.jsx';
import OverviewTab from './OverviewTab.jsx';
import SendTab from './SendTab.jsx';
import LfbwOverviewTab from './lfbw/LfbwOverviewTab.jsx';

const PK = '03' + '22'.repeat(32);
const CONFLICT = { spliceTxid: 'a'.repeat(64), conflictTxid: 'b'.repeat(64), inputIndex: 1, height: 200, exit: 'earlier-funding-close' };
const row = (fundingConflict) => ({
	channelId: 'c'.repeat(64),
	peerPubkey: PK,
	state: 'NORMAL',
	htlcUsable: !fundingConflict,
	capacitySats: 500_000,
	localBalanceSats: 90_000,
	remoteBalanceSats: 410_000,
	maxSendableSats: 0,
	...(fundingConflict ? { fundingConflict } : {})
});
const HELD = row(CONFLICT);
const STUCK = row({ ...CONFLICT, exit: 'none', exitBlockedBy: 'a later commitment was signed after the adoption' });
/** 60,000 sats were in the channel; the splice that cannot confirm brought 30,000. */
const BALANCE = { onchain: 5_000, lightning: 0, total: 5_000, splicingSats: 0, conflictedSats: 60_000 };
const INFO = { onchainBalanceSats: 5_000, lightningBalanceSats: 0, channelCount: 1, peerCount: 1, blockHeight: 210 };
const lfRec = (more) => ({ id: 'w1', network: 'mainnet', lfbw: { enabled: true, mode: 'external', primaryPubkey: PK, trusted: true, setup: 'ready', ...more } });

function stubApi({ channels = [HELD], balance = BALANCE } = {}) {
	const calls = [];
	const answers = {
		'/info': INFO,
		'/balance': balance,
		'/channels': channels,
		'/liquidity': { channelCount: 1, activeChannelCount: 0, maxSendableSats: 0, totalLocalBalanceSats: 0 },
		'/peers': [{ pubkey: PK, state: 'connected' }],
		'/utxos': [{ valueSats: 5_000, height: 100 }]
	};
	return {
		calls,
		get: async (path) => {
			calls.push(['GET', path]);
			// A new object each time, as an answer over HTTP is: the wallet list writes into the one it gets.
			return structuredClone(answers[path] ?? null);
		},
		post: async (path, body) => {
			calls.push(['POST', path, body]);
			return {};
		}
	};
}

/** The manager behind the page; `api` answers for each wallet's own daemon when the page asks it by path. */
function stubManager({ wallets = [], api } = {}) {
	const before = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const path = String(url);
		const wallet = /^\/wallets\/w1\/api(\/.*)$/.exec(path);
		const result = path === '/api/wallets' ? wallets : wallet && api ? await api.get(wallet[1]) : path === '/api/config' ? {} : [];
		return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
	};
	return () => {
		globalThis.fetch = before;
	};
}

async function show(type, props, manager) {
	const restore = stubManager(manager);
	const view = await render(() => createElement(MemoryRouter, null, createElement(ToastProvider, null, createElement(type, props))), {});
	await settle(60);
	return {
		...view,
		unmount: async () => {
			await view.unmount();
			restore();
		}
	};
}
const button = (view, words) => view.$$('button').find((b) => b.textContent.trim() === words);
// Told as a boolean: a failed comparison that holds an element prints the whole document, and does not end.
const offers = (view, words) => !!button(view, words);
const shows = (view, selector) => !!view.$(selector);
const WHY = /can never confirm, because another transaction spent one of its coins\. The channel takes no payments, and its figures still count that splice\./;

test('the Overview names the held sum beside the Lightning balance it left', async () => {
	const props = { id: 'w1', info: INFO, health: {}, rec: {}, tick: 0, config: {}, go: () => {}, bump: () => {} };
	const view = await show(OverviewTab, { ...props, api: stubApi() });
	try {
		assert.match(view.$('[data-testid="overview-held"]').textContent, /^60,000 sats are on hold in a channel, and in no balance here\..*Channels tab/);
		const tile = view.$$('.stat').find((s) => s.querySelector('.stat-label')?.textContent === 'Lightning');
		assert.match(tile.querySelector('.stat-sub').textContent, /^\+ 60,000 sats on hold$/);
	} finally {
		await view.unmount();
	}
	const well = await show(OverviewTab, { ...props, api: stubApi({ channels: [row()], balance: { onchain: 5_000, lightning: 90_000, total: 95_000 } }) });
	try {
		assert.doesNotMatch(well.text(), /on hold/, 'a wallet with nothing held reads as before');
	} finally {
		await well.unmount();
	}
});

test('the wallet list names it on the card and beside the total, and asks for it only when a channel is held', async () => {
	const wallets = [{ id: 'w1', name: 'Main', network: 'mainnet', status: 'running' }];
	const api = stubApi();
	const view = await show(WalletsPage, {}, { wallets, api });
	try {
		assert.match(view.$('[data-testid="wallet-held-sats-w1"]').textContent, /^\+ 60,000 sats on hold/);
		assert.match(view.$('.rail-legend').textContent, /On hold 60,000 sats/);
	} finally {
		await view.unmount();
	}
	const plain = stubApi({ channels: [row()] });
	const well = await show(WalletsPage, {}, { wallets, api: plain });
	try {
		await settle(4100);
		assert.equal(shows(well, '[data-testid="wallet-card-w1"]'), true);
		assert.equal(shows(well, '[data-testid="wallet-held-sats-w1"]'), false);
		assert.doesNotMatch(well.$('.rail-legend').textContent, /On hold/);
		assert.equal(plain.calls.some(([, path]) => path === '/balance'), false, 'a wallet with nothing held is asked nothing more');
	} finally {
		await well.unmount();
	}
});

test('a held channel says in its row why it takes no payments and that a force close returns the balance', async () => {
	const api = stubApi();
	const view = await show(ChannelsTab, { id: 'w1', api, rec: {}, tick: 0, bump: () => {} });
	try {
		assert.equal(view.$('.channel-state .badge').textContent, 'On hold');
		assert.match(view.$('.channel-held').textContent, WHY);
		assert.match(view.$('.channel-held').textContent, /Force close it .* to get its balance back on-chain/);

		await click(view.$('tr.row-clickable'));
		await settle(60);
		assert.match(view.$('.detail').textContent, WHY);
		assert.equal(offers(view, 'Splice in'), false, 'the engine refuses a splice of it');

		await click(button(view, 'Close channel'));
		await settle(60);
		assert.equal(offers(view, 'Close cooperatively'), false, 'and a cooperative close');
		await click(button(view, 'Force close'));
		assert.deepEqual(api.calls.filter(([method]) => method === 'POST'), [['POST', '/channel/forceclose', { channelId: HELD.channelId }]]);
	} finally {
		await view.unmount();
	}
});

test('a held channel without a safe force close says so, with the engine\'s reason, and offers none', async () => {
	const view = await show(ChannelsTab, { id: 'w1', api: stubApi({ channels: [STUCK] }), rec: {}, tick: 0, bump: () => {} });
	try {
		assert.match(view.$('.channel-held').textContent, /No force close of it is safe: a later commitment was signed after the adoption\. Its balance waits until one is, or until the peer closes the channel\.$/);
		await click(view.$('tr.row-clickable'));
		await settle(60);
		await click(button(view, 'Close channel'));
		await settle(60);
		assert.equal(offers(view, 'Close cooperatively'), false);
		assert.equal(offers(view, 'Force close'), false);
		assert.equal(offers(view, 'Cancel'), true);
	} finally {
		await view.unmount();
	}
});

test('a closed channel that was held is history, and an ordinary one offers both closes', async () => {
	const view = await show(ChannelsTab, { id: 'w1', api: stubApi({ channels: [row(), { ...HELD, channelId: 'd'.repeat(64), state: 'FORCE_CLOSED' }] }), rec: {}, tick: 0, bump: () => {} });
	try {
		assert.equal(shows(view, '.channel-held'), false);
		await click(view.$$('button.pill').find((b) => b.textContent === 'Closed (1)'));
		assert.equal(view.$('.channel-state .badge').textContent, 'Force closed');
		assert.equal(shows(view, '.channel-held'), false);
		await click(view.$$('button.pill').find((b) => b.textContent === 'Open (1)'));
		await click(view.$('tr.row-clickable'));
		await settle(60);
		await click(button(view, 'Close channel'));
		await settle(60);
		assert.equal(offers(view, 'Close cooperatively'), true);
		assert.equal(offers(view, 'Force close'), true);
	} finally {
		await view.unmount();
	}
});

test('a lightning-first wallet names the held sum instead of calling it a channel that is confirming', async () => {
	const view = await show(LfbwOverviewTab, { id: 'w1', api: stubApi(), info: INFO, rec: lfRec(), tick: 0, bump: () => {} });
	try {
		const said = view.text();
		assert.match(said, /60,000 sats are on hold in a channel, and in no balance here\./);
		assert.match(said, WHY);
		assert.match(said, /Advanced view/);
		assert.doesNotMatch(said, /still confirming/);
		assert.match(said, /5,000 sats stay on-chain while your channel is on hold\./);
		const pending = view.$$('.stat').find((s) => s.querySelector('.stat-label')?.textContent === 'Pending');
		assert.equal(pending.querySelector('.stat-sub').textContent, 'on-chain', 'nothing moves into a channel on hold');
		assert.equal(view.$$('.card').find((c) => /^Your channel/.test(c.textContent)).querySelector('.badge').textContent, 'on hold');
	} finally {
		await view.unmount();
	}
});

test('Send names the hold when nothing else can send, and asks for no channel and no deposit', async () => {
	for (const [rec, where] of [[{ network: 'mainnet' }, /Force close it \(Channels tab\)/], [lfRec(), /Force close it \(Advanced view, Channels\)/]]) {
		const view = await show(SendTab, { id: 'w1', api: stubApi(), info: INFO, rec, tick: 0, bump: () => {} });
		try {
			assert.match(view.$('.info-note').textContent, WHY);
			assert.match(view.$('.info-note').textContent, where);
			assert.equal(button(view, 'Lightning').title, 'Your channel is on hold');
			if (rec.lfbw) assert.match(view.text(), /the channel with your primary node, and it is on hold\./);
			assert.doesNotMatch(view.text(), /Open one in the Channels tab|Deposit bitcoin|there is none open/);
		} finally {
			await view.unmount();
		}
	}
	const well = await show(SendTab, { id: 'w1', api: stubApi({ channels: [HELD, { ...row(), channelId: 'e'.repeat(64) }] }), info: INFO, rec: { network: 'mainnet' }, tick: 0, bump: () => {} });
	try {
		assert.doesNotMatch(well.text(), /on hold/i, 'another channel sends');
	} finally {
		await well.unmount();
	}
});

test('the channel with the previous primary, on hold, is said to be in no total and is not offered to be moved', async () => {
	const OLD = '02' + '33'.repeat(32), old = { ...HELD, channelId: 'd'.repeat(64), peerPubkey: OLD };
	const rec = lfRec({ previousPrimary: { pubkey: OLD, walletId: null, at: 1 } }), balance = { ...BALANCE, lightning: 90_000, total: 95_000 };
	const card = async (channels) => {
		const view = await show(LfbwOverviewTab, { id: 'w1', api: stubApi({ channels, balance }), info: INFO, rec, tick: 0, bump: () => {} });
		return { view, text: view.$$('.card').find((c) => /^Channel with your previous primary/.test(c.textContent)).textContent };
	};
	const one = await card([row(), old]);
	try {
		assert.match(one.text, /This channel stays with the previous one, and its balance is not part of your Total while it is on hold\./);
		assert.equal(offers(one.view, 'Move funds to the new primary'), false);
	} finally {
		await one.view.unmount();
	}
	const two = await card([row(), old, { ...row(), channelId: 'e'.repeat(64), peerPubkey: OLD, localBalanceSats: 40_000 }]);
	try {
		assert.match(two.text, /its balance is part of your Total/);
		await click(button(two.view, 'Move funds to the new primary'));
		await settle(20);
		assert.match(two.view.text(), /The balance \(40,000 sats\)/, 'the held one is not promised');
	} finally {
		await two.view.unmount();
	}
});
