// An asset exchange on regtest by the rules of mainnet: what it can sell, when
// its units count, the wallets that its owner names and one that he does not,
// how much a wallet can change at once and all of them can hold together, a
// change while the app is stopped and one while the Electrum server gives no
// headers, a payment each way, and the way back of a wallet that was taken off
// the list. After each change it is looked at what of its bitcoin could go out.
// Then four channels end, two of them by force, while blocks cost much and the
// exchange has sent its bitcoin out, so that it has no coin to pay for that. At
// the end every sat and every unit has to be somewhere.
import { execFileSync } from 'node:child_process';
import { api, btc, check, deposits, done, healthy, height, idem, inMempool, log, mine, mintAndConfirm, newWallet, post, refusal, sleep, txConfirmations, w, waitFor, written, x } from './lib.mjs';
import { CONTAINER, byMainnetsRules, connect, daemon, exchange, linkOf, make, ready, refused } from './exchange-lib.mjs';
import { electrumServer } from './electrum-stand-in.mjs';
import { trades } from './exchange-trades.mjs';
import { priceServers } from './price-servers.mjs';
import { roomLine } from '../../manager/ui/src/lib/asset-offer.js';

const { owner } = await import(process.env.EXCHANGE_OWNER || './exchange-owner.mjs');
// The wallets that hold the most and the least, where a module names those of an app.
const { appWallet } = process.env.EXCHANGE_WALLET ? await import(process.env.EXCHANGE_WALLET) : {};
if (!CONTAINER) {
	console.error('Its app is stopped, so this one needs a manager in a container (README.md).');
	process.exit(1);
}

// Dollars for one bitcoin, and a price at which what two wallets have is worth more than all of them may hold.
const [PRICE, LOW] = [88000, 32000];
const [LARGEST, MOST, WAY] = [1_000_000, 8_000_000, 4_000_000];
// A channel that is larger than one change can be for. It has to fit into the most a day, and into nothing else.
const WIDE = 1_300_000;
const MINTED = 10_000_000n; // 100,000.00 of it, each worth a dollar
const [CHEAP, DEAR] = [2, 20];
const ran = Date.now();
const step = (name) => log(`\n== ${name}  [${Math.round((Date.now() - ran) / 1000)} s]`);
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

const prices = await priceServers();
prices.say(PRICE);
const stack = { host: process.env.DEFAULT_ELECTRUM_HOST || '127.0.0.1', port: Number(process.env.DEFAULT_ELECTRUM_PORT || 60501) };
// The exchange asks the first. Its wallets ask the second, and so does the exchange once the first is silent.
const [server, second] = [await electrumServer({ ...stack, rate: CHEAP }), await electrumServer({ ...stack, rate: CHEAP })];
const { put, follow } = deposits();

step('a wallet on the network, and two assets');
const there = await exchange();
if (!check('this app can make an exchange on mainnet too', ['mainnet', 'regtest'].every((network) => there.networks.includes(network)), there.networks.join()) || !check('and has none yet', !there.exchanges.length)) done();
const { id: spending } = await newWallet('Spending', { sats: 0 });
put((await w(spending, '/address/new', { method: 'POST', body: {} })).address, WAY + 1_000_000);
await waitFor('its bitcoin', async () => (mine(1), (await w(spending, '/balance')).onchain === WAY + 1_000_000));
await mintAndConfirm(spending, [
	{ name: 'USDX', type: 'normal', amount: String(MINTED), decimalDisplay: 2 },
	{ name: 'EURX', type: 'normal', amount: '1000', decimalDisplay: 2, group: { mode: 'new' } }
]);
const minted = (await x(spending, '/balances')).assets;
const [assetId, other] = ['USDX', 'EURX'].map((name) => minted.find((one) => one.name === name).assetId);

step('an exchange by the rules of mainnet');
const { id } = await make();
const own = owner(id);
const { nodes, book, primary, offered, look, state, count, comes, begin, standing, signed, end, change, switched, receive, invoice, pay, trading, refusedWith } =
	trades({ id, assetId, minted: MINTED, spending, put, dollars: PRICE });
