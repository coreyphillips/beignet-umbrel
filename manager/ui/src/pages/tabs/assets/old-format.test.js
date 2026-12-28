/**
 * Run with: npm test (from manager/ui).
 *
 * What an earlier version of the app made in the older proof format, as the
 * dashboard shows it: a channel that has to be closed together and must not
 * be closed by force, units no wallet accepts, a transfer that is not sent
 * any more. Where a wrong word would cost somebody their units, the whole
 * sentence is pinned.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { assetsBackend, mountAssets } from '../../../../test/assets-backend.mjs';
import { click, render, settle, type } from '../../../../test/render.mjs';
import { ToastProvider } from '../../../components/Toast.jsx';
import { oldChannel, oldCloseWords, lightningRefusal, waitsNote } from '../../../lib/asset-lightning.js';
import { canRebroadcast, headline, isPending, statusOf, stepsOf, stuckNote } from '../../../lib/asset-progress.js';
import { assetWarnings, describeAssetEvent, movableOf, refusedNote, sendRefusal } from '../../../lib/assets.js';
import AssetChannelsCard from './lightning/AssetChannelsCard.jsx';
import { inProgress } from './HoldingsView.jsx';

test.beforeEach(() => sessionStorage.clear());

const SINCE = 978_493;
const ONE_OUTPUT = 'it comes back in one output with those units, which this app cannot spend yet';
const HELD_BACK = 'That much cannot be sent yet: a part of the balance shares an output with units no wallet accepts.';
const words = (node) => (node ? node.textContent.replace(/\s+/g, ' ').trim() : null);

/** The demo wallet's BUSD channel (2,400.00 here, 3,100.00 there), answered as `change` makes it. */
function world({ change = {}, holdings, status, refuse } = {}) {
	const backend = assetsBackend();
	const real = backend.api('demo-main');
	const api = {
		...real,
		get: async (path) => {
			const answer = await real.get(path);
			if (path === '/x/assets/channels') answer.channels = answer.channels.map((c) => ({ ...c, ...change }));
			if (path === '/x/assets/balances' && holdings) answer.assets = answer.assets.map(holdings);
			if (path.startsWith('/x/assets/asset?') && holdings) return answer.asset ? { ...answer, asset: holdings(answer.asset) } : holdings(answer);
			if (path === '/x/assets/status' && status) return status(answer);
			return answer;
		},
		post: async (path, body, options) => {
			const answer = refuse && refuse(path, body);
			if (answer) {
				backend.calls.push({ id: 'demo-main', method: 'POST', route: path, body });
				throw Object.assign(new Error(answer.message), answer);
			}
			return real.post(path, body, options);
		}
	};
	return { backend, api };
}

async function channels(options) {
	const { backend, api } = world(options);
	const r = await render(() =>
		createElement(ToastProvider, null, createElement(AssetChannelsCard, { id: 'demo-main', api, tick: 0, bump: () => {}, route: { query: {}, state: null }, go: () => {}, status: options.said })), {}
	);
	await settle(30);
	return { ...r, backend, test: (name) => r.$(`[data-testid="${name}"]`), toasts: () => r.$$('.toast').map((t) => t.textContent) };
}

/* ---------------------------------------------------------------- channels */

test('a channel from before the current proof format says what to do: update the other side, close together, and no force close', async () => {
	const r = await channels({ change: { oldFormat: 'update', oldFormatSince: SINCE, sendable: '0', receivable: '0', sendablePayments: 0, peerConnected: false } });
	try {
		const note = r.test('asset-channel-old');
		assert.equal(note.getAttribute('data-old'), 'update');
		assert.equal(note.className.includes('error-note'), true);
		assert.deepEqual([...note.querySelectorAll('p')].map(words), [
			'This channel was opened before the current proof format, so nothing is sent or received over it any more. Update the wallet on the other side now, then close the channel together: each side gets its units back. Do not wait: if the other side has asked for the close, its wallet closes by force after about ten blocks, and the units of both sides are lost.',
			'Do not force close it: the units of both sides would be lost. The other side must not ask for the close before it is updated. A wallet also closes by force when the other side has been away for about two weeks.'
		]);
		// Nothing beside it that says the channel would carry payments again.
		assert.equal(r.test('asset-channel-away'), null);
		assert.equal(r.test('asset-channel-bitcoin-short'), null);
		assert.equal(words(r.test('asset-channel-peer-offline')), 'peer offline');

		await click(r.test('asset-channel-close'));
		await settle(30);
		assert.equal(words(r.test('asset-channel-close-first')), 'The wallet on the other side has to be updated first. If it is not, this is refused and nothing changes.');
		assert.equal(/force close brings your side back/.test(words(r.test('asset-channel-close-dialog'))), false);
		assert.match(words(r.test('asset-channel-close-offline')), /until the peer is back\. Do not force close it: the units of both sides would be lost\.$/);
	} finally {
		await r.unmount();
	}
});

