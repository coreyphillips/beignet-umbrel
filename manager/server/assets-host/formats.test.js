'use strict';

/**
 * What an earlier version of the app left in a wallet, once this one runs it:
 * units, transfers and channels in the older proof format, on a chain that
 * takes only the current one from a block on (`SINCE` here).
 *
 * Each test starts the way a wallet does: an earlier version, which knows of
 * no such block and makes the older format, has done something, and the
 * update is a new host over the same storage.
 *
 *   - units no wallet accepts are in no balance, no send, no burn and no
 *     channel, their output stays protected, and the rest works as before
 *   - a transfer that is not out is not sent any more. It is cancelled after
 *     six blocks and not before, never without the server's answer, and is
 *     followed again if it turns up on the chain after all, which ends a
 *     second one of the same units
 *   - a channel says what to do, carries nothing, is closed together once the
 *     other side is updated, and is closed by force only for a request that
 *     says it knows what is lost
 *   - the peer such a channel needs is dialed until the two have met
 *   - a new channel is refused before anything moves with a peer that cannot
 *     have one
 *
 * Run: cd manager && npm test
 * Or:  cd manager && node --test server/assets-host/formats.test.js
 */
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { harness, refused, encodeFake, fakeInvoice, fakeProof } = require('./test-fakes');

const SINCE = 110;
const UPDATE = { env: { BEIGNET_ASSETS_SPLIT_TREE_HEIGHT: String(SINCE) } };
const COURIER = 'universerpc://universe.example.com:10029';
const COIN = { name: 'coin', type: 'normal', amount: '1000', decimalDisplay: 2, meta: null, group: { mode: 'none' } };
const PEER = { pubkey: `02${'ab'.repeat(32)}`, host: 'peer.example.com', port: 9735, alias: 'edge' };

const made = [];
afterEach(() => {
	for (const h of made.splice(0)) if (h.ln) assert.deepEqual(h.ln.violations, []);
});

let serial = 70000;
const foreign = (asset, amount) => encodeFake({ n: (serial += 1), assetId: asset.assetId, groupKey: null, amount, courier: COURIER, version: 1 });
const named = (list, name) => list.filter((c) => c[0] === name);
const rowOf = async (h, id) => (await h.get('/activity')).rows.find((r) => r.id === id) || null;
const assetOf = async (h, key) => (await h.get('/balances')).assets.find((a) => a.key === key) || null;
const codesOf = (list) => (list || []).map((w) => w.code);
const free = (h) => h.tap.records.filter((r) => !r.spent && !r.reservedBy).reduce((sum, r) => sum + Number(r.amount), 0);
/** `n` blocks go by, each seen by the loop. */
async function mine(h, n = 1) {
	for (let i = 0; i < n; i += 1) {
		h.wallet.data.header.height += 1;
		await h.host.pass({ block: true });
	}
}

/** A wallet on the earlier version that minted 1000 coin at block 101. */
async function earlier(opts = {}) {
	const h = harness({ lightning: true, ...opts });
	made.push(h);
	await h.boot();
	const mint = await h.call('POST /mint', { seedlings: [COIN], feeRate: 2 }, 'mint-key');
	await h.confirm(mint.row.txid);
	return { h, asset: (await h.get('/balances')).assets[0] };
}

/** This version, over what the earlier one left. */
async function update(h) {
	const next = h.restart(UPDATE);
	made.push(next);
	await next.boot();
	return next;
}

async function send(h, asset, amount = '250') {
	const preview = await h.call('POST /send/prepare', { address: foreign(asset, amount), feeRate: 2 }, `prepare-${(serial += 1)}`);
	return (await h.call('POST /send/commit', { previewId: preview.previewId }, `commit-${serial}`)).row;
}

async function burn(h, asset, amount = '100') {
	const preview = await h.call('POST /burn/prepare', { key: asset.key, amount, feeRate: 2 }, `prepare-${(serial += 1)}`);
	return (await h.call('POST /burn/commit', { previewId: preview.previewId, confirmAmount: amount }, `commit-${serial}`)).row;
}

/* ----------------------------------------------------- units nobody accepts */

test('units an earlier version moved in the older format after the block are in no balance and no form, their output stays protected, and the rest works', async () => {
	const { h, asset } = await earlier();
	const row = await send(h, asset);
	await h.confirm(row.txid, SINCE + 1);
	assert.equal((await rowOf(h, row.id)).state, 'complete');
	assert.equal((await assetOf(h, asset.key)).balance.onchain, '750');
	const looked = h.tap.calls.length;

	const up = await update(h);
	const coin = await assetOf(up, asset.key);
	assert.deepEqual([coin.balance.total, coin.balance.onchain, coin.balance.channelable], ['0', '0', '0']);
	assert.deepEqual(coin.refused, { amount: '750', since: SINCE });
	assert.equal(coin.heldBack, undefined);
	// What they sit in is the wallet's all the same.
	assert.deepEqual(named(h.tap.calls.slice(looked), 'anchor.protectAnchor'), [['anchor.protectAnchor', `${row.txid}:1`]]);
	const status = await up.get('/status');
	assert.deepEqual([status.phase, status.ready, status.holdsAssets, status.lockedSats], ['ready', true, true, 1000]);
	assert.deepEqual(status.warnings, [
		{
			code: 'UNITS_REFUSED',
			text: 'Some units in this wallet were moved after block 110 in the older proof format, which no wallet accepts. They are in no balance and cannot be sent. The page of the asset says how many.'
		}
	]);
	// Nothing takes them: not a send, not a burn, not a channel.
	assert.equal((await refused(send(up, asset, '10'))).extensionCode, 'ASSET_NOT_FOUND');
	assert.equal((await refused(burn(up, asset, '10'))).extensionCode, 'INSUFFICIENT_ASSET_BALANCE');
	assert.equal((await refused(up.call('POST /channels/quote', { key: asset.key, amount: '10', feeRate: 2 }))).extensionCode, 'ASSET_NOT_FOUND');
	assert.equal((await refused(up.call('POST /channels/open', { peer: PEER, key: asset.key, amount: '10', feeRate: 2 }, 'open-key'))).extensionCode, 'ASSET_NOT_FOUND');

	// Another asset is minted, sent and counted as ever.
	const mint = await up.call('POST /mint', { seedlings: [{ ...COIN, name: 'other' }], feeRate: 2 }, 'mint-other');
	await up.confirm(mint.row.txid);
	const other = (await up.get('/balances')).assets.find((a) => a.name === 'other');
	assert.equal(other.refused, undefined);
	const sent = await send(up, other);
	await up.confirm(sent.txid);
	assert.deepEqual([(await rowOf(up, sent.id)).state, (await rowOf(up, sent.id)).notice], ['complete', undefined]);
	const left = await assetOf(up, other.key);
	assert.deepEqual([left.balance.onchain, left.refused], ['750', undefined]);
});

