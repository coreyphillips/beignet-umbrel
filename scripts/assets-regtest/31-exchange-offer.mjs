// An asset exchange that trades. Its owner makes an offer, and two wallets
// change to the asset, are paid in it, pay and change back: at the price that
// three exchanges give, while one of them lies, two do and all fall silent, at
// a price that was typed, over power cuts, over both stops, and up to the most
// a day. Then one channel is closed together, one by force, and one by force
// after the two had begun to close it together. After each step the exchange's
// count of the day has to be what the wallets got and gave, and at the end
// every sat and every unit has to be somewhere.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { api, check, deposits, done, healthy, idem, log, mine, mintAndConfirm, newWallet, post, sleep, w, waitFor, written, x } from './lib.mjs';
import { CONTAINER, connect, daemon, exchange, linkOf, make, ready } from './exchange-lib.mjs';
import { trades } from './exchange-trades.mjs';
import { priceServers } from './price-servers.mjs';

const { owner } = await import(process.env.EXCHANGE_OWNER || './exchange-owner.mjs');
if (!CONTAINER) {
	console.error('Its power is cut, so this one needs a manager in a container (README.md).');
	process.exit(1);
}

// Dollars for one bitcoin, before and after it falls.
const [PRICE, FALLEN] = [88000, 78000];
const [LARGEST, MOST] = [200000, 400000];
const MINTED = 10_000_000n; // 100,000.00 of it, each worth a dollar
const ran = Date.now();
const step = (name) => log(`\n== ${name}  [${Math.round((Date.now() - ran) / 1000)} s]`);

/* ------------------------------------------------- what a wallet does */

/** One that is on its way until whoever is paid takes it. */
async function onItsWay(node, sats) {
	const preimage = randomBytes(32);
	const paymentHash = createHash('sha256').update(preimage).digest('hex');
	const { bolt11 } = await w(spending, '/invoice/create-hold', { method: 'POST', body: { paymentHash, amountSats: sats, description: 'Something' } });
	const sent = await send(node, bolt11);
	await waitFor('the payment has come to whoever is paid', async () => (await w(spending, '/invoices/held')).some((one) => one.paymentHash === paymentHash && one.htlcCount > 0));
	check('and it is on its way for the wallet', (await sent.now()).phase === 'sending');
	return async (what) => {
		await w(spending, '/invoice/settle-hold', { method: 'POST', body: { preimage: preimage.toString('hex') } });
		const { phase } = await waitFor('it is over', async () => {
			const now = await sent.now();
			return now.phase !== 'sending' && now;
		});
		if (check(`${what}: it arrived`, phase === 'paid', phase)) trade(what, 'bought', sent.totalUnits, sent.sats);
	};
}

/* ------------------------------------------ what befalls the exchange */

/** The app and every daemon in it are gone at once, and come back. `behind`: who has to find it again. */
async function powerCut(behind = nodes) {
	for (const act of ['kill', 'start']) execFileSync('docker', [act, CONTAINER], { stdio: 'ignore' });
	await waitFor('the app answers again', () => api('/config'));
	await healthy(spending);
	await ready(id);
	const link = await linkOf(id);
	// They come back by themselves, only later.
	for (const node of behind) await node.ask('/x/assets/info').then(({ primary: { connected } }) => connected || connect(node, link)).catch(() => {});
	for (const node of behind) await waitFor('a wallet is back', async () => (await node.primary())?.connected, { timeoutMs: 300000 });
}
/** Runs this in the container, as the app's own user, with the exchange's record as `rec`. */
const within = (script) => execFileSync('docker', ['exec', '-u', '1000:1000', CONTAINER, 'node', '-e',
	`const fs = require('fs'); const [rec] = JSON.parse(fs.readFileSync('/data/asset-exchange.json', 'utf8')); ${script}`], { encoding: 'utf8' });
/** The exchange's daemon stands still, or goes on. */
const signal = (name) => within(`for (const pid of fs.readdirSync('/proc').filter(Number)) try {
	if (fs.readFileSync('/proc/' + pid + '/environ', 'utf8').split('\\0').includes('BEIGNET_DAEMON_PORT=' + rec.port)) process.kill(Number(pid), '${name}');
} catch {}`);

/* ----------------------------------------- somebody who has the asset */