const before = await look();
check('without them regtest limits nothing, and asks for no names', before.limits === null && before.named === null);
await byMainnetsRules(id);
const { limits, named } = await look();
const { leastSats, mostSats, walletsSats, mintedSince } = limits ?? {};
check('with them it names what it is limited to', leastSats === 100_000 && mostSats === LARGEST && walletsSats === 5_000_000 && mintedSince?.height === 1, JSON.stringify(limits));
check('and nobody is on its list', named?.length === 0);
await own.server({ host: 'host.docker.internal', port: server.port, tls: false });
await ready(id);
const { assets } = await exchange(`/${id}/assets`);
const problemOf = (sought) => assets.find((one) => one.assetId === sought).problem;
check('it can sell an asset that nobody can issue more of', problemOf(assetId) === null);
check('and says why not one that its issuer can', /^"EURX" can be re-issued, so this exchange cannot sell it\./.test(problemOf(other)), problemOf(other));
await refused('ASSET_NOT_TAKEN', () => exchange(`/${id}/unit-addresses`, 'POST', { assetId: other, units: '100', pieces: 1 }));
await own.see('limited', { limits });

step('its bitcoin, its units and its way to the network');
await exchange(`/${id}/wallets`, 'POST', { wallets: 2, sats: LARGEST });
const { missingSats } = await waitFor('how much bitcoin it takes', async () => {
	const { keep } = (await look()).stock.bitcoin;
	return keep?.missingSats > 0 && keep;
});
// Some more than that, for the fees of later.
put((await exchange(`/${id}/bitcoin-address`, 'POST')).address, missingSats + 200_000);
const first = height();
await waitFor('its coins are of the right size', async () => {
	mine(1);
	const { keep } = (await look()).stock.bitcoin;
	return keep.enoughFor === 2 && !keep.split;
}, { timeoutMs: 300000, everyMs: 2000 });
log(`     ${written(missingSats)} sats for two wallets of ${written(LARGEST)}, ready after ${height() - first} blocks`);
await exchange(`/${id}/unit-addresses`, 'POST', { assetId, units: '150000', pieces: 3 });
for (const { address } of (await look()).stock.waiting) {
	const { previewId } = await waitFor('its last change has a block', () => (mine(1), post(spending, '/send/prepare', { address, feeRate: 2 })), { everyMs: 3000 });
	await post(spending, '/send/commit', { previewId }, idem());
}
mine(5);
/** The exchange has seen every block, so what it says is of now. */
const caughtUp = () => waitFor('it has seen the last block', () => daemon(id, 'GET', '/health').blockHeight === height());
await caughtUp();
await sleep(10000);
const unitsNow = async () => (await look()).stock.units.find((one) => one.assetId === assetId);
const early = await unitsNow();
check('with five blocks the last piece is on its way, and does not count', early.pieces?.length === 2 && BigInt(early.coming) >= 150_000n, JSON.stringify(early));
await own.see('units-on-their-way', { coming: early.coming });
mine(1);
await waitFor('with six it does', async () => (await unitsNow()).pieces?.length === 3);
const [{ satsPerVbyte, feeSats }] = (await exchange(`/${id}/network-channel?sats=${WAY}`)).wallets;
await exchange(`/${id}/network-channel`, 'POST', { walletId: spending, sats: WAY, satsPerVbyte, feeSats });
await waitFor('its way to the network', async () => (mine(1), (await look()).channel.here === WAY / 2), { timeoutMs: 300000, everyMs: 3000 });

step('the offer, before anybody is named');
await own.offer({ assetId, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: String(LARGEST), most: String(MOST) });
await waitFor('it buys and sells none', async () => (await look()).warnings.some(({ code }) => code === 'WALLET_NOT_NAMED'));
await own.see('nobody-is-named', {});

/* ------------------------------------------------- what a wallet does */