test('a chain that has not reached the block, and one with no such block, mark nothing', async () => {
	const { h, asset } = await earlier();
	const row = await send(h, asset);
	await h.confirm(row.txid, SINCE - 1);
	const up = await update(h);
	const coin = await assetOf(up, asset.key);
	assert.deepEqual([coin.balance.onchain, coin.refused], ['750', undefined]);
	assert.equal((await up.get('/status')).warnings, undefined);
	assert.equal((await rowOf(up, row.id)).notice, undefined);
});

test('good units in one output with marked ones stay in the balance, say that they cannot be sent yet, and leave every maximum', async () => {
	const { h, asset } = await earlier();
	const row = await send(h, asset);
	await h.confirm(row.txid, SINCE + 1);
	// Moved whole by the same transfer: their proof splits nothing.
	const second = 'e5'.repeat(32);
	h.tap.records.push({ assetId: second, scriptKey: `02${'e6'.repeat(32)}`, name: 'whole', type: 0, amount: '40', anchorOutPoint: `${row.txid}:1` });
	h.tap.records.push({ assetId: second, scriptKey: `02${'e7'.repeat(32)}`, name: 'whole', type: 0, amount: '5', anchorOutPoint: `${'e8'.repeat(32)}:0` });

	const up = await update(h);
	const whole = await assetOf(up, second);
	assert.deepEqual([whole.balance.onchain, whole.heldBack, whole.balance.channelable, whole.refused], ['45', '40', '5', undefined]);
	const err = await refused(send(up, { assetId: second }, '41'));
	assert.deepEqual([err.extensionCode, err.message], ['INSUFFICIENT_ASSET_BALANCE', 'That much cannot be sent yet: a part of the balance shares an output with units no wallet accepts.']);
	assert.equal(typeof (err.extensionDetails || err.details).heldBack, 'string', 'said apart, so that a form has these words and not those of a balance that is too small');
	const open = await refused(up.call('POST /channels/quote', { key: second, amount: '41', feeRate: 2 }));
	assert.deepEqual([open.extensionCode, open.message], ['INSUFFICIENT_ASSET_BALANCE', 'That much cannot be sent yet: a part of the balance shares an output with units no wallet accepts.']);
	assert.equal(typeof (open.extensionDetails || open.details).heldBack, 'string', 'said apart, so that a form has these words and not those of a balance that is too small');
	assert.equal((await send(up, { assetId: second }, '5')).state, 'broadcast');
	// Asked for more than there is at all: the plain answer stands.
	assert.notEqual((await refused(send(up, { assetId: second }, '46'))).message, err.message);
});

test('a finished send, burn and receive of the earlier version say on their rows what no wallet accepts, and one from before the block says nothing', async () => {
	const { h, asset } = await earlier();
	const before = await send(h, asset, '100');
	await h.confirm(before.txid, SINCE - 1);
	const sent = await send(h, asset, '100');
	await h.confirm(sent.txid, SINCE);
	const burnt = await burn(h, asset, '100');
	await h.confirm(burnt.txid, SINCE + 1);
	const address = (await h.call('POST /addresses', { key: asset.key, amount: '30' })).address.encoded;
	const txid = 'f1'.repeat(32);
	h.tap.chain.pay(address, txid, { old: true });
	await h.confirm(txid, SINCE + 2);
	const got = (await h.get('/activity')).rows.find((r) => r.kind === 'receive');
	assert.deepEqual([(await rowOf(h, sent.id)).state, (await rowOf(h, burnt.id)).state, got.state], ['complete', 'complete', 'complete']);
	// The earlier version thought nothing of it.
	for (const r of (await h.get('/activity')).rows) assert.equal(r.notice, undefined);

	const up = await update(h);
	const notice = async (id) => (await rowOf(up, id)).notice;
	assert.equal(await notice(before.id), undefined);
	assert.deepEqual(await notice(sent.id), {
		code: 'OLD_FORMAT',
		message:
			'This confirmed after block 110 in the older proof format, which no wallet accepts from that block on. What it sent cannot be used by the recipient, and its change cannot be used by this wallet.'
	});
	assert.deepEqual(await notice(burnt.id), {
		code: 'OLD_FORMAT',
		message: 'This confirmed after block 110 in the older proof format, which no wallet accepts from that block on. The units it left cannot be used by this wallet.'
	});
	assert.equal(
		(await notice(got.id)).message,
		"The sender's wallet made this transfer after block 110 in the older proof format, which no wallet accepts from that block on. What it brought is in no balance and cannot be sent. Ask the sender to update their wallet before they send again."
	);
	// They stay done, are told once, and are not looked at on every start.
	assert.deepEqual([(await rowOf(up, sent.id)).state, (await up.get('/status')).phase], ['complete', 'ready']);
	const again = await update(up);
	assert.equal((await rowOf(again, sent.id)).notice.code, 'OLD_FORMAT');
	assert.equal(up.events.filter(([name, data]) => name === 'transfer' && data.row.id === sent.id && data.row.notice).length, 1);
});

test('a proof that cannot be read keeps no wallet from starting: its row says nothing, and the next one is looked at', async () => {
	const { h, asset } = await earlier();
	const unread = await send(h, asset, '100');
	await h.confirm(unread.txid, SINCE);
	const sent = await send(h, asset, '100');
	await h.confirm(sent.txid, SINCE + 1);
	const parcel = await h.tap.freighter.getParcel(unread.id.replace('send-', ''));
	parcel.proofs = [{ locator: { assetId: asset.assetId, scriptKey: '02'.repeat(33), anchorOutPoint: `${unread.txid}:0` } }];
	h.tap.stores.proofs.getProofFile = async () => {
		throw new Error('the proof is damaged');
	};
	const up = await update(h);
	assert.deepEqual([(await up.get('/status')).phase, (await rowOf(up, unread.id)).notice, (await rowOf(up, sent.id)).notice.code], ['ready', undefined, 'OLD_FORMAT']);
	// The loop does its work all the same.
	const { row } = await up.call('POST /mint', { seedlings: [{ ...COIN, name: 'other' }], feeRate: 2 }, 'mint-other');
	await up.confirm(row.txid, SINCE + 5);
	assert.equal((await rowOf(up, row.id)).state, 'complete');
});

