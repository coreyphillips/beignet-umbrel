'use strict';

/**
 * What a send or a burn takes of the wallet's own bitcoin, and what becomes
 * of one that the network does not take.
 *
 *   - the sats that lie on the units it spends pay first, and the wallet's
 *     own coins only what is missing, which a refusal names
 *   - a server whose mempool is full takes nothing below a fee of its own.
 *     One that is refused at the press is taken back at once. One that was
 *     out is sent again, until it is taken or taken back by hand
 *   - either can still come out later. The app goes on looking for it, and
 *     what the library says about a second one of the same is said in words
 *
 * Run: cd manager && npm test
 * Or:  cd manager && node --test server/assets-host/fees.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, refused, encodeFake } = require('./test-fakes');

const COIN = { name: 'coin', type: 'normal', amount: '1000', decimalDisplay: 2, meta: null, group: { mode: 'none' } };
const COURIER = 'universerpc://universe.example.com:10029';

let serial = 50000;
const foreign = (asset, amount = '250') => encodeFake({ n: (serial += 1), assetId: asset.assetId, groupKey: null, amount, courier: COURIER, version: 1 });
const rowOf = async (h, id) => (await h.get('/activity')).rows.find((r) => r.id === id) || null;
const onchain = async (h) => (await h.get('/balances')).assets[0].balance.onchain;
const reserved = (h) => h.tap.records.filter((r) => r.reservedBy).length;
const states = (h) => [...h.tap.parcels.values()].map((p) => p.state);
const said = (err) => [err.extensionCode, err.status, err.message];

/** A wallet that minted 1000 coin, confirmed. */
async function funded(opts = {}) {
	const h = harness();
	Object.assign(h.tap.opts, opts);
	await h.boot();
	const { row } = await h.call('POST /mint', { seedlings: [COIN], feeRate: 2 }, 'mint-key');
	await h.confirm(row.txid);
	return { h, asset: (await h.get('/balances')).assets[0] };
}
const prepare = (h, kind, asset, { amount = '250', address = foreign(asset, amount), feeRate = 2 } = {}) =>
	h.call(`POST /${kind}/prepare`, kind === 'send' ? { address, feeRate } : { assetId: asset.assetId, amount, feeRate }, `prepare-${(serial += 1)}`);
const commit = (h, kind, { previewId, amount }, key = `commit-${(serial += 1)}`) => h.call(`POST /${kind}/commit`, { previewId, ...(kind === 'burn' ? { confirmAmount: amount } : {}) }, key);
const make = async (h, kind, asset, how) => (await commit(h, kind, await prepare(h, kind, asset, how))).row;

test('a prepared send or burn says what it takes of the wallet\'s own bitcoin: the sats on the units it spends pay first', async () => {
	const { h, asset } = await funded();
	const btc = async (kind, amount) => (await prepare(h, kind, asset, { amount })).btc;
	// 500 for the fee, and 1,000 each for the recipient's units and the change, less the 1,000 that lay on them.
	assert.deepEqual(await btc('send', '250'), { anchorSats: 1000, ownSats: 1500, totalSats: 1500, spendableSats: 500000 });
	assert.deepEqual(await btc('burn', '250'), { anchorSats: 0, ownSats: 1500, totalSats: 1500, spendableSats: 500000 });
	// All of them: a send makes the output of the change all the same, and a burn does not.
	assert.deepEqual(await btc('send', '1000'), { anchorSats: 1000, ownSats: 1500, totalSats: 1500, spendableSats: 500000 });
	assert.deepEqual(await btc('burn', '1000'), { anchorSats: 0, ownSats: 500, totalSats: 500, spendableSats: 500000 });

	// What comes back from a channel that was closed by force lies on all that was this wallet's in it.
	const rich = await funded({ unitSats: 120000 });
	assert.deepEqual((await prepare(rich.h, 'send', rich.asset)).btc, { anchorSats: 1000, ownSats: -117500, totalSats: 0, spendableSats: 500000 });
	// Where the sats on them cannot be read nothing is said of it, and the send goes as ever.
	rich.h.host.mem.anchorValues = null;
	rich.h.tap.tapAnchorValues = async () => {
		throw new Error('no stored proof');
	};
	const blind = await prepare(rich.h, 'send', rich.asset);
	assert.deepEqual(blind.btc, { anchorSats: 1000, ownSats: null, totalSats: 1500, spendableSats: 500000 });
	assert.equal((await commit(rich.h, 'send', blind)).row.state, 'broadcast');
});

