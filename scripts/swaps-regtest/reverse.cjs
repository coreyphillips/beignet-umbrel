'use strict';
// Executed in the Umbrel image by run.sh. The swap client uses the same installed
// Beignet package as the manager's daemon, with a separate wallet and identity.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const external = process.env.SENDER === 'lnd';
const { createHash, randomBytes } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { BeignetNode } = require('beignet/node');
const { crypto, message, swaps } = require('beignet/lightning');
const bitcoin = require('bitcoinjs-lib');

async function rpc(method, ...params) {
	const response = await fetch('http://bitcoin:18443/', {
		method: 'POST',
		headers: { authorization: 'Basic ' + Buffer.from('regtest:localonly').toString('base64') },
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
		signal: AbortSignal.timeout(10000)
	});
	const { result, error } = await response.json();
	if (error) throw new Error(method + ' failed: ' + error.message);
	return result;
}

async function api(route, method = 'GET', data) {
	const response = await fetch('http://127.0.0.1:3000' + route, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(data),
		signal: AbortSignal.timeout(30000)
	});
	const { ok, result, error } = await response.json();
	if (!response.ok || !ok) throw new Error(route + ' failed: ' + (error?.message || response.status));
	return result;
}

async function wait(label, check) {
	const end = Date.now() + 45000;
	do {
		const result = await check();
		if (result) return result;
		await sleep(250);
	} while (Date.now() < end);
	throw new Error('Timed out waiting for ' + label);
}

async function createSwap(node, peer, paymentHash, claimPubkey) {
	const wire = message.BeignetCustomSubtype;
	const requestId = randomBytes(8);
	let response;
	function onMessage(event) {
		if (event.peerPubkey !== peer || event.subtype !== wire.SWAP_CREATE_ACK) return;
		const ack = swaps.decodeSwapCreateAck(event.payload);
		if (ack.requestId.equals(requestId)) response = ack;
	}
	node.on('custom-message', onMessage);
	try {
		node.sendCustomMessage(peer, wire.SWAP_CREATE, swaps.encodeSwapCreate({
			requestId, paymentHash, claimPubkey, direction: swaps.SwapWireDirection.REVERSE,
			onchainAmountSat: 20000n, maxTotalFeeSat: 5000n
		}));
		const ack = await wait('swap terms', () => response);
		assert(ack.accepted, ack.reasonText);
		return ack.terms;
	} finally {
		node.off('custom-message', onMessage);
	}
}