test('what is noted of the earlier version\'s finished rows keeps no wallet from starting when it cannot be written', async () => {
	const { h, asset } = await earlier();
	const sent = await send(h, asset, '100');
	await h.confirm(sent.txid, SINCE);
	const set = h.storage.set;
	h.storage.set = function (key, value) {
		if (key === 'h/formats') throw new Error('the disk is full');
		return set.call(this, key, value);
	};
	const up = await update(h);
	assert.deepEqual([(await up.get('/status')).phase, (await rowOf(up, sent.id)).notice.code], ['ready', 'OLD_FORMAT']);
});

test('a send no wallet accepts whose proof the server never takes is on its way nowhere: not in the balance, and not in the count of what is happening', async () => {
	const { h, asset } = await earlier();
	h.tap.opts.courierDown = true;
	const sent = await send(h, asset, '100');
	await h.confirm(sent.txid, SINCE);
	assert.equal((await rowOf(h, sent.id)).state, 'proofs');
	assert.equal((await assetOf(h, asset.key)).balance.pendingOut, '100');
	const up = await update(h);
	const row = await rowOf(up, sent.id);
	assert.deepEqual([row.state, row.notice.code], ['proofs', 'OLD_FORMAT']);
	assert.equal((await assetOf(up, asset.key)).balance.pendingOut, '0');
	assert.equal((await up.get('/status')).pending.sends, 0);
});

test('no backup fails for units nobody accepts: it is written, and restored over the wallet it was made from before they were marked', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-format-'));
	const file = path.join(dir, 'backup.json');
	const env = { BEIGNET_ASSETS_BACKUP_FILE: file };
	const { h, asset } = await earlier({ env });
	const row = await send(h, asset);
	await h.confirm(row.txid, SINCE + 1);
	// The fake library keeps its records in memory; the real one in these rows.
	const store = (mark) => h.storage.set('t/asset/change', JSON.stringify({ amount: '750', anchorOutPoint: `${row.txid}:1`, ...(mark ? { refused: 'old-format' } : {}) }));
	store(false);
	await h.host.exportNow();
	const saved = JSON.parse(fs.readFileSync(file, 'utf8'));

	const up = h.restart({ env: { ...UPDATE.env } });
	made.push(up);
	await up.boot();
	store(true);
	assert.equal((await up.host.exportNow()).changed, true);
	const res = await up.call('POST /backup/import', { backup: saved });
	assert.equal(res.imported > 0 || res.same === true, true);
	// The mark is the newer word, and stays.
	assert.equal(JSON.parse(h.storage.get('t/asset/change')).refused, 'old-format');
	assert.deepEqual((await assetOf(up, asset.key)).refused, { amount: '750', since: SINCE });
	// Another amount is another history, marked or not.
	h.storage.set('t/asset/change', JSON.stringify({ amount: '751', anchorOutPoint: `${row.txid}:1`, refused: 'old-format' }));
	assert.equal((await refused(up.call('POST /backup/import', { backup: saved }))).extensionCode, 'BACKUP_CONFLICT');
	fs.rmSync(dir, { recursive: true, force: true });
});

test('a payment whose sender is not updated is not credited: the row says why, the server is hardly asked again, and nothing reads as trouble', async () => {
	const { h, asset } = await earlier();
	const up = await update(h);
	const address = (await up.call('POST /addresses', { key: asset.key, amount: '30' })).address.encoded;
	const txid = 'f2'.repeat(32);
	up.tap.chain.pay(address, txid, { old: true });
	await up.confirm(txid, SINCE);
	const row = (await up.get('/activity')).rows.find((r) => r.kind === 'receive');
	const text =
		"The sender's wallet made this transfer in the older proof format, which no wallet accepts since block 110, so it cannot be credited. Ask the sender to update their wallet before they send again.";
	assert.deepEqual(row.failure, { code: 'OLD_FORMAT', message: text, retrying: false });
	assert.equal((await assetOf(up, asset.key)).balance.onchain, '1000');
	const status = await up.get('/status');
	assert.deepEqual([status.phase, status.pending.receives], ['ready', 0]);
	// Not on every pass: the answer would be the same.
	const asked = () => named(up.tap.calls, 'freighter.receive').length;
	const before = asked();
	await mine(up, 5);
	assert.equal(asked(), before);
	// The sender's file says the same.
	const locator = JSON.parse(JSON.stringify(up.tap.receives.get(address).locator));
	const file = fakeProof({ ...locator, amount: '30', old: true });
	const err = await refused(up.call('POST /proofs/import', { file: file.toString('base64') }));
	assert.deepEqual([err.extensionCode, err.message], ['OLD_FORMAT', text]);
});

/* ----------------------------------------------- a transfer that is not out */

const NOT_YET =
	'This was prepared before the update, in the older proof format, which the network no longer takes. The wallet does not send it. If it is not on the chain after about an hour, its units are free again and you can send them again.';
const NOT_SENT = 'This was prepared before the update, in the older proof format, which the network no longer takes. It was not sent, and nothing was spent. Do it again.';
const OVERTAKEN = 'Not sent: an earlier transfer that this wallet had given up went through after all and used the same units, or the same coin for its fee. Your balance is up to date.';

/** A send of the earlier version whose transaction never reached the network, and the update after the block. */
async function unsent(make = send) {
	const { h, asset } = await earlier();
	h.tap.opts.sendBroadcastFails = true;
	const row = await make(h, asset);
	assert.equal(row.failure.code, 'BROADCAST_FAILED');
	h.tap.opts.sendBroadcastFails = false;
	h.wallet.data.header.height = SINCE + 5;
	return { h, asset, row, parcel: [...h.tap.parcels.values()].pop() };
}

test('a send the earlier version prepared and did not broadcast is not sent, waits six blocks on its row, and is then cancelled with its units free', async () => {
	const { h, asset, row, parcel } = await unsent();
	const up = await update(h);
	const held = await rowOf(up, row.id);
	assert.deepEqual([held.state, held.failure, held.stuck], ['broadcast', { code: 'OLD_FORMAT', message: NOT_YET, retrying: false }, false]);
	assert.equal((await up.get('/status')).phase, 'ready');
	assert.equal(free(up), 0);
	await mine(up, 5);
	assert.equal((await rowOf(up, row.id)).failure.message, NOT_YET);
	assert.deepEqual([parcel.state, named(up.tap.calls, 'freighter.cancel').length], [6, 0]);
	await mine(up, 1);
	const over = await rowOf(up, row.id);
	assert.deepEqual([over.state, over.failure], ['failed', { code: 'OLD_FORMAT', message: NOT_SENT, retrying: false }]);
	assert.deepEqual([parcel.state, free(up)], [11, 1000]);
	assert.equal((await assetOf(up, asset.key)).balance.onchain, '1000');
	// At no time was a byte of it handed to the network.
	assert.deepEqual(named(up.tap.calls, 'network'), []);
	assert.deepEqual(named(up.tap.calls, 'anchor.broadcast'), []);
	// And it is done again.
	const next = await send(up, asset);
	await up.confirm(next.txid);
	assert.deepEqual([(await rowOf(up, next.id)).state, (await assetOf(up, asset.key)).balance.onchain], ['complete', '750']);
});

