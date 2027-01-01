/**
 * Run with: npm test (from manager/ui).
 *
 * What the page of an asset exchange says of its offer, its price, its day and
 * its two stops. Every sentence stands here whole.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeLines, compareLine, isAtEdge, limitLines, meansLines, oneAssetLine, roomLine, moment, mostHint, numbersLines, offerLines, pressLabel, priceLine, raiseLine, readWhole, riskLine, said, todayLines, tradingLine, walletLine, when, worthHint, worthOf } from './asset-offer.js';

const DAY = 86400000;
/** A time of day in the clock of whoever runs this. */
const at = (hours, minutes = 0, days = 0) => new Date(2026, 11, 30 + days, hours, minutes).getTime();
const NOON = at(12);
const plain = (text) => text.replace(/\s/g, ' ');
const ID = 'ab'.repeat(32);
const USDX = { assetId: ID, name: 'USDX', decimals: 2 };
const OFFER = { ...USDX, worth: { dollars: '1' }, earn: '1', largestSats: 200000, mostSats: 400000, selling: true, revision: 1, counts: true, missing: null };
const NUMBERS = { units: '19800', dayUnits: '39600', earnSats: 2000, unitSats: '1000', there: 2, back: 1, spareSats: 100000, fallPercent: 25, name: 'USDX', decimals: 2 };
/** What a wrong number costs in a day, with a most of 400,000 sats. */
const RISKS = { wrongSats: 40000, hardSats: 440000, worthSats: 44445, twiceSats: 400000, tenfoldSats: 3600000 };

test('a whole number has digits, or commas in groups of three, and nothing else is guessed at', () => {
	for (const [text, number] of Object.entries({ 200000: 200000, '200,000': 200000, ' 1,000,000 ': 1000000, 0: 0, 7: 7 })) assert.equal(readWhole(text), number, text);
	for (const wrong of ['1,5', '200.000', '200,00', '2,0000', ',200', '200 000', '2e5', '-1', '+1', '', ' ', '1.0', '007', '0,200', '٣', '1'.repeat(17)]) assert.equal(readWhole(wrong), null, wrong);
});

test('a moment is the time of this browser, and the day where it is another one', () => {
	assert.equal(plain(moment(at(19), NOON)), '7:00 PM');
	assert.equal(plain(moment(at(1, 0, 1), NOON)), 'tomorrow at 1:00 AM');
	assert.equal(plain(moment(at(23, 59, -1), NOON)), 'yesterday at 11:59 PM');
	assert.equal(plain(moment(at(14, 2, 4), NOON)), 'January 3 at 2:02 PM');
	assert.equal(plain(when(at(14, 2), NOON)), 'at 2:02 PM');
	assert.equal(plain(when(at(14, 2, -1), NOON)), 'yesterday at 2:02 PM');
	assert.equal(plain(when(at(14, 2, -9), NOON)), 'on December 21 at 2:02 PM');
	assert.equal(plain(said(`No price since {{${at(11, 58)}}}: it counts from {{${at(1, 0, 1)}}} on.`, NOON)), 'No price since 11:58 AM: it counts from tomorrow at 1:00 AM on.');
	assert.equal(said('Nothing to fill in.'), 'Nothing to fill in.');
});

