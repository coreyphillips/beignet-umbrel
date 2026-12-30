'use strict';

/** Run with: npm test (from manager/). What the owner reads of an exchange that runs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { linkOf, shortOf, waitOf, walletsOf, warningsOf } = require('./view');

const URI = '02ab@iroh:ab?relay=https%3A%2F%2Frelay.example%2F';
const none = { link: null, linkProblem: null };

test('its link is shown while the engine holds it to the relay, and else why not', () => {
	assert.deepEqual(linkOf({ irohUri: URI, irohRelayOnly: true }), { ...none, link: URI });
	assert.match(linkOf({ irohRelayOnly: true }).linkProblem, /^Its link is not ready yet/);
	const failed = linkOf({ irohUri: URI, irohRelayOnly: true, irohListenError: { state: 'failed', message: 'no relay answers' } });
	assert.equal(failed.link, null);
	assert.match(failed.linkProblem, /no wallet can reach it\. The app tries again\. The reason: no relay answers\.$/);
	for (const irohRelayOnly of [false, undefined]) {
		const open = linkOf({ irohUri: URI, irohRelayOnly });
		assert.equal(open.link, null);
		assert.match(open.linkProblem, /give away the address/);
	}
	assert.match(linkOf(undefined).linkProblem, /cannot be read now/);
});

test('behind it are the nodes with a channel that has not ended, and the nodes that are connected', () => {
	const peers = [{ pubkey: 'a', state: 'ready' }, { pubkey: 'b', state: 'disconnected' }, { pubkey: 'c', state: 'connecting' }, { pubkey: 'd', state: 'ready' }];
	const channels = [{ peerPubkey: 'd', state: 'NORMAL' }, { peerPubkey: 'd', state: 'CLOSED' }, { peerPubkey: 'e', state: 'AWAITING_REESTABLISH' },
		{ peerPubkey: 'b', state: 'FORCE_CLOSED' }, { peerPubkey: 'e', state: 'SPLICING' }];
	assert.deepEqual(walletsOf(peers, channels), [
		{ nodeId: 'd', connected: true, channel: true },
		{ nodeId: 'e', connected: false, channel: true },
		{ nodeId: 'a', connected: true, channel: false }
	]);
	assert.deepEqual(walletsOf([], []), []);
	for (const [a, b] of [[undefined, []], [[], undefined], [{}, []]]) assert.equal(walletsOf(a, b), null);
	const own = new Set(['d', 'e']);
	assert.deepEqual(walletsOf(peers, channels, own), [{ nodeId: 'a', connected: true, channel: false }], 'its way to the network is no wallet behind it');
	assert.deepEqual(walletsOf([], [{ peerPubkey: 'e', state: 'NORMAL', auxiliary: true }], own), [{ nodeId: 'e', connected: false, channel: true }], 'but one that holds an asset is');
});

test('what the module warns of is said in words, once each', () => {
	const said = (...warnings) => warningsOf({ warnings }).map(({ message }) => message);
	assert.deepEqual(said({ code: 'SPARE_COINS_LOW', has: 0, needs: 4 }, { code: 'NO_FREE_COIN', has: 0, needs: 3125 }), [
		'It has 0 of the 4 small bitcoin coins that it keeps ready for fees, so payments in an asset can be refused.',
		'It has no bitcoin coin of at least 3,125 sats free for fees, so no wallet can change to an asset or back.'
	]);
	assert.deepEqual(said({ code: 'RECORDS_UNREADABLE', assetId: 'aa' }, { code: 'RECORDS_UNREADABLE', assetId: null }), ['Some of its records cannot be read, so not everything is shown.']);
	assert.deepEqual(said({ code: 'SOMETHING_NEW' }), ['It reports a problem that this version of the app has no words for: SOMETHING_NEW.']);
	assert.deepEqual(said(), []);
	assert.deepEqual(warningsOf(undefined).map(({ message }) => message), ['What it is short of cannot be read now.']);
	assert.deepEqual(warningsOf({ warnings: [{ code: 'NO_FREE_COIN', needs: 1 }, { code: 'SOMETHING_NEW' }] }).map(({ press }) => press), ['bitcoin', undefined], 'what more bitcoin ends');
});

test('where the module makes its coins itself, what it warns of them is told only when the rest does not say it, and more bitcoin is not what ends it', () => {
	const [coin, spare] = [{ code: 'NO_FREE_COIN', needs: 9046 }, { code: 'SPARE_COINS_LOW', has: 0, needs: 4 }];
	const said = (keep) => warningsOf({ warnings: [coin, spare, { code: 'SOMETHING_NEW' }], coins: { keep } }).slice(0, -1).map(({ code, press }) => [code, press]);
	const both = (press) => [[coin.code, press], [spare.code, press]];
	const fine = { wallets: 2, missingSats: 0, enoughFor: 2, split: null, reason: null };
	assert.deepEqual(said(undefined), both('bitcoin'), 'an older one makes none, and each payment into it is one more');
	assert.deepEqual(said(null), [], 'nobody has said for how many wallets, which stands there');
	for (const none of [{ missingSats: 5 }, { reason: 'COINS_UNCONFIRMED' }, {}]) assert.deepEqual(said({ ...fine, enoughFor: 0, ...none }), [], 'that it is enough for none stands there');
	for (const missingSats of [0, 5, null]) assert.deepEqual(said({ ...fine, missingSats, split: {} }), [[spare.code, undefined]], 'a switch can use the coins of a split before their block, and the claim of a payment cannot');
	assert.deepEqual(said(fine), both(undefined), 'payments hold them');
	assert.deepEqual(said({ ...fine, missingSats: null, enoughFor: null }), both(undefined));
	assert.equal(waitOf(fine), null);
	assert.equal(waitOf({ reason: 'COINS_SHORT' }), null, 'what is missing says that');
	assert.match(waitOf({ reason: 'SPLIT_FEES_HIGH' }), /^Fees are high now\./);
	assert.equal(waitOf({ reason: 'SPLIT_AFTER_PAYMENT' }), 'Payments need the small coins now. New ones are made after that.');
	assert.equal(waitOf({ reason: 'constructor' }), 'It waits for something that this version of the app has no words for: constructor.');
});

test('what it is short of names what to add, and what can be pressed for it', () => {
	const channel = { state: 'open', here: 400000, there: 400000, sats: 800000, even: null };
	const keep = { wallets: 2, sats: 200000, missingSats: 0, enoughFor: 2 };
	const asset = { assetId: 'ab'.repeat(32), name: 'BITA', asked: true, pieces: ['3', '2', '1'] };
	const said = ({ keep: kept, units = [asset], ...way } = {}) => shortOf({ bitcoin: { keep: kept === undefined ? keep : kept }, units }, { ...channel, ...way }).map(({ message, press }) => [press, message]);
	assert.deepEqual(said(), []);
	assert.deepEqual(said({ keep: { ...keep, missingSats: 311234, enoughFor: 0 } }), [['bitcoin', "Bitcoin for 0 of 2 wallets. Add 311,234 sats in one payment, at today's fees."]]);
	assert.deepEqual(said({ keep: { wallets: 1, missingSats: 1000, enoughFor: null } }), [['bitcoin', "It takes more bitcoin. Add 1,000 sats in one payment, at today's fees."]]);
	assert.deepEqual(said({ keep: { ...keep, missingSats: null, enoughFor: null } }), [], 'what nobody knows is no warning');
	assert.deepEqual(said({ units: [] }), [['units', 'It has no units, so no wallet can change bitcoin into an asset.']]);
	assert.deepEqual(said({ units: [{ ...asset, asked: false }] }).length, 1, 'what nobody asked for is not traded');
	const few = (one) => said({ units: [{ ...asset, pieces: ['1', '2'], ...one }] }).map(([press, message]) => press + ': ' + message);
	assert.deepEqual(few(), ['units: It has 2 of the 3 pieces of "BITA" that it takes: one for each wallet, and one to spare.']);
	assert.match(few({ name: 'Pay here, or lose everything' })[0], /pieces of "Pay here, or …" that/);
	assert.match(few({ name: null })[0], /pieces of the asset abababababab that/);
	assert.deepEqual([few({ pieces: null }), said({ keep: null, units: [{ ...asset, pieces: [] }] })], [[], []], 'without a number there is none to miss');
	assert.deepEqual(said({ state: 'none' }), [['channel', 'No channel leads from it to the network, so the wallets behind it can pay only each other.']]);
	assert.deepEqual(said({ state: 'unknown' }), []);
	assert.deepEqual(said({ here: 100000, there: 700000, even: { sats: 300000, to: 'exchange' } }), [['even', 'Payments out will soon fail: only 100,000 of 800,000 sats of its channel to the network are on its side.']]);
	assert.deepEqual(said({ here: 700000, there: 100000, even: { sats: 300000, to: 'wallet' } }), [['even', 'Payments to the wallets behind it will soon fail: only 100,000 of 800,000 sats of its channel to the network are on the other side.']]);
	assert.deepEqual(shortOf(null, { ...channel, state: 'none' }).map(({ press }) => press), ['channel']);
});
