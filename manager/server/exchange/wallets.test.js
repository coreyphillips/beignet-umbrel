'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The wallets behind an asset exchange: what is shown of each, when it was last
 * there, and that its channel is closed only the way that was pressed and for
 * what was shown.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-wallets-'));
process.env.DATA_DIR = path.join(root, 'data');
const { ASSET, ID, UNIT, bench } = require('../fixtures/offer-bench');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const [ANNA, BEN, HUB] = ['aa', 'bb', 'cc'].map((two) => '02' + two.repeat(32));
const row = (channelId, peerPubkey, more) => ({ channelId, peerPubkey, state: 'NORMAL', capacitySats: 200000, localBalanceSats: 120000, remoteBalanceSats: 80000, ...more });
const CHANNELS = [row('c-anna', ANNA, { auxiliary: true }), row('c-ben', BEN), row('c-hub', HUB), row('c-old', BEN, { state: 'CLOSED' })];
const HOUR = 3600000;
const refuses = (code, message) => (err) => {
	assert.equal(err.code, code, err.message);
	if (message) assert.match(err.message, message);
	return true;
};

/** What the module says of a channel that holds no units and that no switch holds up. */
const NO_CHANNEL = { can: false, reason: 'NO_CHANNEL', gets: null, feeSats: null, warnings: [], close: null };

/** Anna holds units, Ben bitcoin alone, and Hub is the way to the network. */
function behind(more = {}) {
	const at = bench({ state: { stock: { [ASSET]: { unit: UNIT, pieces: ['50000'], wallets: [{ channelId: 'c-anna', peer: ANNA, units: '29700', own: '9900' }] } } } });
	at.exchange._save({ id: ID }, { channel: { nodeId: HUB } });
	Object.assign(at.world, { channels: CHANNELS, peers: [ANNA, HUB].map((pubkey) => ({ pubkey, state: 'ready' })), ...more });
	at.world.daemon = {
		'GET /fees/estimates': () => ({ normal: 1.2 }),
		'GET /x/assets/close': (body, own, route) => (route.endsWith('=c-anna') ? { can: true, reason: null, gets: { sats: 119000, assetId: ASSET, units: '9900', withUnitsSats: 1000 }, feeSats: 1000, warnings: [], close: null } : NO_CHANNEL),
		'POST /x/assets/close': () => ({}),
		'POST /channel/close-quote': () => ({ amountSats: 119500, feeSats: 500, networkFeeSats: 500, feePayer: 'local' }),
		'POST /channel/close': () => ({ closed: true }),
		'POST /channel/forceclose': () => ({ forceClosed: true })
	};
	return at;
}
const closes = ({ log }) => log.filter(({ route }) => /close/.test(route) && !/quote/.test(route)).map(({ route, body }) => [route, body.channelId]);