test('the six blocks are counted from the first refusal, across a restart, and a burn says its own word', async () => {
	const { h, row, parcel } = await unsent(burn);
	const up = await update(h);
	assert.match((await rowOf(up, row.id)).failure.message, /its units are free again and you can burn them again\.$/);
	await mine(up, 4);
	const again = await update(up);
	assert.equal(parcel.state, 6);
	await mine(again, 1);
	assert.equal(parcel.state, 6);
	await mine(again, 1);
	assert.deepEqual([parcel.state, (await rowOf(again, row.id)).failure.message], [11, NOT_SENT]);
});

test('while the server does not answer nothing is cancelled, however many blocks have gone by, and nothing is sent', async () => {
	const { h, row, parcel } = await unsent();
	const up = await update(h);
	up.tap.opts.serverDown = true;
	await mine(up, 8);
	assert.deepEqual([parcel.state, (await rowOf(up, row.id)).state], [6, 'broadcast']);
	up.tap.opts.serverDown = false;
	await mine(up, 1);
	assert.equal(parcel.state, 11);
	assert.deepEqual(named(up.tap.calls, 'network'), []);
});

/** A send of the earlier version that is out, and a server that does not show it when the update starts. */
async function outAndHidden() {
	const { h, asset } = await earlier();
	const row = await send(h, asset);
	const parcel = [...h.tap.parcels.values()].pop();
	assert.equal(parcel.state, 7);
	h.tap.chain.hide(row.txid);
	h.wallet.data.header.height = SINCE + 5;
	return { h, asset, row, parcel };
}

test('a transfer the server only did not show is followed as soon as it does: nothing is cancelled, and a later gap is counted from the start', async () => {
	const { h, asset, row, parcel } = await outAndHidden();
	const up = await update(h);
	assert.equal((await rowOf(up, row.id)).failure.message, NOT_YET);
	await mine(up, 4);
	up.tap.chain.show(row.txid);
	await mine(up, 1);
	assert.deepEqual([(await rowOf(up, row.id)).state, (await rowOf(up, row.id)).failure], ['broadcast', null]);
	up.tap.chain.hide(row.txid);
	await mine(up, 5);
	assert.equal(parcel.state, 7);
	up.tap.chain.show(row.txid);
	await up.confirm(row.txid);
	const end = await rowOf(up, row.id);
	assert.deepEqual([end.state, end.failure, end.notice.code], ['complete', null, 'OLD_FORMAT']);
	assert.deepEqual((await assetOf(up, asset.key)).refused, { amount: '750', since: SINCE });
	assert.deepEqual(named(up.tap.calls, 'freighter.cancel'), []);
});

test('a transfer that was cancelled and is on the chain after all goes on to its end, and says what no wallet accepts', async () => {
	const { h, asset, row, parcel } = await outAndHidden();
	const up = await update(h);
	await mine(up, 6);
	assert.deepEqual([parcel.state, (await rowOf(up, row.id)).failure.message], [11, NOT_SENT]);
	const later = await update(up);
	later.tap.chain.show(row.txid);
	await mine(later, 1);
	const back = await rowOf(later, row.id);
	assert.deepEqual([back.state, back.failed, back.failure], ['broadcast', false, null]);
	assert.equal((await assetOf(later, asset.key)).balance.onchain, '750');
	await later.confirm(row.txid);
	const end = await rowOf(later, row.id);
	assert.equal(end.state, 'complete');
	assert.match(end.notice.message, /^This confirmed after block 110 in the older proof format, which no wallet accepts from that block on\./);
	assert.deepEqual((await assetOf(later, asset.key)).refused, { amount: '750', since: SINCE });
	assert.equal((await assetOf(later, asset.key)).balance.onchain, '0');
});

test('one that is in a block when it turns up is finished in the pass that sees it, so that no balance counts its units', async () => {
	const { h, asset, row, parcel } = await outAndHidden();
	const up = await update(h);
	await mine(up, 6);
	assert.deepEqual([parcel.state, (await assetOf(up, asset.key)).balance.onchain], [11, '1000']);
	up.tap.chain.show(row.txid);
	await up.confirm(row.txid);
	assert.deepEqual([parcel.state, (await rowOf(up, row.id)).state], [10, 'complete']);
	assert.deepEqual([(await assetOf(up, asset.key)).balance.onchain, (await assetOf(up, asset.key)).refused], ['0', { amount: '750', since: SINCE }]);
	assert.deepEqual(codesOf((await up.get('/status')).warnings), ['UNITS_REFUSED']);
});

/** The first given up and sent again, and then in a block after all: the second never can be. */
async function overtaken(make = send) {
	const { h, asset, row, parcel } = await outAndHidden();
	const up = await update(h);
	await mine(up, 6);
	const second = await make(up, asset);
	const after = [...up.tap.parcels.values()].pop();
	assert.deepEqual([parcel.state, after.state, second.state], [11, 7, 'broadcast']);
	up.tap.chain.show(row.txid);
	await up.confirm(row.txid);
	return { up, asset, row, second, after };
}

test('a send of units whose first transfer went through after all ends by itself in the same pass, and says why', async () => {
	const { up, asset, row, second, after } = await overtaken();
	assert.equal((await rowOf(up, row.id)).state, 'complete');
	const over = await rowOf(up, second.id);
	assert.deepEqual([after.state, over.state, over.failure], [11, 'failed', { code: 'OVERTAKEN', message: OVERTAKEN, retrying: false }]);
	assert.deepEqual([(await assetOf(up, asset.key)).balance.onchain, (await assetOf(up, asset.key)).refused.amount], ['0', '750']);
	assert.deepEqual(Object.values((await up.get('/status')).pending).filter(Boolean), []);
	// It stays so, also over a restart.
	const again = await update(up);
	await mine(again, 2);
	assert.deepEqual([(await rowOf(again, second.id)).failure.message, (await rowOf(again, row.id)).state], [OVERTAKEN, 'complete']);
});

