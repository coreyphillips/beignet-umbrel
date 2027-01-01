// What asset wallets do with an exchange that trades, and the count of both
// sides: what each wallet got and gave against what the exchange says of its
// day, and every unit that there is.
import { check, log, mine, refusal, sleep, w, waitFor, written, x } from './lib.mjs';
import { connect, daemon, exchange, walletNode } from './exchange-lib.mjs';

const ENDS = ['done', 'returned', 'closed', 'stuck'];

/**
 * For the exchange `id` and one asset of it, of which `minted` units are in the
 * world. `spending` is the app's wallet on the other side of its way to the
 * network, `put` sends sats to an address and notes them, and `dollars` is the
 * price of one bitcoin, until `book` has another.
 */
export function trades({ id, assetId, minted, spending, put, dollars }) {
	const nodes = [];
	const book = { sold: 0n, bought: 0n, dollars };
	/** Notes a trade. The wallet gets what the price says less the one percent that is earned, or a little less. */
	function trade(what, side, units, sats) {
		book[side] += BigInt(units);
		const [mine, fair] = [BigInt(units) * 100_000_000n, BigInt(sats) * BigInt(book.dollars)];
		const [has, atMost] = side === 'sold' ? [mine, fair * 99n] : [fair * 101n, mine];
		const apart = Number(((atMost - has) * 100000n) / atMost) / 1000;
		check(`${what}: ${side === 'sold' ? 'sold for' : 'bought with'} what the price says, less one percent`, has <= atMost, `${written(units)} units, ${written(sats)} sats, ${apart}% to spare`);
	}
	const primary = () => daemon(id, 'GET', '/x/assets/primary');
	const offered = () => primary().assets.find((one) => one.assetId === assetId);
	const look = () => exchange(`/${id}`);
	const state = (node) => node.ask('/x/assets/state');

	/** The day's count against the wallets', and every unit that there is. */
	async function count(after) {
		const [{ today, units }, { today: shown }] = [offered(), await look()];
		const said = [today.out.used, today.in.used, shown.out.used, shown.in.used].map(BigInt);
		check(`${after}: today's count is what the wallets got and gave`, [book.sold, book.bought, book.sold, book.bought].every((one, i) => one === said[i]), `sold ${book.sold}, bought ${book.bought}, it says ${said.join(' ')}`);
		const holds = await Promise.all(nodes.map(async (node) => {
			const { assetBalance, onChain } = await state(node);
			return BigInt(assetBalance?.totalUnits ?? 0) + (onChain.assets ?? []).reduce((sum, one) => sum + BigInt(one.units), 0n);
		}));
		const [balance, channels] = ['/balance', '/channels'].map((route) => daemon(id, 'GET', route));
		const sides = channels.map(({ localBalanceSats }) => localBalanceSats);
		log(`     the exchange's bitcoin: ${written(balance.onchain + sides.reduce((sum, sats) => sum + sats, 0))} sats, ${written(balance.onchain)} on the chain and ${sides.map(written).join(' + ')} in channels`);
		const rest = BigInt((await x(spending, '/balances')).assets.find((one) => one.assetId === assetId).balance.onchain);
		const own = BigInt(units.inChannels) + BigInt(units.onChain);
		const sum = [rest, own, ...holds].reduce((a, b) => a + b, 0n);
		return check(`${after}: every unit is there`, sum === minted, `${rest} at the issuer, ${own} at the exchange, ${holds.join(' and ')} at the wallets`);
	}

	/** One comes with bitcoin, opens a channel with the exchange and pays somebody over it, so that so many sats are on the exchange's side. `kind` is what walletNode takes. */
	async function comes(which, link, { sizeSats, paysSats, kind }) {
		const [pubkey] = link.split('@');
		const node = await walletNode(pubkey, kind);
		nodes.push(node);
		put((await node.ask('/address/new', 'POST', {})).address, sizeSats + 30_000);
		await waitFor(`${which} has bitcoin`, async () => (mine(1), (await node.ask('/balance')).onchain === sizeSats + 30_000), { everyMs: 2000 });
		await connect(node, link);
		await waitFor(`${which} sees an exchange that trades`, async () => (await node.primary())?.converts);
		const { feeratePerKw } = await node.ask('/channel/funding-quote', 'POST', { peerPubkey: pubkey, satsPerVbyte: 2 });
		await node.ask('/channel/open-v2', 'POST', { pubkey, amountSats: sizeSats, finalTaproot: true, fundingFeeratePerkw: feeratePerKw, commitmentFeeratePerkw: feeratePerKw });
		await waitFor(`the channel of ${which} is open`, async () => (mine(1), (await state(node)).channel?.state === 'open'), { timeoutMs: 180000, everyMs: 2000 });
		const bolt11 = await invoice(paysSats);
		await waitFor(`${which} has paid somebody in bitcoin`, () => node.ask('/invoice/pay-safe', 'POST', { bolt11 }));
		return node;
	}

	// For some moments after a switch or a power cut the two may not reach each other.
	const quoteFor = (node, to) => waitFor('a price for the switch', () => node.ask('/x/assets/switch/quote', 'POST', { to }));
	const startOf = (node, quoteId) => node.ask('/x/assets/switch/start', 'POST', { quoteId });
	/** Asks for a switch, and starts it. */
	async function begin(node, to) {
		const { quoteId } = await quoteFor(node, to);
		await startOf(node, quoteId);
		return quoteId;
	}
	const standing = (node, switched) => node.ask(`/x/assets/switch/status?id=${switched}`);
	const signed = (node, switched) => waitFor('both sides have signed the switch', async () => ['confirming', 'done'].includes((await standing(node, switched)).phase));
	/** Gives a switch its blocks, and says how it ended. */
	const end = (node, switched) => waitFor('the switch is over', async () => {
		mine(1);
		const now = await standing(node, switched);
		return ENDS.includes(now.phase) && now;
	}, { timeoutMs: 300000, everyMs: 2000 });
	/** The whole of it. */
	async function change(node, to, what) {
		for (;;) {
			const now = await end(node, await begin(node, to));
			if (now.phase === 'done') return switched(now, what);
			check(`${what}: nothing was traded, so it is asked for again`, now.phase === 'returned', `${now.phase} ${now.reason}`);
		}
	}
	/** What is given holds the network fee, and what is got does not. */
	function switched({ to, gives, gets, feeSats }, what) {
		if (to === 'bitcoin') trade(what, 'bought', gives.units, gets.sats + feeSats);
		else trade(what, 'sold', gets.units, gives.sats - feeSats);
		return { gives, gets, feeSats };
	}

	/** Somebody on the network pays the wallet in bitcoin, and it gets units. */
	async function receive(node, units) {
		const quote = await waitFor('a price for being paid', () => node.ask('/x/assets/receive/quote', 'POST', { assetId, amountUnits: String(units) }));
		const { bolt11, paymentHash } = await node.ask('/x/assets/receive', 'POST', { quoteId: quote.quoteId });
		await waitFor('somebody pays that', () => w(spending, '/invoice/pay-safe', { method: 'POST', body: { bolt11 } }));
		const { receivedUnits } = await waitFor('it is paid', async () => {
			const now = await node.ask(`/x/assets/receive?paymentHash=${paymentHash}`);
			return now.phase === 'paid' && now;
		});
		trade('a payment to a wallet', 'sold', receivedUnits, quote.invoiceSats);
	}
	/** The wallet pays an invoice in bitcoin with its units. */
	async function send(node, bolt11) {
		const { quoteId, totalUnits, paymentHash, sats } = await waitFor('a price for the payment', () => node.ask('/x/assets/send/quote', 'POST', { request: bolt11 }));
		await node.ask('/x/assets/send', 'POST', { quoteId, maxUnits: totalUnits });
		return { paymentHash, totalUnits, sats, now: () => node.ask(`/x/assets/send?paymentHash=${paymentHash}`) };
	}
	const invoice = async (sats) => (await w(spending, '/invoice/create', { method: 'POST', body: { amountSats: sats, description: 'Something' } })).bolt11;
	async function pay(node, sats) {
		const sent = await send(node, await invoice(sats));
		await waitFor('it has paid', async () => (await sent.now()).phase === 'paid');
		trade('a payment of a wallet', 'bought', sent.totalUnits, sent.sats);
	}

	const trading = (...states) => waitFor(`it says: ${states.join(' or ')}`, async () => {
		const { trading: now } = await look();
		if (!states.includes(now.state)) throw new Error(JSON.stringify(now));
		return now;
	}, { timeoutMs: 400000 });
	/** What a wallet is refused with, by the module's code. */
	async function refusedWith(what, codes, ask) {
		let said;
		for (let tries = 0; tries < 30 && (said = await refusal(ask))?.code === 'PEER_UNREACHABLE'; tries++) await sleep(1000);
		return check(`${what}: refused`, codes.includes(said?.code), `${said?.code}: ${said?.message}`);
	}
	return { nodes, book, trade, primary, offered, look, state, count, comes, quoteFor, startOf, begin, standing, signed, end, change, switched, receive, send, invoice, pay, trading, refusedWith };
}