test('the close is refused in the wallet\'s sentence while the other side is not updated, and the dialog stays', async () => {
	const said = 'The wallet on the other side is not updated yet, so the channel was not closed and nothing changed. Update it, then close the channel together. Do not force close the channel: the units of both sides would be lost.';
	const r = await channels({ change: { oldFormat: 'update', oldFormatSince: SINCE }, refuse: (path) => (path === '/x/assets/channels/close' ? { code: 'PEER_OUTDATED', status: 409, message: said } : null) });
	try {
		await click(r.test('asset-channel-close'));
		await settle(30);
		await click(r.test('asset-channel-close-coop'));
		await settle(30);
		assert.equal(words(r.test('asset-channel-close-error')), said);
		assert.deepEqual(r.backend.posted('/channels/close').map((c) => c.body), [{ channelId: r.backend.posted('/channels/close')[0].body.channelId, force: false }]);
	} finally {
		await r.unmount();
	}
});

test('a force close that loses units says so on its button, on its page and in the request', async () => {
	const r = await channels({ change: { oldFormat: 'update', oldFormatSince: SINCE } });
	try {
		await click(r.test('asset-channel-close'));
		await settle(30);
		assert.equal(words(r.test('asset-channel-close-force')), 'Force close and lose the units…');
		await click(r.test('asset-channel-close-force'));
		assert.equal(
			words(r.test('asset-channel-close-loses')),
			`This loses the units in the channel for good: your 2,400.00 BUSD, and what the other side holds. Your bitcoin is not lost, but ${ONE_OUTPUT}. To keep the units, update the wallet on the other side and close the channel together.`
		);
		assert.equal(/safety delay/.test(words(r.test('asset-channel-close-dialog'))), false, 'nothing there says that all of it comes back');
		assert.equal(words(r.test('asset-channel-close-force-confirm')), 'Force close and lose the units');
		await click(r.test('asset-channel-close-force-confirm'));
		await settle(280);
		const [{ body }] = r.backend.posted('/channels/close');
		assert.deepEqual([body.force, body.loseUnits], [true, true]);
		assert.equal(r.toasts().some((t) => /The units in it are lost\./.test(t)), true);
	} finally {
		await r.unmount();
	}
});

test('a channel with all its units on one side closes as any other, and a force close loses nothing', async () => {
	const r = await channels({ change: { oldFormat: 'close', oldFormatSince: SINCE, remoteBalance: '0' } });
	try {
		assert.equal(words(r.test('asset-channel-old')), 'This channel was opened before the current proof format, so nothing is sent or received over it any more. Close it together with its peer, then open a new one.');
		assert.equal(r.test('asset-channel-old').className.includes('info-note'), true);
		await click(r.test('asset-channel-close'));
		await settle(30);
		assert.equal(words(r.test('asset-channel-close-first')), 'After that, open a new channel to send and receive BUSD over Lightning again.');
		await click(r.test('asset-channel-close-force'));
		assert.equal(r.test('asset-channel-close-loses'), null);
		await click(r.test('asset-channel-close-force-confirm'));
		await settle(280);
		assert.equal('loseUnits' in r.backend.posted('/channels/close')[0].body, false);
	} finally {
		await r.unmount();
	}
});

test('a close under way says to update the other side, and that it has to be started where the wallet cannot connect to it', async () => {
	const under = { state: 'SHUTTING_DOWN', oldFormat: 'closing', oldFormatSince: SINCE, sendable: '0', receivable: '0' };
	const loses = 'one of the two closes by force, and the units of both sides are lost.';
	for (const [change, text] of [
		[
			{ peerConnected: false },
			`This channel is being closed, and the close is not finished. Update the wallet on the other side now and keep both running until it is done: if that takes longer than about ten blocks, ${loses}`
		],
		[
			{ peerConnected: false, peerUnreachable: true },
			`This channel is being closed, the close is not finished, and the wallet on the other side is not connected. Update that wallet if it is not updated yet, then start it, or connect to it under Peers, before about ten blocks have passed: after that ${loses}`
		]
	]) {
		const r = await channels({ change: { ...under, ...change } });
		try {
			const note = r.test('asset-channel-old');
			assert.deepEqual([note.getAttribute('data-old'), note.className.includes('error-note')], ['closing', true]);
			assert.deepEqual([...note.querySelectorAll('p')].map(words), [text]);
		} finally {
			await r.unmount();
		}
	}
});

