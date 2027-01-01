'use strict';

/**
 * Lightning between the stand-in daemons of one app: what one of them opens or
 * pays, the other one shows. It is one file, notes/world.json, that they all
 * read and change, and that a test can change too.
 *
 * The routes, shapes and refusals are those of the engine (src/cli/types.ts and
 * src/cli/errors.ts of 0.47.12), and so is what it does on its own: which coins
 * an opening takes and what it pays for them, that an opening which nobody has
 * signed is forgotten when one of the two nodes ends, that whoever has dialled a
 * node with a channel dials it again, and that one invoice is paid once.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { sweeps } = require('./stand-in-sweep');

const LEAST_CHANGE = 546;
const DEPTH = 3;
const REDIALS = 150;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

function alive(pid) {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}

/** One change at a time, whichever of the processes makes it. */
function change(file, act) {
	const lock = file + '.lock';
	for (;;) {
		try {
			fs.mkdirSync(lock);
			break;
		} catch (err) {
			// Without its folder the test is over.
			if (err.code !== 'EEXIST') throw err;
			// Whoever held it may have been killed.
			if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 2000) fs.rmSync(lock, { recursive: true, force: true });
			else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
		}
	}
	try {
		const world = JSON.parse(fs.readFileSync(file, 'utf8'));
		world.links = world.links.filter((link) => Object.entries(link).every(([id, pid]) => world.nodes[id]?.pid === pid && alive(pid)));
		world.channels = world.channels.filter((channel) => channel.txid || linked(world, channel.from, channel.to));
		const answer = act(world);
		fs.writeFileSync(file + '.new', JSON.stringify(world));
		fs.renameSync(file + '.new', file);
		return answer;
	} finally {
		fs.rmSync(lock, { recursive: true, force: true });
	}
}

const linked = (world, a, b) => world.links.some((link) => a in link && b in link);

const stateOf = (world, channel) => channel.over ?? (!channel.txid ? 'DUAL_FUNDING_V2'
	: world.height - channel.at < DEPTH ? 'AWAITING_FUNDING_CONFIRMED' : 'NORMAL');

function row(world, channel, me) {
	const opener = channel.from === me;
	const peerPubkey = opener ? channel.to : channel.from;
	const state = stateOf(world, channel);
	const away = !channel.over && !linked(world, me, peerPubkey);
	const theirs = channel.sats - channel.ours;
	return {
		channelId: sha256((channel.txid ? 'channel ' : 'temporary ') + channel.n),
		peerPubkey,
		state: away ? 'AWAITING_REESTABLISH' : state,
		...(away && { preReestablishState: state }),
		localBalanceSats: opener ? channel.ours : theirs,
		remoteBalanceSats: opener ? theirs : channel.ours,
		capacitySats: channel.sats,
		isAnchor: true,
		isPrivate: false,
		isOpener: opener,
		htlcCount: Object.values(world.payments).filter((one) => one.status === 'PENDING' && one.channel === channel.n).length,
		htlcUsable: !away && state === 'NORMAL',
		...(channel.txid && { fundingTxid: channel.txid, fundingOutputIndex: 0 }),
		...(channel.auxiliary && { auxiliary: true })
	};
}

/** What the engine takes for an opening: confirmed coins that nobody holds, the largest first. Null when they do not do. */
function choose(coins, sats, satsPerVbyte) {
	const free = coins.filter(({ height, frozen }) => height > 0 && !frozen).sort((a, b) => b.valueSats - a.valueSats);
	let sum = 0;
	for (const [i, { valueSats }] of free.entries()) {
		sum += valueSats;
		const fee = Math.ceil(((320 * (i + 1) + 380) * Math.ceil(satsPerVbyte * 250)) / 1000);
		const rest = sum - sats - fee;
		if (rest >= 0) return { taken: free.slice(0, i + 1), feeSats: rest < LEAST_CHANGE ? fee + rest : fee, change: rest < LEAST_CHANGE ? 0 : rest };
	}
	return null;
}

const refusal = (status, code, message) => ({ status, error: { code, message } });