async function run() {
	assert.equal((await rpc('getblockchaininfo')).chain, 'regtest');
	const info = await wait('manager', () => api('/api/config').catch(() => null));
	assert.equal(info.engineVersion, require('beignet/package.json').version);
	console.log('Beignet', info.engineVersion);
	const { record } = await api('/api/wallets', 'POST', { name: 'Provider', network: 'regtest' });
	const route = '/api/wallets/' + record.id;
	const wallet = (path, ...args) => api('/wallets/' + record.id + '/api' + path, ...args);
	await wait('wallet start', async () => (await api(route)).healthy);
	await api(route, 'PATCH', { liquidityProvider: true, swaps: { enabled: true } });
	const provider = await wait('provider daemon', async () => {
		const r = await api(route);
		return r.healthy && r.nodeId && (await wallet('/swaps/status').catch(() => null))?.enabled && r;
	});
	assert.equal(provider.network, 'regtest');
	const miner = await rpc('getnewaddress');
	const mine = count => rpc('generatetoaddress', count, miner);
	const client = await BeignetNode.create({
		network: 'regtest', dataDir: '/tmp/swap-payer', electrumHost: 'electrs',
		electrumPort: 60001, electrumTls: false, feeEstimationSource: 'electrum'
	});
	try {
		const node = client.getNode();
		await rpc('sendtoaddress', (await wallet('/address/new', 'POST', {})).address, 0.01);
		if (!external) await rpc('sendtoaddress', await client.getNewAddress(), 0.03);
		await mine(2);
		await wait('wallet funding', async () =>
			(await wallet('/balance')).onchain >= 1000000 && (external || client.getInfo().onchainBalanceSats >= 3000000));
		const peer = provider.nodeId;
		await client.connectPeer(peer, '127.0.0.1', provider.listenPort);
		await wait('peer initialization', () => node.peerFundingInfo(peer).peerKnown);
		if (external) {
			fs.writeFileSync('/tmp/swap-peer', peer + '@127.0.0.1:' + provider.listenPort);
		} else {
			client.openChannel(peer, 1000000, { satsPerVbyte: 2 });
			await wait('channel funding', async () => (await rpc('getrawmempool')).length);
			await mine(6);
		}
		await wait('usable channel', async () => (external || client.getInfo().openChannelCount) &&
			(await wallet('/channels')).some(c => c.state === 'NORMAL'));
		console.log('PASS channel ready with a manager-supervised provider');
		const secret = randomBytes(32);
		const key = randomBytes(32);
		const paymentHash = createHash('sha256').update(secret).digest();
		const claimPublicKey = crypto.getPublicKey(key);
		const terms = await createSwap(node, peer, paymentHash, claimPublicKey);
		assert.equal(terms.fundingConfirmations, 1);
		const swap = async () => (await wallet('/swaps?id=' + terms.swapId.toString('hex')))[0];
		let failure;
		let payment;
		if (external) {
			assert(terms.bolt11.startsWith('lnbcrt'));
			fs.writeFileSync('/tmp/swap-invoice', terms.bolt11);
		} else {
			payment = client.payInvoice(terms.bolt11, { timeoutMs: 120000 }).catch(err => { failure = err; });
		}
		const state = async name => {
			if (failure) throw failure;
			const row = await swap();
			return row.state === name && row;
		};
		await wait('provider funding', () => state('FUNDING_BROADCAST'));
		await mine(1);
		const funded = await wait('one funding confirmation', () => state('FUNDED'));
		const height = await rpc('getblockcount');
		const fundingTransaction = bitcoin.Transaction.fromHex(funded.fundingTxHex);
		const coin = () => rpc('getrawtransaction', fundingTransaction.getId(), true);
		assert.equal((await coin()).confirmations, 1);
		assert(!node.getOutgoingHtlcs(paymentHash).preimage);
		assert.equal(node.getOutgoingHtlcs(paymentHash).htlcs.length, external ? 0 : 1);
		const claim = swaps.buildSwapClaimTx({
			htlc: { paymentHash, claimPublicKey, refundPublicKey: terms.refundPubkey, refundHeight: terms.refundHeight },
			fundingTransaction, outputIndex: funded.fundingVout,
			destinationScript: bitcoin.address.toOutputScript(await client.getNewAddress(), bitcoin.networks.regtest),
			feeSatoshis: 466n, privateKey: key, preimage: secret
		});
		assert.equal(claim.outs[0].value, 19534);
		const start = Date.now();
		const txid = await rpc('sendrawtransaction', claim.toHex());
		// Do not mine or manually tick the engine here. Electrs must notify it.
		const settled = await wait('mempool settlement', () => state('SETTLED'));
		assert.equal(settled.resolution.txid, txid);
		assert.equal(settled.resolution.confirmations, 0);
		if (external) {
			await wait('LND payment', () => fs.existsSync('/tmp/swap-paid'));
		} else {
			const result = await payment;
			if (failure) throw failure;
			assert.equal(result.status, 'COMPLETED');
			assert.equal(result.paymentHash, paymentHash.toString('hex'));
			assert(node.getOutgoingHtlcs(paymentHash).preimage?.equals(secret));
		}
		assert.equal(await rpc('getblockcount'), height);
		assert.equal((await coin()).confirmations, 1);
		assert((await rpc('getrawmempool')).includes(txid));
		console.log('PASS Lightning settled with 1 funding confirmation and 0 claim confirmations at block', height, 'in', Date.now() - start, 'ms');
		await mine(1);
		const output = await rpc('gettxout', txid, 0);
		assert.equal(output.confirmations, 1);
		assert.equal(Math.round(output.value * 1e8), 19534);
		console.log('PASS 19,534 sats confirmed in the next block');
	} finally {
		await client.destroy();
	}
}

// Bound startup as well as the waits inside the scenario.
setTimeout(() => {
	console.error('Regtest exceeded three minutes');
	process.exit(1);
}, 180000).unref();
run().then(() => process.exit(0), error => {
	console.error(error.message);
	process.exit(1);
});