test('what it does now is what its module says, and never more', () => {
	const line = (trading, more) => tradingLine({ ready: true, reason: null, offer: OFFER, trading, ...more }, NOON);
	assert.equal(line({ state: 'trades' }), 'It trades: wallets can change bitcoin to USDX and back, and pay.');
	assert.equal(line({ state: 'buys' }), 'It buys USDX back and sells none.');
	assert.equal(plain(line({ state: 'buys', until: at(19) })), 'It buys USDX back, and sells none until 7:00 PM.');
	assert.equal(line({ state: 'buys', why: 'unnamed' }), 'It buys USDX back. It sells none before you have named a wallet.');
	assert.equal(plain(line({ state: 'sells', until: at(1, 0, 1) })), 'It sells USDX, and buys none back until tomorrow at 1:00 AM.');
	assert.equal(plain(line({ state: 'used-up', until: at(19) })), 'Nothing is traded until 7:00 PM.');
	assert.equal(line({ state: 'no-coin' }), 'No wallet can change bitcoin to USDX or back now.');
	assert.equal(line({ state: 'no-units' }), 'It buys USDX back, and has none now for a wallet to change to.');
	assert.equal(plain(line({ state: 'no-units', until: at(19) })), 'It buys no USDX back until 7:00 PM, and has none now for a wallet to change to.');
	assert.equal(line({ state: 'waits' }), 'Nothing is traded now.');
	assert.equal(line({ state: 'none' }, { offer: null }), 'Nothing is offered yet, so no wallet can change bitcoin into an asset.');
	assert.equal(line({ state: 'unknown' }), 'Whether it trades cannot be read now.');
	assert.equal(line({ state: 'untaken', why: 'x' }), 'Nothing is traded now.');
	assert.equal(line({ state: 'old' }, { offer: { assetId: ID, name: 'USDX', counts: false } }), 'Nothing is traded now.');
	assert.equal(plain(line({ state: 'stopped', since: at(11, 2) })), 'You stopped everything at 11:02 AM. No wallet can pay, be paid or change back.');
	assert.equal(plain(line({ state: 'stopped', since: at(11, 2, -1) })), 'You stopped everything yesterday at 11:02 AM. No wallet can pay, be paid or change back.');
	assert.equal(plain(line({ state: 'stopping', since: NOON, until: NOON + 12 * 60000 })), 'Not stopped yet: the exchange has not confirmed it. It gets no new price, so nothing is traded after 12:12 PM at the latest. The app keeps trying.');
	assert.equal(plain(line({ state: 'sells-still', until: NOON + 12 * 60000, why: null })), 'It still sells: the exchange has not confirmed that it stopped. Nothing is sold after 12:12 PM at the latest. The app keeps trying.');
	assert.equal(plain(line({ state: 'sells-still', until: null, why: 'It does not know this.' })), 'It still sells: the exchange has not confirmed that it stopped. The reason: It does not know this. The app keeps trying.');

	// While its daemon does not run.
	const off = (code, trading) => plain(tradingLine({ ready: false, reason: { code }, offer: OFFER, trading }, NOON));
	const stopping = { state: 'stopping', since: at(11), until: at(11, 12) };
	assert.equal(off('STARTING', { state: 'unknown' }), 'Nothing is traded while it does not run.');
	assert.equal(off('STARTING', stopping), 'Nothing is traded while it does not run. When it runs again, it stays stopped.');
	assert.equal(off('NOT_ANSWERING', { state: 'unknown' }), 'It does not answer, so whether it trades is not known.');
	assert.equal(off('NOT_ANSWERING', { ...stopping, since: NOON, until: NOON + 12 * 60000 }), 'Not stopped yet: the exchange has not confirmed it. It gets no new price, so nothing is traded after 12:12 PM at the latest. The app keeps trying.');
	// A stop that the disk has not taken would be gone with the app.
	const forgets = (what) => `That you ${what} is not saved yet, since the disk does not take it. If the app starts again before that, it is forgotten.`;
	assert.equal(line({ state: 'buys', unwritten: 'sales' }), `It buys USDX back and sells none. ${forgets('stopped selling')}`);
	assert.equal(plain(line({ ...stopping, unwritten: 'all' })), `Not stopped yet: the exchange has not confirmed it. It gets no new price, so nothing is traded after 11:12 AM at the latest. The app keeps trying. ${forgets('stopped everything')}`);
	assert.equal(off('STARTING', { ...stopping, unwritten: 'all' }), `Nothing is traded while it does not run. When it runs again, it stays stopped. ${forgets('stopped everything')}`);
	assert.equal(tradingLine({ ready: false, reason: { code: 'STARTING' }, offer: null, trading: { state: 'none' } }), null);
	assert.equal(tradingLine({ ready: true, trading: null }), null);
});