test('a burn that was overtaken says its own word, and one the chain takes in the end after a reorganisation goes on', async () => {
	const { up, row, second, after } = await overtaken(burn);
	assert.match((await rowOf(up, second.id)).failure.message, /^Not burned: an earlier transfer that this wallet had given up went through after all/);
	up.tap.chain.drop(row.txid);
	up.tap.chain.confirm(second.txid, up.wallet.data.header.height + 1);
	await mine(up, 1);
	const back = await rowOf(up, second.id);
	assert.deepEqual([after.state, back.state, back.failure, back.notice || null], [10, 'complete', null, null]);
});

test('asked to send such a transfer again, the host hands nothing to the network', async () => {
	const { h, row } = await unsent();
	const up = await update(h);
	const err = await refused(up.call('POST /transfers/rebroadcast', { id: row.id }));
	assert.deepEqual([err.extensionCode, err.status, err.message], ['OLD_FORMAT', 409, 'This was made before the update, in the older proof format, which the network no longer takes, so it is not sent again.']);
	// Nor while the server does not say how high the chain is, or the wallet still goes by a height from before the block.
	up.tap.opts.serverDown = true;
	assert.equal((await refused(up.call('POST /transfers/rebroadcast', { id: row.id }))).extensionCode, 'BROADCAST_FAILED');
	up.tap.opts.serverDown = false;
	const tip = up.wallet.data.header.height;
	up.tap.chain.currentHeight = async () => tip;
	up.wallet.data.header.height = SINCE - 20;
	assert.equal((await refused(up.call('POST /transfers/rebroadcast', { id: row.id }))).extensionCode, 'OLD_FORMAT');
	assert.deepEqual(named(up.tap.calls, 'anchor.broadcast'), []);
	// One of this version's own is sent again as ever.
	up.wallet.data.header.height = tip;
	const mint = await up.call('POST /mint', { seedlings: [{ ...COIN, name: 'other' }], feeRate: 2 }, 'mint-other');
	await up.confirm(mint.row.txid);
	const other = (await up.get('/balances')).assets.find((a) => a.name === 'other');
	const mineOwn = await send(up, other);
	await up.call('POST /transfers/rebroadcast', { id: mineOwn.id });
	assert.deepEqual(named(up.tap.calls, 'anchor.broadcast'), [['anchor.broadcast', mineOwn.txid]]);
});

test('before the block a send the earlier version prepared goes out as it always did', async () => {
	const { h, row } = await unsent();
	h.wallet.data.header.height = SINCE - 5;
	const up = await update(h);
	assert.deepEqual([(await rowOf(up, row.id)).state, (await rowOf(up, row.id)).failure], ['broadcast', null]);
	assert.deepEqual(named(up.tap.calls, 'network'), [['network', row.txid]]);
	await up.confirm(row.txid, SINCE - 1);
	assert.deepEqual([(await rowOf(up, row.id)).state, (await rowOf(up, row.id)).notice], ['complete', undefined]);
});

test('a backup made while such a send waits counts the blocks anew where it is restored', async () => {
	const { h, row } = await unsent();
	const up = await update(h);
	const key = `h/committed/${row.id.slice('send-'.length)}`;
	assert.equal(JSON.parse(up.storage.get(key)).refusedAt, SINCE + 5);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-format-'));
	up.cfg.backupFile = path.join(dir, 'backup.json');
	await up.host.exportNow();
	const saved = JSON.parse(fs.readFileSync(up.cfg.backupFile, 'utf8'));
	await up.call('POST /backup/import', { backup: saved });
	assert.deepEqual(Object.keys(JSON.parse(up.storage.get(key))).sort(), ['at', 'kind']);
	fs.rmSync(dir, { recursive: true, force: true });
});

/* ----------------------------------------- a channel from before the update */

/** A channel of 600 coin opened by the earlier version, `remote` of them on the peer's side, and the update. */
async function oldChannel({ remote = 200n, height = 105, ...fields } = {}) {
	const { h, asset } = await earlier();
	const open = await h.call('POST /channels/open', { peer: PEER, key: asset.key, amount: '600', feeRate: 2 }, 'open-key');
	const id = open.pendingChannelId;
	h.ln.confirm(id);
	h.ln.set(id, { old: true, fundingHeight: height });
	if (remote) h.ln.move(h.ln.flow(id).channelId, -remote);
	await h.host.pass({ block: true });
	const [was] = (await h.get('/channels')).channels;
	assert.deepEqual([was.sendable, was.oldFormat], [(600n - remote).toString(), undefined]);
	h.ln.set(id, fields);
	h.wallet.data.header.height = SINCE + 5;
	const up = await update(h);
	const channel = (await up.get('/channels')).channels[0];
	return { h: up, asset, id, channel };
}

const OUTDATED =
	"This asset's channel was opened before the current proof format, so nothing is sent or received over it any more, and nothing was done. Update the wallet on the other side too, then close the channel together.";

test('a channel from before the update says so on its row and at the top, keeps its units in the balance, and carries nothing', async () => {
	const { h, asset, channel } = await oldChannel();
	assert.deepEqual([channel.oldFormat, channel.oldFormatSince, channel.state], ['update', SINCE, 'NORMAL']);
	assert.deepEqual([channel.sendable, channel.receivable, channel.localBalance, channel.remoteBalance], ['0', '0', '400', '200']);
	const status = await h.get('/status');
	assert.deepEqual(status.lightning.warnings[0], {
		code: 'CHANNEL_OUTDATED',
		text: 'An asset channel of this wallet was opened before the current proof format. Update the wallet on the other side now, then close the channel together. Do not wait: if the other side has asked for the close, its wallet closes by force after about ten blocks, and the units of both sides are lost. Do not force close it either.'
	});
	assert.equal(status.lightning.usableChannels, 0);
	const { balance } = await assetOf(h, asset.key);
	assert.deepEqual([balance.total, balance.onchain, balance.channelLocal, balance.lightningSendable, balance.lightningReceivable], ['800', '400', '400', '0', '0']);
	// Refused here, before the library is asked.
	const calls = h.ln.calls.length;
	for (const ask of [
		() => h.call('POST /pay/quote', { key: asset.key, bolt11: fakeInvoice({ msat: 100_000 }) }),
		() => h.call('POST /invoices/quote', { key: asset.key, amount: '50' })
	]) {
		const err = await refused(ask());
		assert.deepEqual([err.extensionCode, err.status, err.message], ['CHANNEL_OUTDATED', 409, OUTDATED]);
	}
	assert.deepEqual(h.ln.calls.slice(calls).filter(([name]) => name.startsWith('quote')), []);
});