test('each wallet with its channels, their units and since when it is away', async (t) => {
	const at = behind();
	const now = Date.now();
	const [anna, ben, ...others] = (await at.look()).wallets;
	assert.deepEqual(others, [], 'the way to the network is none of them');
	const { seenAt, ...shown } = anna;
	assert.deepEqual(shown, { nodeId: ANNA, connected: true, channel: true, channels: [{ channelId: 'c-anna', sats: 200000, closing: false, asset: { assetId: ASSET, name: 'USDX', decimals: 2, units: '29700', own: '9900' } }] });
	assert.ok(seenAt >= now);
	assert.deepEqual(ben, { nodeId: BEN, connected: false, channel: true, seenAt: null, channels: [{ channelId: 'c-ben', sats: 200000, closing: false, asset: null }] });

	// What does not read is not zero.
	const read = at.exchange.wallets.view(ID, at.world.peers, [CHANNELS[0]], { assets: [{ assetId: ASSET, unit: UNIT, wallets: null }] });
	assert.deepEqual(read[0].channels[0].asset, { assetId: null, name: null, decimals: null, units: null, own: null });
	assert.equal(at.exchange.wallets.view(ID, undefined, CHANNELS, null), null);

	// It goes away, and the app starts anew.
	const away = behind();
	t.mock.timers.enable({ apis: ['Date'], now });
	await away.exchange._behind(ID);
	assert.equal(away.written().seen, undefined, 'one that has offered nothing is not looked after');
	away.exchange._save({ id: ID }, { offer: { version: 0, assetId: ASSET } });
	await away.exchange._behind(ID);
	t.mock.timers.tick(20 * 60000);
	await away.exchange._behind(ID);
	assert.equal(away.written().seen[ANNA], now, 'what changes every minute is not written down every minute');
	away.world.peers = [];
	t.mock.timers.tick(30000);
	await away.exchange._behind(ID);
	assert.deepEqual(away.written().seen, { [ANNA]: now + 20 * 60000, [BEN]: null }, 'but once it goes');
	away.restart();
	t.mock.timers.tick(HOUR);
	const seen = (await away.look()).wallets;
	assert.deepEqual(seen.map(({ nodeId, seenAt: at_ }) => [nodeId, at_]), [[ANNA, now + 20 * 60000], [BEN, null]]);
	// One that stays is written down now and then, for an app that ends without a word.
	away.world.peers = [{ pubkey: ANNA, state: 'ready' }];
	await away.look();
	const first = away.written().seen[ANNA];
	t.mock.timers.tick(HOUR - 1);
	await away.look();
	assert.equal(away.written().seen[ANNA], first);
	t.mock.timers.tick(2);
	await away.look();
	assert.equal(away.written().seen[ANNA], first + HOUR + 1);
	away.world.channels = [CHANNELS[1]];
	await away.look();
	assert.deepEqual(Object.keys(away.written().seen), [BEN], 'one without a channel is no more behind it');
});

test('what the end of a channel comes to, together and by force', async () => {
	const at = behind();
	const anna = await at.exchange.wallets.closing(ID, 'c-anna');
	assert.deepEqual(anna, {
		channelId: 'c-anna', nodeId: ANNA, connected: true, closing: false, auxiliary: true, asset: { assetId: ASSET, name: 'USDX', decimals: 2, units: '29700', own: '9900' },
		together: { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1000 },
		force: { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1470 }
	});
	// The engine claims at one and a half times its estimate, and at 10 sat/vB at the least.
	at.world.daemon['GET /fees/estimates'] = () => ({ normal: 6.8 });
	assert.equal((await at.exchange.wallets.closing(ID, 'c-anna')).force.feeSats, 1617);
	at.world.daemon['GET /fees/estimates'] = () => ({ normal: 1.2 });
	assert.deepEqual((await at.exchange.wallets.closing(ID, 'c-ben')).together, { can: false, why: 'The wallet is not connected now. It has to be.', holdsSats: null, units: null, feeSats: null });
	at.world.peers = [ANNA, BEN].map((pubkey) => ({ pubkey, state: 'ready' }));
	const ben = await at.exchange.wallets.closing(ID, 'c-ben');
	assert.deepEqual([ben.connected, ben.asset, ben.together], [true, null, { can: true, why: null, holdsSats: 120000, units: null, feeSats: 500 }]);
	assert.equal(ben.force.feeSats, 1260, 'a claim without units is smaller');
	assert.deepEqual(closes(at), [], 'and nothing is closed by looking');

	const said = async (reason) => {
		at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason, gets: null, feeSats: null, warnings: [], close: null });
		const { together } = await at.exchange.wallets.closing(ID, 'c-anna');
		assert.deepEqual([together.can, together.holdsSats, together.feeSats], [false, null, null]);
		return together.why;
	};
	assert.equal(await said('PEER_UNREACHABLE'), 'The wallet is not connected now. It has to be.');
	assert.equal(await said('CLOSE_NOT_OFFERED'), 'The app of the wallet cannot do that, or the wallet was restored from a backup.');
	assert.equal(await said('constructor'), 'The exchange gives a reason that this version of the app has no words for: constructor.');
	at.world.daemon['GET /x/assets/close'] = 'silent';
	for (const each of ['c-anna', 'c-ben']) assert.match((await at.exchange.wallets.closing(ID, each)).together.why, /cannot be read now/);
	at.world.daemon['GET /x/assets/close'] = () => NO_CHANNEL;
	at.world.daemon['POST /channel/close-quote'] = () => ({ error: { code: 'CLOSE_UNAVAILABLE', message: 'Cannot close cooperatively: our payout would be dust' } });
	assert.deepEqual((await at.exchange.wallets.closing(ID, 'c-ben')).together, { can: false, why: 'Cannot close cooperatively: our payout would be dust.', holdsSats: null, units: null, feeSats: null });
	at.world.daemon['GET /fees/estimates'] = 'silent';
	assert.equal((await at.exchange.wallets.closing(ID, 'c-ben')).force.feeSats, null, 'an estimate that nobody can make is none');

	for (const gone of ['c-hub', 'c-old', 'nothing', undefined]) await assert.rejects(at.exchange.wallets.closing(ID, gone), refuses('NO_CHANNEL'), String(gone));
	at.world.daemon['GET /channels'] = 'silent';
	await assert.rejects(at.exchange.wallets.closing(ID, 'c-ben'), refuses('CHANNELS_UNKNOWN'));
});