test('what numbers come to stands there before the press', () => {
	const price = { dollars: '100000', typed: false, from: ['Kraken'], ageMs: 5000 };
	assert.deepEqual(numbersLines({ numbers: NUMBERS, price }, { largest: '200,000' }), ['At 100,000 dollars for one bitcoin a wallet of 200,000 sats gets up to 198.00 USDX, and you earn about 2,000 sats. One USDX is worth 1,000 sats.']);
	assert.deepEqual(numbersLines({ numbers: { ...NUMBERS, unitSats: '0.012' }, price: null }, { largest: '200000' }), ['A wallet of 200,000 sats gets up to 198.00 USDX, and you earn about 2,000 sats. One USDX is worth 0.012 sats.']);
	assert.equal(riskLine(RISKS), "If bitcoin's price is wrong by 10% for a day, that costs you up to 40,000 sats. However wrong it gets, the first day costs at most 440,000 sats on each side.");
	// Neither of these is held against anything, so no sum is the most that it can cost.
	assert.equal(riskLine(RISKS, 'typed'), 'If a price that you type is wrong by 10%, that costs you up to 40,000 sats a day. Twice the real price costs up to 400,000 sats, and ten times up to 3,600,000 sats.');
	assert.equal(riskLine(RISKS, 'sats'), 'If what one unit is worth is wrong by 10%, that costs you up to 44,445 sats a day.');
	assert.equal(worthHint(RISKS), 'Nothing checks this number. Half of the real worth would cost you up to 400,000 sats a day, and a tenth of it up to 3,600,000 sats.');
	assert.equal(worthHint(null), 'Nothing checks this number.');
	assert.equal(plain(mostHint(at(19))), 'For what it sells and for what it buys, each. The count begins anew every day at 7:00 PM.');
	assert.equal(mostHint(), mostHint(new Date().setUTCHours(24, 0, 0, 0)));
	const means = meansLines(NUMBERS, { largest: '200000', worth: { kind: 'dollars' } }, at(19), NOON).map(plain);
	assert.deepEqual(means, [
		"At this price 2 such wallets a day can change to USDX, and 1 can change back. What wallets pay counts too: after 100,000 sats' worth a full wallet has to wait until 7:00 PM.",
		'Two wallets of 200,000 sats cannot change at the same time. The second one waits until the price of the first is over: two minutes as a rule, ten at most.',
		'If bitcoin falls by more than 25%, a full wallet cannot change back until you raise the most a day. This page tells you when.'
	]);
	assert.match(meansLines({ ...NUMBERS, there: 1 }, { largest: '200000', worth: { kind: 'usdt' } }, at(19), NOON)[0], /^At this price 1 such wallet a day can change to USDX, and 1 can change back\./);
	const worthSats = meansLines({ ...NUMBERS, spareSats: 0 }, { largest: '200000', worth: { kind: 'sats' } }, at(19), NOON);
	assert.equal(worthSats.length, 2, 'an asset that is worth sats does not fall');
	// Where the day alone bounds what is sold at once, two go at the same time.
	const top = (largest, limits) => meansLines(NUMBERS, { largest, worth: { kind: 'dollars' }, limits }, at(19), NOON);
	assert.deepEqual(top('1,000,000', LIMITS), [top('1,000,000', null)[0], top('1,000,000', null)[2]]);
	assert.deepEqual(top('999999', LIMITS), top('999999', null));
	assert.match(worthSats[0], /^In a day 2 such wallets can change to USDX, and 1 can change back\./, 'and has no price');
	assert.match(plain(meansLines({ ...NUMBERS, spareSats: 0 }, { largest: '1', worth: { kind: 'dollars' } }, at(19), NOON)[0]), /What wallets pay counts too, so a full wallet can have to wait until 7:00 PM\.$/);
	for (const [edge, more] of [[true, {}], [false, { back: 2 }], [true, { back: 2, fallPercent: 9 }], [false, { back: 2, fallPercent: 10 }]]) assert.equal(isAtEdge({ ...NUMBERS, ...more }), edge, JSON.stringify(more));
	assert.equal(isAtEdge(null), false);
});

