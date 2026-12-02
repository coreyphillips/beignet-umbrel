/**
 * Run with: npm test (from manager/ui).
 *
 * The channel detail modal for a CLOSED/FORCE_CLOSED channel, pinned where it
 * failed in the field (beignet #212): a force-closed channel whose detail view
 * offered a Reconnect button and routing advice, and could not say what
 * happened or when. Now:
 *
 *   1. the History section renders the manager's recorded story, including
 *      the watchdog reason code that explains the close
 *   2. the live-channel apparatus (Reconnect, HTLC slots, routing policy) is
 *      not shown for a closed channel
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { assetsBackend } from '../../../test/assets-backend.mjs';
import { click, render, select, settle, type } from '../../../test/render.mjs';
import { ToastProvider } from '../../components/Toast.jsx';
import ChannelsTab from './ChannelsTab.jsx';

const CLOSED_ID = 'c'.repeat(64);
const HISTORY = [
	{ timestamp: 1752000000000, event: 'channel:opening', channelId: CLOSED_ID },
	{ timestamp: 1752000600000, event: 'channel:ready', channelId: CLOSED_ID },
	{
		timestamp: 1753300000000,
		event: 'node:error',
		channelId: CLOSED_ID,
		code: 'REESTABLISH_TIMEOUT_FORCE_CLOSED',
		message: 'stuck in AWAITING_REESTABLISH for > 2016 blocks, force-closing'
	},
	{
		timestamp: 1753300001000,
		event: 'channel:force-closing',
		channelId: CLOSED_ID,
		initiator: 'local'
	}
];

/** A daemon stub: one open channel, one force-closed one. */
function stubApi({ channels, diagnostics } = {}) {
	return {
		get: async (path) => {
			if (path === '/channels') {
				return (
					channels || [
						{
							channelId: 'a'.repeat(64),
							peerPubkey: '02' + 'a'.repeat(64),
							capacitySats: 1_000_000,
							localBalanceSats: 500_000,
							remoteBalanceSats: 500_000,
							state: 'NORMAL'
						},
						{
							channelId: CLOSED_ID,
							peerPubkey: '02' + 'b'.repeat(64),
							capacitySats: 650_000,
							localBalanceSats: 189_825,
							remoteBalanceSats: 460_175,
							state: 'FORCE_CLOSED'
						}
					]
				);
			}
			if (path === '/peers') return [];
			if (path.startsWith('/graph/node')) return null;
			if (path.startsWith('/channel/health')) {
				return { htlcCount: 1, maxHtlcs: 483, warnings: [] };
			}
			if (path.startsWith('/channel/policy')) {
				return { feeBaseMsat: 1000, feeProportionalMillionths: 1, cltvExpiryDelta: 40 };
			}
			if (path.startsWith('/channel/diagnostics')) {
				return (
					diagnostics || {
						state: 'FORCE_CLOSED',
						isPeerConnected: false,
						issues: ['NOT_NORMAL: Channel state is FORCE_CLOSED']
					}
				);
			}
			return null;
		},
		post: async (path, reqBody) => {
			if (path === '/channel/update-policy') {
				return {
					updated: 1,
					policies: [
						{
							channelId: reqBody.channelId,
							feeBaseMsat: reqBody.feeBaseMsat,
							feeProportionalMillionths: reqBody.feeProportionalMillionths,
							cltvExpiryDelta: reqBody.cltvExpiryDelta
						}
					]
				};
			}
			return {};
		}
	};
}

/**
 * The manager answers /api/wallets/:id/channel-events with recorded history,
 * or fails every request when `fail` is set.
 */
function stubManagerFetch({ fail, history = HISTORY } = {}) {
	const original = globalThis.fetch;
	globalThis.fetch = async (url) => {
		const path = String(url);
		assert.ok(
			path.includes('/api/wallets/w1/channel-events'),
			`unexpected fetch ${path}`
		);
		if (fail) return { ok: false, json: async () => ({ ok: false }) };
		const channelId = new URL(path, 'http://x').searchParams.get('channelId');
		return {
			ok: true,
			json: async () => ({
				ok: true,
				result: channelId ? history.filter((e) => e.channelId === channelId) : history
			})
		};
	};
	return () => {
		globalThis.fetch = original;
	};
}