/** One daemon's part in it: its routes, once it has said that it is there. */
function join(file, { nodeId: me, wallet, listen, says }) {
	const act = (run) => change(file, run);
	act((world) => { world.nodes[me] = { pid: process.pid, wallet, listen, dialled: world.nodes[me]?.dialled ?? {} }; });

	/** False when nobody is there. */
	const dial = (world, pubkey, port) => {
		const there = world.nodes[pubkey];
		if (!there || there.listen !== port || !alive(there.pid)) return false;
		if (!linked(world, me, pubkey)) world.links.push({ [me]: process.pid, [pubkey]: there.pid });
		world.nodes[me].dialled[pubkey] = port;
		return true;
	};
	setInterval(() => act((world) => {
		for (const { from, to, over } of world.channels) {
			const other = from === me ? to : from;
			if (!over && [from, to].includes(me) && world.nodes[me].dialled[other]) dial(world, other, world.nodes[me].dialled[other]);
		}
	}), REDIALS).unref();

	/** The peer has accepted, and both sign. */
	const sign = (n, sats, satsPerVbyte) => act((world) => {
		const channel = world.channels.find((one) => one.n === n);
		if (!channel) return;
		const chosen = choose(world.coins[wallet] ?? [], sats, satsPerVbyte);
		if (!chosen) {
			world.channels = world.channels.filter((one) => one !== channel);
			return;
		}
		Object.assign(channel, { txid: sha256('funding ' + n), at: world.height, feeSats: chosen.feeSats, satsPerVbyte });
		world.coins[wallet] = world.coins[wallet].filter((coin) => !chosen.taken.includes(coin));
		if (chosen.change) world.coins[wallet].push({ txid: channel.txid, vout: 1, valueSats: chosen.change, height: 0, frozen: false });
	});

	const settle = (world, payment) => {
		const channel = world.channels.find(({ n }) => n === payment.channel);
		channel.ours += channel.from === me ? -payment.amountSats : payment.amountSats;
		Object.assign(payment, { status: 'COMPLETED', feeSats: 0, completedAt: Date.now() });
		world.paid.push(payment.paymentHash);
	};
	const paymentOf = ({ channel, from, ...said }) => said;

	return {
		...sweeps({ act, wallet, says }),
		'POST /address/validate': ({ address }) => ({ address, valid: /^bcrt1/.test(address) }),
		'GET /peers': () => act((world) => world.links.filter((link) => me in link).map((link) => {
			const pubkey = Object.keys(link).find((id) => id !== me);
			return { pubkey, host: '127.0.0.1', port: world.nodes[pubkey].listen, state: 'ready' };
		})),
		'GET /channels': () => act((world) => world.channels.filter(({ from, to }) => [from, to].includes(me)).map((channel) => row(world, channel, me))),
		'GET /utxos': () => act((world) => (world.coins[wallet] ?? []).map((coin) => ({ address: 'bcrt1qstandin', ...coin }))),
		'GET /fees/estimates': () => act(({ rate }) => ({ fast: rate + 1, normal: rate, slow: 1, minimum: 1, timestamp: Date.now() })),
		'POST /peer/connect': ({ pubkey, host, port }) => act((world) => (host === '127.0.0.1' && dial(world, pubkey, port)
			? { pubkey, host, port, state: 'ready' } : refusal(502, 'CONNECT_FAILED', `connect ECONNREFUSED ${host}:${port}`))),
		'POST /channel/open': ({ pubkey, amountSats, satsPerVbyte }) => {
			const opened = act((world) => {
				if (!linked(world, me, pubkey)) return refusal(409, 'PEER_NOT_CONNECTED', `Not connected to peer ${pubkey}`);
				const channel = { n: ++world.opened, from: me, to: pubkey, sats: amountSats, ours: amountSats };
				world.channels.push(channel);
				return { ...row(world, channel, me), state: 'SENT_OPEN', n: channel.n };
			});
			const { n, ...answer } = opened;
			if (n) setTimeout(() => sign(n, amountSats, satsPerVbyte), says().openTakes ?? 100);
			return answer;
		},
		'POST /invoice/create': ({ amountSats, description }) => act((world) => {
			const paymentHash = sha256('invoice ' + world.invoices.length);
			const invoice = { bolt11: `lnbcrt${amountSats}n1${paymentHash}`, paymentHash, amountSats, description, status: 'PENDING', to: me };
			world.invoices.push(invoice);
			const { to, ...said } = invoice;
			return said;
		}),
		'POST /invoice/pay-safe': ({ bolt11, maxFeeSats }) => act((world) => {
			const invoice = world.invoices.find((one) => one.bolt11 === bolt11);
			const known = world.payments[invoice.paymentHash];
			if (known && known.status !== 'FAILED') return paymentOf(known);
			const channel = world.channels.find((one) => row(world, one, me).htlcUsable && [one.from, one.to].includes(invoice.to) &&
				row(world, one, me).localBalanceSats >= invoice.amountSats);
			const payment = { paymentHash: invoice.paymentHash, amountSats: invoice.amountSats, status: 'PENDING', direction: 'OUTGOING', createdAt: Date.now(),
				from: me, channel: channel?.n };
			world.payments[invoice.paymentHash] = payment;
			world.tries.push(invoice.paymentHash);
			const { pay = 'at once' } = says();
			if (!channel || maxFeeSats !== 0 || pay === 'fails') Object.assign(payment, { status: 'FAILED', failureDescription: 'No route' });
			else if (pay === 'at once') settle(world, payment);
			return paymentOf(payment);
		}),
		'GET /payment': (_, query) => act((world) => {
			const payment = world.payments[query.get('paymentHash')];
			if (payment?.from !== me) return refusal(404, 'NOT_FOUND', 'Payment not found');
			// One that is on its way goes on when the test says so.
			if (payment.status === 'PENDING' && (says().pay ?? 'at once') === 'at once' && row(world, world.channels.find(({ n }) => n === payment.channel), me).htlcUsable) settle(world, payment);
			return paymentOf(payment);
		}),
		'POST /channel/close-quote': ({ channelId }) => act((world) => {
			const channel = world.channels.find((one) => row(world, one, me).channelId === channelId);
			if (!channel) return refusal(404, 'CHANNEL_NOT_FOUND', 'Channel not found: ' + channelId);
			const { state, localBalanceSats } = row(world, channel, me);
			if (state !== 'NORMAL') return refusal(409, 'CLOSE_UNAVAILABLE', `Cannot close a channel in ${state} state`);
			const networkFeeSats = says().closeFee ?? Math.ceil(152 * world.rate);
			// With option_simple_close whoever closes, else whoever has opened it.
			const pays = says().simpleClose || channel.from === me;
			const feeSats = pays ? networkFeeSats : 0;
			return { amountSats: localBalanceSats - feeSats, feeSats, networkFeeSats, feeratePerkw: world.rate * 250, feePayer: pays ? 'local' : 'remote', feeEstimated: true };
		}),
		'POST /channel/close': ({ channelId }) => act((world) => {
			const channel = world.channels.find((one) => row(world, one, me).channelId === channelId);
			if (!channel || row(world, channel, me).state !== 'NORMAL') return refusal(500, 'CLOSE_FAILED', 'Close failed');
			channel.over = 'CLOSED';
			return { closed: true };
		})
	};
}