test('the offer, its price and its day are told in a line each', () => {
	assert.deepEqual(offerLines(OFFER), ['USDX (ababab…ababab), one is worth 1 dollar.', 'You earn 1%. The largest wallet is 200,000 sats, and the most a day 400,000 sats each way.']);
	assert.equal(worthOf({ dollars: '0.25' }), '0.25 dollars');
	assert.equal(worthOf({ sats: '1' }), '1 sat');
	assert.equal(worthOf({ sats: '100' }), '100 sats');
	assert.equal(worthOf({ token: 'usdt' }), 'what USDT trades at');
	assert.deepEqual(offerLines({ assetId: ID, name: 'USDX', counts: false }), ['USDX (ababab…ababab), as another version of this app wrote it down.']);

	const price = { why: null, price: '100012.5', market: 'usd', typed: false, ageMs: 12000, from: ['Kraken', 'Coinbase', 'Bitfinex'], typedAt: null, until: null };
	assert.equal(priceLine(price, NOON), 'One bitcoin is 100,012.50 dollars, by Kraken, Coinbase and Bitfinex, 12 seconds ago.');
	assert.equal(priceLine({ ...price, market: 'usdt', from: ['Kraken', 'Coinbase'], ageMs: 0 }, NOON), 'One bitcoin is 100,012.50 USDT, by Kraken and Coinbase, now.');
	assert.equal(plain(priceLine({ ...price, price: '100000', typed: true, from: [], typedAt: at(14, 2, -1), until: at(14, 2) }, NOON)), 'You typed 100,000 dollars yesterday at 2:02 PM. It ends at 2:02 PM, or when this Umbrel restarts.');
	assert.equal(plain(priceLine({ ...price, price: '100000', typed: true, from: [], typedAt: NOON, until: NOON + DAY }, NOON)), 'You typed 100,000 dollars at 12:00 PM. It ends tomorrow at 12:00 PM, or when this Umbrel restarts.');
	assert.equal(priceLine({ ...price, why: 'few', price: null }, NOON), 'There is no price now.');
	assert.equal(priceLine({ ...price, fault: 'ENOSPC' }, NOON), 'One bitcoin is 100,012.50 dollars, by Kraken, Coinbase and Bitfinex, 12 seconds ago. The exchange does not have it yet.');

	const side = (used, usedSats, leftSats, quoted = '0') => ({ used, left: 'x', usedSats, leftSats, quoted });
	const today = { endsAt: at(1, 0, 1), out: side('19800', 200000, 200000, '19800'), in: side('0', 0, 400000) };
	assert.deepEqual(todayLines(today, OFFER, NOON).map(plain), [
		'Sold: 198.00 USDX, which counts as 200,000 sats. 200,000 sats more can go today.',
		'Quotes that are out hold 198.00 USDX of that for up to ten minutes.',
		'Bought back: nothing yet. 400,000 sats can go today.',
		'The count begins anew tomorrow at 1:00 AM.'
	]);
	assert.deepEqual(todayLines({ ...today, out: side('39600', 400000, 0), in: side('19800', 198000, 202000, '5') }, OFFER, NOON).map(plain).slice(0, 3), [
		'Sold: 198.00 USDX, which counts as 400,000 sats. Nothing more can go today.'.replace('198.00', '396.00'),
		'Bought back: 198.00 USDX, which counts as 198,000 sats. 202,000 sats more can go today.',
		'Quotes that are out hold 0.05 USDX of that for up to ten minutes.'
	]);
	const unread = { endsAt: at(19), out: side(null, null, null, null), in: side(null, null, null, null) };
	assert.deepEqual(todayLines(unread, OFFER, NOON), ['What was traded today cannot be read.'], 'and never shown as nothing');
	assert.deepEqual(todayLines(null, OFFER, NOON), ['What was traded today cannot be read.']);
	assert.deepEqual(todayLines({ ...today, out: { ...side('0', 0, 0), leftSats: 0 } }, { ...OFFER, selling: false }, NOON).map(plain)[0], 'Sold: nothing yet. It sells none now.');
});