test('a channel opened after the block, a failed one and one closing by force say what is lost and what is not', async () => {
	const lost = await channels({ change: { oldFormat: 'lost', oldFormatSince: SINCE } });
	try {
		assert.deepEqual([...lost.test('asset-channel-old').querySelectorAll('p')].map(words), [
			'This channel was opened after block 978,493 in the older proof format, so no wallet accepts the units in it, however it closes. Its bitcoin is not lost. Update the other side, then close the channel together to get it back.',
			'Do not force close it: your bitcoin in it would come back in one output with those units, which this app cannot spend yet.'
		]);
		await click(lost.test('asset-channel-close'));
		await settle(30);
		assert.match(words(lost.test('asset-channel-close-what')), /No wallet accepts the units in it, however it closes, so they do not come back\. Your bitcoin in it comes back/);
		await click(lost.test('asset-channel-close-force'));
		assert.match(words(lost.test('asset-channel-close-loses')), /^The units in this channel are lost however it closes\..*To get the bitcoin back, update the wallet on the other side and close the channel together\.$/);
	} finally {
		await lost.unmount();
	}
	const failedText = `This channel has failed and can no longer be closed together with its peer. A force close loses the units in it. Your bitcoin is not lost, but ${ONE_OUTPUT}.`;
	const failed = await channels({ change: { state: 'ERRORED', oldFormat: 'failed', oldFormatSince: SINCE } });
	try {
		assert.equal(words(failed.test('asset-channel-old')), failedText);
		assert.equal(failed.test('asset-channel-errored'), null, 'not the words of a failed channel whose force close brings all of it back');
		assert.equal(/Comes home/.test(words(failed.test('asset-channel'))), false);
		await click(failed.test('asset-channel-close'));
		await settle(30);
		assert.equal(words(failed.test('asset-channel-close-loses')), failedText);
		await click(failed.test('asset-channel-close-force-confirm'));
		await settle(280);
		assert.equal(failed.backend.posted('/channels/close')[0].body.loseUnits, true);
	} finally {
		await failed.unmount();
	}
	const forced = await channels({ change: { state: 'FORCE_CLOSING', oldFormat: 'forced', oldFormatSince: SINCE, recoveryWaitsUntil: 978_900 } });
	try {
		assert.equal(words(forced.test('asset-channel-old')), `This channel is being closed by force, and the units in it are lost for both sides. Your bitcoin is not lost: ${ONE_OUTPUT}.`);
		assert.equal(forced.test('asset-channel-waits'), null, 'nothing says that what is in it comes back');
		assert.equal(forced.test('asset-channel-close'), null);
	} finally {
		await forced.unmount();
	}
});

test('an open in the older proof format that is not in a block offers the way back, and says that it cannot wait', async () => {
	const r = await channels({ change: { state: 'OPENING', oldFormat: 'opening', oldFormatSince: SINCE, reclaimable: true } });
	try {
		assert.match(words(r.test('asset-channel-old')), /^This channel is still being opened in the older proof format, .* once its funding transaction is in a block, the units in it are lost\. Take the funding back now, then open the channel again\./);
		assert.equal(r.test('asset-channel-opening'), null);
		assert.equal(r.test('asset-channel-close'), null);
		await click(r.test('asset-channel-reclaim'));
		await settle(30);
		const dialog = words(r.test('asset-channel-reclaim-dialog'));
		assert.match(dialog, /Do it now: once the funding confirms, the units in it are lost\./);
		assert.equal(/waiting costs nothing/.test(dialog), false);
	} finally {
		await r.unmount();
	}
});

test('every other channel reads as before', () => {
	assert.equal(oldChannel({ state: 'NORMAL' }), null);
	assert.equal(oldChannel({ state: 'NORMAL', oldFormat: 'toString' }), null);
	assert.equal(oldCloseWords({ state: 'NORMAL', localBalance: '1' }), null);
	assert.match(waitsNote({ recoveryWaitsUntil: 900 }), /comes back on-chain after block 900/);
	// A close under way whose peer is needed, first in the tab.
	const closing = { code: 'CHANNEL_CLOSING_OUTDATED', text: 'An asset channel of this wallet is being closed, and the close is not finished.' };
	const listed = assetWarnings({
		status: { proofServer: { host: 'a', reachable: false }, warnings: [{ code: 'UNITS_REFUSED', text: 'Some units.' }], lightning: { warnings: [{ code: 'CHANNEL_OUTDATED_ONE_SIDE', text: 'One side.' }, closing] } },
		btc: { spendableSats: 5 }
	});
	assert.deepEqual(listed.map((w) => [w.code, w.tone]), [['CHANNEL_CLOSING_OUTDATED', 'error'], ['UNITS_REFUSED', 'error'], ['PROOF_SERVER_DOWN', 'error'], ['CHANNEL_OUTDATED_ONE_SIDE', 'info']]);
});