/** The same world as a test sees and changes it. `coins`: what each wallet has, by its ID, as amounts or as rows. */
function worldOf(notes, { rate = 5, coins = {} } = {}) {
	const file = path.join(notes, 'world.json');
	const coin = (wallet) => (one, i) => ({ txid: sha256(`coin ${i} of ${wallet}`), vout: 0, height: 90, frozen: false, ...(one.valueSats ? one : { valueSats: one }) });
	fs.mkdirSync(notes, { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ height: 101, rate, opened: 0, nodes: {}, links: [], channels: [], invoices: [], payments: {}, tries: [], paid: [],
		coins: Object.fromEntries(Object.entries(coins).map(([wallet, all]) => [wallet, all.map(coin(wallet))])) }));
	const world = {
		change: (act) => change(file, act),
		read: () => change(file, (now) => now),
		mine: (blocks = DEPTH) => world.change((now) => {
			now.height += blocks;
			for (const all of Object.values(now.coins)) for (const one of all) one.height ||= now.height;
		}),
		/** Its channels as this node lists them. */
		rows: (nodeId) => world.change((now) => now.channels.filter(({ from, to }) => [from, to].includes(nodeId)).map((channel) => row(now, channel, nodeId)))
	};
	return world;
}

module.exports = { DEPTH, choose, join, worldOf };
