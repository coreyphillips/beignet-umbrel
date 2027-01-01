'use strict';

/**
 * Taken from chicory-umbrel, server/asset-close.js, at f94a9e2, and changed.
 *
 * How a channel ended, as the wallet's own Bitcoin server shows it. The engine
 * lists such a channel for ever and never says that it is settled, so the app
 * looks for the transaction that spent it, and for our part of it in the wallet.
 *
 * Only what the server shows now counts: a spend that it takes back is none.
 */
const crypto = require('node:crypto');
const { Transaction } = require('bitcoinjs-lib');
const { electrumRequests } = require('../electrum-probe');

const ANSWER_MS = 5000;
const ANCHOR_SATS = 330;
// Less than this is not worth the fee to move it, and nobody waits for it.
const LEFTOVER_SATS = 1000;
const SETTLED_BLOCKS = 6;
// A payment that was on its way when its channel ended can come back for this long.
const LATE_BLOCKS = 4320;

/** The answers to several questions in their order. Rejects when one is missing. */
async function askChain(electrum, questions) {
	const requests = questions.map(([method, ...params], id) => ({ id, method, params }));
	const { replies } = await electrumRequests(electrum, requests, { timeoutMs: ANSWER_MS });
	return requests.map(({ id, method }) => {
		if (!replies[id] || replies[id].error) throw new Error('No answer to ' + method);
		return replies[id].result;
	});
}

function parse(hex, txid) {
	const tx = Transaction.fromHex(hex);
	if (tx.getId() !== txid) throw new Error('Another transaction than ' + txid);
	return tx;
}

/** One side's own ending carries its number in these two fields. What both sign at a closing never does. */
const byOneSide = ({ locktime, ins: [{ sequence }] }) => locktime >>> 24 === 0x20 && sequence >>> 24 === 0x80;

const scriptHash = (script) => crypto.createHash('sha256').update(script).digest().reverse().toString('hex');
const spends = (tx, txid, index) =>
	tx.ins.some((input) => input.index === index && Buffer.from(input.hash).reverse().toString('hex') === txid);

/**
 * `row` is the engine's row of a channel that is over, `own` the IDs of the
 * wallet's transactions. `depth` counts the blocks on all of the end, and is 0
 * until our part is in the wallet. `owedSats` is what the wallet does not see
 * yet, and `txids` what brings the rest. `alone` is that one side ended it,
 * and null while nothing has.
 */
async function endOf(ask, { fundingTxid, fundingOutputIndex, localBalanceSats }, own) {
	const [{ height: tip }, hex] = await ask([['blockchain.headers.subscribe'], ['blockchain.transaction.get', fundingTxid, false]]);
	const depthOf = ({ height }) => (height > 0 && height <= tip ? tip - height + 1 : 0);

	/** The transaction that spends this output, if there is one. */
	async function spender(txid, tx, index) {
		const [history] = await ask([['blockchain.scripthash.get_history', scriptHash(tx.outs[index].script)]]);
		const others = history.filter(({ tx_hash }) => tx_hash !== txid);
		if (!others.length) return null;
		const found = await ask(others.map(({ tx_hash }) => ['blockchain.transaction.get', tx_hash, false]));
		for (const [i, { tx_hash, height }] of others.entries()) {
			const by = parse(found[i], tx_hash);
			if (spends(by, txid, index)) return { txid: tx_hash, tx: by, height };
		}
		return null;
	}

	const funding = parse(hex, fundingTxid);
	const end = await spender(fundingTxid, funding, fundingOutputIndex);
	if (!end) return { alone: null, depth: 0, owedSats: localBalanceSats, txids: [] };
	const alone = byOneSide(end.tx);
	if (!alone) {
		const here = own.has(end.txid) || localBalanceSats < LEFTOVER_SATS;
		return { alone, depth: here ? depthOf(end) : 0, owedSats: here ? 0 : localBalanceSats, txids: [end.txid] };
	}
	// Ended by one side alone, our part is less by the fee and the two small outputs
	// beside it, and comes in a transaction of its own, a day later or more.
	const values = end.tx.outs.map(({ value }) => value);
	const fee = funding.outs[fundingOutputIndex].value - values.reduce((sum, value) => sum + value, 0);
	let owedSats = localBalanceSats - fee - ANCHOR_SATS * values.filter((value) => value === ANCHOR_SATS).length;
	const came = [end];
	for (const [index, value] of values.entries()) {
		if (owedSats < LEFTOVER_SATS) break;
		if (value < LEFTOVER_SATS) continue;
		const by = await spender(end.txid, end.tx, index);
		if (!by || !own.has(by.txid)) continue;
		owedSats -= value;
		came.push(by);
	}
	const all = owedSats < LEFTOVER_SATS;
	return { alone, depth: all ? Math.min(...came.map(depthOf)) : 0, owedSats: all ? 0 : owedSats, txids: came.map(({ txid }) => txid) };
}

/** Whether the end of a channel is settled, and whether nothing can come back of it any more. */
async function ageOf({ electrum }, row, own) {
	// The bitcoin of an asset channel stays under its units and never comes into the wallet.
	const { depth } = await endOf((questions) => askChain(electrum, questions), row.auxiliary ? { ...row, localBalanceSats: 0 } : row, own);
	return { settled: depth >= SETTLED_BLOCKS, past: depth >= LATE_BLOCKS };
}

module.exports = { ANCHOR_SATS, LEFTOVER_SATS, ageOf, askChain, endOf };