/* -------------------------------------------------- units no wallet accepts */

const marked = (a) => (a.name === 'BUSD' ? { ...a, balance: { ...a.balance, channelable: '1000000' }, refused: { amount: '9150000', since: SINCE }, heldBack: '250000' } : a);

test('units no wallet accepts stand beside the balance, never in it, and what cannot be moved leaves every maximum', async () => {
	const { backend, api } = world({ holdings: marked, status: (s) => ({ ...s, warnings: [{ code: 'UNITS_REFUSED', text: 'Some units in this wallet were moved after block 978,493.' }] }) });
	const r = await mountAssets(backend, 'demo-main', { api });
	try {
		const warning = r.tests('asset-warning').find((w) => w.getAttribute('data-code') === 'UNITS_REFUSED');
		assert.equal(words(warning), 'Some units in this wallet were moved after block 978,493.');
		const row = r.$$('[data-testid^="asset-row-"]').find((a) => a.querySelector('.asset-name')?.textContent === 'BUSD');
		assert.match(words(row), /14,900\.00/);
		assert.equal(words(row.querySelector('[data-testid="asset-row-refused"]')), '91,500.00 no wallet accepts');
		await click(row);
		await settle(450);
		assert.match(words(r.test('asset-detail-balance')), /^14,900\.00/);
		assert.equal(words(r.test('asset-refused')), '91,500.00 BUSD more cannot be sent and is not counted here: it was moved after block 978,493 in the older proof format, which no wallet accepts from that block on.');
		assert.equal(words(r.test('asset-held-back')), '2,500.00 BUSD of this cannot be sent yet, because it shares an output with units no wallet accepts.');
		// 12,500.00 on-chain, 2,500.00 of it held back.
		await click(r.test('asset-action-burn'));
		await settle(30);
		await type(r.test('asset-burn-amount'), '10000.01');
		assert.match(words(r.test('asset-burn')), /That much cannot be sent yet: a part of the balance shares an output with units no wallet accepts\./);
		await type(r.test('asset-burn-amount'), '10000');
		assert.equal(/cannot be sent yet/.test(words(r.test('asset-burn'))), false);
	} finally {
		await r.unmount();
	}
});

test('the figures behind it, for the send form and the channel form', () => {
	const asset = { key: 'k', assetId: 'k', name: 'BUSD', decimalDisplay: 2, balance: { onchain: '1000', channelLocal: '0' }, heldBack: '400' };
	assert.equal(movableOf(asset), '600');
	assert.equal(movableOf({ ...asset, heldBack: '1000' }), '0');
	assert.equal(movableOf({ ...asset, heldBack: undefined }), '1000');
	const send = (amount, error) => sendRefusal({ decoded: { assetId: 'k', amount }, holdings: [asset], error });
	assert.equal(send('600'), null);
	assert.deepEqual(send('601'), { code: 'HELD_BACK', text: HELD_BACK });
	assert.equal(send('1001').code, 'INSUFFICIENT_ASSET');
	const refused = { code: 'INSUFFICIENT_ASSET_BALANCE', message: HELD_BACK, details: { heldBack: '400' } };
	assert.deepEqual(send('600', refused), { code: 'HELD_BACK', text: HELD_BACK });
	assert.equal(lightningRefusal(refused, { asset }).text, HELD_BACK);
	assert.equal(refusedNote({ ...asset, refused: { amount: '0', since: SINCE } }), null);
	assert.equal(refusedNote({ type: 'collectible', refused: { amount: '1', since: SINCE } }).text, 'This cannot be sent and is not counted here: it was moved after block 978,493 in the older proof format, which no wallet accepts from that block on.');
});

/* --------------------------------------------------------------- transfers */