test('one that is short of bitcoin says how much more it needs, and what is set aside', async () => {
	const { h, asset } = await funded();
	h.tap.opts.fundFails = { missingSatoshis: 1234n, keptSatoshis: 0n };
	const short = await refused(prepare(h, 'send', asset));
	assert.deepEqual([short.extensionCode, short.status, short.details], ['INSUFFICIENT_BTC', 409, { needed: 1500, spendable: 500000, anchorSats: 1000, feeSats: 500, missingSats: 1234 }]);
	h.tap.opts.fundFails = { missingSatoshis: 1234n, keptSatoshis: 5000n };
	assert.deepEqual((await refused(prepare(h, 'burn', asset))).details, { needed: 500, spendable: 500000, anchorSats: 0, feeSats: 500, missingSats: 1234, keptSats: 5000 });
	assert.deepEqual([states(h), reserved(h)], [[11, 11], 0]);
});

const LATER = { send: 'Not sent: the network did not take its fee. If it goes through later after all, it stands here as sent.', burn: 'Not burned: the network did not take its fee. If it goes through later after all, it stands here as burned.' };
const AGAIN = {
	send: 'Not sent: the network takes nothing at 2 sat/vB now. Choose a higher fee rate and send it again. Only one of the two can go through.',
	burn: 'Not burned: the network takes nothing at 2 sat/vB now. Choose a higher fee rate and burn it again. Only one of the two can go through.'
};

for (const kind of ['send', 'burn'])
	test(`a ${kind} whose fee the network refuses is taken back at once, and of two only one goes through`, async () => {
		const { h, asset } = await funded();
		h.tap.opts.feeFloor = 3;
		const address = foreign(asset);
		const preview = await prepare(h, kind, asset, { address });
		assert.deepEqual(said(await refused(commit(h, kind, preview, 'press'))), ['FEE_TOO_LOW', 409, AGAIN[kind]]);
		const [first] = h.tap.parcels.values();
		assert.deepEqual([first.state, first.mayBeOut, reserved(h), h.host.rows.get('preview'), await onchain(h)], [11, true, 0, null, '1000'], 'its units are free');
		const id = `${kind}-${first.id}`;
		assert.deepEqual([(await rowOf(h, id)).state, (await rowOf(h, id)).failure], ['failed', { code: 'FEE_TOO_LOW', message: LATER[kind], retrying: false }]);
		assert.deepEqual(h.tap.calls.filter(([name]) => name === 'network'), [], 'nothing is out');

		// The same press asked about again answers the same, also after a restart.
		const up = h.restart();
		await up.boot();
		assert.deepEqual(said(await refused(commit(up, kind, preview, 'press'))), ['FEE_TOO_LOW', 409, AGAIN[kind]]);

		const second = await make(up, kind, asset, { address, feeRate: 5 });
		assert.deepEqual([states(up), second.state, (await rowOf(up, id)).state], [[11, 7], 'broadcast', 'failed']);
		// The first comes out after all. It stands there as done, and the second is over.
		up.tap.chain.show(first.signedTx);
		await up.confirm(first.signedTx);
		assert.deepEqual([(await rowOf(up, id)).state, (await rowOf(up, id)).failure, (await rowOf(up, second.id)).failure.code], ['complete', null, 'OVERTAKEN']);
		assert.equal(await onchain(up), '750', 'once, and not twice');
	});

for (const [kind, gone, later] of [
	['send', 'Not sent: the bitcoin that was to pay its fee is gone. Send it again.', 'Not sent: the bitcoin that was to pay its fee is gone. If it goes through later after all, it stands here as sent.'],
	['burn', 'Not burned: the bitcoin that was to pay its fee is gone. Burn it again.', 'Not burned: the bitcoin that was to pay its fee is gone. If it goes through later after all, it stands here as burned.']
])
	test(`a ${kind} whose coin for the fee is gone at the press is taken back at once as well, and can be made again with another`, async () => {
		const { h, asset } = await funded();
		h.tap.opts.coinGone = true;
		const preview = await prepare(h, kind, asset);
		for (const time of ['first', 'second']) assert.deepEqual(said(await refused(commit(h, kind, preview, 'press'))), ['INPUT_GONE', 409, gone], `the ${time} time`);
		const [first] = h.tap.parcels.values();
		assert.deepEqual([first.state, reserved(h), await onchain(h)], [11, 0, '1000'], 'its units are free');
		const row = await rowOf(h, `${kind}-${first.id}`);
		assert.deepEqual([row.state, row.failure], ['failed', { code: 'INPUT_GONE', message: later, retrying: false }]);
		h.tap.opts.coinGone = false;
		assert.equal((await make(h, kind, asset)).failure, null);
		assert.deepEqual(states(h), [11, 7]);
	});