test('beside a channel of the current format the old one refuses only what it alone could have carried', async () => {
	const { h, asset } = await oldChannel();
	h.ln.inbound({ assetId: asset.assetId, amount: 100n });
	await h.host.pass();
	assert.equal((await h.call('POST /invoices/quote', { key: asset.key, amount: '50' })).assetAmount, '50');
	assert.equal((await refused(h.call('POST /invoices/quote', { key: asset.key, amount: '150' }))).extensionCode, 'CHANNEL_OUTDATED');
	assert.equal((await refused(h.call('POST /invoices/quote', { key: asset.key, amount: '5000' }))).extensionCode, 'INSUFFICIENT_INBOUND');
	// The same for a payment: 60 units go over the new one, 100 only the old one has.
	const flow = [...h.ln.flows.values()].find((f) => !f.old);
	h.ln.set(flow.pendingChannelId, { local: 80n, remote: 20n });
	const pay = (units) => h.call('POST /pay/quote', { key: asset.key, bolt11: fakeInvoice({ msat: units * 1000 }) });
	assert.equal((await pay(60)).assetAmount, '60');
	assert.equal((await refused(pay(100))).extensionCode, 'CHANNEL_OUTDATED');
	assert.equal((await refused(pay(5000))).extensionCode, 'INSUFFICIENT_OUTBOUND');
});

test('closing it together: refused in a sentence while the other side is not updated or away, with nothing changed, and done once it is', async () => {
	const { h, id, channel } = await oldChannel();
	h.ln.opts.peerOutdated = true;
	const close = (extra) => h.call('POST /channels/close', { channelId: channel.channelId, ...extra });
	const no = await refused(close());
	assert.deepEqual(
		[no.extensionCode, no.status, no.message],
		[
			'PEER_OUTDATED',
			409,
			'The wallet on the other side is not updated yet, so the channel was not closed and nothing changed. Update it, then close the channel together. Do not force close the channel: the units of both sides would be lost.'
		]
	);
	assert.deepEqual([h.ln.flow(id).state, (await h.get('/channels')).channels[0].oldFormat], ['NORMAL', 'update']);

	h.ln.opts.peerOffline = true;
	const away = await refused(close());
	assert.equal(away.extensionCode, 'PEER_OFFLINE');
	assert.match(away.message, /only while it is\. Try again once it is back\. Do not force close the channel: the units of both sides would be lost\.$/);
	h.ln.opts.peerOffline = false;

	h.ln.opts.peerOutdated = false;
	assert.equal((await close()).closing, true);
	assert.equal(h.ln.flow(id).state, 'CLOSED');
	// Its closing transaction is made: there is nothing left to warn of.
	assert.equal((await h.get('/status')).lightning.warnings, undefined);
	h.ln.recover(id);
	await h.host.pass({ block: true });
	assert.equal((await h.get('/balances')).assets[0].balance.onchain, '800');
});

test('closing it by force is done only for a request that says it knows what is lost', async () => {
	const { h, id, channel } = await oldChannel();
	const force = (extra) => h.call('POST /channels/close', { channelId: channel.channelId, force: true, ...extra });
	for (const extra of [{}, { loseUnits: 'true' }, { loseUnits: 1 }]) {
		const err = await refused(force(extra));
		assert.deepEqual([err.extensionCode, err.status], ['FORCE_LOSES_UNITS', 409]);
		assert.equal(
			err.message,
			'Nothing was done. A force close loses the units in this channel for good, on both sides. Your bitcoin is not lost, but it comes back in one output with those units, which this app cannot spend yet. To keep the units, update the wallet on the other side and close the channel together.'
		);
	}
	assert.deepEqual([h.ln.flow(id).state, named(h.ln.calls, 'closeChannel')], ['NORMAL', []]);
	assert.equal((await force({ loseUnits: true })).closing, true);
	h.ln.set(id, { closedIn: 0 });
	const row = (await h.get('/channels')).channels[0];
	assert.deepEqual([row.state, row.oldFormat], ['FORCE_CLOSING', 'forced']);
	// Its units are lost, and in no balance from here on.
	assert.equal((await h.get('/balances')).assets[0].balance.total, '400');
});

test('with all its units on one side it closes with any peer, a force close loses nothing, and the card says only to close it', async () => {
	const { h, id, channel } = await oldChannel({ remote: 0n });
	h.ln.opts.peerOutdated = true;
	assert.equal(channel.oldFormat, 'close');
	assert.deepEqual((await h.get('/status')).lightning.warnings, [
		{
			code: 'CHANNEL_OUTDATED_ONE_SIDE',
			text: 'An asset channel of this wallet was opened before the current proof format, so nothing is sent or received over it any more. Close it together with its peer, then open a new one.'
		}
	]);
	h.ln.opts.peerOffline = true;
	assert.match((await refused(h.call('POST /channels/close', { channelId: channel.channelId }))).message, /Try again once it is back, or force close the channel\.$/);
	h.ln.opts.peerOffline = false;
	assert.equal((await h.call('POST /channels/close', { channelId: channel.channelId, force: true })).closing, true);
	h.ln.set(id, { closedIn: 0 });
	assert.deepEqual([(await h.get('/channels')).channels[0].oldFormat, (await h.get('/balances')).assets[0].balance.total], [undefined, '1000']);
	const other = await oldChannel({ remote: 0n });
	other.h.ln.opts.peerOutdated = true;
	assert.equal((await other.h.call('POST /channels/close', { channelId: other.channel.channelId })).closing, true);
});

test('units a payment in flight holds are on neither side, so the channel is one with units on both', async () => {
	const { channel } = await oldChannel({ remote: 0n, local: 500n });
	assert.equal(channel.oldFormat, 'update');
});

test('a close under way is said first and on its card, also while the peer is away and the node has another word for it', async () => {
	const { h, asset, id, channel } = await oldChannel({ state: 'SHUTTING_DOWN' });
	assert.deepEqual([channel.oldFormat, channel.state], ['closing', 'SHUTTING_DOWN']);
	// Another channel, open, comes after it.
	const other = h.ln.inbound({ assetId: asset.assetId, amount: 100n });
	h.ln.set(other.pendingChannelId, { old: true, fundingHeight: 105, local: 40n, remote: 60n });
	assert.deepEqual(codesOf((await h.get('/status')).lightning.warnings), ['CHANNEL_CLOSING_OUTDATED', 'CHANNEL_OUTDATED']);
	h.ln.set(id, { state: 'AWAITING_REESTABLISH', preReestablishState: 'NEGOTIATING_CLOSING' });
	h.ln.opts.offlinePeers = [PEER.pubkey];
	const row = (await h.get('/channels')).channels.find((c) => c.channelId === channel.channelId);
	assert.deepEqual([row.oldFormat, row.state], ['closing', 'CLOSING']);
	assert.equal(
		(await h.get('/status')).lightning.warnings[0].text,
		'An asset channel of this wallet is being closed, and the close is not finished. Update the wallet on the other side now and keep both running until it is done: if that takes longer than about ten blocks, one of the two closes by force, and the units of both sides are lost.'
	);
	assert.equal((await refused(h.call('POST /channels/close', { channelId: channel.channelId, force: true }))).extensionCode, 'FORCE_LOSES_UNITS');
	// Away with no close asked for, it is an open one.
	h.ln.set(id, { preReestablishState: 'NORMAL' });
	assert.equal((await h.get('/channels')).channels.find((c) => c.channelId === channel.channelId).oldFormat, 'update');
});