function tabProps(apiOverrides) {
	return { id: 'w1', api: stubApi(apiOverrides), rec: {}, tick: 0, bump: () => {} };
}

const wrapped = (props) => createElement(ToastProvider, null, createElement(ChannelsTab, props));

const buttonNamed = (within, label) =>
	[...within.querySelectorAll('button')].find((button) => button.textContent.trim() === label);

const modalText = (r) => {
	const detail = r.$('.detail');
	assert.ok(detail, 'detail modal is open');
	return detail.textContent.replace(/\s+/g, ' ').trim();
};

test('channel detail names the reserve direction and never infers a waiver from a zero amount', async () => {
	const restoreFetch = stubManagerFetch();
	const channel = {
		channelId: 'a'.repeat(64), peerPubkey: '02' + 'a'.repeat(64),
		capacitySats: 1_000_000, localBalanceSats: 500_000, remoteBalanceSats: 500_000,
		state: 'NORMAL', localReserveSats: 10000, remoteReserveSats: 0,
		localReserveWaived: false, remoteReserveWaived: true
	};
	let view = await render(wrapped, tabProps({ channels: [channel], diagnostics: { state: 'NORMAL', isPeerConnected: true, issues: [] } }));
	try {
		await settle(50);
		await click(view.$('tr.row-clickable'));
		await settle(50);
		assert.match(modalText(view), /Our reserve\s*10,000 sats\s*Peer reserve\s*Waived for this channel/);
		await view.unmount();
		view = await render(wrapped, tabProps({ channels: [{ ...channel, localReserveSats: 0, remoteReserveWaived: false }], diagnostics: { state: 'NORMAL', isPeerConnected: true, issues: [] } }));
		await settle(50);
		await click(view.$('tr.row-clickable'));
		await settle(50);
		assert.match(modalText(view), /Our reserve\s*0 sats\s*Peer reserve\s*0 sats/);
		assert.doesNotMatch(modalText(view), /Waived for this channel/);
	} finally {
		await view.unmount();
		restoreFetch();
	}
});