const WAITS = 'The network does not take its fee now. It is sent again until it is taken, or until you take it back.';
const TAKEN = { code: 'TAKEN_BACK', message: 'You took it back. If it goes through later after all, it stands here as sent.', retrying: false };

test('one that cannot be taken back at the press is sent again, and says so', async () => {
	const { h, asset } = await funded();
	h.tap.opts.feeFloor = 3;
	const cancel = h.tap.freighter.cancel;
	h.tap.freighter.cancel = async () => {
		throw Object.assign(new Error('electrum is not connected'), { code: 'ERR_BEIGNET_CHAIN' });
	};
	const row = await make(h, 'send', asset);
	assert.deepEqual([row.state, row.failure, states(h)], ['broadcast', { code: 'FEE_TOO_LOW', message: WAITS, retrying: true }, [6]]);
	h.tap.freighter.cancel = cancel;
	h.tap.opts.feeFloor = 0;
	await h.host.pass();
	assert.deepEqual([(await rowOf(h, row.id)).failure, states(h)], [null, [7]]);
});

for (const kind of ['send', 'burn'])
	test(`a ${kind} that reached nobody at the press goes on saying that on every pass, until it is out`, async () => {
		const { h, asset } = await funded();
		h.tap.opts.sendBroadcastFails = true;
		const row = await make(h, kind, asset);
		const says = async () => (({ state, failure }) => [state, failure && failure.code, failure && failure.retrying])(await rowOf(h, row.id));
		for (const when of ['at the press', 'on the first pass', 'on the next one']) {
			assert.deepEqual([...(await says()), states(h)], ['broadcast', 'BROADCAST_FAILED', true, [6]], when);
			await h.host.pass();
		}
		h.tap.opts.sendBroadcastFails = false;
		await h.host.pass();
		assert.deepEqual([...(await says()), states(h)], ['broadcast', null, null, [7]]);
		// Of one that was out nothing is known while the wallet's server is away.
		h.tap.freighter.advance = async () => {
			throw Object.assign(new Error('electrum is not connected'), { code: 'ERR_BEIGNET_WALLET' });
		};
		await h.host.pass();
		assert.deepEqual(await says(), ['broadcast', 'RETRYING', true]);
	});

for (const [when, stop, over] of [
	['before it is taken back', (h, { stopped }) => (h.host.giveUp = stopped), false],
	['while it is', (h, { cancel, stopped }) => (h.tap.freighter.cancel = async (id) => (await cancel.call(h.tap.freighter, id), stopped())), true],
	['before its answer is kept', (h, { giveUp, stopped }) => (h.host.giveUp = async (...what) => (await giveUp(...what), stopped())), true]
])
	test(`the app stops at a press that was refused for its fee, ${when}: nothing looks as if it were out, and nothing is held for good`, async () => {
		const { h, asset } = await funded();
		h.tap.opts.feeFloor = 3;
		const { cancel } = h.tap.freighter;
		const preview = await prepare(h, 'send', asset);
		await new Promise((reached) => {
			stop(h, { cancel, giveUp: h.host.giveUp, stopped: () => (reached(), new Promise(() => {})) });
			commit(h, 'send', preview, 'press');
		});
		h.tap.freighter.cancel = cancel;
		const up = h.restart();
		await up.boot();
		const [first] = up.tap.parcels.values();
		const [state, failure] = over ? ['failed', { code: 'FEE_TOO_LOW', message: LATER.send, retrying: false }] : ['broadcast', { code: 'FEE_TOO_LOW', message: WAITS, retrying: true }];
		for (const row of [await rowOf(up, `send-${first.id}`), (await commit(up, 'send', preview, 'press')).row]) assert.deepEqual([row.state, row.failure], [state, failure]);
		if (!over) assert.deepEqual((await up.call('POST /transfers/cancel', { id: `send-${first.id}` })).row.failure, TAKEN);
		assert.deepEqual([states(up), first.mayBeOut, reserved(up), await onchain(up)], [[11], true, 0, '1000']);
		// It is looked for, whenever it was taken back.
		up.tap.chain.show(first.signedTx);
		await up.confirm(first.signedTx);
		assert.deepEqual([(await rowOf(up, `send-${first.id}`)).state, await onchain(up)], ['complete', '750']);
	});