const prices = await priceServers();
prices.say(PRICE);
const { put, follow } = deposits();

step('a wallet on the network, and units');
const there = await exchange();
if (!check('this app can make an exchange on regtest', there.networks.includes('regtest')) || !check('and has none yet', !there.exchanges.length)) done();
const { id: spending } = await newWallet('Spending', { sats: 0 });
put((await w(spending, '/address/new', { method: 'POST', body: {} })).address, 3_000_000);
await waitFor('its bitcoin', async () => (mine(1), (await w(spending, '/balance')).onchain === 3_000_000));
await mintAndConfirm(spending, [{ name: 'USDX', type: 'normal', amount: String(MINTED), decimalDisplay: 2 }]);
const { assetId } = (await x(spending, '/balances')).assets.find((one) => one.name === 'USDX');

step('an exchange with bitcoin, units and a way to the network');
const { id } = await make();
const own = owner(id);
const { nodes, book, trade, primary, offered, look, state, count, comes, quoteFor, startOf, begin, standing, signed, end, change, switched, receive, send, invoice, pay, trading, refusedWith } =
	trades({ id, assetId, minted: MINTED, spending, put, dollars: PRICE });
await exchange(`/${id}/wallets`, 'POST', { wallets: 2, sats: LARGEST });
const { missingSats } = await waitFor('how much bitcoin it takes', async () => {
	const { keep } = (await look()).stock.bitcoin;
	return keep?.missingSats > 0 && keep;
});
// Some more than that, for the fees of later.
put((await exchange(`/${id}/bitcoin-address`, 'POST')).address, missingSats + 100_000);
await waitFor('its coins are of the right size', async () => {
	mine(1);
	const { keep } = (await look()).stock.bitcoin;
	return keep.enoughFor === 2 && !keep.split;
}, { timeoutMs: 300000, everyMs: 2000 });
await exchange(`/${id}/unit-addresses`, 'POST', { assetId, units: '30000', pieces: 3 });
for (const { address } of (await look()).stock.waiting) {
	const { previewId } = await waitFor('its last change has a block', () => (mine(1), post(spending, '/send/prepare', { address, feeRate: 2 })), { everyMs: 3000 });
	await post(spending, '/send/commit', { previewId }, idem());
}
await waitFor('its three pieces', async () => (mine(1), (await look()).stock.units[0]?.pieces?.length === 3), { timeoutMs: 300000, everyMs: 3000 });
const [{ satsPerVbyte, feeSats }] = (await exchange(`/${id}/network-channel?sats=800000`)).wallets;
await exchange(`/${id}/network-channel`, 'POST', { walletId: spending, sats: 800_000, satsPerVbyte, feeSats });
await waitFor('its way to the network', async () => (mine(1), (await look()).channel.here === 400_000), { timeoutMs: 300000, everyMs: 3000 });

step('the offer');
const terms = { assetId, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: String(LARGEST), most: String(MOST) };
await own.offer(terms);
await trading('trades');
const { offer } = offered();
/** What so many sats come to for a wallet, in units. */
const unitsFor = (sats, dollars = PRICE) => (BigInt(sats) * BigInt(dollars) * 99n) / 100_000_000n;
check('the module holds what was typed, at the price less one percent', offer.spreadPpm === 10000 && [offer.dailyUnits.out, offer.dailyUnits.in].every((one) => BigInt(one) === unitsFor(MOST)), JSON.stringify(offer));