const channelOf = (node) => daemon(id, 'GET', '/channels').find(({ peerPubkey, state: now }) => peerPubkey === node.nodeId && !['CLOSED', 'FORCE_CLOSED'].includes(now));
const rowOf = async (node) => (await look()).wallets.find(({ nodeId }) => nodeId === node.nodeId);
const asks = (node, to) => () => node.ask('/x/assets/switch/quote', 'POST', { to });
/** The node of one with a channel of this size, some more than a hundredth of it on the side of the exchange. */
const wallet = (which, link, sizeSats) => comes(which, link, { sizeSats, paysSats: Math.ceil(sizeSats / 100) + 1000, kind: { rules: true, electrum: { host: '127.0.0.1', port: second.port } } });
/** The wallet of an app that gets so much and does the rest by itself, or else such a node. */
async function appOr(which, link, { depositSats, sizeSats }) {
	if (!appWallet) return wallet(which, link, sizeSats);
	const node = await appWallet({ which, link, put, depositSats });
	nodes.push(node);
	return node;
}
/** All that the app can send out of the exchange now, signed and not sent: every free coin, but for some that can pay for the end of each channel. */
async function goes(when, address) {
	const free = daemon(id, 'GET', '/utxos').filter((coin) => coin.height > 0 && !coin.frozen);
	const channels = daemon(id, 'GET', '/channels').filter(({ state: now }) => !['CLOSED', 'FORCE_CLOSED'].includes(now)).length;
	const [pay, others] = [true, false].map((can) => free.filter((coin) => coin.address.startsWith('bcrt1q') === can).map(({ valueSats }) => valueSats).sort((a, b) => b - a));
	let may = pay.reduce((sum, sats) => sum + sats, 0) - 25_000 * channels;
	const all = [...others, ...pay.filter((sats) => sats <= may && ((may -= sats), true))];
	const { sending } = await exchange(`/${id}/sending`, 'POST', { address });
	const said = sending.amountSats + sending.feeSats;
	check(`${when}: of its free bitcoin all can go that its ${channels} channels do not need`, said === all.reduce((sum, sats) => sum + sats, 0),
		`${written(said)} of ${pay.map(written).join(', ') || 'none'} that can pay for an end and ${others.map(written).join(', ') || 'none'} that cannot. ${sending.stays.join(' ')}`);
	return sending;
}
/** The same, and it is taken back. */
async function couldGo(when) {
	const coins = () => daemon(id, 'GET', '/utxos').map(({ txid, vout, valueSats, height: at, frozen }) => `${txid.slice(0, 8)}:${vout} ${valueSats} ${at} ${frozen ? 'held' : 'free'}`);
	daemon(id, 'POST', '/wallet/refresh', {});
	await waitFor('it splits nothing', async () => !(await look()).stock.bitcoin.keep?.split);
	const before = coins();
	const { requestId } = await goes(when, (await w(spending, '/address/new', { method: 'POST', body: {} })).address);
	await exchange(`/${id}/sending/cancel`, 'POST', { requestId });
	const after = coins();
	const other = [...before.filter((one) => !after.includes(one)).map((one) => `gone: ${one}`), ...after.filter((one) => !before.includes(one)).map((one) => `new: ${one}`)];
	check(`${when}: a look that is taken back leaves every coin as it was`, !other.length, other.join(', ') || `${after.length} coins`);
}
/** Somebody pays it, or it pays somebody, in bitcoin, until about so much is on its side. */
async function bring(node, target) {
	const { remoteBalanceSats: has } = channelOf(node);
	const bill = has > target ? await invoice(has - target) : (await node.ask('/invoice/create', 'POST', { amountSats: target - has, description: 'Something' })).bolt11;
	await waitFor('that is paid', () => (has > target ? node.ask('/invoice/pay-safe', 'POST', { bolt11: bill }) : w(spending, '/invoice/pay-safe', { method: 'POST', body: { bolt11: bill } })));
	await waitFor('and over', () => !channelOf(node).htlcCount);
}

