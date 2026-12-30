'use strict';

/**
 * Run with: npm test (from manager/).
 * Taken from chicory-umbrel, server/asset-channel.test.js, at f94a9e2: what the
 * chain says of a channel's end.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { chain: chainOf, locked, numbered, ours, transaction } = require('../fixtures/stand-in-chain');
const { endOf } = require('./end');

test('what the chain says of an end', async (t) => {
	/** A channel of 100,000 sats on a chain, and what is asked about it. */
	const channel = (localBalanceSats) => {
		const chain = chainOf();
		const funding = transaction([{ txid: chain.deposit(200000), vout: 0 }], [[ours('change'), 90000], [locked('channel'), 100000]]);
		chain.send(funding);
		const spend = (from, vout, ...outputs) => {
			const tx = transaction([{ txid: from.getId(), vout }], outputs);
			assert.ok(chain.send(tx));
			return tx;
		};
		const row = { fundingTxid: funding.getId(), fundingOutputIndex: 1, localBalanceSats };
		const ask = async (questions) => questions.map(([method, ...params]) => chain.answer(method, params));
		return { chain, funding, spend, end: (...own) => endOf(ask, row, new Set(own.map((tx) => tx.getId()))) };
	};
	const none = { depth: 0, owedSats: 50000, txids: [], alone: null };
	const together = { alone: false, owedSats: 0 };

	await t.test('closed together, it is home when the wallet has the transaction that spends it', async () => {
		const { chain, funding, spend, end } = channel(50000);
		assert.deepEqual(await end(), none);
		const change = spend(funding, 0, [ours('elsewhere'), 89000]);
		assert.deepEqual(await end(change), none, 'another output of the same transaction is no end');
		const close = spend(funding, 1, [ours('back'), 49800], [locked('wallet'), 50000]);
		assert.deepEqual(await end(close), { ...together, depth: 0, txids: [close.getId()] });
		chain.mine(3);
		assert.deepEqual(await end(close), { ...together, depth: 3, txids: [close.getId()] });
		assert.deepEqual(await end(), { ...together, depth: 0, owedSats: 50000, txids: [close.getId()] }, 'a transaction that the wallet does not have');
	});

	for (const sats of [0, 999]) await t.test(`with ${sats} sats of ours in it, the block is enough`, async () => {
		const { chain, funding, spend, end } = channel(sats);
		spend(funding, 1, [locked('wallet'), 99000]);
		chain.mine();
		assert.equal((await end()).depth, 1);
	});

	await t.test('ended alone, it is home when all that is ours has come, and as deep as the last of it', async () => {
		const { chain, funding, end } = channel(50000);
		const send = (from, vout, ...outputs) => transaction([{ txid: from.getId(), vout }], outputs);
		const commitment = numbered(send(funding, 1, [locked('a'), 330], [locked('b'), 330], [locked('late'), 20000], [locked('ours'), 28840], [locked('wallet'), 50000]));
		const first = send(commitment, 2, [ours('first'), 19000]);
		const second = send(commitment, 3, [ours('second'), 28000]);
		const alone = (depth, owedSats, ...txs) => ({ alone: true, depth, owedSats, txids: txs.map((tx) => tx.getId()) });
		chain.send(commitment);
		chain.mine(2);
		assert.deepEqual(await end(), alone(0, 48840, commitment));
		chain.send(send(commitment, 4, [locked('away'), 49000]));
		chain.send(first);
		chain.mine();
		assert.deepEqual(await end(first), alone(0, 28840, commitment, first));
		chain.send(second);
		assert.deepEqual(await end(first, second), alone(0, 0, commitment, first, second));
		chain.mine(4);
		assert.equal((await end(first, second)).depth, 4);
		assert.equal((await end(second)).depth, 0);
	});

	await t.test('a server that is wrong or says nothing is not believed', async () => {
		const { funding } = channel(50000);
		const row = { fundingTxid: 'ab'.repeat(32), fundingOutputIndex: 1, localBalanceSats: 50000 };
		await assert.rejects(endOf(async () => [{ height: 100 }, funding.toHex()], row, new Set()), /Another transaction/);
		await assert.rejects(endOf(async () => { throw new Error('no answer'); }, row, new Set()));
	});
});