const dials = (h) => named(h.ln.calls, 'connect');
/** What the loop does a minute later. */
async function minutes(h, n = 1) {
	for (let i = 0; i < n; i += 1) {
		h.clock.t += 60_000;
		await h.host.pass();
	}
}

test('the two sides of an old channel find each other again: its peer is dialed at the start and then once a minute, for as long as the channel needs it', async () => {
	const { h: before, asset, id } = await oldChannel({ state: 'SHUTTING_DOWN' });
	// Its peer is there. From here on the dials are counted.
	before.ln.calls.length = 0;
	await minutes(before, 2);
	assert.deepEqual(dials(before), []);
	before.ln.opts.offlinePeers = [PEER.pubkey];
	const h = await update(before);
	assert.deepEqual(dials(h), [['connect', { pubkey: PEER.pubkey, host: PEER.host, port: PEER.port }]]);
	// More passes in the same minute, a block among them, dial no second time.
	await h.host.pass();
	await mine(h);
	assert.equal(dials(h).length, 1);
	await minutes(h, 3);
	assert.equal(dials(h).length, 4);
	// It is there: nothing to dial. It ends the connection, as one that is
	// not updated does each time: it is dialed again.
	h.ln.opts.offlinePeers = [];
	await minutes(h, 3);
	assert.equal(dials(h).length, 4);
	h.ln.opts.offlinePeers = [PEER.pubkey];
	await minutes(h);
	assert.equal(dials(h).length, 5);
	// The same while no close was asked for.
	h.ln.set(id, { state: 'NORMAL' });
	await minutes(h);
	assert.equal(dials(h).length, 6);
	// A peer whose channel is of the current format is the node's to dial.
	const other = `03${'cd'.repeat(32)}`;
	h.ln.inbound({ assetId: asset.assetId, amount: 100n, peerPubkey: other });
	h.ln.opts.offlinePeers = [PEER.pubkey, other];
	await minutes(h);
	assert.deepEqual(dials(h).slice(6).map(([, to]) => to.pubkey), [PEER.pubkey]);
	// Nor is one dialed whose channel no longer needs it.
	for (const fields of [{ state: 'ERRORED' }, { state: 'FORCE_CLOSED', recovery: 'pending' }, { state: 'CLOSED', recovery: 'pending' }, { state: 'CLOSED', recovery: 'complete' }]) {
		h.ln.set(id, fields);
		await minutes(h, 2);
		assert.equal(dials(h).length, 7, fields.state);
	}
});

test('a dial that takes long holds nothing up and is not made twice, and one under way ends with the host', async () => {
	const { h: before } = await oldChannel({ state: 'SHUTTING_DOWN' });
	before.ln.calls.length = 0;
	let go;
	Object.assign(before.ln.opts, { offlinePeers: [PEER.pubkey], connectGate: new Promise((resolve) => (go = resolve)) });
	const h = await update(before);
	assert.equal((await h.get('/status')).phase, 'ready');
	await minutes(h, 3);
	assert.equal(dials(h).length, 1);
	go();
	h.ln.opts.connectGate = null;
	await new Promise((resolve) => setImmediate(resolve));
	await minutes(h);
	assert.equal(dials(h).length, 2);
	h.host.shutdown();
	await minutes(h);
	assert.equal(dials(h).length, 2);
});

test('a close under way whose peer cannot be connected to says that, until the peer is back', async () => {
	const GENERAL =
		'An asset channel of this wallet is being closed, and the close is not finished. Update the wallet on the other side now and keep both running until it is done: if that takes longer than about ten blocks, one of the two closes by force, and the units of both sides are lost.';
	const AWAY =
		'An asset channel of this wallet is being closed, the close is not finished, and the wallet on the other side is not connected. Update that wallet if it is not updated yet, then start it, or connect to it, before about ten blocks have passed: after that one of the two closes by force, and the units of both sides are lost.';
	const { h, id } = await oldChannel({ state: 'SHUTTING_DOWN' });
	h.ln.calls.length = 0;
	const says = async () => {
		const status = await h.get('/status');
		assert.deepEqual(codesOf(status.lightning.warnings), ['CHANNEL_CLOSING_OUTDATED']);
		return [status.lightning.warnings[0].text, (await h.get('/channels')).channels[0].peerUnreachable];
	};
	assert.deepEqual(await says(), [GENERAL, undefined]);
	// It only ever connected to this wallet, so there is nowhere to dial.
	Object.assign(h.ln.opts, { offlinePeers: [PEER.pubkey], peerAddress: null });
	h.events.length = 0;
	await minutes(h);
	assert.deepEqual([dials(h), await says()], [[], [AWAY, true]]);
	assert.ok(h.events.some(([name, data]) => name === 'status' && data.lightning.warnings[0].text === AWAY), 'the dashboard is told');
	// It is dialed where it was, and nobody answers there.
	Object.assign(h.ln.opts, { peerAddress: { host: PEER.host, port: PEER.port }, connectFails: true });
	await minutes(h);
	assert.deepEqual([dials(h).length, await says()], [1, [AWAY, true]]);
	// One that answers and ends the connection again is there, and not updated.
	h.ln.opts.connectFails = false;
	await minutes(h);
	assert.deepEqual([dials(h).length, await says()], [2, [GENERAL, undefined]]);
	h.ln.opts.connectFails = true;
	await minutes(h);
	assert.deepEqual(await says(), [AWAY, true]);
	h.ln.opts.offlinePeers = [];
	assert.deepEqual(await says(), [GENERAL, undefined]);
	// An open channel says what to do first, whoever is connected.
	h.ln.set(id, { state: 'NORMAL' });
	h.ln.opts.offlinePeers = [PEER.pubkey];
	await minutes(h);
	assert.deepEqual(codesOf((await h.get('/status')).lightning.warnings), ['CHANNEL_OUTDATED']);
	assert.equal((await h.get('/channels')).channels[0].peerUnreachable, true);
});

