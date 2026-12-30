'use strict';

/**
 * A chain that stands in for Bitcoin's behind the stand-in Electrum server.
 * Taken from chicory-umbrel, server/fixtures/stand-in-node.js, at f94a9e2: the
 * part about the chain. The transactions are real ones without signatures. A
 * block comes when a test says so, and takes in everything that was sent.
 */
const crypto = require('node:crypto');
const { Transaction } = require('bitcoinjs-lib');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest();
const idOf = ({ hash }) => Buffer.from(hash).reverse().toString('hex');

/** An output of the exchange's own wallet, and one that needs two or has to wait, or is somebody else's. */
const ours = (name) => Buffer.concat([Buffer.from('0014c0c0c0c0', 'hex'), sha256(name).subarray(0, 16)]);
const locked = (name) => Buffer.concat([Buffer.from('5120', 'hex'), sha256(name)]);

function transaction(inputs, outputs) {
	const tx = new Transaction();
	tx.version = 2;
	for (const { txid, vout } of inputs) tx.addInput(Buffer.from(txid, 'hex').reverse(), vout);
	for (const [script, sats] of outputs) if (sats >= 330) tx.addOutput(script, sats);
	return tx;
}

/** Makes it one side's own ending, which carries its number in these two fields. */
function numbered(tx) {
	tx.locktime = 0x20000001;
	tx.ins[0].sequence = 0x80000000;
	return tx;
}

function chain() {
	const sent = new Map();
	let height = 101;
	const all = () => [...sent].map(([txid, { tx, seen }]) => ({ txid, tx, height: seen < height ? seen + 1 : 0 }));
	return {
		mine: (blocks = 1) => { height += blocks; },
		/** The first one that spends a coin stays. */
		send(tx) {
			const known = all().some(({ tx: one }) => one.ins.some((a) => tx.ins.some((b) => a.index === b.index && a.hash.equals(b.hash))));
			if (!known) sent.set(tx.getId(), { tx, seen: height });
			return !known;
		},
		deposit(sats) {
			const from = sha256(`deposit ${sent.size} ${sats}`).toString('hex');
			const tx = transaction([{ txid: from, vout: 0 }], [[ours(from), sats]]);
			sent.set(tx.getId(), { tx, seen: height });
			return tx.getId();
		},
		/** What an Electrum server says. Undefined is a refusal. */
		answer(method, [asked] = []) {
			if (method === 'blockchain.headers.subscribe') return { height, hex: '' };
			if (method === 'blockchain.transaction.get') return sent.get(asked)?.tx.toHex();
			if (method !== 'blockchain.scripthash.get_history') return undefined;
			const pays = (output) => output && sha256(output.script).reverse().toString('hex') === asked;
			return all().filter(({ tx }) => tx.outs.some(pays) || tx.ins.some((input) => pays(sent.get(idOf(input))?.tx.outs[input.index])))
				.map(({ txid, height: at }) => ({ tx_hash: txid, height: at }));
		}
	};
}

module.exports = { chain, locked, numbered, ours, transaction };