try {
	step('a wallet that is not on the list');
	const link = await linkOf(id);
	const one = await appOr('the first', link, { depositSats: 1_025_000, sizeSats: LARGEST });
	check('its row says so', (await rowOf(one)).named === false);
	await waitFor('it is refused for that', async () => (await refusal(asks(one, assetId)))?.code === 'WALLET_NOT_NAMED');
	await own.see('not-on-the-list', { node: one });

	step('named, it changes all that it has, while the app is stopped');
	await own.name(one.nodeId, 'Till');
	check('it is on the list, with its name', JSON.stringify((await look()).named) === JSON.stringify([{ nodeId: one.nodeId, name: 'Till' }]) && (await rowOf(one)).named === true);
	await trading('trades');
	const hundredth = channelOf(one);
	const changing = await begin(one, assetId);
	await signed(one, changing);
	docker('stop', '-t', '60', CONTAINER);
	mine(2);
	await sleep(15000);
	check('without the exchange it waits', (await standing(one, changing)).phase === 'confirming');
	docker('start', CONTAINER);
	await waitFor('the app answers again', () => api('/config'));
	await healthy(spending);
	await ready(id);
	if (!(await one.primary())?.connected) await connect(one, await linkOf(id)).catch(() => {});
	const changed = await end(one, changing);
	check('and then it is done', changed.phase === 'done', `${changed.phase} ${changed.reason ?? ''}`);
	const { gives } = switched(changed, 'the first');
	check('that is nearly the most that there can be', gives.sats <= mostSats && gives.sats > mostSats * 0.96, `${written(gives.sats)} of the ${written(hundredth.remoteBalanceSats)} sats on its side`);
	await count('after the first change');
	await couldGo('after the first change');
	await own.see('changed', { node: one });

	step('it is paid, and pays');
	const sides = [channelOf(one).localBalanceSats];
	for (const pays of [() => receive(one, 1000), () => pay(one, 5000)]) {
		await pays();
		sides.push(channelOf(one).localBalanceSats);
	}
	log(`     the bitcoin on the side of the exchange: ${sides.map(written).join(', ')}`);
	await count('after a payment each way');

	step('how much a wallet can have to change, by its own word and by the page');
	const two = await wallet('the second', link, WIDE);
	await own.name(`${two.nodeId}@somewhere:9735`, 'Workshop');
	check('a link names it as well', (await rowOf(two)).name === 'Workshop');
	const now = (await look()).warnings;
	check('a channel of that size fits into the most a day, so nothing is said of it', !now.some(({ code }) => ['LIMIT_LOW', 'CAP_NEAR'].includes(code)), now.map(({ code }) => code).join() || 'no warning');
	const undecided = [];
	for (const target of [1_075_000, 1_020_000, 1_018_500, 1_002_000, 999_000, 560_000, 138_000, 135_000, 120_000, 118_500, 99_000]) {
		await bring(two, target);
		const { channels: [row] } = await waitFor('its row has that', async () => {
			const now = await rowOf(two);
			return now.channels[0].theirSats === channelOf(two).remoteBalanceSats && now;
		});
		const line = roomLine(row, limits);
		const { can, reason, givesAbout } = await two.ask(`/x/assets/switch?to=${assetId}`);
		const may = / may have to /.test(line ?? '');
		check(`with ${written(row.theirSats)} sats on its side the page ${line ? (may ? 'says that it may not fit' : 'says that it cannot') : 'says nothing'}, and that is so`, may || can === !line, `it gives ${written(givesAbout.sats)}: ${can ? 'it can' : reason}`);
		if (may) undecided.push(`${/at most/.test(line) ? 'most' : 'least'} ${can}`);
		if ([1_075_000, 118_500, 99_000].includes(target)) await own.see(`with-${target}`, { node: two, line });
	}
	check('where it says that it may not, both are so, at the most and at the least', new Set(undecided).size === 4, undecided.join(', '));
	for (const target of [400_000, 700_000, 998_000]) await bring(two, target);

	step('one that is never named, and one with the least that fits');
	const four = await wallet('the fourth', link, 300_000);
	await refusedWith('one that nobody has named, changing', ['WALLET_NOT_NAMED'], asks(four, assetId));
	const three = await appOr('the third', link, { depositSats: 153_000, sizeSats: 127_822 });
	await own.name(three.nodeId, 'Kiosk');

	step('the second one changes, and the Electrum server gives no headers');
	const held = await begin(two, assetId);
	await signed(two, held);
	server.say({ headers: false });
	mine(3);
	const blind = await waitFor('the page says so', async () => (await look()).warnings.find(({ code }) => code === 'CHAIN_NO_ANSWER'), { timeoutMs: 300000, everyMs: 3000 });
	// A price for another one can still come, but the exchange does not make that change.
	const late = await end(three, await begin(three, assetId));
	check('no other one can change', late.phase === 'returned', `${late.phase} ${late.reason}`);
	mine(8);
	await waitFor('the one that was under way has all its blocks', async () => (({ phase, confirmations, needed }) => phase === 'done' || confirmations >= needed)(await standing(two, held)));
	await sleep(20000);
	check('and still waits', (await standing(two, held)).phase === 'confirming', blind.message);
	await own.see('its-server-is-silent', { node: two });
	await own.server({ host: 'host.docker.internal', port: second.port, tls: false });
	await ready(id);
	if (!(await two.primary())?.connected) await connect(two, await linkOf(id)).catch(() => {});
	const over = await end(two, held);
	check('with another server it is done', over.phase === 'done', `${over.phase} ${over.reason ?? ''}`);
	switched(over, 'the second');
	await waitFor('and the page says no more of it', async () => !(await look()).warnings.some(({ code }) => code === 'CHAIN_NO_ANSWER'));
	await count('after the second change');
	await couldGo('after the second change');

	step('bitcoin falls, and they hold more than all of them may');
	await own.price(String(LOW));
	book.dollars = LOW;
	await trading('trades');
	const full = await waitFor('the page says so', async () => (await look()).warnings.find(({ code }) => code === 'PRIMARY_FULL'));
	check('with what they hold', primary().walletsSats > walletsSats && full.message.includes(written(primary().walletsSats)), full.message);
	await own.name(four.nodeId, 'Guest');
	await refusedWith('the fourth, named and changing', ['PRIMARY_FULL'], asks(four, assetId));
	await own.unname(four.nodeId);
	await receive(one, 100);
	await pay(one, 1000);
	await own.see('all-that-they-may-hold', {});
	await own.price(String(PRICE));
	book.dollars = PRICE;
	await trading('trades');
	check('at the former price it is over', !(await look()).warnings.some(({ code }) => code === 'PRIMARY_FULL'));

	step('the third one changes the least that fits');
	const least = await change(three, assetId, 'the third');
	check('that is not much more than the least that there can be', least.gives.sats >= leastSats && least.gives.sats < leastSats * 1.25, `${written(least.gives.sats)} sats`);
	await count('after the third change');

	step('the first one is taken off the list, and changes back');
	await own.unname(one.nodeId);
	check('its row says so, and keeps its name', (({ named: is, name }) => is === false && name === 'Till')(await rowOf(one)));
	await receive(one, 500);
	await pay(one, 2000);
	await own.see('taken-off-the-list', { node: one });
	const back = await change(one, 'bitcoin', 'the way back');
	log(`     ${written(back.gets.sats)} sats for ${written(back.gives.units)} units, and ${written(gives.sats)} sats were given for the first of them`);
	await refusedWith('once more to the asset', ['WALLET_NOT_NAMED'], asks(one, assetId));
	await count('after the way back');
	await couldGo('after the way back');

	step('one with bitcoin alone and one with units close their channels together with the exchange');
	const closes = [];
	const has = async (node) => ({ node, had: await state(node), row: channelOf(node) });
	for (const node of [one, two]) {
		const its = await has(node);
		closes.push({ by: 'together', ...its, said: await own.close(its.row.channelId, 'together') });
		await waitFor('it is over for the wallet', async () => (mine(1), (await state(node)).close?.phase === 'done' || !(await state(node)).channel), { timeoutMs: 300000, everyMs: 2000 });
	}

	step('its bitcoin goes out, but for what its channels may need');
	mine(1);
	const { address } = await w(spending, '/address/new', { method: 'POST', body: {} });
	const out = await goes('beside three channels', address);
	check('the press sends it', (await exchange(`/${id}/sending/confirm`, 'POST', { requestId: out.requestId })).sending.status === 'sent' && inMempool(out.txid));
	mine(1);
	await waitFor('its block', async () => (await look()).sending.status === 'confirmed');
	check('it arrives as it was looked at', (await w(spending, '/utxos')).find(({ txid }) => txid === out.txid)?.valueSats === out.amountSats);
	await count('after that');

	step('the other two are gone, blocks cost much, and the exchange has no coin');
	const [ofThree, ofFour] = [await has(three), await has(four)];
	for (const node of [three, four]) node.stop();
	await waitFor('both are away', async () => !(await rowOf(three)).connected && !(await rowOf(four)).connected, { timeoutMs: 300000 });
	mine(6);
	server.say({ headers: true, rate: DEAR });
	await own.server({ host: 'host.docker.internal', port: server.port, tls: false });
	await ready(id);
	await waitFor('it knows what blocks cost', () => daemon(id, 'GET', '/fees/estimates').normal === DEAR, { timeoutMs: 300000 });
	// The app keeps what its channels may need, so its own daemon is asked to send that too, until nothing is left: some coins come free only later.
	await waitFor('it has none', async () => {
		mine(1);
		if (daemon(id, 'GET', '/balance').onchain === 0) return (await look()).stock.bitcoin.freeSats === 0;
		daemon(id, 'POST', '/send-max', { address, satsPerVbyte: CHEAP });
	}, { timeoutMs: 300000, everyMs: 2000 });
	for (const its of [ofThree, ofFour]) closes.push({ by: 'force', ...its, said: await own.close(its.row.channelId, 'force') });
	// A miner leaves what pays less than the others. Here the script says so, because regtest has no others.
	const exits = [];
	for (const { row: { fundingTxid: txid, fundingOutputIndex: vout } } of [ofThree, ofFour]) {
		exits.push(await waitFor('a closing transaction is out', () => JSON.parse(btc('gettxspendingprevout', JSON.stringify([{ txid, vout }])))[0].spendingtxid));
		btc('prioritisetransaction', exits.at(-1), 0, -1_000_000);
	}
	const words = () => daemon(id, 'GET', '/channels').filter(({ state: now }) => now === 'FORCE_CLOSED').map(({ exit, closeStatus }) => exit?.waitsFor ?? closeStatus?.outputs?.map(({ waitsFor }) => waitsFor).join() ?? null);
	const short = await waitFor('the page asks for bitcoin', async () => (mine(1), (await look()).warnings.find(({ code }) => code === 'EXIT_COIN_SHORT')), { timeoutMs: 300000, everyMs: 3000 });
	log(`     the engine says that they wait for: ${words().join(' and ')}`);
	await own.see('waits-for-a-coin', { message: short.message });
	const asked = Number(/Add about ([\d,]+) sats\.$/.exec(short.message)[1].replaceAll(',', ''));
	put((await exchange(`/${id}/bitcoin-address`, 'POST')).address, asked);
	const pulled = (txid) => inMempool(txid) && JSON.parse(btc('getmempoolentry', txid)).descendantcount > 1;
	await waitFor('with that the first of them pays for a block', () => (mine(1), pulled(exits[0])), { timeoutMs: 300000, everyMs: 3000 });
	btc('prioritisetransaction', exits[0], 0, 1_000_000);
	await waitFor('and the page asks for no more', async () => (mine(1), !(await look()).warnings.some(({ code }) => code === 'EXIT_COIN_SHORT')), { timeoutMs: 300000, everyMs: 3000 });
	log(`     the other one ${pulled(exits[1]) ? 'pays for a block too' : `waits for: ${words()}`}`);
	btc('prioritisetransaction', exits[1], 0, 1_000_000);
	await waitFor('both are in a block', () => (mine(1), exits.every((txid) => txConfirmations(txid) > 0)), { everyMs: 2000 });
	await waitFor('neither has a channel any more', async () => !(await look()).wallets.some(({ channel }) => channel));
	const told = async () => (await look()).stock.bitcoin;
	log(`     on its way back: ${written((await told()).closingSats)} sats`);

	step('a day later');
	mine(145);
	await caughtUp();
	await waitFor('its units are back, while blocks cost much', async () => {
		mine(1);
		const { units: { inChannels, coming } } = offered();
		return inChannels === '0' && coming === '0';
	}, { timeoutMs: 400000, everyMs: 3000 });
	check('what would cost too much waits for blocks that cost less', (await told()).closingWaits === true && (await told()).closingSats === ofFour.row.localBalanceSats, JSON.stringify(await told()));
	await own.see('waits-for-lower-fees', {});
	server.say({ rate: CHEAP });
	await waitFor('then it comes as well', async () => (mine(1), (await told()).closingSats === 0), { timeoutMs: 400000, everyMs: 5000 });
	await Promise.all([three.start(), four.start()]);
	await waitFor('the third one has its units on the chain', async () => (mine(1), (await state(three)).onChain.assets?.length > 0), { timeoutMs: 300000, everyMs: 2000 });
	mine(7);
	await caughtUp();
	await sleep(15000);

	step('every sat and every unit');
	await count('at the end');
	const { left, spent, fees } = follow();
	const listed = await Promise.all([w(spending, '/utxos'), daemon(id, 'GET', '/utxos'), ...nodes.map((node) => node.ask('/utxos'))]);
	const pointsOf = (coins) => new Set(coins.map((coin) => `${coin.txid}:${coin.vout ?? coin.index}`));
	const known = pointsOf(listed.flat());
	const endedBy = ({ row }) => spent.get(`${row.fundingTxid}:${row.fundingOutputIndex}`)?.made ?? [];
	const small = closes.filter(({ by }) => by === 'force').flatMap(endedBy).filter(({ point, sats }) => sats === 330 && left.has(point)).map(({ point }) => point);
	const others = [...left].filter(([point]) => !known.has(point) && !small.includes(point));
	log(`     coins ${listed.map((coins) => written(coins.reduce((sum, { valueSats }) => sum + valueSats, 0))).join(', ')}; fees ${written(fees)}; other outputs ${others.map(([point, sats]) => `${point.slice(0, 8)} ${written(sats)}`).join(', ')}`);
	// Whatever nobody lists as a coin is the exchange's way to the network, lies under units, or is one of the small outputs that a close by force leaves to nobody.
	const { here, there: across } = (await look()).channel;
	const rest = others.map(([, sats]) => sats);
	const at = rest.findIndex((sats) => Math.abs(sats - here - across) <= 1);
	check('its way to the network holds what both sides say', at >= 0 && rest.splice(at, 1).length === 1, written(here + across));
	check('a close by force leaves no more than two small outputs to nobody', small.length <= 4, `${small.length} for both`);
	const [ofIt, ofIssuer] = [primary().coins.withUnits.sats, (await x(spending, '/status')).lockedSats];
	const withWallets = rest.reduce((sum, sats) => sum + sats, 0) - ofIt - ofIssuer;
	check('and everything else lies under the units of the exchange, of the issuer and of two wallets', withWallets > 0 && withWallets < 40_000, `${written(ofIt)}, ${written(ofIssuer)} and ${written(withWallets)}`);
	const its = pointsOf(listed[1]);
	for (const close of closes) {
		const { by, said, had, node, row } = close;
		const what = `${by === 'force' ? 'by force' : 'together'}, a channel ${row.auxiliary ? 'with units' : 'of bitcoin alone'}`;
		const ended = endedBy(close);
		if (by === 'force') {
			const claim = spent.get(ended.find(({ sats }) => sats === said.holdsSats)?.point);
			const added = ended.filter(({ sats }) => sats === 330).map(({ point }) => spent.get(point)).find(Boolean)?.fee ?? 0;
			check(`${what}: its claim and what it added cost no more than was said`, claim?.fee + added <= said.feeSats * 1.1, `${claim?.fee} and ${written(added)} sats, and ${said.feeSats} were said`);
			check(`${what}: nor did it add more than the most`, added <= said.mostMoreSats, `${written(added)} sats, and ${written(said.mostMoreSats)} at the most were said`);
		} else {
			// What came back of it is a coin of its own, or one that it has sent away since.
			const cost = said.holdsSats - ended.filter(({ point }) => its.has(point) || spent.has(point)).reduce((sum, { sats }) => sum + sats, 0);
			check(`${what}: it cost what was said`, said.atMost ? cost >= 0 && cost <= said.feeSats : cost === said.feeSats, `${cost} sats, and ${said.atMost ? 'at most ' : ''}${said.feeSats} were said`);
		}
		log(`     closed ${by}: ${JSON.stringify(row)}`);
		log(`       it said ${JSON.stringify(said)}; the wallet had ${JSON.stringify(had.assetBalance)}; now ${JSON.stringify(await node.ask('/balance'))} ${JSON.stringify(await state(node))}`);
	}
	log(`     the exchange: ${JSON.stringify(daemon(id, 'GET', '/balance'))} ${JSON.stringify(primary().coins)} ${JSON.stringify(offered().units)}`);
	// Until that is so it cannot be removed.
	check('its engine too counts nothing more on its way from a closed channel', daemon(id, 'GET', '/info').pendingCloseBalanceSats === 0);
	await own.see('at-the-end', {});
} finally {
	for (const node of nodes) node.end();
	for (const one of [server, second]) one.close();
	await prices.close();
}
done({ wallets: [spending], exchange: id });