test('a channel of bitcoin alone that can switch is closed together too, though the engine has no quote for one', async () => {
	const at = behind({ peers: [ANNA, BEN].map((pubkey) => ({ pubkey, state: 'ready' })) });
	const { exchange: { wallets }, world: { daemon } } = at;
	const together = async (more) => {
		at.world.channels = [CHANNELS[0], row('c-ben', BEN, more)];
		return (await wallets.closing(ID, 'c-ben')).together;
	};
	daemon['POST /channel/close-quote'] = () => ({ error: { code: 'CLOSE_UNAVAILABLE', message: 'Channel not found' } });
	daemon['GET /fees/estimates'] = () => ({ normal: 3 });
	// Each side has a closing transaction of its own that it pays for, and either can be the one that is mined.
	const most = { can: true, why: null, holdsSats: 120000, units: null, feeSats: 543, atMost: true };
	assert.deepEqual(await together(), most);
	assert.deepEqual(await together({ localBalanceSats: 544 }), { ...most, holdsSats: 544 });
	for (const holdsSats of [543, 400, 0]) assert.deepEqual(await together({ localBalanceSats: holdsSats }), { ...most, holdsSats, feeSats: holdsSats }, 'it pays no more than what it holds');
	const no = (why) => ({ can: false, why, holdsSats: null, units: null, feeSats: null });
	for (const state of ['AWAITING_REESTABLISH', 'AWAITING_FUNDING_CONFIRMED']) assert.deepEqual(await together({ state }), no('The channel is getting ready. Try again in a minute.'));

	// The module says when a switch is under way, which a close would end.
	for (const [reason, why] of [['SWITCH_IN_PROGRESS', 'The wallet is switching the channel now. Try again after that.'], ['CHANNEL_HELD', 'The channel is held because of a switch, and only a close by force ends it.']]) {
		daemon['GET /x/assets/close'] = () => ({ ...NO_CHANNEL, reason });
		assert.deepEqual(await together(), no(why));
	}
	daemon['GET /x/assets/close'] = () => NO_CHANNEL;

	await wallets.close(ID, 'c-ben', { by: 'together', ...(await together()) });
	assert.deepEqual(closes(at), [['/channel/close', 'c-ben']]);
	// The page says that this costs less than a close by force, at any rate.
	for (const normal of [1, 2.5, 6.6, 6.7, 10, 33, 250]) {
		daemon['GET /fees/estimates'] = () => ({ normal });
		const { together: both, force } = await wallets.closing(ID, 'c-ben');
		assert.ok(both.feeSats < force.feeSats, `${normal}: ${both.feeSats} and ${force.feeSats}`);
	}
	daemon['GET /fees/estimates'] = 'silent';
	assert.deepEqual(await together(), { ...most, feeSats: null }, 'what nobody knows is not nothing');
});