const row = (over) => ({ id: 'send-1', kind: 'send', state: 'broadcast', txid: 'ab'.repeat(32), confirmations: 0, assets: [{ assetId: 'k', name: 'BUSD', amount: '250000', decimalDisplay: 2 }], at: { created: 1, broadcast: 1 }, ...over });
const step = (r) => stepsOf(r, { network: 'mainnet' }).find((s) => s.state === 'current' || s.state === 'failed');

test('a transfer prepared before the update reads as not sent, is not offered to the network again, and says what becomes of it', () => {
	const waiting = 'This was prepared before the update, in the older proof format, which the network no longer takes. The wallet does not send it. If it is not on the chain after about an hour, its units are free again and you can send them again.';
	const held = row({ failure: { code: 'OLD_FORMAT', message: waiting, retrying: false } });
	assert.equal(headline(held), 'Sending 2,500.00 BUSD: not sent');
	assert.deepEqual(statusOf(held), { text: 'not sent', tone: 'yellow' });
	assert.deepEqual([step(held).key, step(held).state, step(held).detail], ['broadcast', 'current', waiting]);
	assert.equal(canRebroadcast(held), false);
	assert.equal(stuckNote({ ...held, stuck: true }, null), null);

	const over = 'This was prepared before the update, in the older proof format, which the network no longer takes. It was not sent, and nothing was spent. Do it again.';
	const gone = row({ failed: true, failure: { code: 'OLD_FORMAT', message: over, retrying: false } });
	assert.deepEqual([headline(gone), statusOf(gone).text], ['Sending 2,500.00 BUSD failed', 'failed']);
	assert.deepEqual([step(gone).key, step(gone).state, step(gone).detail], ['broadcast', 'failed', over]);
	const burn = row({ kind: 'burn', failed: true, failure: { code: 'OLD_FORMAT', message: over, retrying: false } });
	assert.equal(step(burn).detail, over);
	const overtaken = 'Not sent: an earlier transfer that this wallet had given up went through after all and used the same units, or the same coin for its fee. Your balance is up to date.';
	assert.equal(step(row({ failed: true, state: 'pending', txid: null, failure: { code: 'OVERTAKEN', message: overtaken, retrying: false } })).detail, overtaken);
});

test('a transfer that confirmed after the block reads as accepted by nobody, sent or received, and nothing says that it can still arrive', () => {
	const notice = { code: 'OLD_FORMAT', message: 'This confirmed after block 978,493 in the older proof format.' };
	const sent = row({ state: 'proofs', confirmations: 6, notice, failure: { code: 'PROOF_REFUSED', message: 'The proof server did not take the proof: invalid.' } });
	assert.equal(headline(sent), 'Sent 2,500.00 BUSD: no wallet accepts it');
	assert.deepEqual(statusOf(sent), { text: 'not accepted', tone: 'red' });
	assert.equal(step(sent).detail, 'The proof is in the older format, which no wallet accepts.');
	// Nothing is left to wait for: it is in sight for a day, and then history.
	const day = 24 * 60 * 60 * 1000;
	assert.equal(isPending(sent), false);
	assert.deepEqual([1, 2].map((days) => inProgress([sent], sent.at.created + days * day - 1).length), [1, 0]);
	const done = row({ state: 'complete', notice });
	assert.equal(stepsOf(done).at(-1).detail, 'It is over. The recipient cannot use what it sent.');
	const received = row({ kind: 'receive', state: 'complete', notice });
	assert.equal(headline(received), 'Received 2,500.00 BUSD: no wallet accepts it');
	assert.equal(stepsOf(received).at(-1).detail, 'It is in no balance and cannot be sent.');
	assert.deepEqual(
		[
			['assets:receive', received],
			['assets:transfer', done],
			['assets:transfer', { ...done, kind: 'burn' }]
		].map(([name, r]) => [describeAssetEvent(name, { row: r }).text, describeAssetEvent(name, { row: r }).tone]),
		[
			['Received 2,500.00 BUSD, which no wallet accepts. Its details say why.', 'error'],
			['Sent 2,500.00 BUSD, which no wallet accepts. Its details say why.', 'error'],
			['Burned 2,500.00 BUSD: no wallet accepts what it left. Its details say why.', 'error']
		]
	);
	// One this wallet does not take now: its sender has to do something, and no server will change that.
	const refused = row({ kind: 'receive', state: 'proofs', confirmations: 6, failure: { code: 'OLD_FORMAT', message: 'Ask the sender.', retrying: false } });
	assert.equal(headline(refused), 'Receiving 2,500.00 BUSD: its sender has to update their wallet');
	assert.deepEqual(statusOf(refused), { text: 'proof refused', tone: 'red' });
});