test('one that was out and is refused later is sent again until it is taken, or until it is taken back', async () => {
	const { h, asset } = await funded();
	const row = await make(h, 'send', asset);
	const back = () => h.call('POST /transfers/cancel', { id: row.id });
	const HAS_IT = ['NOT_REFUSED', 409, 'The network has this one, so it cannot be taken back.'];
	assert.deepEqual(said(await refused(back())), HAS_IT);

	// It has left the server's mempool, which is full.
	h.tap.chain.hide(row.txid);
	h.tap.opts.feeFloor = 3;
	await h.host.pass();
	assert.deepEqual([(await rowOf(h, row.id)).state, (await rowOf(h, row.id)).failure], ['broadcast', { code: 'FEE_TOO_LOW', message: WAITS, retrying: true }]);
	h.tap.opts.feeFloor = 0;
	await h.host.pass();
	assert.equal((await rowOf(h, row.id)).failure, null, 'taken');
	assert.deepEqual(said(await refused(back())), HAS_IT);

	h.tap.opts.feeFloor = 3;
	await h.host.pass();
	// It is out by the time of the press.
	h.tap.chain.show(row.txid);
	assert.deepEqual(said(await refused(back())), HAS_IT);
	assert.equal((await rowOf(h, row.id)).state, 'broadcast');
	h.tap.chain.hide(row.txid);

	const over = (await back()).row;
	assert.deepEqual([over.state, over.failure, reserved(h), await onchain(h)], ['failed', TAKEN, 0, '1000']);
	assert.deepEqual((await back()).row.failure, TAKEN, 'a second press changes nothing');
	// It goes through after all.
	h.tap.chain.show(row.txid);
	await h.confirm(row.txid);
	assert.deepEqual([(await rowOf(h, row.id)).state, (await rowOf(h, row.id)).failure, await onchain(h)], ['complete', null, '750']);
});

test('one that was out and whose coin for the fee is gone says so, and is taken back in the same way', async () => {
	const { h, asset } = await funded();
	const row = await make(h, 'burn', asset);
	h.tap.chain.hide(row.txid);
	h.tap.opts.coinGone = true;
	await h.host.pass();
	assert.deepEqual((await rowOf(h, row.id)).failure, { code: 'INPUT_GONE', message: 'The bitcoin that was to pay its fee is gone, so it cannot go out. Take it back, then burn it again.', retrying: true });
	assert.deepEqual((await h.call('POST /transfers/cancel', { id: row.id })).row.failure, { ...TAKEN, message: 'You took it back. If it goes through later after all, it stands here as burned.' });
	assert.equal(reserved(h), 0);
});

test('a mint that the network refuses for its fee is sent again, and cannot be taken back', async () => {
	const h = harness();
	h.tap.opts.feeFloor = 3;
	await h.boot();
	const { row } = await h.call('POST /mint', { seedlings: [COIN], feeRate: 2 }, 'mint-key');
	const failure = { code: 'FEE_TOO_LOW', message: 'The network does not take its fee now. It is sent again until it is taken.', retrying: true };
	assert.deepEqual(row.failure, failure);
	await h.host.pass();
	assert.deepEqual((await rowOf(h, row.id)).failure, failure);
	assert.deepEqual(said(await refused(h.call('POST /transfers/cancel', { id: row.id }))), ['NOT_REFUSED', 409, 'Only a send or a burn can be taken back.']);
	h.tap.opts.feeFloor = 0;
	await h.host.pass();
	assert.equal((await rowOf(h, row.id)).failure, null);
});

/** Nothing of the last one is left: no row, no key, no units held, and it is over. */
async function nothingLeft(h) {
	const last = [...h.tap.parcels.values()].pop();
	assert.deepEqual([last.state, h.host.rows.get(`committed/${last.id}`), h.host.rows.get('preview')], [11, null, null]);
	assert.equal(h.tap.records.some((r) => r.reservedBy === last.id), false);
	assert.equal(JSON.stringify([...h.storage.list('h/row/'), ...h.storage.list('h/idem/')]).includes(last.id), false);
}

/**
 * A wallet with one that was refused for its fee and taken back, and with
 * more of the asset than that one would spend. `appears(at)`: the library
 * finds it on the chain while the next one is prepared, or at its press. It
 * goes on with it then, and names it to the next one.
 */