test('a typed price is held against the exchanges before it is used', () => {
	const risks = RISKS;
	const compared = { dollars: '100210', ageMs: 180000, lower: true, percent: '0.2', far: false };
	assert.equal(compareLine({ dollars: '100000.50', compared, risks }), 'You typed 100,000.50 dollars. The exchanges last said 100,210, 3 minutes ago: yours is 0.2% lower. Nothing checks it, and it counts for 24 hours.');
	assert.equal(compareLine({ dollars: '10000', compared: { ...compared, percent: '90.02', far: true }, risks }), 'You typed 10,000 dollars. The exchanges last said 100,210, 3 minutes ago: yours is 90.02% lower. If it is wrong, whoever trades with you gains the difference: up to 440,000 sats a day on each side.');
	assert.equal(compareLine({ dollars: '10000', compared: null, risks: null }), 'You typed 10,000 dollars. No exchange has said a price since the app started, so nothing can be held against it. If it is wrong, whoever trades with you gains the difference.');
	assert.equal(compareLine({ dollars: '100210', compared: { ...compared, percent: '0', ageMs: 0 }, risks }), 'You typed 100,210 dollars. The exchanges last said 100,210, now: yours is the same. Nothing checks it, and it counts for 24 hours.');
});

test('a raise says what it can cost, and every warning has a press with a name', () => {
	const raise = { mostSats: 460000, same: false, dollars: '90000', typed: false, wrongSats: 46000, hardSats: 506000, worthSats: 51112, twiceSats: 460000, tenfoldSats: 4140000 };
	const costs = "If bitcoin's price is wrong by 10% for a day, that costs you up to 46,000 sats. However wrong it gets, the first day costs at most 506,000 sats on each side.";
	assert.equal(raiseLine(raise), `The most a day is then 460,000 sats, counted at 90,000 dollars for one bitcoin. ${costs}`);
	assert.equal(raiseLine({ ...raise, typed: true }), 'The most a day is then 460,000 sats, counted at the 90,000 dollars for one bitcoin that you typed. If a price that you type is wrong by 10%, that costs you up to 46,000 sats a day. Twice the real price costs up to 460,000 sats, and ten times up to 4,140,000 sats.');
	assert.equal(raiseLine({ ...raise, dollars: null }), 'The most a day is then 460,000 sats. If what one unit is worth is wrong by 10%, that costs you up to 51,112 sats a day.');
	assert.equal(raiseLine({ ...raise, mostSats: 400000, same: true }), `The most a day goes by the lowest price of the day. At the price of now, 90,000 dollars, 400,000 sats are enough. ${costs}`);
	assert.equal(raiseLine({ ...raise, far: 'A wallet then gets twice as much.' }), `${raiseLine(raise)} A wallet then gets twice as much.`);
	assert.equal(raiseLine(null), 'You can raise the most a day once there is a price.');
	assert.equal(pressLabel({ press: 'raise', raise }), 'Raise it to 460,000 sats');
	assert.equal(pressLabel({ press: 'raise', raise: { ...raise, same: true } }), 'Count by the price of now');
	for (const [press, label] of Object.entries({ offer: 'Look at the offer', price: 'Type a price', units: 'Add units', bitcoin: 'Add bitcoin', channel: 'Open one', even: 'Even it out', named: 'Name a wallet', server: 'Use another server' })) assert.equal(pressLabel({ press }), label);
	assert.equal(pressLabel({ press: 'something new' }), null);
	assert.equal(pressLabel({ press: 'raise', raise: null }), null);
});

test('a wallet is told by what it has, and since when it is away', () => {
	const channel = { channelId: 'c', sats: 200000, closing: false, asset: { ...USDX, units: '29700', own: '9900' } };
	assert.equal(walletLine(channel), 'A channel of 200,000 sats with 297.00 USDX in it. 99.00 of them are on the side of the exchange.');
	assert.equal(walletLine({ ...channel, asset: null }), 'A channel of 200,000 sats.');
	assert.equal(walletLine({ ...channel, asset: { assetId: null, name: null, decimals: null, units: null, own: null } }), 'A channel of 200,000 sats. What it has of an asset cannot be read now.');
	assert.equal(walletLine({ ...channel, asset: null, closing: true }), 'A channel of 200,000 sats, which is being closed.');
	assert.equal(walletLine({ ...channel, asset: { ...channel.asset, decimals: null, name: null } }), 'A channel of 200,000 sats with 29,700 smallest units of ababab…ababab in it. 9,900 of them are on the side of the exchange.');
});