test('a failed one says that only a force close is left, and what it costs', async () => {
	const { h, channel } = await oldChannel({ state: 'ERRORED' });
	assert.equal(channel.oldFormat, 'failed');
	const failed =
		'This channel has failed and can no longer be closed together with its peer. A force close loses the units in it. Your bitcoin is not lost, but it comes back in one output with those units, which this app cannot spend yet.';
	const err = await refused(h.call('POST /channels/close', { channelId: channel.channelId }));
	assert.deepEqual([err.extensionCode, err.message], ['CHANNEL_ERRORED', failed]);
	assert.equal((await refused(h.call('POST /channels/close', { channelId: channel.channelId, force: true }))).message, `Nothing was done. ${failed}`);
});

test('the units of a failed one are in no balance, since the only close it has left loses them, unless they are all on one side', async () => {
	const balanceOf = async (more) => {
		const { h, asset, channel } = await oldChannel({ state: 'ERRORED', ...more });
		const { balance } = await assetOf(h, asset.key);
		return [channel.oldFormat, balance.total, balance.channelLocal];
	};
	assert.deepEqual(await balanceOf({}), ['failed', '400', '0']);
	assert.deepEqual(await balanceOf({ remote: 0n }), [undefined, '1000', '600']);
});

test('one the earlier version opened after the block has lost its units and not its bitcoin: out of the balance, and said so', async () => {
	const { h, asset, channel } = await oldChannel({ height: SINCE });
	assert.deepEqual([channel.oldFormat, channel.oldFormatSince], ['lost', SINCE]);
	const { balance } = await assetOf(h, asset.key);
	assert.deepEqual([balance.total, balance.channelLocal], ['400', '0']);
	assert.deepEqual((await h.get('/status')).lightning.warnings, [
		{
			code: 'CHANNEL_UNITS_LOST',
			text: 'An asset channel of this wallet was opened after block 110 in the older proof format, so no wallet accepts the units in it, however it closes. Its bitcoin is not lost. Update the other side, then close the channel together to get it back.'
		}
	]);
	h.ln.opts.peerOutdated = true;
	assert.match(
		(await refused(h.call('POST /channels/close', { channelId: channel.channelId }))).message,
		/Do not force close the channel: your bitcoin in it would come back in one output with units no wallet accepts, which this app cannot spend yet\.$/
	);
	assert.match((await refused(h.call('POST /channels/close', { channelId: channel.channelId, force: true }))).message, /^Nothing was done\. The units in this channel are lost however it closes\./);
});

test('a force close is lost only by the block of its commitment', async () => {
	const forced = async (closedIn, tip = SINCE + 5) => {
		const { h, asset, id } = await oldChannel({ state: 'FORCE_CLOSED', recovery: 'pending', closedIn });
		h.wallet.data.header.height = tip;
		assert.equal(h.ln.flow(id).state, 'FORCE_CLOSED');
		return [(await h.get('/channels')).channels[0].oldFormat, (await assetOf(h, asset.key)).balance.channelLocal];
	};
	assert.deepEqual(await forced(SINCE - 1), [undefined, '400']);
	assert.deepEqual(await forced(SINCE), ['forced', '0']);
	assert.deepEqual(await forced(0), ['forced', '0']);
	assert.deepEqual(await forced(0, SINCE - 2), [undefined, '400']);
	assert.deepEqual(await forced(0, SINCE - 1), ['forced', '0']);
});

test('an open this wallet began in the older format and that is in no block is to be taken back, and says so', async () => {
	const { h, asset } = await earlier();
	const open = await h.call('POST /channels/open', { peer: PEER, key: asset.key, amount: '600', feeRate: 2 }, 'open-key');
	h.ln.set(open.pendingChannelId, { old: true });
	h.wallet.data.header.height = SINCE - 1;
	const up = await update(h);
	const row = (await up.get('/channels')).channels[0];
	assert.deepEqual([row.oldFormat, row.state, row.reclaimable], ['opening', 'OPENING', true]);
	assert.deepEqual((await up.get('/status')).lightning.warnings, [
		{
			code: 'CHANNEL_OPENING_OUTDATED',
			text: 'An asset channel of this wallet is still being opened in the older proof format, which the network no longer takes: once its funding transaction is in a block, the units in it are lost. Take the funding back now, then open the channel again.'
		}
	]);
	// Already asked for: what is left is to wait for it.
	assert.ok((await up.call('POST /channels/reclaim', { channelId: open.pendingChannelId, feeRate: 5 }, 'back-key')).txid);
	assert.equal((await up.get('/status')).lightning.warnings, undefined);
	// Before the block there is nothing to say yet.
	const soon = await earlier();
	const early = await soon.h.call('POST /channels/open', { peer: PEER, key: soon.asset.key, amount: '600', feeRate: 2 }, 'open-key');
	soon.h.ln.set(early.pendingChannelId, { old: true });
	soon.h.wallet.data.header.height = SINCE - 2;
	assert.equal((await (await update(soon.h)).get('/channels')).channels[0].oldFormat, undefined);
});

/* ------------------------------------------------------------ a new channel */

test('a new channel is refused before anything moves with a peer that is not updated, and with one it cannot have a channel with yet', async () => {
	const { h, asset } = await earlier();
	const up = await update(h);
	const open = () => up.call('POST /channels/open', { peer: PEER, key: asset.key, amount: '600', feeRate: 2 }, 'open-key');
	const no = (reasonCode) => ({ code: 'ERR_BEIGNET_LN_PEER_UNSUPPORTED', message: 'the library says why', reason: 'the library says why', ...(reasonCode ? { reasonCode } : {}) });
	const said = async (reasonCode) => {
		up.ln.opts.peerRefusal = no(reasonCode);
		const err = await refused(open());
		return [err.extensionCode, err.status, err.message];
	};
	assert.deepEqual(await said('peer-outdated'), [
		'PEER_OUTDATED',
		409,
		'The wallet on the other side does not make the current proof format yet, which a new asset channel needs. Nothing was opened and nothing was spent. Update it, then open the channel again.'
	]);
	assert.deepEqual(await said('peer-requires-proofs'), [
		'PEER_NOT_SUPPORTED',
		409,
		"This app does not support asset channels with that peer yet: it runs Lightning Labs' tapd 0.8.9 or later, or a node that asks for the same. Nothing was opened and nothing was spent."
	]);
	assert.equal((await said(undefined))[0], 'PEER_NO_ASSET_CHANNELS');
	assert.deepEqual([named(up.ln.calls, 'openChannel'), up.storage.list('h/chan/'), free(up)], [[], [], 1000]);
	up.ln.opts.peerRefusal = null;
	assert.ok((await open()).pendingChannelId);
});