async function withEarlier(kind) {
	const { h, asset } = await funded();
	const address = foreign(asset);
	h.tap.opts.feeFloor = 3;
	await refused(make(h, kind, asset, { address }));
	h.tap.opts.feeFloor = 0;
	h.tap.records.push({ assetId: asset.assetId, scriptKey: `02${'ee'.repeat(32)}`, name: 'coin', type: 0, amount: '400', anchorOutPoint: `${'ee'.repeat(32)}:0` });
	const [first] = h.tap.parcels.values();
	const appears = (at) => {
		h.tap.opts.conflict = (p) => {
			if (at === 'the press' ? p.state !== 5 : p.state >= 5) return null;
			h.tap.opts.conflict = () => null;
			h.tap.chain.show(first.signedTx);
			first.state = 7;
			delete first.mayBeOut;
			for (const r of first.inputs) r.reservedBy = first.id;
			return { by: first.id };
		};
	};
	return { h, asset, address, first, appears };
}
const EXPIRED = ['PREVIEW_EXPIRED', 410, 'That preview has expired. Prepare it again.'];

for (const [kind, sent] of [['send', 'sent'], ['burn', 'burned']])
	for (const at of ['the press', 'its preparing'])
		test(`an earlier ${kind} of the same that is out after all is found at ${at}: nothing is ${sent} a second time`, async () => {
			const { h, asset, address, first, appears } = await withEarlier(kind);
			appears(at);
			assert.deepEqual(said(await refused(make(h, kind, asset, { address }))), ['SENT_ALREADY', 409, `An earlier try of this went out after all, so nothing was ${sent} a second time. It stands under Holdings.`]);
			await nothingLeft(h);
			await h.host.pass();
			assert.deepEqual([(await rowOf(h, `${kind}-${first.id}`)).state, (await rowOf(h, `${kind}-${first.id}`)).failure, states(h)], ['broadcast', null, [7, 11]]);
		});

test('an earlier one that is out after all and pays somebody else is never taken for this one', async () => {
	for (const [before, now] of [['send', 'send'], ['send', 'burn'], ['burn', 'send']]) {
		// While it is prepared, it is made again at once, of units that the other does not hold.
		const { h, asset, appears } = await withEarlier(before);
		appears('its preparing');
		assert.equal((await make(h, now, asset)).failure, null);
		assert.deepEqual(states(h), [7, 11, 7], 'both are paid');
		// At the press the page prepares it again by itself.
		const next = await withEarlier(before);
		next.appears('the press');
		assert.deepEqual(said(await refused(make(next.h, now, next.asset))), EXPIRED);
		await nothingLeft(next.h);
		assert.equal((await make(next.h, now, next.asset)).failure, null);
	}
	// One more try, and not one after the other.
	const { h, asset, first } = await withEarlier('send');
	h.tap.opts.conflict = () => ({ by: first.id });
	assert.deepEqual(said(await refused(prepare(h, 'send', asset))), ['ASSET_IN_USE', 409, 'Another send that has not confirmed yet is using this asset. Wait for it to confirm, then try again.']);
	assert.deepEqual(states(h), [11, 11, 11]);
	await nothingLeft(h);
});

test('one of the same that was taken back while this one was prepared: it is prepared again, and takes its units', async () => {
	const { h, asset, first } = await withEarlier('send');
	h.tap.opts.conflict = (p) => (p.state === 5 ? { cancelled: first.id } : null);
	assert.deepEqual(said(await refused(make(h, 'send', asset))), EXPIRED);
	await nothingLeft(h);
	h.tap.opts.conflict = () => null;
	assert.equal((await make(h, 'send', asset)).state, 'broadcast');
});

test('while a try that was taken back may still go through, the next one of that asset waits, and nothing looks as if it had been sent', async () => {
	for (const kind of ['send', 'burn']) {
		const { h, asset } = await withEarlier(kind);
		await make(h, kind, asset);
		// More of it comes in, and the library sees that the first one could take the second one's place.
		h.tap.records.push({ assetId: asset.assetId, scriptKey: `02${'dd'.repeat(32)}`, name: 'coin', type: 0, amount: '400', anchorOutPoint: `${'dd'.repeat(32)}:0` });
		h.tap.opts.conflict = () => ({});
		assert.deepEqual(said(await refused(prepare(h, 'send', asset))), ['EARLIER_TRY_OPEN', 409, `An earlier ${kind} of this asset may still go through, so this one has to wait. Try again in about an hour.`]);
		assert.deepEqual(states(h), [11, 7, 11]);
		await nothingLeft(h);
	}

	// Where there is no such try, other units are what it waits for, as ever.
	const other = await funded({ conflict: () => ({}) });
	assert.deepEqual(said(await refused(prepare(other.h, 'send', other.asset))), ['ASSET_IN_USE', 409, 'Another send that has not confirmed yet is using this asset. Wait for it to confirm, then try again.']);
});