const LIMITS = { leastSats: 100000, mostSats: 1000000, walletsSats: 5000000, assets: 1, mintedSince: { height: 978493, time: 1796229686000 } };

test('what the network limits stands beside the numbers, before an asset is chosen and before a wallet tries', () => {
	assert.equal(oneAssetLine(LIMITS), 'It can sell one asset here: one that was issued since December 2, 2026 and cannot be re-issued.');
	assert.equal(oneAssetLine({ ...LIMITS, mintedSince: { height: 1, time: 0 } }), 'It can sell one asset here: one that cannot be re-issued.');
	assert.equal(oneAssetLine(null), null);
	assert.deepEqual(limitLines(LIMITS), [
		'A wallet changes at once all that it has, but for a small part that stays in its channel: at least 100,000 and at most 1,000,000 sats. With less it has to be paid first, with more it has to pay some out first.',
		'Before a wallet changes, all of its channel has to fit into what is left of the most a day, also the part that does not change.',
		"All wallets together can hold 5,000,000 sats' worth. After that none can change until another has changed back.",
		'Where the network fee is more than a tenth of what a wallet changes, its owner has to agree to it first.'
	]);
	assert.deepEqual(limitLines(null), []);
});

test('a wallet with too little or too much on its side to change says which, and is right on both sides of the edge', () => {
	const has = (theirSats, more) => roomLine({ channelId: 'c', sats: 1200000, theirSats, closing: false, asset: null, ...more }, LIMITS);
	assert.equal(has(60000), 'It has 60,000 sats on its side. A change to an asset takes at least 100,000, so it has to be paid first.');
	assert.equal(has(99999), 'It has 99,999 sats on its side. A change to an asset takes at least 100,000, so it has to be paid first.');
	// What a change gives is less than that: a hundredth of the channel stays, some for payments, and up to a tenth for the fee.
	const may = (sats) => `It has ${sats} sats on its side, and a part of that stays in the channel. A change to an asset takes at least 100,000, so it may have to be paid first.`;
	assert.deepEqual([has(100000), has(135555)], [may('100,000'), may('135,555')]);
	assert.equal(has(135556), null);
	assert.equal(has(1000000), null);
	assert.equal(has(1000001), 'It has 1,000,001 sats on its side, and a part of that stays in the channel. One change takes at most 1,000,000, so it may have to pay some out first.');
	// Nobody has to be told of one that holds an asset, that closes, or that no rule limits.
	for (const none of [has(5, { asset: { assetId: ID } }), has(5, { closing: true }), has(undefined), roomLine({ sats: 200000, theirSats: 5, closing: false, asset: null }, null)]) assert.equal(none, null);
});