test('a close that the two have begun says what it waits for, and can still be made by force', async () => {
	const at = behind();
	const { wallets } = at.exchange;
	const BEGUN = 'The two are closing it together already.';
	at.world.channels = [row('c-anna', ANNA, { auxiliary: true, state: 'SHUTTING_DOWN' }), row('c-ben', BEN, { state: 'AWAITING_REESTABLISH', preReestablishState: 'NEGOTIATING_CLOSING' })];
	for (const [reason, more] of Object.entries({
		PEER_UNREACHABLE: ' The wallet is not connected now. It has to be.',
		PAYMENTS_UNDER_WAY: ' Payments that are on their way end first.',
		CLOSE_FEE_SHORT: ' The side that opened the channel has too little bitcoin in it for the network fee.',
		constructor: '',
		null: ''
	})) {
		at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'CHANNEL_CLOSING', gets: null, feeSats: null, warnings: [], close: { phase: 'waiting', reason: reason === 'null' ? null : reason } });
		const { closing, together, force } = await wallets.closing(ID, 'c-anna');
		assert.deepEqual([closing, together.can, together.why, force.can], [true, false, BEGUN + more, true], reason);
	}
	at.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'CHANNEL_CLOSING', close: null });
	assert.equal((await wallets.closing(ID, 'c-anna')).together.why, BEGUN);
	at.world.daemon['GET /x/assets/close'] = () => NO_CHANNEL;
	const ben = await wallets.closing(ID, 'c-ben');
	assert.deepEqual([ben.closing, ben.together.why], [true, `${BEGUN} The wallet is not connected now. It has to be.`]);
	at.world.peers = [{ pubkey: BEN, state: 'ready' }];
	assert.equal((await wallets.closing(ID, 'c-ben')).together.why, BEGUN);
	for (const channelId of ['c-anna', 'c-ben']) await wallets.close(ID, channelId, { by: 'force', ...(await wallets.closing(ID, channelId)).force, sure: true });
	assert.deepEqual(closes(at), [['/channel/forceclose', 'c-anna'], ['/channel/forceclose', 'c-ben']]);

	// What comes back is no coin yet, and is not forgotten either.
	at.world.daemon['GET /balance'] = () => ({ onchain: 0, assetChannelClosingSats: 188305 });
	assert.equal((await at.look()).stock.bitcoin.closingSats, 308305);
});

test('a channel of which the exchange has an older copy is closed by the wallet alone, and nobody is told that none of it is his', async () => {
	const at = behind({ peers: [ANNA, BEN].map((pubkey) => ({ pubkey, state: 'ready' })) });
	const { wallets } = at.exchange;
	// The engine says 0 then, because it does not know, and refuses every end of it.
	const older = { state: 'ERRORED', localDataLoss: true, localBalanceSats: 0, remoteBalanceSats: 0 };
	at.world.channels = [row('c-anna', ANNA, { auxiliary: true, ...older }), row('c-ben', BEN, older)];
	at.world.daemon['GET /x/assets/close'] = (body, own, route) => (route.endsWith('=c-anna') ? { can: false, reason: 'CHANNEL_FAILED', gets: null, feeSats: null, warnings: [], close: null } : NO_CHANNEL);
	const ONLY = 'Only the wallet can close this channel: this exchange has an older copy of it. What of it is yours is not known here.';
	for (const [channelId, why] of [['c-anna', ONLY], ['c-ben', `${ONLY} It comes back once the wallet has closed it.`]]) {
		const { together, force } = await wallets.closing(ID, channelId);
		const none = { can: false, why, holdsSats: null, units: null, feeSats: null };
		assert.deepEqual([together, force], [none, none], channelId);
		for (const by of ['together', 'force'])
			await assert.rejects(wallets.close(ID, channelId, { by, holdsSats: null, units: null, feeSats: null, sure: true }), (err) => err.code === 'CLOSE_UNAVAILABLE' && err.message === `The channel was not closed. ${why}`, `${channelId} ${by}`);
	}
	assert.deepEqual(closes(at), []);
});