test('a force-closed channel tells its story and drops the live apparatus', async () => {
	const restoreFetch = stubManagerFetch();
	const r = await render(wrapped, tabProps());
	try {
		await settle(50);

		// Move to the Closed view and open the force-closed channel's detail.
		const closedPill = r.$$('button.pill').find((b) => /Closed \(1\)/i.test(b.textContent));
		assert.ok(closedPill, 'closed view pill exists');
		await click(closedPill);
		const row = r.$('tr.row-clickable');
		assert.ok(row, 'closed channel row exists');
		for (const action of ['Splice in', 'Splice out', 'Close', 'Reconnect']) {
			assert.equal(buttonNamed(row, action), undefined, `a closed channel has no ${action} action`);
		}
		await click(row);
		await settle(50);

		const text = modalText(r);
		// The story, with the reason the watchdog gave.
		assert.match(text, /History/i);
		assert.match(text, /REESTABLISH_TIMEOUT_FORCE_CLOSED/);
		assert.match(text, /Force close started by this node/);
		assert.match(text, /Channel ready/);
		// The live-channel apparatus is gone: nothing to reconnect, no slots to
		// fill, no routing advice for a channel that no longer routes.
		assert.doesNotMatch(text, /Reconnect/);
		assert.doesNotMatch(text, /HTLC slots/);
		assert.doesNotMatch(text, /Routing policy/);
		assert.doesNotMatch(text, /NOT_NORMAL/);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('a stale NORMAL row whose diagnostics answer FORCE_CLOSED renders as closed', async () => {
	// The list said NORMAL when it was fetched; by the time the modal asks for
	// diagnostics the channel is force-closed. Closedness must follow the same
	// fresh state the badge shows, or the modal offers Reconnect and routing
	// advice next to a FORCE_CLOSED badge.
	const restoreFetch = stubManagerFetch();
	const r = await render(
		wrapped,
		tabProps({
			channels: [
				{
					channelId: CLOSED_ID,
					peerPubkey: '02' + 'b'.repeat(64),
					capacitySats: 650_000,
					localBalanceSats: 189_825,
					remoteBalanceSats: 460_175,
					state: 'NORMAL'
				}
			],
			diagnostics: {
				state: 'FORCE_CLOSED',
				isPeerConnected: false,
				issues: ['NOT_NORMAL: Channel state is FORCE_CLOSED']
			}
		})
	);
	try {
		await settle(50);
		const row = r.$('tr.row-clickable');
		assert.ok(row, 'channel row exists');
		await click(row);
		await settle(50);

		const text = modalText(r);
		assert.match(text, /FORCE_CLOSED/);
		assert.doesNotMatch(text, /Reconnect/);
		assert.doesNotMatch(text, /HTLC slots/);
		assert.doesNotMatch(text, /Routing policy/);
		assert.doesNotMatch(text, /NOT_NORMAL/);
		assert.match(text, /History/i, 'closed channels always get the History row');
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('a failed history fetch is an error, never an empty history', async () => {
	const restoreFetch = stubManagerFetch({ fail: true });
	const r = await render(wrapped, tabProps());
	try {
		await settle(50);
		const closedPill = r.$$('button.pill').find((b) => /Closed \(1\)/i.test(b.textContent));
		await click(closedPill);
		const row = r.$('tr.row-clickable');
		await click(row);
		await settle(50);

		const text = modalText(r);
		assert.match(text, /Channel history could not be loaded/);
		assert.doesNotMatch(
			text,
			/No recorded history/,
			'an unreachable manager must not be presented as an empty record'
		);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('an open channel still shows the live apparatus, with history alongside', async () => {
	const restoreFetch = stubManagerFetch();
	// Diagnostics agree the channel is live; closedness follows them.
	const r = await render(
		wrapped,
		tabProps({ diagnostics: { state: 'NORMAL', isPeerConnected: true, issues: [] } })
	);
	try {
		await settle(50);

		const row = r.$('tr.row-clickable');
		assert.ok(row, 'open channel row exists');
		await click(row);
		await settle(50);

		const text = modalText(r);
		// Live rows stay for a live channel (the stub answers health/policy).
		assert.match(text, /HTLC slots/);
		assert.match(text, /Routing policy/);
		// No recorded events for this channel and it is open, so no History row.
		assert.doesNotMatch(text, /History/);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('channel rows and details keep close and offer splices unless the peer explicitly lacks support', async () => {
	const channels = [true, false, undefined].map((peerSupportsSplicing, i) => ({
		channelId: String(i).repeat(64), peerPubkey: '02' + String(i).repeat(64),
		capacitySats: 50_000, localBalanceSats: 30_000, remoteBalanceSats: 20_000,
		state: 'NORMAL', peerSupportsSplicing
	}));
	const restore = stubManagerFetch({ fail: true });
	const view = await render(wrapped, tabProps({
		channels, diagnostics: { state: 'NORMAL', isPeerConnected: true, issues: [] }
	}));
	try {
		for (const [index, c] of channels.entries()) {
			const row = view.$$('tr.row-clickable')[index];
			assert.ok(buttonNamed(row, 'Close'));
			for (const label of ['Splice in', 'Splice out']) {
				assert.equal(!!buttonNamed(row, label), c.peerSupportsSplicing !== false, label);
			}
			await click(row.querySelector('button[aria-label^="Details for "]'));
			await settle(10);
			assert.equal(/Splice in/.test(modalText(view)), c.peerSupportsSplicing !== false);
			assert.match(modalText(view), /Close channel/);
			await click(view.$('.modal-head button'));
			await settle(250);
		}
	} finally {
		await view.unmount();
		restore();
	}
});

test('row controls open splice and close forms for the selected channel and reconnect an offline peer directly', async () => {
	const restore = stubManagerFetch();
	const props = tabProps();
	const base = props.api;
	const [connected, second] = await base.get('/channels');
	const offline = { ...second, state: 'NORMAL', peerSupportsSplicing: true };
	const closed = { ...second, channelId: 'd'.repeat(64), state: 'CLOSED' };
	const posts = [];
	const peers = [{ pubkey: connected.peerPubkey, state: 'connected' }];
	props.api = {
		get: async (path) => {
			if (path === '/channels') return [connected, offline, closed];
			if (path === '/peers') return [...peers];
			return base.get(path);
		},
		post: async (path, body) => {
			posts.push([path, body]);
			if (path === '/peer/connect') peers.push({ pubkey: body.pubkey, state: 'connected' });
			return {};
		}
	};
	const view = await render(wrapped, props);
	const row = (channel) => view.$(`.channel-peer [title="${channel.peerPubkey}"]`).closest('tr');
	try {
		assert.equal(buttonNamed(row(connected), 'Reconnect'), undefined);
		for (const [action, title] of [
			['Splice in', 'Splice in (add funds)'],
			['Splice out', 'Splice out (remove funds)'],
			['Close', 'Close channel']
		]) {
			await click(buttonNamed(row(offline), action));
			const dialog = view.$('[role="dialog"]');
			assert.equal(view.$$('[role="dialog"]').length, 1);
			assert.equal(dialog.querySelector('h3').firstChild.textContent, title);
			if (action === 'Close') {
				assert.match(dialog.textContent, /02bbbb…bbbbbb/);
				assert.ok(buttonNamed(dialog, 'Close cooperatively'));
				assert.ok(buttonNamed(dialog, 'Force close'));
			} else {
				assert.match(dialog.textContent, /Channel cccccc…cccccc/);
			}
			await click(buttonNamed(dialog, 'Cancel'));
			assert.deepEqual(posts, [], 'opening and cancelling a form did not submit the action');
		}
		await click(buttonNamed(row(offline), 'Reconnect'));
		assert.deepEqual(posts, [['/peer/connect', { pubkey: offline.peerPubkey }]]);
		assert.equal(view.$('[role="dialog"]'), null);
		assert.equal(buttonNamed(row(offline), 'Reconnect'), undefined, 'the connected peer no longer needs a reconnect');
		await click(buttonNamed(view.container, 'Closed (1)'));
		for (const action of ['Splice in', 'Splice out', 'Close', 'Reconnect']) {
			assert.equal(buttonNamed(row(closed), action), undefined);
		}
	} finally {
		await view.unmount();
		restore();
	}
});

test('channel columns sort by their displayed data, with missing ages last in both directions', async () => {
	const day = 86400000;
	const now = Date.now();
	const rows = [
		{ channelId: 'b', peerPubkey: '02b', capacitySats: 12000, localBalanceSats: 1000, remoteBalanceSats: 11000, state: 'NORMAL' },
		{ channelId: 'a', peerPubkey: '02a', capacitySats: 900, localBalanceSats: 100, remoteBalanceSats: 800, state: 'SPLICING' },
		{ channelId: 'c', peerPubkey: '02c', capacitySats: 11000, localBalanceSats: 10500, remoteBalanceSats: 500, state: 'AWAITING_FUNDING_CONFIRMED' }
	];
	const aliases = { '02a': 'Zephyr', '02b': 'Lumen', '02c': 'Atlas' };
	const restore = stubManagerFetch({ history: [
		{ event: 'channel:opening', channelId: 'b', timestamp: now - day * 14 },
		{ event: 'channel:opening', channelId: 'a', timestamp: now - day * 3 },
		{ event: 'node:error', channelId: 'c', timestamp: now - day * 60 }
	] });
	const props = tabProps({ channels: rows });
	const base = props.api;
	props.api = { ...base, get: (path) => path.startsWith('/graph/node?pubkey=')
		? Promise.resolve({ alias: aliases[path.split('=')[1]] })
		: base.get(path) };
	const view = await render(wrapped, props);
	const peers = () => view.$$('.channel-peer .peer-alias').map((el) => el.textContent);
	const header = (label) => view.$$('.channel-sort').find((btn) => btn.firstChild.textContent === label);
	try {
		await settle(30);
		assert.deepEqual(peers(), ['Atlas', 'Lumen', 'Zephyr']);
		await click(header('Peer'));
		assert.deepEqual(peers(), ['Zephyr', 'Lumen', 'Atlas']);
		for (const [label, expected] of [
			['Capacity', ['Lumen', 'Atlas', 'Zephyr']],
			['Local', ['Atlas', 'Lumen', 'Zephyr']],
			['Remote', ['Lumen', 'Zephyr', 'Atlas']],
			['State', ['Atlas', 'Lumen', 'Zephyr']],
			['Age', ['Lumen', 'Zephyr', 'Atlas']]
		]) {
			await click(header(label));
			assert.deepEqual(peers(), expected, label);
		}
		assert.equal(header('Age').parentElement.getAttribute('aria-sort'), 'descending');
		assert.deepEqual(view.$$('.channel-age').map((el) => el.textContent), ['14 days', '3 days', 'Unknown']);
		await click(header('Age'));
		assert.equal(header('Age').parentElement.getAttribute('aria-sort'), 'ascending');
		assert.deepEqual(peers(), ['Zephyr', 'Lumen', 'Atlas']);
		await select(view.$('.channel-mobile-sort select'), 'remoteBalanceSats');
		assert.deepEqual(peers(), ['Lumen', 'Zephyr', 'Atlas']);
		await click(view.$('.channel-mobile-sort button'));
		assert.deepEqual(peers(), ['Atlas', 'Zephyr', 'Lumen']);
	} finally {
		await view.unmount();
		restore();
	}
});

test('the routing policy is edited where it is read', async () => {
	// The row used to be static text, which made the one lever a routing node
	// has look like a fact about the channel rather than a choice.
	const restore = stubManagerFetch({ fail: true });
	// The stub's default diagnostics describe the force-closed channel; this
	// test opens the live one, whose modal must read NORMAL or the policy row
	// (live apparatus) is legitimately withheld.
	const view = await render(wrapped, tabProps({
		diagnostics: {
			state: 'NORMAL',
			isPeerConnected: true,
			localBalanceSats: 500_000,
			remoteBalanceSats: 500_000,
			announceChannel: true,
			announcementSigsSent: true,
			announcementSigsReceived: true,
			issues: []
		}
	}));
	await settle(50);

	// Open the NORMAL channel's detail modal.
	await click(view.$$('tbody tr')[0]);
	await settle(100);
	assert.match(modalText(view), /1000 msat \+ 1 ppm, cltv delta 40/);

	await click(view.$$('button').find((b) => b.textContent.trim() === 'Edit'));
	await settle(10);
	const inputs = view.$$('.detail input[inputmode="numeric"]');
	assert.equal(inputs.length, 3, 'base, ppm and cltv delta are editable');
	assert.equal(inputs[0].value, '1000', 'prefilled with the policy in force');
	assert.equal(inputs[1].value, '1');
	assert.equal(inputs[2].value, '40');

	await type(inputs[1], '250');
	await click(view.$$('button').find((b) => b.textContent.trim() === 'Save policy'));
	await settle(50);

	assert.match(modalText(view), /1000 msat \+ 250 ppm, cltv delta 40/,
		'the row shows the policy the daemon answered with');
	assert.doesNotMatch(modalText(view), /Save policy/, 'the form closed');
	await view.unmount();
	restore();
});

/**
 * Part 2 of #75: the close itself, from the daemon's closeStatus (beignet
 * 0.9.0+). Who closed and why, the transaction, an honest confirmation line,
 * the funds timelock, and Rebroadcast exactly when it can help.
 */
function closedRow(closeStatus, state = 'FORCE_CLOSED') {
	return {
		channelId: CLOSED_ID,
		peerPubkey: '02' + 'b'.repeat(64),
		capacitySats: 650_000,
		localBalanceSats: 189_825,
		remoteBalanceSats: 460_175,
		state,
		closeStatus
	};
}

/** A daemon stub whose closed channel carries closeStatus and whose tip is known. */
function closeApi(closeStatus, { state, blockHeight = 908214, rebroadcast } = {}) {
	const posts = [];
	const base = stubApi({
		channels: [closedRow(closeStatus, state)],
		diagnostics: { state: state || 'FORCE_CLOSED', isPeerConnected: false, issues: [] }
	});
	return {
		posts,
		api: {
			get: async (path) => (path === '/info' ? { blockHeight } : base.get(path)),
			post: async (path, body) => {
				posts.push([path, body]);
				if (path === '/channel/rebroadcast-close') {
					if (rebroadcast instanceof Error) throw rebroadcast;
					return rebroadcast || { txid: body.channelId, broadcastOk: true };
				}
				return base.post(path, body);
			}
		}
	};
}

async function openClosedDetail(r) {
	await settle(50);
	const closedPill = r.$$('button.pill').find((b) => /Closed \(1\)/i.test(b.textContent));
	assert.ok(closedPill, 'closed view pill exists');
	await click(closedPill);
	await click(r.$('tr.row-clickable'));
	await settle(50);
}

test('an unconfirmed watchdog force close tells who, why, and offers Rebroadcast', async () => {
	const restoreFetch = stubManagerFetch();
	const { api, posts } = closeApi({
		closer: 'local',
		reason: 'REESTABLISH_TIMEOUT_FORCE_CLOSED',
		closingTxid: 'f'.repeat(64),
		broadcast: true,
		confirmationHeight: 0,
		resolution: 'pending'
	});
	const r = await render(wrapped, { id: 'w1', api, rec: {}, tick: 0, bump: () => {} });
	try {
		await openClosedDetail(r);
		const text = modalText(r);
		assert.match(text, /Close/);
		assert.match(text, /This wallet force-closed it: the peer stayed away past the reestablish deadline/);
		assert.match(text, /Closing transaction/);
		// Never a chain claim the daemon did not make.
		assert.match(text, /confirmation not yet reported/);
		assert.doesNotMatch(text, /confirmations\)/);
		assert.match(text, /Nothing is being swept until the close confirms/);
		// Still no live apparatus.
		assert.doesNotMatch(text, /Reconnect/);

		const button = r.$$('.detail button').find((b) => /Rebroadcast close/.test(b.textContent));
		assert.ok(button, 'Rebroadcast offered for an unconfirmed close with a txid');
		await click(button);
		await settle(20);
		assert.deepEqual(posts, [['/channel/rebroadcast-close', { channelId: CLOSED_ID }]]);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('a confirmed remote close counts confirmations and offers no Rebroadcast', async () => {
	const restoreFetch = stubManagerFetch();
	const { api } = closeApi(
		{
			closer: 'remote',
			closingTxid: 'e'.repeat(64),
			broadcast: true,
			confirmationHeight: 908200,
			resolution: 'resolved'
		},
		{ blockHeight: 908214 }
	);
	const r = await render(wrapped, { id: 'w1', api, rec: {}, tick: 0, bump: () => {} });
	try {
		await openClosedDetail(r);
		const text = modalText(r);
		assert.match(text, /The peer closed it/);
		assert.match(text, /Confirmed at block 908200 \(15 confirmations\)/);
		assert.match(text, /Every output of the close has been swept/);
		assert.ok(
			!r.$$('.detail button').some((b) => /Rebroadcast/.test(b.textContent)),
			'nothing to rebroadcast for a confirmed close'
		);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('our own force close counts down the timelock, and an already-known rebroadcast is a notice', async () => {
	const restoreFetch = stubManagerFetch();
	const { api } = closeApi(
		{
			closer: 'local',
			reason: 'user',
			closingTxid: 'd'.repeat(64),
			broadcast: false,
			confirmationHeight: 908100,
			resolution: 'sweeping',
			fundsAvailableHeight: 908244
		},
		{ blockHeight: 908214, rebroadcast: new Error('Transaction outputs already in utxo set') }
	);
	const r = await render(wrapped, { id: 'w1', api, rec: {}, tick: 0, bump: () => {} });
	try {
		await openClosedDetail(r);
		const text = modalText(r);
		assert.match(text, /You closed this channel\./);
		assert.match(text, /spendable at block 908244, 30 blocks from now \(about 5 hours\)/);
		assert.match(text, /Sweeping the close outputs/);
		// broadcast:false keeps Rebroadcast on offer even after a confirmation
		// report; the daemon's "already in utxo set" answer is then the calm
		// notice, not an error toast.
		const button = r.$$('.detail button').find((b) => /Rebroadcast close/.test(b.textContent));
		assert.ok(button, 'Rebroadcast offered when the daemon never saw its broadcast succeed');
		await click(button);
		await settle(20);
		const page = r.container.textContent;
		assert.match(page, /The network already has the close transaction/);
		assert.doesNotMatch(page, /utxo set/);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('a channel without closeStatus (older daemon) shows no Close section', async () => {
	const restoreFetch = stubManagerFetch();
	const r = await render(wrapped, tabProps());
	try {
		await openClosedDetail(r);
		const text = modalText(r);
		assert.doesNotMatch(text, /Closing transaction/);
		assert.doesNotMatch(text, /Rebroadcast/);
		assert.match(text, /History/);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});

test('a phone wallet is named a private peer, and asked about once for all its channels', async () => {
	// A phone wallet never announces itself, so the map answers NOT_FOUND for
	// it and the daemon logs the miss. Every poll used to ask once per channel
	// row: four lines every 8 seconds for a phone with three closed channels.
	const PHONE = '03' + '7'.repeat(64);
	const NAMED = '02' + '8'.repeat(64);
	const asked = [];
	const row = (id, peerPubkey, state) => ({
		channelId: id.repeat(64),
		peerPubkey,
		capacitySats: 120_000,
		localBalanceSats: 110_000,
		remoteBalanceSats: 10_000,
		state
	});
	const api = {
		get: async (path) => {
			if (path === '/channels') {
				return [
					row('1', PHONE, 'AWAITING_REESTABLISH'),
					row('2', PHONE, 'CLOSED'),
					row('3', PHONE, 'CLOSED'),
					row('4', NAMED, 'NORMAL')
				];
			}
			if (path === '/peers') return [];
			if (path.startsWith('/graph/node')) {
				const pk = new URLSearchParams(path.split('?')[1]).get('pubkey');
				asked.push(pk);
				if (pk === NAMED) return { pubkey: pk, alias: 'Seven of Nine' };
				const err = new Error('Node not found in graph');
				err.code = 'NOT_FOUND';
				err.status = 404;
				throw err;
			}
			return null;
		},
		post: async () => ({})
	};
	const restore = stubManagerFetch({ fail: true });
	const view = await render(wrapped, { id: 'w1', api, rec: {}, tick: 0, bump: () => {} });
	try {
		await settle(50);
		assert.equal(asked.filter((pk) => pk === PHONE).length, 1, 'one lookup for its three channels');
		const labels = view.$$('tbody .peer-alias').map((el) => ({
			text: el.textContent,
			muted: el.classList.contains('muted'),
			title: el.getAttribute('title')
		}));
		assert.deepEqual(
			labels.map((l) => l.text),
			['Private peer', 'Seven of Nine'],
			'the open channels name their peers'
		);
		assert.equal(labels[0].muted, true);
		assert.match(labels[0].title, /phone wallet/);
		assert.equal(labels[1].muted, false);
		assert.ok(!/unknown node/i.test(view.text()), 'nothing is called unknown');
	} finally {
		await view.unmount();
		restore();
	}
});

/* --------------------------------------------------------- asset channels */

// What the wallet page hands the tab: the app's config, the wallet's record,
// and the summary of its assets host.
const ASSETS_ON = { assetsAvailable: true, assetChannelsAvailable: true };
const HOST_ON = { status: { ready: true, lightning: { mode: 'full', usableChannels: 1 } } };
const HOST_OFF = { status: { ready: true, lightning: { mode: 'off', usableChannels: 0 } } };

/** The tab's markup with the ids React numbers per mount taken out. */
const markup = (view) => view.container.innerHTML.replace(/:r[0-9a-z]+:/g, ':id:');

/** The daemon stub, remembering every path it was asked for. */
function recordingApi() {
	const stub = stubApi();
	const asked = [];
	return {
		asked,
		get: (path) => {
			asked.push(path);
			return stub.get(path);
		},
		post: (path, body) => {
			asked.push(path);
			return stub.post(path, body);
		}
	};
}

test('a wallet without asset channels sees the tab exactly as it was, and its assets host is not asked', async () => {
	const restore = stubManagerFetch();
	try {
		const plain = await render(wrapped, tabProps());
		await settle(50);
		const before = markup(plain);
		assert.ok(before.includes('Open channel'));
		await plain.unmount();

		const cases = [
			['an engine that cannot carry them, as every release before Beignet 0.43.0 is', { config: { assetsAvailable: true, assetChannelsAvailable: false }, assets: HOST_ON }],
			['an app with no assets host', { config: { assetsAvailable: false, assetChannelsAvailable: true }, assets: HOST_ON }],
			['an on-chain only wallet', { config: ASSETS_ON, rec: { onchainOnly: true }, assets: HOST_ON }],
			['a wallet with assets switched off', { config: ASSETS_ON, rec: { assets: { enabled: false } }, assets: HOST_ON }],
			['a host whose Lightning side is off', { config: ASSETS_ON, assets: HOST_OFF }],
			['a host that has not answered yet', { config: ASSETS_ON, assets: { status: null } }]
		];
		for (const [what, props] of cases) {
			const api = recordingApi();
			const view = await render(wrapped, {
				id: 'w1',
				api,
				rec: {},
				tick: 0,
				bump: () => {},
				// Even with an asset's Open channel pressed on the way here.
				route: { query: {}, state: { openAsset: 'a'.repeat(64) } },
				go: () => {},
				...props
			});
			try {
				await settle(50);
				assert.equal(markup(view), before, what);
				assert.equal(view.$('[data-testid="asset-channels"]'), null, what);
				assert.equal(view.$('[data-testid="asset-channel-open-dialog"]'), null, `${what}: there is no dialog to open`);
				assert.deepEqual(
					api.asked.filter((path) => path.startsWith('/x/assets')),
					[],
					`${what}: nothing is asked of the assets host`
				);
			} finally {
				await view.unmount();
			}
		}
	} finally {
		restore();
	}
});

test('a wallet with asset channels has them in a card of their own, under the bitcoin channels', async () => {
	const restore = stubManagerFetch();
	const backend = assetsBackend();
	const wallet = backend.api('demo-main');
	const daemon = stubApi();
	const forAssets = (path) => path.startsWith('/x/assets') || path === '/fees/estimates';
	const api = {
		get: (path) => (forAssets(path) ? wallet.get(path) : daemon.get(path)),
		post: (path, body, options) => (forAssets(path) ? wallet.post(path, body, options) : daemon.post(path, body))
	};
	const moves = [];
	const busd = (await wallet.get('/x/assets/balances')).assets.find((a) => a.name === 'BUSD');
	const view = await render(wrapped, {
		id: 'w1',
		api,
		rec: {},
		tick: 0,
		bump: () => {},
		config: ASSETS_ON,
		assets: { status: await wallet.get('/x/assets/status') },
		// Arrived from the BUSD page, with its Open channel pressed.
		route: { query: {}, state: { openAsset: busd.key } },
		go: (to, options) => moves.push([to, options || {}])
	});
	try {
		await settle(80);
		assert.deepEqual(
			view.$$('.card-head h3').map((h) => h.firstChild.textContent),
			['Channels', 'Asset channels']
		);
		assert.equal(view.$$('tbody tr').length, 1, 'the bitcoin channel is still listed as it was');
		const rows = view.$$('[data-testid="asset-channel"]');
		assert.equal(rows.length, 1);
		assert.match(rows[0].textContent, /BUSD/);
		assert.match(rows[0].textContent, /with Lightning Labs edge/);

		// The asset's page asked for a channel, and the dialog is open on it.
		const dialog = view.$('[data-testid="asset-channel-open-dialog"]');
		assert.ok(dialog);
		const chosen = [...dialog.querySelectorAll('.asset-chip')].find((c) => c.getAttribute('aria-checked') === 'true');
		assert.equal(chosen.textContent, 'BUSD');
		assert.deepEqual(moves, [['channels', { replace: true }]]);
		await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel'));
		await settle(250);

		// Closed channels are history, and a listed asset channel is not.
		await click(view.$$('button.pill').find((b) => /Closed \(1\)/.test(b.textContent)));
		await settle(50);
		assert.equal(view.$('[data-testid="asset-channels"]'), null);
		assert.deepEqual(
			view.$$('.card-head h3').map((h) => h.firstChild.textContent),
			['Closed channels']
		);
	} finally {
		await view.unmount();
		restore();
	}
});

test('an asset channel the daemon lists is not shown among the bitcoin channels', async () => {
	const restoreFetch = stubManagerFetch();
	const ASSET_PEER = '03' + 'e'.repeat(64);
	const r = await render(
		wrapped,
		tabProps({
			channels: [
				{ channelId: 'a'.repeat(64), peerPubkey: '02' + 'a'.repeat(64), capacitySats: 1_000_000, localBalanceSats: 500_000, remoteBalanceSats: 500_000, state: 'NORMAL' },
				{ channelId: 'e'.repeat(64), peerPubkey: ASSET_PEER, capacitySats: 100_000, localBalanceSats: 98_292, remoteBalanceSats: 1_708, state: 'NORMAL', auxiliary: true }
			]
		})
	);
	try {
		await settle(50);
		assert.equal(r.$$('tr.row-clickable').length, 1);
		assert.doesNotMatch(r.text(), /98,292/);
		assert.doesNotMatch(r.text(), /03eeee/);
	} finally {
		await r.unmount();
		restoreFetch();
	}
});