test('before a close stands what comes back, what it costs, and what the wallet gets', () => {
	const asset = { ...USDX, units: '29700', own: '9900' };
	const together = { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1000 };
	assert.deepEqual(closeLines({ connected: true, asset, together }).together, ['You get back about 119,000 sats and 99.00 USDX. The wallet gets its own on the chain.', 'It costs you about 1,000 sats.']);
	assert.deepEqual(closeLines({ connected: true, asset: null, together: { ...together, units: null, feeSats: 0 } }).together, ['You get back about 120,000 sats. The wallet gets its own on the chain.', 'It costs you nothing.']);
	assert.deepEqual(closeLines({ connected: true, asset, together: { can: false, why: 'The wallet is not connected now. It has to be.' } }).together, ['The wallet is not connected now. It has to be.']);
	// Of a channel that can switch either side's closing transaction can be the one.
	const either = (more) => closeLines({ connected: true, asset: null, together: { can: true, why: null, holdsSats: 120000, units: null, feeSats: 543, atMost: true, ...more } }).together;
	assert.deepEqual(either(), ['You get back about 119,457 sats. The wallet gets its own on the chain.', 'It costs you at most about 543 sats.']);
	assert.deepEqual(either({ holdsSats: 400, feeSats: 400 }), ['You get back at most 400 sats, and maybe nothing: that depends on the network fee. The wallet gets its own on the chain.', 'It costs you at most about 400 sats.']);
	assert.deepEqual(either({ feeSats: null }), ['You get back what is left of 120,000 sats. The wallet gets its own on the chain.', 'What it costs cannot be told now.']);
	assert.deepEqual(either({ holdsSats: 0, feeSats: 0 }), ['You get nothing back: none of it is yours. The wallet gets its own on the chain.', 'It costs you nothing.']);

	const force = { can: true, why: null, holdsSats: 120000, units: '9900', feeSats: 1900 };
	const lines = (more) => closeLines({ connected: false, asset, together, force, ...more }).force;
	assert.deepEqual(lines(), [
		'Only for a wallet that is gone for good, or that cannot close together with you. It cannot be undone.',
		"You get back about 118,100 sats and 99.00 USDX, in about a day. It costs you about 1,900 sats at today's fees.",
		'These sats lie under these units then, and can be used again once a wallet takes the units.',
		'The units of the wallet reach the chain too, but its app has no button yet to send them on.'
	]);
	assert.deepEqual(lines({ force: { ...force, mostMoreSats: 25000 } })[2], 'If blocks cost more by then, the exchange adds up to 25,000 sats of its own bitcoin to get into one.');
	assert.ok(!lines({ force: { ...force, holdsSats: 0, units: '0', mostMoreSats: 25000 } }).some((line) => /25,000/.test(line)), 'not for a channel that has nothing of its own');
	assert.deepEqual(lines({ connected: true }).slice(0, 1), ['This wallet is connected now. Ask its owner to change back to bitcoin first, or close together: both cost less.']);
	for (const connected of [true, false])
		assert.deepEqual(lines({ connected, closing: true }), ['The two are closing it together already, which costs less. Give that a day first.', ...lines()]);
	assert.equal(lines({ force: { ...force, units: '0' } })[1], "You get back about 118,100 sats, in about a day. It costs you about 1,900 sats at today's fees.");
	assert.match(lines({ force: { ...force, units: '0' } })[2], /^The units of the wallet/, 'without units of its own nothing lies under them');
	assert.equal(lines({ force: { ...force, holdsSats: 1900, units: '0' } })[1], 'You get nothing back: what is yours in it, 1,900 sats, is less than the network fee.');
	assert.deepEqual(lines({ force: { ...force, holdsSats: 1900 } }).slice(1), ["You get back 99.00 USDX, in about a day. It costs you about 1,900 sats at today's fees.", 'The units of the wallet reach the chain too, but its app has no button yet to send them on.']);
	assert.equal(closeLines({ connected: true, asset, together: { ...together, holdsSats: 0, units: '0', feeSats: 0 } }).together[0], 'You get nothing back: none of it is yours. The wallet gets its own on the chain.');
	// Where the exchange cannot end it, nothing is said of what would come back.
	const cannot = { can: false, why: 'Only the wallet can close this channel.', holdsSats: null, units: null, feeSats: null };
	assert.deepEqual(closeLines({ connected: true, closing: false, asset: null, together: cannot, force: cannot }), { together: [cannot.why], force: [cannot.why] });
	const alone = { asset: null, together: { ...together, units: null } };
	assert.deepEqual(lines({ ...alone, force: { ...force, units: null } }).slice(1), ["You get back about 118,100 sats, in about a day. It costs you about 1,900 sats at today's fees."]);
	assert.deepEqual(lines({ ...alone, force: { ...force, units: null, feeSats: null } }).slice(1), ['You get back what is left of 120,000 sats, in about a day. What it costs cannot be told now.']);
	assert.equal(lines({ ...alone, connected: true, force: { ...force, units: null } })[0], 'This wallet is connected now. Close together instead: that costs less.', 'one without units has nothing to change back');
	for (const feeSats of [1900, null]) assert.deepEqual(lines({ ...alone, force: { ...force, holdsSats: 0, units: null, feeSats } }).slice(1), ['You get nothing back: none of it is yours.'], 'and nothing has to be claimed');
	const unread = { assetId: null, name: null, decimals: null, units: null, own: null };
	assert.deepEqual(closeLines({ connected: true, asset: unread, together }).together[0], 'You get back about 119,000 sats and units of an asset. The wallet gets its own on the chain.');
});