test('a channel is closed the way that was pressed, for what was shown, and by force only with the box ticked', async () => {
	const pressed = async (at, channelId, by, more) => {
		const { holdsSats, units, feeSats } = (await at.exchange.wallets.closing(ID, channelId))[by];
		return at.exchange.wallets.close(ID, channelId, { by, holdsSats, units, feeSats, sure: true, ...more });
	};
	for (const [channelId, by, route] of [['c-anna', 'together', '/x/assets/close'], ['c-ben', 'together', '/channel/close'], ['c-anna', 'force', '/channel/forceclose'], ['c-ben', 'force', '/channel/forceclose']]) {
		const at = behind({ peers: [ANNA, BEN].map((pubkey) => ({ pubkey, state: 'ready' })) });
		await pressed(at, channelId, by);
		assert.deepEqual(closes(at), [[route, channelId]], `${channelId} ${by}`);
	}
	const at = behind();
	const { exchange: { wallets }, world } = at;
	for (const sure of [undefined, false, 'true', 1]) assert.throws(() => wallets.close(ID, 'c-anna', { by: 'force', holdsSats: 120000, units: '9900', feeSats: 1e6, sure }), refuses('NOT_SURE'));
	for (const by of [undefined, 'forced', 'auxiliary', 'can']) assert.throws(() => wallets.close(ID, 'c-anna', { by, sure: true }), refuses('BAD_CLOSE'));
	for (const by of ['together', 'force']) {
		for (const changed of [{ holdsSats: 119999 }, { holdsSats: undefined }, { units: '9800' }, { units: null }, { feeSats: 1 }, { feeSats: undefined }, { feeSats: null }])
			await assert.rejects(pressed(at, 'c-anna', by, changed), refuses('CHANGED'), JSON.stringify([by, changed]));
	}
	await assert.rejects(pressed(at, 'c-hub', 'force'), refuses('NO_CHANNEL'), 'nor is the way to the network closed here');
	assert.deepEqual(closes(at), []);

	// The estimate may grow by a tenth.
	const { force } = await wallets.closing(ID, 'c-anna');
	world.daemon['GET /fees/estimates'] = () => ({ normal: 20 });
	await assert.rejects(wallets.close(ID, 'c-anna', { by: 'force', ...force, sure: true }), refuses('CHANGED'));
	await wallets.close(ID, 'c-anna', { by: 'force', ...force, feeSats: Math.ceil((force.feeSats * 3) / 1.1), sure: true });
	assert.equal(closes(at).length, 1);

	// What the engine or the module says stands there, and nothing is said to be closed.
	const no = behind();
	no.world.daemon['POST /channel/forceclose'] = () => ({ error: { code: 'FORCE_CLOSE_REVOKED', message: 'This state is not the last one' } });
	await assert.rejects(pressed(no, 'c-anna', 'force'), refuses('NOT_CLOSED', /^The channel was not closed\. The reason: This state is not the last one\.$/));
	no.world.daemon['POST /channel/forceclose'] = 'silent';
	await assert.rejects(pressed(no, 'c-anna', 'force'), refuses('NO_ANSWER', /not known whether/));
	no.world.daemon['GET /x/assets/close'] = () => ({ can: false, reason: 'PEER_UNREACHABLE' });
	await assert.rejects(pressed(no, 'c-anna', 'together'), refuses('CLOSE_UNAVAILABLE', /^The channel was not closed\. The wallet is not connected now\. It has to be\.$/));
	Object.assign(no.exchange._live(ID), { ready: false, reason: { message: 'It is starting.' } });
	await assert.rejects(no.exchange.wallets.closing(ID, 'c-anna'), refuses('NOT_READY'));
});