try {
	step('two wallets come');
	// The exchange's side of a channel needs its reserve before the two can switch it.
	const link = await linkOf(id);
	const one = await comes('the first', link, { sizeSats: LARGEST, paysSats: 3000 });
	const two = await comes('the second', link, { sizeSats: LARGEST, paysSats: 3000 });
	await own.see('two-wallets', { wallets: 2 });

	step('the first one changes to the asset, over two power cuts');
	const { quoteId } = await quoteFor(one, assetId);
	// Its answer is not waited for: the power goes while the two are at it.
	const answered = startOf(one, quoteId).catch(() => null);
	await sleep(300);
	await powerCut();
	await answered;
	const cut = await waitFor('what became of it', async () => {
		const now = await standing(one, quoteId).catch((error) => {
			if (error.code === 'NOT_FOUND') return { phase: 'returned', reason: 'it had not begun' };
			throw error;
		});
		return !['starting', 'agreeing'].includes(now.phase) && now;
	}, { timeoutMs: 300000 });
	check('cut while the two agreed, it goes on or nothing was traded', ['confirming', 'done', 'returned'].includes(cut.phase), `${cut.phase} ${cut.reason ?? ''}`);
	if (cut.phase === 'returned') await count('after a switch that came to nothing');
	const first = cut.phase === 'returned' ? await begin(one, assetId) : quoteId;
	await signed(one, first);
	await own.see('a-wallet-changes', {});
	await powerCut();
	const changed = await end(one, first);
	if (check('cut while it waited for its blocks, it is done', changed.phase === 'done', `${changed.phase} ${changed.reason ?? ''}`)) switched(changed, 'a wallet that changes');
	else await change(one, assetId, 'a wallet that changes');
	await count('after the first switch');

	step('it is paid, and pays');
	await receive(one, 1000);
	await pay(one, 5000);
	const arrives = await onItsWay(one, 6000);
	await powerCut();
	await arrives('a payment over a power cut');
	await count('after three payments');
	// The page says of whatever is more than this that it came back with a channel.
	const { count: pieces, sats: beneath } = primary().coins.withUnits;
	check('a thousand sats lie under each piece of its units', pieces > 0 && beneath === pieces * 1000, `${written(beneath)} under ${pieces}`);
	await own.see('first-trades', { ...book });

	step('everything is stopped, with a switch in the middle and a payment on its way');
	const held = await onItsWay(one, 7000);
	const second = await begin(two, assetId);
	await signed(two, second);
	// The module cannot answer, so the stop is not one yet.
	signal('SIGSTOP');
	const pressed = own.stop().catch((error) => log(`     the press was answered with ${error.code}: ${error.message}`));
	const said = new Set();
	const says = async () => said.add((await look()).trading.state);
	await waitFor('the press has come', async () => (await says()).has('stopping'), { everyMs: 500 });
	for (const began = Date.now(); Date.now() - began < 15000; await sleep(500)) await says();
	check('while the module does not answer, it is not called stopped', !said.has('stopped') && (await look()).trading.state === 'stopping', [...said].join());
	await own.see('not-stopped-yet', {});
	signal('SIGCONT');
	await pressed;
	await trading('stopped');
	check('it says that it is stopped, and so does the module', primary().stopped !== null);
	await own.see('stopped', {});
	await refusedWith('stopped, a wallet cannot be paid', ['PEER_GAVE_NO_PRICE', 'PRIMARY_LIMIT', 'PRIMARY_DECLINED'], () => one.ask('/x/assets/receive/quote', 'POST', { assetId, amountUnits: '100' }));
	const stoppedInvoice = await invoice(1000);
	await refusedWith('nor pay', ['PEER_GAVE_NO_PRICE', 'PRIMARY_LIMIT', 'PRIMARY_DECLINED'], () => one.ask('/x/assets/send/quote', 'POST', { request: stoppedInvoice }));
	await held('a payment that was on its way at the stop');
	const over = await end(two, second);
	if (check('a switch that was in the middle at the stop is done', over.phase === 'done', over.phase)) switched(over, 'a switch over the stop');
	await count('stopped, once both are over');
	check('and it is still stopped', (await look()).trading.state === 'stopped' && primary().stopped !== null);
	await own.start();
	await trading('trades');
	await pay(one, 1000);

	step('it stops to sell, and the first one goes back to bitcoin');
	await own.sell(false);
	await trading('buys');
	await own.see('sells-none', {});
	await refusedWith('while it sells none, a wallet cannot be paid', ['PRIMARY_LIMIT', 'PEER_GAVE_NO_PRICE', 'PRIMARY_DECLINED'], () => one.ask('/x/assets/receive/quote', 'POST', { assetId, amountUnits: '100' }));
	await pay(one, 1000);
	await change(one, 'bitcoin', 'the way back');
	await count('after the way back');
	await own.sell(true);
	await trading('trades');

	step('the most a day');
	const { today } = offered();
	check('what is left is less than such a wallet takes', BigInt(today.out.left) < unitsFor(LARGEST - 20_000), JSON.stringify(today.out));
	await refusedWith('more than what is left of today', ['PRIMARY_DAILY_LIMIT'], () => one.ask('/x/assets/switch/quote', 'POST', { to: assetId }));
	await own.see('the-most-a-day', { ...book });

	step('the price jumps, one exchange lies, then two, then all fall silent');
	const counts = async (what, dollars, from) => waitFor(what, async () => {
		const { price } = await look();
		return price.why === null && Number(price.price) === dollars && (!from || price.from.length === from) && price;
	}, { timeoutMs: 400000 });
	const withoutPrice = async (what, why) => {
		await waitFor(what, async () => (await look()).price.why === why, { timeoutMs: 300000 });
		await waitFor('the module has no price', () => ['PRICE_MISSING', 'PRICE_STALE'].includes(offered().price.reason), { timeoutMs: 300000 });
	};
	prices.say(92000);
	await withoutPrice('all three say another price at once', 'waits');
	await own.see('a-jump', {});
	prices.say(PRICE);
	await counts('it was nothing', PRICE, 3);
	prices.say(96800, PRICE, PRICE);
	await counts('two agree against one', PRICE, 2);
	await own.see('one-lies', {});
	await pay(two, 1000);
	prices.say(96800, PRICE, 80000);
	await withoutPrice('they contradict each other', 'apart');
	await own.see('two-lie', {});
	const unpaid = await invoice(1000);
	await refusedWith('without a price nobody pays', ['PEER_GAVE_NO_PRICE'], () => two.ask('/x/assets/send/quote', 'POST', { request: unpaid }));
	await refusedWith('or changes back', ['PEER_GAVE_NO_PRICE'], () => two.ask('/x/assets/switch/quote', 'POST', { to: 'bitcoin' }));
	prices.say(null);
	await withoutPrice('nobody answers', 'few');
	await own.see('silent', {});

	step('bitcoin has fallen, and the price is typed');
	await own.price(String(FALLEN));
	book.dollars = FALLEN;
	// At this price more was sold today than the most a day comes to.
	await trading('buys');
	check('nothing more is sold today', offered().today.out.left === '0', JSON.stringify(offered().today));
	await own.see('typed', {});
	await pay(two, 1000);
	const { dailyUnits } = offered().offer;
	check('the most a day has come down with the price', [dailyUnits.out, dailyUnits.in].every((many) => BigInt(many) <= unitsFor(MOST, FALLEN)), JSON.stringify(dailyUnits));
	await refusedWith('a full wallet no longer fits into what is left of today', ['PRIMARY_DAILY_LIMIT'], () => two.ask('/x/assets/switch/quote', 'POST', { to: 'bitcoin' }));
	await own.see('cannot-change-back', { wallet: (await state(two)).assetBalance.totalUnits });
	const raised = await own.raise();
	const quote = await waitFor('raised, it can change back', () => two.ask('/x/assets/switch/quote', 'POST', { to: 'bitcoin' }));
	check('for what the typed price says', BigInt(quote.getsAbout.sats + quote.feeSats) * BigInt(FALLEN) * 101n <= BigInt(quote.gives.units) * 100_000_000n, JSON.stringify(quote));
	log(`     raised to ${written(raised)} sats a day`);
	await own.see('raised', {});
	prices.say(FALLEN);
	await own.price(null);
	await counts('the exchanges give the price again', FALLEN, 3);
	await trading('trades');
	await pay(two, 1000);
	await count('after all prices');

	step('an update finds the price in another way');
	within("rec.offer.version = 0; fs.writeFileSync('/data/asset-exchange.json', JSON.stringify([rec]));");
	await powerCut();
	await trading('old');
	// The app would have asked the exchanges by then, and the module the app.
	await sleep(40000);
	check('nothing is traded before its owner has looked at the offer', (await look()).trading.state === 'old' && offered().price.rate == null, JSON.stringify(offered().price));
	await refusedWith('and nobody changes', ['PEER_GAVE_NO_PRICE'], () => one.ask('/x/assets/switch/quote', 'POST', { to: assetId }));
	await own.see('after-an-update', {});

	step('a larger most a day, and the first one changes once more');
	await own.offer({ ...terms, most: '1000000' });
	await trading('trades');
	await change(one, assetId, 'once more to the asset');
	await own.see('a-larger-offer', { ...book });
	const [three, four] = [await comes('the third', await linkOf(id), { sizeSats: LARGEST, paysSats: 60_000 }), await comes('the fourth', await linkOf(id), { sizeSats: LARGEST, paysSats: 60_000 })];
	await change(four, assetId, 'the fourth to the asset');
	await change(four, 'bitcoin', 'and the fourth back to bitcoin');
	await count('before the closes');

	step('one with units and one with bitcoin alone close their channels together with the exchange');
	const has = async (node) => {
		const had = await state(node);
		return { node, had, coins: (await node.ask('/balance')).onchain, row: daemon(id, 'GET', '/channels').find(({ channelId }) => channelId === had.channel.channelId) };
	};
	const closes = [];
	for (const node of [one, four]) {
		const its = await has(node);
		closes.push({ by: 'together', ...its, said: await own.close(its.had.channel.channelId, 'together') });
		await waitFor('it is over for the wallet', async () => (mine(1), (await state(node)).close?.phase === 'done' || !(await state(node)).channel), { timeoutMs: 300000, everyMs: 2000 });
	}
	const [ofTwo, ofThree] = [await has(two), await has(three)];

	step('the other two are gone, and their channels are closed by force');
	const [ofIt, ofOther] = [ofTwo, ofThree].map(({ had }) => had.channel.channelId);
	const rowOf = async (sought) => (await look()).wallets.flatMap(({ connected, channels }) => channels.map((channel) => ({ connected, ...channel }))).find(({ channelId }) => channelId === sought);
	two.stop();
	await waitFor('the second one is away', async () => !(await rowOf(ofIt)).connected, { timeoutMs: 300000 });
	await own.see('one-is-away', {});
	closes.push({ by: 'force', ...ofTwo, said: await own.close(ofIt, 'force') });
	// The third one hears no more of the close that the exchange asks it for.
	three.pause();
	await own.close(ofOther, 'together');
	three.stop();
	await waitFor('the third one is away in the middle of a close', async () => {
		const { connected, closing } = await rowOf(ofOther);
		return !connected && closing;
	}, { timeoutMs: 300000 });
	await own.see('one-is-away-in-a-close', {});
	closes.push({ by: 'force', ...ofThree, said: await own.close(ofOther, 'force') });
	await waitFor('neither has a channel any more', async () => (mine(1), !(await look()).wallets.some(({ channel }) => channel)), { everyMs: 2000 });
	const told = async () => (await look()).stock.bitcoin;
	const awaited = closes.filter(({ by }) => by === 'force').reduce((sum, { said }) => sum + said.holdsSats, 0);
	await waitFor('the bitcoin of both is told to be on its way back', async () => (await told()).closingSats === awaited, { timeoutMs: 60000 });
	const lying = (await told()).underUnits.sats;
	await own.see('closed-by-force', { awaited });
	await Promise.all([two.start(), three.start()]);
	await waitFor('the second one has its units on the chain', async () => (mine(1), (await state(two)).onChain.assets?.length > 0), { timeoutMs: 300000, everyMs: 2000 });
	mine(150);
	let most = 0;
	await waitFor('the exchange has everything back', async () => {
		mine(1);
		const { closingSats, underUnits } = await told();
		most = Math.max(most, closingSats + underUnits.sats - lying);
		const { units: { inChannels, coming } } = offered();
		return inChannels === '0' && coming === '0' && closingSats === 0;
	}, { timeoutMs: 400000, everyMs: 3000 });
	check('none of it was told twice on the way', most < awaited + 5000, `${written(most)} of ${written(awaited)}`);
	log(`     the engine's own sum of what is on its way back: ${daemon(id, 'GET', '/info').pendingCloseBalanceSats}`);
	mine(6);
	await sleep(10000);

	step('every sat and every unit');
	await count('at the end');
	const { left, spent, fees } = follow();
	const listed = await Promise.all([w(spending, '/utxos'), daemon(id, 'GET', '/utxos'), ...nodes.map((node) => node.ask('/utxos'))]);
	const coins = listed.map((list) => list.reduce((sum, coin) => sum + coin.valueSats, 0));
	const known = new Set(listed.flat().map((coin) => `${coin.txid}:${coin.vout ?? coin.index}`));
	const others = [...left].filter(([point]) => !known.has(point));
	log(`     coins ${coins.map(written).join(', ')}; fees ${written(fees)}; other outputs ${others.map(([point, sats]) => `${point.slice(0, 8)} ${written(sats)}`).join(', ')}`);
	// Whatever nobody lists as a coin is the exchange's way to the network, lies under units, or is one of the two small outputs that a close by force leaves to nobody.
	const { here, there: across } = (await look()).channel;
	const rest = others.map(([, sats]) => sats);
	const take = (what, sats) => {
		const at = rest.findIndex((one) => Math.abs(one - sats) <= 1);
		return check(what, at >= 0 && rest.splice(at, 1).length === 1, written(sats));
	};
	take('its way to the network holds what both sides say', here + across);
	const under = [primary().coins.withUnits, { count: 1, sats: (await x(spending, '/status')).lockedSats }].map(({ count: many, sats }) => ({ many, sats }));
	for (let nobody = 0; nobody < 2 * closes.filter(({ by }) => by === 'force').length; nobody++) take('a close by force leaves a small output to nobody', 330);
	const wallets = rest.reduce((sum, sats) => sum + sats, 0) - under.reduce((sum, { sats }) => sum + sats, 0);
	check('and everything else lies under the units that the exchange, the issuer and two wallets say they have', rest.length === under[0].many + under[1].many + 2 && wallets > 0 && wallets < 12_000, `${rest.map(written).join(' + ')}: ${under.map(({ sats }) => written(sats)).join(' and ')}, and ${written(wallets)} with the wallets`);
	const its = new Set(listed[1].map((coin) => `${coin.txid}:${coin.vout ?? coin.index}`));
	for (const { by, said, had, coins: before, node, row } of closes) {
		const what = `${by === 'force' ? 'by force' : 'together'}, a channel ${row.auxiliary ? 'with units' : 'of bitcoin alone'}`;
		const ended = spent.get(`${row.fundingTxid}:${row.fundingOutputIndex}`)?.made ?? [];
		if (by === 'force') {
			const claim = spent.get(ended.find(({ sats }) => sats === said.holdsSats)?.point);
			check(`${what}: to claim its side cost about what was said`, Math.abs(claim?.fee - said.feeSats) * 10 <= said.feeSats, `${claim?.fee} sats, and ${said.feeSats} were said`);
		} else {
			const cost = said.holdsSats - ended.filter(({ point }) => its.has(point)).reduce((sum, { sats }) => sum + sats, 0);
			check(`${what}: it cost what was said`, said.atMost ? cost >= 0 && cost <= said.feeSats : cost === said.feeSats, `${cost} sats, and ${said.atMost ? 'at most ' : ''}${said.feeSats} were said`);
		}
		log(`     closed ${by}: ${JSON.stringify(row)}`);
		log(`       it said ${JSON.stringify(said)}; the wallet had ${written(before)} sats and ${JSON.stringify(had.assetBalance)}; now ${JSON.stringify(await node.ask('/balance'))} ${JSON.stringify(await state(node))}`);
	}
	log(`     the exchange: ${JSON.stringify(daemon(id, 'GET', '/balance'))} ${JSON.stringify(primary().coins)} ${JSON.stringify(offered().units)}`);
	await own.see('at-the-end', { ...book });

	step('after a last power cut nothing of the closed channels is told again');
	await powerCut([]);
	const again = [];
	for (let looks = 0; looks < 20; looks++) {
		const { closingSats } = await told();
		if (closingSats !== again.at(-1)) again.push(closingSats);
		if (looks === 10) mine(1);
		await sleep(3000);
	}
	check('no bitcoin is on its way back', again.at(-1) === 0, again.map((sats) => (sats === null ? 'unknown' : written(sats))).join(', then '));

	step('nothing but the price was asked for over Tor');
	const elsewhere = prices.asked.filter(({ host }) => !/kraken|coinbase|bitfinex/.test(host));
	check('the three exchanges and nobody else', prices.asked.length > 0 && !elsewhere.length, `${prices.asked.length} questions; others: ${[...new Set(elsewhere.map(({ host, port }) => `${host}:${port}`))].join(' ')}`);
} finally {
	for (const node of nodes) node.end();
	await prices.close();
}
done({ wallets: [spending], exchange: id });
