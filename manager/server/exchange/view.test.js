'use strict';

/** Run with: npm test (from manager/). What the owner reads of an exchange that runs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { linkOf, walletsOf, warningsOf } = require('./view');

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
});
