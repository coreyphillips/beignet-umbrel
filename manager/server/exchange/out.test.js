'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * What goes out of an asset exchange: all of its bitcoin that may go, in one
 * payment that is looked at before it is sent, and sent once whatever is lost
 * or killed meanwhile. The engine that signs it is a stand-in
 * (fixtures/stand-in-sweep.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SPENDING, code, withExchange } = require('../fixtures/exchange-box');
const { chain: chainOf, locked, numbered, ours, transaction } = require('../fixtures/stand-in-chain');
const { until } = require('../fixtures/stand-in');

const TO = 'bcrt1qsomebodyelse';
const PRIMARY = 'GET /x/assets/primary';
const SWEEP = 'POST /onchain/sweep/';
const NO = { status: 500, error: { code: 'X', message: 'x' } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What the stand-in asks for so many coins at 5 sat/vB. */
const feeOf = (coins) => (42 + 68 * coins) * 5;
const coinsOf = (all) => all.map((one, i) => ({ txid: String(i + 1).padStart(64, '0'), vout: i, height: 90, frozen: false, ...(one.valueSats ? one : { valueSats: one }) }));

/** An exchange with these coins, and what its page can ask for. */
async function exchange(t, has = [], options) {
	const app = await withExchange(t, { ids: [SPENDING], ...options });
	const { own, id, world, ask, look } = app;
	const put = (...all) => world.change((now) => { now.coins[id] = coinsOf(all); });
	put(...has);
	return { ...app, put,
		sending: async () => (await look()).sending,
		see: (address = TO) => ask('POST', '/sending', { address }),
		press: (requestId) => ask('POST', '/sending/confirm', { requestId }),
		back: (requestId) => ask('POST', '/sending/cancel', { requestId }),
		/** What the engine has of them, the last one at the end. */
		sweeps: () => Object.values(world.read().sweeps?.[id] ?? {}),
		asked: (route) => own.standIn.asked(id).filter((line) => line.split('?')[0] === route).length };
}
const said = ({ body }) => body.error?.message;

test('the bitcoin that goes out of the asset exchange', { concurrency: 4 }, async (t) => {
	t.test('all that is free goes in one payment, as it was looked at and once, and the next one after its block', async (t) => {
		const { own, id, world, sending, see, press, sweeps, asked } = await exchange(t, [300000, 400000, { valueSats: 50000, frozen: true }, { valueSats: 7000, height: 0 }]);
		assert.equal(await sending(), null);
		const { status, body } = await see();
		assert.equal(status, 200, JSON.stringify(body));
		const [{ requestId, txid, inputs, debitSats }] = sweeps();
		const looked = body.result.sending;
		assert.deepEqual(looked, { requestId, status: 'review', address: TO, amountSats: 700000 - feeOf(2), feeSats: feeOf(2), satsPerVbyte: 5, txid,
			stays: ['50,000 sats stay because something that is under way holds them.', '7,000 sats stay because they wait for their block.'],
			warning: 'After that no wallet can change to an asset or back until bitcoin comes in again.' });
		assert.deepEqual([inputs.map(({ vout }) => vout).sort(), debitSats], [[0, 1], 700000]);
		assert.deepEqual(own.records()[0].sending.id, requestId);
		assert.deepEqual(await sending(), looked, 'the same at the next look at the page');
		assert.equal(asked(SWEEP + 'submit'), 0, 'a look sends nothing');

		const { stays, warning, ...payment } = looked;
		assert.deepEqual((await press(requestId)).body.result.sending, { ...payment, status: 'sent' });
		assert.deepEqual([(await press(requestId)).body.result.sending.status, asked(SWEEP + 'submit')], ['sent', 1], 'a second press is none');
		const early = await see();
		assert.deepEqual([...code(early), said(early)], [409, 'ALREADY_SENDING', 'The last payment out is not confirmed yet. More can go once it is.']);
		world.mine(1);
		assert.deepEqual(await sending(), { ...payment, status: 'confirmed' });
		assert.equal((await see()).body.result.sending.amountSats, 7000 - feeOf(1), 'what has its block by now goes next');
		assert.equal(sweeps().length, 2);
		assert.equal(own.standIn.asked(id).filter((line) => line === 'POST /wallet/refresh').length, 3, 'each look and each press that sends is at what the chain says');
	});

	for (const [step, left] of Object.entries({ prepare: [null, 'review', null, 'review'], submit: ['review', 'sent', 'review', 'sent'] })) {
		t.test(`after a lost answer to ${step}, or the end of its daemon, the same one is found, and it is sent once`, async (t) => {
			const { own, id, world, says, put, sending, see, press, sweeps } = await exchange(t);
			const found = [];
			for (const answer of ['silence', { after: 'silence' }, 'exit', { after: 'exit' }]) {
				const what = JSON.stringify(answer);
				put(400000, 300000);
				const [before, starts] = [sweeps().length, own.standIn.starts(id)];
				if (step === 'prepare') says({ [SWEEP + 'prepare']: answer });
				const first = await see();
				if (step === 'prepare') assert.deepEqual([...code(first), said(first)], [409, 'NO_ANSWER', 'The exchange did not answer. Try again in a minute.'], what);
				else {
					says({ [SWEEP + 'submit']: answer });
					const pressed = await press(first.body.result.sending.requestId);
					assert.deepEqual([...code(pressed), said(pressed)], [409, 'NO_ANSWER', 'The exchange did not answer, so it is not known whether this was sent. Look at this page again in a minute.'], what);
				}
				says({});
				if (what.includes('exit')) await until(() => own.standIn.starts(id) > starts, 'its daemon to start again');
				await own.reaches(id, 'ready');
				const there = await sending();
				found.push(there?.status ?? null);
				if (there) assert.deepEqual([there.requestId, there.amountSats], [own.records()[0].sending.id, 700000 - feeOf(2)], `${what}: the one that was asked for`);
				if (there?.status !== 'sent') {
					const { requestId } = there ?? (await see()).body.result.sending;
					assert.equal((await press(requestId)).body.result.sending.status, 'sent', what);
				}
				assert.equal(sweeps().slice(before).filter(({ status }) => status === 'submitted').length, 1, `${what}: sent once`);
				assert.deepEqual(world.read().coins[id], [], `${what}: and all of it`);
				world.mine(1);
			}
			assert.deepEqual(found, left);
		});
	}

	t.test('an app that is killed at each step knows the same one again', async (t) => {
		const { own, id, put, world, see, press, sending, sweeps, cut, again } = await exchange(t);
		const ended = [];
		for (const step of ['prepare', 'submit']) {
			for (const after of [false, true]) {
				await cut();
				put(400000, 300000);
				await again({ ask: SWEEP + step, after });
				await see().then(({ body }) => press(body.result.sending.requestId)).catch(() => {});
				await until(async () => !(await fetch(own.app.origin + '/api/health').catch(() => null)), 'the app to end');
				await cut();
				const named = own.records()[0].sending.id;
				await again();
				const there = await sending();
				ended.push(there?.status ?? null);
				if (there) assert.equal(there.requestId, named);
				if (there?.status !== 'sent') {
					const { requestId } = there ?? (await see()).body.result.sending;
					assert.equal((await press(requestId)).body.result.sending.status, 'sent');
				}
				assert.equal(sweeps().filter(({ status }) => status === 'submitted').length, ended.length, 'one for each time');
				assert.deepEqual(world.read().coins[id], []);
				world.mine(1);
			}
		}
		assert.deepEqual(ended, [null, 'review', 'review', 'sent']);
	});

	t.test('a coin with units never goes, and nothing does while one of the two that know of it cannot say', async (t) => {
		const { world, id, says, put, see, sweeps, asked } = await exchange(t, [400000, { valueSats: 190000, units: true, frozen: true }]);
		const { amountSats, stays } = (await see()).body.result.sending;
		assert.deepEqual([amountSats, stays], [400000 - feeOf(1), ['190,000 sats stay under its units.']], 'the library holds such a coin itself');

		const primary = { now: 1, stopped: null, assets: [], warnings: [], coins: { free: { count: 1, sats: 400000 }, kept: { count: 0, sats: 0 }, unconfirmed: { count: 0, sats: 0 }, withUnits: { count: 0, sats: 0 }, forSwitch: { count: 1, leastSats: 9046 }, keep: null } };
		const unread = async (answers, what) => {
			says(answers);
			const [signed, lists] = [asked(SWEEP + 'prepare'), asked('GET /utxos')];
			const refused = await see();
			assert.deepEqual([...code(refused), said(refused)], [409, 'COINS_UNREAD', 'Nothing can go now: which bitcoin of the exchange is free cannot be read. Try again in a minute.'], what);
			assert.deepEqual([asked(SWEEP + 'prepare') - signed, asked('GET /utxos') - lists], [0, 2], `${what}: nothing is signed, and it is read twice`);
		};
		put(400000, { valueSats: 190000, units: true });
		await unread({}, 'one that the engine would spend and the module says has units');
		put(400000);
		for (const [what, answers] of Object.entries({
			'no module': { [PRIMARY]: 'silence' },
			'no count of the free ones': { [PRIMARY]: { ...primary, coins: { ...primary.coins, free: null } } },
			'another sum': { [PRIMARY]: { ...primary, coins: { ...primary.coins, free: { count: 1, sats: 399999 } } } },
			'another number': { [PRIMARY]: { ...primary, coins: { ...primary.coins, free: { count: 2, sats: 400000 } } } },
			'records that do not read': { [PRIMARY]: { ...primary, warnings: [{ code: 'RECORDS_UNREADABLE', assetId: null }] } },
			'no warnings': { [PRIMARY]: { ...primary, warnings: null } },
			'no engine': { 'GET /utxos': 'silence' },
			'no list': { 'GET /utxos': {} },
			'no channels': { 'GET /channels': NO }
		})) await unread(answers, what);
		// At an address of another kind the module takes none, and what it is splitting is there for the next wallet.
		put(400000, { valueSats: 60000, address: '2Nsomewhere' });
		says({ [PRIMARY]: { ...primary, coins: { ...primary.coins, kept: { count: 1, sats: 60000 }, keep: { split: { confirmations: 0 } } } } });
		const both = (await see()).body.result.sending;
		assert.deepEqual([both.amountSats, both.stays, both.warning], [460000 - feeOf(2), [], null]);
		says({});
		put(400000, { valueSats: 300000, height: 0 });
		assert.equal((await see()).body.result.sending.warning, null, 'a wallet can change with what waits for its block');
		put(400000);
		// A block between two answers, and one more look is enough.
		for (const route of [PRIMARY, 'GET /utxos', 'GET /channels']) {
			says({ [route]: { once: route === PRIMARY ? { ...primary, coins: { ...primary.coins, free: { count: 0, sats: 0 } } } : route === 'GET /utxos' ? [] : 'silence' } });
			assert.equal((await see()).status, 200, route);
		}
		assert.deepEqual(sweeps().map(({ debitSats }) => debitSats), [400000, 460000, 400000, 400000, 400000, 400000]);
		assert.equal(world.read().coins[id].length, 1);
	});

	t.test('for each channel that may take fees later 25,000 sats stay, for as long as the removal waits for it', async (t) => {
		const chain = chainOf();
		const { own, id, says, put, see, sweeps } = await exchange(t, [20000, 400000, 30000], { server: { blocks: chain } });
		const row = (state, more) => ({ channelId: 'ca'.repeat(32), peerPubkey: '02' + '44'.repeat(32), state, capacitySats: 100000, localBalanceSats: 60000, remoteBalanceSats: 40000, htlcCount: 0, ...more });
		const one = '30,000 sats stay for later fees of its channel. That takes at least 25,000 sats, and a coin goes whole or not at all.';
		/** What goes and what is said to stay beside these. */
		const beside = async (rows, { home = [], removal } = {}) => {
			const answers = { 'GET /channels': rows, 'GET /transactions': home.map((tx) => ({ txid: tx.getId() })) };
			says(answers);
			const { status, body } = await see();
			assert.equal(status, 200, JSON.stringify(body));
			if (removal) assert.deepEqual(code(await own.remove(id)), [409, removal]);
			return [sweeps().at(-1).debitSats, ...body.result.sending.stays];
		};
		const [all, kept] = [[450000], [420000, one]];
		assert.deepEqual(await beside([]), all);
		for (const state of ['CHANNEL_READY', 'AWAITING_FUNDING_CONFIRMED', 'NORMAL', 'SPLICING', 'AWAITING_REESTABLISH', 'SHUTTING_DOWN', 'NEGOTIATING_CLOSING', 'ERRORED'])
			assert.deepEqual(await beside([row(state)], { removal: 'EXCHANGE_HAS_CHANNELS' }), kept, state);
		assert.deepEqual(await beside([row('NORMAL'), row('NORMAL')]), [400000, '50,000 sats stay for later fees of its 2 channels. That takes at least 25,000 sats for each, and a coin goes whole or not at all.']);
		assert.deepEqual(await beside([row('ERRORED', { localDataLoss: true })]), all, 'only its wallet can close that one');

		const spent = (sats) => transaction([{ txid: chain.deposit(200000), vout: 0 }], [[locked('channel'), sats]]);
		const funding = spent(100000);
		chain.send(funding);
		const force = (more) => row('FORCE_CLOSED', { fundingTxid: funding.getId(), fundingOutputIndex: 0, ...more });
		const waits = { removal: 'CHANNEL_CLOSING' };
		assert.deepEqual(await beside([row('CLOSED', { fundingTxid: funding.getId(), fundingOutputIndex: 0 })], waits), all, 'that one pays for itself');
		assert.deepEqual(await beside([force()], waits), kept, 'nothing on the chain has ended it');
		const commitment = numbered(transaction([{ txid: funding.getId(), vout: 0 }], [[locked('ours'), 60000], [locked('wallet'), 39000]]));
		const home = transaction([{ txid: commitment.getId(), vout: 0 }], [[ours('home'), 59000]]);
		chain.send(commitment);
		chain.mine(144);
		assert.deepEqual(await beside([force()], waits), kept, 'the claim of its own side is still to come');
		chain.send(home);
		chain.mine(5);
		assert.deepEqual(await beside([force()], { ...waits, home: [home] }), kept, 'five blocks');
		chain.mine(1);
		assert.deepEqual(await beside([force()], { home: [home] }), all);
		assert.deepEqual(await beside([force({ htlcCount: 1 })], { home: [home], removal: 'PAYMENT_LATE' }), kept, 'a payment can come back late');
		// Of an asset channel the bitcoin never comes into the wallet, and the engine says whether its claims are behind it.
		const asset = (over) => force({ auxiliary: true, closeStatus: { over } });
		assert.deepEqual(await beside([asset(false)]), kept);
		assert.deepEqual(await beside([asset(true)]), all);
		chain.mine(4320);
		assert.deepEqual(await beside([asset(false)]), all, 'a month later nothing of it is waited for');
		assert.deepEqual(await beside([force({ htlcCount: 1 })], { home: [home] }), all);
		says({ 'GET /channels': [force({ fundingTxid: 'ab'.repeat(32) })] });
		assert.deepEqual(code(await see()), [409, 'COINS_UNREAD'], 'the chain does not know it');
		put(400000);
		says({ 'GET /channels': [row('CLOSED')] });
		assert.equal((await see()).status, 200);
	});

	t.test('only a coin that the engine can pay with stays for a channel, and the others go', async (t) => {
		const { world, id, says, put, see, press, sweeps } = await exchange(t);
		const change = (valueSats) => ({ valueSats, address: 'bcrt1pchangeofaswitch' });
		const stays = (sats) => [`${sats} sats stay for later fees of its channel. That takes at least 25,000 sats, and a coin goes whole or not at all.`];
		says({ 'GET /channels': [{ channelId: 'ca'.repeat(32), peerPubkey: '02' + '44'.repeat(32), state: 'NORMAL', localBalanceSats: 60000, remoteBalanceSats: 40000, capacitySats: 100000, htlcCount: 0 }] });
		for (const [coins, goes, left] of [
			[[500000, 30000, change(390000)], [0, 2], stays('30,000')],
			[[500000, change(390000)], [1], stays('500,000')],
			[[12000, 13000, change(390000)], [2], stays('25,000')],
			[[12000, 12000, change(390000)], [2], stays('24,000')],
			[[change(390000), change(20000)], [0, 1], []]
		]) {
			put(...coins);
			const looked = (await see()).body.result.sending;
			assert.deepEqual([sweeps().at(-1).inputs.map(({ vout }) => vout).sort(), looked.stays], [goes, left]);
			assert.equal((await press(looked.requestId)).body.result.sending?.status, 'sent', 'it takes nothing from a channel, whatever lies there');
			assert.equal(world.read().coins[id].length, coins.length - goes.length);
			world.mine(1);
		}
	});

	t.test('when nothing may go, it says what is there and what that stays for', async (t) => {
		const { says, put, see, asked, own } = await exchange(t);
		const beside = (count) => says({ 'GET /channels': Array.from({ length: count }, () => ({ channelId: 'ca'.repeat(32), peerPubkey: '02' + '44'.repeat(32), state: 'NORMAL', localBalanceSats: 0, remoteBalanceSats: 0, capacitySats: 0, htlcCount: 0 })) });
		const none = async () => {
			const refused = await see();
			assert.deepEqual(code(refused), [409, 'NO_COINS']);
			return said(refused);
		};
		assert.equal(await none(), 'Nothing can go: no bitcoin is free in it.');
		put({ valueSats: 50000, frozen: true }, { valueSats: 7000, height: 0 }, { valueSats: 4000, units: true, frozen: true });
		assert.equal(await none(), 'Nothing can go now. 50,000 sats stay because something that is under way holds them. 7,000 sats stay because they wait for their block. 4,000 sats stay under its units.');
		beside(1);
		put(400000);
		assert.equal(await none(), 'Nothing can go now. 400,000 sats stay for later fees of its channel. That takes at least 25,000 sats, and a coin goes whole or not at all.');
		beside(2);
		put(20000, 29999, { valueSats: 7000, height: 0 });
		assert.equal(await none(), 'Nothing can go now. 49,999 sats stay for later fees of its 2 channels. That takes at least 25,000 sats for each, and a coin goes whole or not at all. 7,000 sats stay because they wait for their block.');
		// What is held pays for what holds it, and not for a channel.
		put(20000, { valueSats: 100000, frozen: true });
		assert.match(await none(), /^Nothing can go now\. 20,000 sats stay for later fees/);
		assert.equal(asked(SWEEP + 'prepare'), 0);
		assert.equal(own.records()[0].sending, undefined);
	});

	t.test('it goes to an address of this network, at a fee that is known, and only if the engine can sign it', async (t) => {
		const { own, id, says, put, see, sending, sweeps, world, asked } = await exchange(t, [400000]);
		for (const wrong of ['bc1qmainnet', '', 5, {}, null]) {
			const refused = await see(wrong);
			assert.deepEqual([...code(refused), said(refused)], [400, 'BAD_ADDRESS', 'This is not a bitcoin address on regtest.'], JSON.stringify(wrong));
		}
		const estimates = (normal, age = 0) => ({ 'GET /fees/estimates': { fast: normal, normal, slow: 1, minimum: 1, timestamp: Date.now() - age } });
		for (const answers of [{ 'GET /fees/estimates': 'silence' }, { 'GET /fees/estimates': NO }, estimates(0), estimates(5, 1800001)]) {
			says(answers);
			const refused = await see();
			assert.deepEqual([...code(refused), said(refused)], [409, 'NO_FEE', 'Nothing can go now: what a payment costs is not known. Try again in a minute.'], JSON.stringify(answers));
		}
		assert.deepEqual([asked(SWEEP + 'prepare'), own.records()[0].sending], [0, undefined]);
		says(estimates(5000));
		assert.equal((await see()).body.result.sending.satsPerVbyte, 400, 'an estimate beyond that is a fault of the server');
		says({});

		put(600);
		const refused = await see();
		assert.deepEqual([...code(refused), said(refused)], [409, 'SEND_FAILED', 'The exchange could not make this payment, and nothing was sent. Insufficient funds.']);
		assert.deepEqual([await sending(), sweeps().at(-1).status, world.read().coins[id][0].frozen], [null, 'cancelled', false], 'its coins are free again');

		says({ 'GET /x/assets/info': { role: 'primary', ready: false } });
		await own.reaches(id, 'STARTING');
		for (const act of ['/sending', '/sending/confirm', '/sending/cancel']) assert.deepEqual(code(await own.ask('POST', `/${id}${act}`, { address: TO, requestId: 'x' })), [409, 'NOT_READY'], act);
	});

	t.test('a look that the engine had no time for is taken back with the next one, and no coin stays held for it', async (t) => {
		const { own, id, world, says, see, sweeps } = await exchange(t, [400000, 300000], { times: { act: 400 } });
		says({ busy: true });
		assert.deepEqual(code(await see()), [409, 'NO_ANSWER']);
		const { id: first } = own.records()[0].sending;
		assert.deepEqual(code(await see()), [409, 'NO_ANSWER'], 'the engine does not know of it yet, and may still come to it');
		assert.equal(own.records()[0].sending.id, first, 'so its name stays');
		assert.deepEqual(sweeps(), []);
		says({});
		const { requestId } = (await see()).body.result.sending;
		assert.deepEqual(sweeps().map((one) => [one.requestId, one.status]), [[first, 'cancelled'], [requestId, 'prepared']]);
		assert.equal(world.read().coins[id].filter(({ frozen }) => frozen).length, 2, 'held for the last one');
		says({ [SWEEP + 'cancel']: NO });
		assert.deepEqual(code(await see()), [409, 'NO_ANSWER'], 'that one could not be taken back');
		assert.equal(own.records()[0].sending.id, requestId, 'so its name stays too');
	});

	t.test('while the chain server is silent nothing is signed, and nothing is sent', async (t) => {
		const { says, see, press, sending, asked } = await exchange(t, [400000]);
		const silent = { 'POST /wallet/refresh': NO };
		says(silent);
		assert.deepEqual(code(await see()), [409, 'COINS_UNREAD']);
		assert.equal(asked(SWEEP + 'prepare'), 0);
		says({});
		const { requestId } = (await see()).body.result.sending;
		says(silent);
		assert.deepEqual(code(await press(requestId)), [409, 'COINS_UNREAD']);
		assert.deepEqual([(await sending()).status, asked(SWEEP + 'submit')], ['review', 0], 'it still stands');
		says({});
		assert.equal((await press(requestId)).body.result.sending.status, 'sent');
	});

	t.test('before its words are confirmed nothing goes', async (t) => {
		const { own, id, see, cut, again } = await exchange(t, [400000]);
		await cut();
		fs.writeFileSync(path.join(own.data, 'asset-exchange.json'), JSON.stringify([{ ...own.records()[0], phrasePending: true }]));
		await again();
		assert.deepEqual(code(await see()), [409, 'PHRASE_PENDING']);
		assert.deepEqual(own.standIn.asked(id).filter((line) => line.startsWith('POST')), []);
	});

	t.test('the press takes what was looked at last and nothing else, and a look can be taken back', async (t) => {
		const { world, id, says, put, see, press, back, sending, sweeps, asked } = await exchange(t, [400000, 300000]);
		const looked = async () => (await see()).body.result.sending.requestId;
		const held = () => world.read().coins[id].filter(({ frozen }) => frozen).length;
		const gone = async (requestId) => {
			const refused = await press(requestId);
			assert.deepEqual([...code(refused), said(refused)], [409, 'REVIEW_GONE', 'This is not what you looked at last. Look at it again.']);
		};
		await gone('a look that never was');
		const first = await looked();
		assert.equal(held(), 2);
		const second = await looked();
		assert.deepEqual(sweeps().map(({ status }) => status), ['cancelled', 'prepared'], 'one at a time');
		for (const one of [first, undefined, null, {}]) await gone(one);
		assert.equal((await back(first)).status, 200);
		assert.equal((await sending()).requestId, second, 'what another window looks at stays');
		assert.equal((await back(second)).body.result.sending, null);
		assert.equal(held(), 0);
		await gone(second);
		assert.equal((await back(second)).status, 200, 'nothing is held for it any more');

		// Older than ten minutes.
		says({ age: 600001 });
		const old = await looked();
		const late = await press(old);
		assert.deepEqual([...code(late), said(late)], [409, 'REVIEW_OLD', 'This is older than ten minutes. Look at it again.']);
		assert.deepEqual([await sending(), held()], [null, 0]);

		// A wallet has opened a channel meanwhile.
		says({});
		const all = await looked();
		const channel = [{ channelId: 'ca'.repeat(32), peerPubkey: '02' + '44'.repeat(32), state: 'AWAITING_FUNDING_CONFIRMED', localBalanceSats: 0, remoteBalanceSats: 100000, capacitySats: 100000, htlcCount: 0 }];
		says({ 'GET /channels': channel });
		const more = await press(all);
		assert.deepEqual([...code(more), said(more)], [409, 'MORE_STAYS', 'More has to stay now than when you looked. Look at it again.']);
		assert.deepEqual([await sending(), held()], [null, 0]);
		// What came in since is enough for it, if the engine can pay with it.
		const comes = (address) => world.change((now) => { now.coins[id].push({ txid: 'ee'.repeat(32), vout: 0, valueSats: 25000, height: 95, frozen: false, address }); });
		says({});
		const other = await looked();
		says({ 'GET /channels': channel });
		comes('bcrt1pchangeofaswitch');
		assert.deepEqual(code(await press(other)), [409, 'MORE_STAYS']);
		put(400000, 300000);
		says({});
		const again = await looked();
		says({ 'GET /channels': channel });
		comes('bcrt1qpaidin');
		assert.equal(asked(SWEEP + 'submit'), 0);
		assert.equal((await press(again)).body.result.sending.status, 'sent');
		assert.equal((await back(again)).body.error.code, 'ALREADY_SENDING', 'what is out cannot be taken back');

		// The engine refuses after all: nothing was sent, and nothing stays held.
		world.mine(1);
		says({});
		put(400000);
		const refused = await looked();
		says({ [SWEEP + 'submit']: { status: 400, error: { code: 'SPEND_LIMIT', message: 'Over a limit' } } });
		const no = await press(refused);
		assert.deepEqual([...code(no), said(no)], [409, 'SPEND_LIMIT', 'The exchange could not make this payment, and nothing was sent. Over a limit.']);
		assert.deepEqual([await sending(), held()], [null, 0]);
		says({});
		const out = await looked();
		says({ [SWEEP + 'submit']: { after: NO } });
		assert.equal((await press(out)).body.result.sending?.status, 'sent', 'its record says that it has sent it after all');
	});

	t.test('while nobody looks, an old look is taken back, and what has no block is offered again', async (t) => {
		const { world, id, says, see, press, sending, sweeps, asked, cut, again } = await exchange(t, [400000], { times: { keep: 50 } });
		const edit = (change) => world.change((now) => { Object.assign(Object.values(now.sweeps[id]).at(-1), change); });
		const freed = () => until(() => sweeps().at(-1).status === 'cancelled' && !world.read().coins[id][0].frozen, 'its coins to be free');
		await see();
		await sleep(400);
		assert.equal((await sending()).status, 'review', 'a young one stays');
		edit({ createdAt: Date.now() - 600001 });
		await freed();
		// What an end in the middle of a step leaves. Its coins are held, and nobody would ask for it again.
		for (const status of ['preparing', 'cancelling']) {
			await see();
			edit({ status });
			await freed();
			assert.equal(await sending(), null);
		}

		says({ unheard: true });
		const { requestId, txid } = (await see()).body.result.sending;
		assert.equal((await press(requestId)).body.result.sending.status, 'waiting');
		const offered = asked(SWEEP + 'submit');
		await until(() => asked(SWEEP + 'submit') > offered + 2, 'it to be offered again and again');
		says({});
		await until(async () => (await sending()).status === 'sent', 'the network to take it');
		assert.equal((await sending()).txid, txid, 'the same one');
		const taken = asked(SWEEP + 'submit');
		await sleep(400);
		assert.equal(asked(SWEEP + 'submit'), taken, 'what was taken is offered again after ten minutes');
		await cut();
		await again();
		await until(() => asked(SWEEP + 'submit') === taken + 1, 'and after a restart');
		world.mine(1);
		await until(async () => (await sending()).status === 'confirmed', 'its block');
		await sleep(200);
		assert.equal(asked(SWEEP + 'submit'), taken + 1);
		assert.equal(sweeps().filter(({ status }) => status === 'submitted').length, 1);
	});

	t.test('it is not removed before its last payment has a block', async (t) => {
		const { own, id, world, says, see, press, sending } = await exchange(t, [400000], { times: { keep: 50 } });
		const { requestId } = (await see()).body.result.sending;
		const waits = async () => {
			const refused = await own.remove(id);
			assert.deepEqual([...code(refused), said(refused)], [409, 'STILL_SENDING', 'The asset exchange cannot be removed yet: a payment out of it is not confirmed.']);
		};
		says({ unheard: true });
		await press(requestId);
		await waits();
		says({});
		await until(async () => (await sending()).status === 'sent', 'the network to take it');
		await waits();
		world.mine(1);
		says({ 'GET /onchain/sweep': 'silence' });
		assert.deepEqual([await sending(), ...code(await own.remove(id))], [{ status: 'unread' }, 409, 'NO_ANSWER'], 'nobody can say');
		says({});
		assert.deepEqual((await own.remove(id)).body, { ok: true, result: { deleted: true } });
	});
});
