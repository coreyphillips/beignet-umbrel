'use strict';

/** Run with: npm test (from manager/). What the owner reads of an exchange that runs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { LIMITS } = require('../fixtures/stand-in-trade');
const { linkOf, shortOf, waitOf, walletsOf, warningsOf } = require('./view');

const URI = '02ab@iroh:ab?relay=https%3A%2F%2Frelay.example%2F';
const none = { link: null, linkProblem: null };

test('its link is shown while the engine holds it to the relay, and else why not', () => {
	assert.deepEqual(linkOf({ irohUri: URI, irohRelayOnly: true }), { ...none, link: URI });
	assert.match(linkOf({ irohRelayOnly: true }).linkProblem, /^Its link is not ready yet/);
	const failed = linkOf({ irohUri: URI, irohRelayOnly: true, irohListenError: { state: 'failed', message: 'no relay answers' } });
	assert.equal(failed.link, null);
	assert.match(failed.linkProblem, /no wallet can reach it\. The app tries again\. The reason: no relay answers\.$/);
	for (const irohRelayOnly of [false, undefined]) {
		const open = linkOf({ irohUri: URI, irohRelayOnly });
		assert.equal(open.link, null);
		assert.match(open.linkProblem, /give away the address/);
	}
	assert.match(linkOf(undefined).linkProblem, /cannot be read now/);
});

test('behind it are the nodes with a channel that has not ended, and the nodes that are connected', () => {
	const peers = [{ pubkey: 'a', state: 'ready' }, { pubkey: 'b', state: 'disconnected' }, { pubkey: 'c', state: 'connecting' }, { pubkey: 'd', state: 'ready' }];
	const channels = [{ peerPubkey: 'd', state: 'NORMAL' }, { peerPubkey: 'd', state: 'CLOSED' }, { peerPubkey: 'e', state: 'AWAITING_REESTABLISH' },
		{ peerPubkey: 'b', state: 'FORCE_CLOSED' }, { peerPubkey: 'e', state: 'SPLICING' }];
	assert.deepEqual(walletsOf(peers, channels), [
		{ nodeId: 'd', connected: true, channel: true },
		{ nodeId: 'e', connected: false, channel: true },
		{ nodeId: 'a', connected: true, channel: false }
	]);
	assert.deepEqual(walletsOf([], []), []);
	for (const [a, b] of [[undefined, []], [[], undefined], [{}, []]]) assert.equal(walletsOf(a, b), null);
	const own = new Set(['d', 'e']);
	assert.deepEqual(walletsOf(peers, channels, own), [{ nodeId: 'a', connected: true, channel: false }], 'its way to the network is no wallet behind it');
	assert.deepEqual(walletsOf([], [{ peerPubkey: 'e', state: 'NORMAL', auxiliary: true }], own), [{ nodeId: 'e', connected: false, channel: true }], 'but one that holds an asset is');
});

test('what the module warns of is said in words, once each', () => {
	const said = (...warnings) => warningsOf({ warnings }).map(({ message }) => message);
	assert.deepEqual(said({ code: 'SPARE_COINS_LOW', has: 0, needs: 4 }, { code: 'NO_FREE_COIN', has: 0, needs: 3125 }), [
		'It has no bitcoin coin of at least 3,125 sats free for fees, so no wallet can change to an asset or back.',
		'It has 0 of the 4 small bitcoin coins that it keeps ready for fees, so payments in an asset can be refused.'
	], 'what keeps a wallet from coming back comes before what keeps it from paying');
	assert.deepEqual(said({ code: 'RECORDS_UNREADABLE', assetId: 'aa' }, { code: 'RECORDS_UNREADABLE', assetId: null }), ['Some of its records cannot be read, so not everything is shown.']);
	assert.deepEqual(said({ code: 'SOMETHING_NEW' }), ['It reports a problem that this version of the app has no words for: SOMETHING_NEW.']);
	assert.deepEqual(said(), []);
	assert.deepEqual(warningsOf(undefined).map(({ message }) => message), ['What it is short of cannot be read now.']);
	assert.deepEqual(warningsOf({ warnings: [{ code: 'NO_FREE_COIN', needs: 1 }, { code: 'SOMETHING_NEW' }] }).map(({ press }) => press), ['bitcoin', undefined], 'what more bitcoin ends');
});

test('where the module makes its coins itself, what it warns of them is told only when the rest does not say it, and more bitcoin is not what ends it', () => {
	const [coin, spare] = [{ code: 'NO_FREE_COIN', needs: 9046 }, { code: 'SPARE_COINS_LOW', has: 0, needs: 4 }];
	const said = (keep, about) => warningsOf({ warnings: [coin, spare, { code: 'SOMETHING_NEW' }], coins: { keep } }, about).filter(({ code }) => code !== 'SOMETHING_NEW').map(({ code, press }) => [code, press]);
	const both = (press) => [[coin.code, press], [spare.code, press]];
	const fine = { wallets: 2, missingSats: 0, enoughFor: 2, split: null, reason: null };
	assert.deepEqual(said(undefined), both('bitcoin'), 'an older one makes none, and each payment into it is one more');
	assert.deepEqual(said(null), [], 'nobody has said for how many wallets, which stands there');
	for (const none of [{ missingSats: 5 }, { reason: 'COINS_UNCONFIRMED' }, {}]) assert.deepEqual(said({ ...fine, enoughFor: 0, ...none }), [], 'that it is enough for none stands there');
	for (const missingSats of [0, 5, null]) assert.deepEqual(said({ ...fine, missingSats, split: {} }), [[spare.code, undefined]], 'a switch can use the coins of a split before their block, and the claim of a payment cannot');
	assert.deepEqual(said(fine), both(undefined), 'payments hold them');
	assert.deepEqual(said({ ...fine, missingSats: null, enoughFor: null }), both(undefined));
	// Once something is offered, a wallet waits for them.
	const offers = { offer: { counts: true } };
	for (const none of [{ missingSats: 5 }, { reason: 'COINS_UNCONFIRMED' }, {}]) assert.deepEqual(said({ ...fine, enoughFor: 0, ...none }, offers), both(undefined));
	assert.deepEqual(said(null, offers), both('bitcoin'));
	assert.deepEqual(said({ ...fine, enoughFor: 0, split: {} }, offers), [[spare.code, undefined]]);
	assert.equal(waitOf(fine), null);
	assert.equal(waitOf({ reason: 'COINS_SHORT' }), null, 'what is missing says that');
	assert.match(waitOf({ reason: 'SPLIT_FEES_HIGH' }), /^Fees are high now\./);
	assert.equal(waitOf({ reason: 'SPLIT_AFTER_PAYMENT' }), 'Payments need the small coins now. New ones are made after that.');
	assert.equal(waitOf({ reason: 'constructor' }), 'It waits for something that this version of the app has no words for: constructor.');
});

test('each warning of an offer says since when and why, and what ends it', () => {
	const ID = 'ab'.repeat(32);
	const NOON = Date.UTC(2026, 11, 30, 12);
	const assets = [{ assetId: ID, unit: { ticker: 'USDX', name: 'A dollar', decimals: 2 }, offer: { dailyUnits: { out: '39600', in: '39600' } }, wallets: null }];
	const about = { trading: { state: 'trades' }, offer: { assetId: ID, name: 'USDX', decimals: 2, largestSats: 200000, mostSats: 400000, missing: null }, price: { market: 'usd', why: null, sources: [], fault: null },
		today: { endsAt: NOON, largest: '19800', out: { used: '0', left: '39600' }, in: { used: '0', left: '39600' } }, stock: null, channel: null, raise: (side, needs) => ({ for: side, needs: String(needs) }) };
	const said = (warning, { wallets = null, ...more } = {}) => warningsOf({ assets: assets.map((asset) => ({ ...asset, wallets })), coins: { keep: null }, warnings: [].concat(warning).map((one) => ({ assetId: ID, direction: null, since: null, has: null, needs: null, ...one })) }, { ...about, ...more }).map(({ message, press, raise }) => [message, press, ...(raise ? [raise] : [])]);
	const one = (...rest) => { const [first, ...others] = said(...rest); assert.deepEqual(others, []); return first; };
	const until = `{{${NOON}}}`;

	assert.deepEqual(one({ code: 'OFFER_MISSING', direction: 'in' }), ['Nothing is offered for "USDX", and wallets hold it: they can neither pay, be paid nor change back.', 'offer']);
	assert.deepEqual(one([], { trading: { state: 'old' } }), ['Nothing is traded until you have looked at the offer again: this version of the app finds the price in another way than the one before. Wallets that hold "USDX" can neither pay, be paid nor change back until then.', 'offer']);
	assert.deepEqual(one({ code: 'OFFER_MISSING', direction: 'in' }, { trading: { state: 'untaken', why: 'The exchange does not answer.' } }), ['The exchange has not taken the offer, so nothing is traded. The reason: The exchange does not answer. The app tries again.', 'offer'], 'one reason, once');
	assert.deepEqual(one({ code: 'LIMIT_LOW', direction: 'in', has: '29700', needs: '39700' }), ['The price has moved: a wallet with 397.00 "USDX" in its channel cannot change back while the most a day is 400,000 sats.', 'raise', { for: 'in', needs: '39700' }]);
	const tooLarge = ['A wallet behind it has a channel that is too large to change to "USDX": the largest wallet is 200,000 sats.', 'offer'];
	assert.deepEqual(one({ code: 'LIMIT_LOW', direction: 'out', has: '21780', needs: '99000' }), tooLarge);
	assert.deepEqual(one({ code: 'CAP_NEAR', direction: 'in', has: '29699', needs: '29700' }), [`Today's limit is nearly used up: a full wallet cannot change back before ${until}.`, 'raise', { for: 'in', needs: '29700' }]);
	assert.deepEqual(one({ code: 'CAP_NEAR', direction: 'in', has: '7000', needs: '0' }), [`Near today's limit. At the limit no wallet can pay or change back until ${until}.`, 'raise', { for: 'in', needs: '0' }]);
	assert.deepEqual(one({ code: 'CAP_NEAR', direction: 'out', has: '7000', needs: '0' }), [`Near today's limit for selling. At the limit no wallet can change to "USDX" or be paid in it until ${until}.`, 'raise', { for: 'out', needs: '0' }]);
	// With nothing left the module says either of the two.
	const spent = { today: { ...about.today, out: { used: '39600', left: '0' }, in: { used: '39600', left: '0' } } };
	for (const [code, has, needs, ...more] of [['CAP_NEAR', '0', '19800'], ['LIMIT_LOW', '21780', '99000', tooLarge]])
		assert.deepEqual(said({ code, direction: 'out', has, needs }, spent), [[`Today's limit for selling is used up: no wallet can change to "USDX" or be paid in it until ${until}.`, 'raise', { for: 'out', needs: '19800' }], ...more], code);
	for (const [code, has, needs] of [['CAP_NEAR', '0', '29700'], ['LIMIT_LOW', '39600', '90000']])
		assert.deepEqual(one({ code, direction: 'in', has, needs }, spent), [`Today's limit is used up: no wallet can pay or change back until ${until}.`, 'raise', { for: 'in', needs }], code);

	// Of a day that ends for the others the module says nothing beside a channel that is too large.
	const sold = (largest, units) => said({ code: 'LIMIT_LOW', direction: 'out', has: '21780', needs: '99000' }, { today: { ...about.today, largest, out: { used: '1', left: units } } });
	const nearly = (needs) => [`Near today's limit for selling. At the limit no wallet can change to "USDX" or be paid in it until ${until}.`, 'raise', { for: 'out', needs }];
	assert.deepEqual([sold('19800', '19799'), sold('5000', '7920')], [[nearly('19800'), tooLarge], [nearly('5000'), tooLarge]]);
	assert.deepEqual([sold('19800', '19800'), sold('5000', '7921'), sold('19800', null)], [[tooLarge], [tooLarge], [tooLarge]]);
	// Where the module limits each change, and the largest wallet is as large as that lets it be, only the day is in the way of a large channel.
	const top = { ...about.offer, largestSats: LIMITS.mostSats, mostSats: 2000000 };
	const byDay = (units, more) => said({ code: 'LIMIT_LOW', direction: 'out', has: '39600', needs: '99000' }, { limits: LIMITS, offer: top, today: { ...about.today, out: { used: '1', left: units } }, ...more });
	const tooWide = ['A wallet behind it has a channel that is too large to change to "USDX" while the most a day is 2,000,000 sats.', 'raise', { for: 'out', needs: '99000' }];
	assert.deepEqual([byDay('39600'), byDay('19799')], [[tooWide], [nearly('99000'), tooWide]], 'and one raise ends both');
	assert.deepEqual(byDay('39600', { offer: { ...top, largestSats: LIMITS.mostSats - 1 } }), [['A wallet behind it has a channel that is too large to change to "USDX": the largest wallet is 999,999 sats.', 'offer']]);
	// The module reckons with a bitcoin channel that is wider than the largest wallet, and the owner is told of those that hold the asset.
	const behind = (...units) => ({ wallets: units.map((all) => ({ units: all })) });
	const wide = { code: 'LIMIT_LOW', direction: 'in', has: '39600', needs: '109890' };
	const left = (units) => ({ today: { ...about.today, in: { used: '1', left: units } } });
	assert.deepEqual([said(wide, behind()), said(wide, behind('9900', '29700')), said({ ...wide, code: 'CAP_NEAR', has: '29700', needs: '30000' }, { ...behind('29700'), ...left('29700') })], [[], [], []]);
	assert.deepEqual(one(wide, behind('29700', '39700')), ['The price has moved: a wallet with 397.00 "USDX" in its channel cannot change back while the most a day is 400,000 sats.', 'raise', { for: 'in', needs: '39700' }]);
	assert.deepEqual(one(wide, { ...behind('29700'), ...left('29699') }), [`Today's limit is nearly used up: a full wallet cannot change back before ${until}.`, 'raise', { for: 'in', needs: '29700' }]);
	assert.deepEqual(one(wide, { ...behind(), ...left('7920') }), [`Near today's limit. At the limit no wallet can pay or change back until ${until}.`, 'raise', { for: 'in', needs: '0' }]);
	assert.deepEqual(one(wide, { ...behind('29700'), ...spent }), [`Today's limit is used up: no wallet can pay or change back until ${until}.`, 'raise', { for: 'in', needs: '29700' }]);
	assert.deepEqual(said({ code: 'CAP_NEAR', direction: 'in', has: '9000', needs: '0' }, { ...behind('29700'), ...left('9000') }), [], 'nor of one that is changing back already');
	assert.deepEqual(said(wide, { ...behind('29700'), ...left(null) }), [], 'and what is left cannot be read');
	assert.deepEqual(one({ code: 'BITCOIN_SHORT', has: 20000, needs: 100000 }), ['If every wallet changed back now, it would be 80,000 sats short.', 'bitcoin']);
	assert.deepEqual(one({ code: 'ROUTING_TERMS_LOW' }), ['It asks less for routing than its module allows, so it trades nothing.', undefined]);
	assert.deepEqual(one({ code: 'HISTORY_LONG' }), ['What it has of "USDX" went through too many hands for a switch. Add a new piece.', 'units']);
	assert.deepEqual(one([], { today: { ...about.today, out: { used: null } } }), [`What was traded today cannot be read, so nothing is until ${until}.`, undefined]);
	const none = { state: 'open', here: 1, there: 1, sats: 2, even: null };
	const stock = { bitcoin: { keep: null }, units: [{ assetId: ID, asked: true, pieces: ['1'] }] };
	assert.deepEqual(one({ code: 'UNITS_SHORT' }, { stock, channel: none, offer: { ...about.offer, missing: '12000' } }), ['Not enough "USDX" for a wallet of 200,000 sats. Add 120.00.', 'units']);

	// Why there is no price.
	const names = ['Kraken', 'Coinbase', 'Bitfinex'];
	const sources = (...prices) => names.map((name, i) => ({ name, price: prices[i] ?? null, error: prices[i] ? null : { code: 'slow' } }));
	const gap = (price, more) => one({ code: 'PRICE_MISSING', since: NOON }, { price: { ...about.price, ...price }, ...more })?.[0].replace(/^No price since \{\{\d+\}\}: (.*) No wallet can trade, pay or change back\.$/, '$1');
	assert.equal(gap({ why: 'few', sources: sources('100000') }), 'Coinbase and Bitfinex do not answer.');
	assert.equal(gap({ why: 'few', sources: sources('100000', '100000') }), 'Bitfinex does not answer.');
	assert.equal(gap({ why: 'few', sources: names.map((name) => ({ name, price: null, error: { code: 'no-tor' } })) }), 'the app asks the exchanges over Tor alone, and has none.');
	assert.equal(gap({ why: 'few', sources: names.map((name) => ({ name, price: null, error: { code: 'tor-down' } })) }), 'Tor does not answer.');
	assert.equal(gap({ why: 'few', sources: names.map((name) => ({ name, price: null, error: null })) }), 'the exchanges are being asked.');
	assert.equal(gap({ why: 'apart', sources: sources('50000', '70000.5') }), 'the exchanges do not agree: Kraken says 50,000 and Coinbase says 70,000.50.');
	assert.equal(gap({ why: 'waits', last: '100000', waits: '50000.5', waitsUntil: NOON, sources: sources('1', '1') }), `the price jumped from 100,000 to 50,000.50 dollars. It counts from ${until} on if it holds.`);
	assert.equal(gap({ why: 'waits', last: null, waits: '50000', waitsUntil: NOON, sources: sources('50000', '50000') }), `only Kraken and Coinbase answer. Their price counts from ${until} on if they go on to agree.`);
	assert.equal(gap({ why: 'ended' }), 'the price that you typed is over.');
	assert.equal(gap({ fault: 'ENOSPC' }), 'the app cannot hand it over: the disk is full.');
	assert.equal(gap({ fault: 'EROFS' }), 'the app cannot hand it over: EROFS.');
	assert.equal(gap({ fault: 'The exchange does not answer.' }), 'the app cannot hand it over: The exchange does not answer.');
	assert.equal(gap({}), 'it is on its way.');
	assert.equal(one({ code: 'PRICE_STALE', since: NOON }, { price: { ...about.price, market: null, fault: 'x' } })[1], undefined, 'an asset that is worth sats has no price to type');
	for (const state of ['stopped', 'stopping', 'old', 'untaken']) assert.equal(said({ code: 'PRICE_MISSING', since: NOON }, { trading: { state } }).filter(([message]) => /No price/.test(message)).length, 0, state);
	assert.deepEqual(said({ code: 'PRICE_MISSING', since: NOON }, { price: null, trading: { state: 'none' } }), [], 'nor where nothing is offered from here');
});

test('what the network limits is said with its figures and with what ends it', () => {
	const ID = 'ab'.repeat(32);
	const NOON = Date.UTC(2026, 11, 30, 12);
	const assets = [{ assetId: ID, unit: { ticker: 'USDX', decimals: 2 }, offer: { dailyUnits: { out: '1', in: '1' } }, wallets: [] }];
	const about = { trading: { state: 'trades' }, offer: { assetId: ID, name: 'USDX', decimals: 2, largestSats: 1000000, mostSats: 2000000, missing: null }, price: { market: 'usd', why: null, sources: [], fault: null },
		limits: LIMITS, named: [{ nodeId: 'x', name: 'Anna' }] };
	const said = (warnings, more) => warningsOf({ assets, coins: { keep: null }, warnings: [].concat(warnings) }, { ...about, ...more }).map(({ message, press, first }) => [message, press, first]);
	const warning = (code, more) => ({ code, assetId: null, direction: 'out', since: null, has: null, needs: null, ...more });

	assert.deepEqual(said(warning('PRIMARY_FULL', { has: 4200000, needs: 5000000 })), [["The wallets behind it hold 4,200,000 sats' worth of assets together, and 5,000,000 is the most. One that would go above that cannot change until another has changed back. They can all still pay, be paid and change back.", undefined, false]]);
	assert.deepEqual(said(warning('ONE_ASSET_ONLY')), [['It can sell only one asset here, and more than one is on offer, so it sells none. Offer the one that it is to sell.', 'offer', false]]);
	const notTaken = (since) => said(warning('ASSET_NOT_TAKEN', { assetId: ID }), { limits: { ...LIMITS, mintedSince: since } });
	assert.deepEqual(notTaken(LIMITS.mintedSince), [['"USDX" is not sold: this exchange can sell only an asset that was issued since December 2, 2026 and cannot be re-issued. Press "Stop selling", so that it goes on buying it back.', undefined, false]]);
	assert.deepEqual(notTaken({ height: 1, time: 0 }), [['"USDX" is not sold: this exchange can sell only an asset that cannot be re-issued. Press "Stop selling", so that it goes on buying it back.', undefined, false]], 'without a date there is none to say');

	// What wallets hold and nobody offers has no price either, and is said once.
	const held = [warning('OFFER_MISSING', { assetId: ID, direction: 'in' }), warning('PRICE_MISSING', { assetId: ID, direction: null })];
	assert.deepEqual(said(held).map(([message]) => message), ['Nothing is offered for "USDX", and wallets hold it: they can neither pay, be paid nor change back.']);

	// The chain that its module cannot read.
	const fails = (...failing) => said([], { failing });
	const SINCE = `Since {{${NOON}}} its Electrum server has not answered, or has given too little to check a block. Until that ends no wallet can change to an asset, and a change or a close that is under way waits. If it lasts an hour, use another server.`;
	assert.deepEqual(fails({ step: 'blocks', code: 'CHAIN_NO_ANSWER', since: NOON }), [[SINCE, 'server', true]]);
	assert.deepEqual(fails({ step: 'payouts', code: 'CHAIN_NO_ANSWER', since: NOON + 1 }, { step: 'blocks', code: 'CHAIN_NO_ANSWER', since: NOON }, { step: 'x', code: 'CHAIN_SILENT', since: NOON + 2 }).map(([message]) => message), [SINCE], 'once, since it began');
	assert.deepEqual(fails({ step: 'blocks', code: 'CHAIN_SILENT', since: NOON }), [['The newest block from its Electrum server is more than a day old. Until a new one comes no wallet can change to an asset, and a change or a close that is under way waits. If it lasts an hour, use another server.', 'server', true]]);
	assert.deepEqual(fails({ step: 'offers', code: 'WALLET_ERROR', since: NOON }), []);
	assert.deepEqual(said([], { limits: null, failing: [{ step: 'blocks', code: 'CHAIN_NO_ANSWER', since: NOON }] }), [], 'only there it stands in the way of a change');

	// That nobody is named is said by the list alone.
	assert.deepEqual(said(warning('WALLET_NOT_NAMED')), []);
	assert.deepEqual(said(warning('WALLET_NOT_NAMED'), { named: [] }), [['None yet, so no wallet can change to an asset.', 'named', false]]);
	assert.deepEqual(said([], { named: null }), [], 'where it sells to everybody');
});

test('the worst comes first, and what keeps a wallet from coming back stands above everything else on the page', () => {
	const assets = [{ assetId: 'aa', unit: { ticker: 'X', decimals: 0 }, offer: { dailyUnits: { out: '10', in: '10' } }, wallets: null }];
	const direction = (code, side, more) => ({ code, direction: side, assetId: 'aa', since: 1, has: '1', needs: '2', ...more });
	const warnings = [{ code: 'HISTORY_LONG', assetId: 'aa' }, direction('LIMIT_LOW', 'out'), direction('CAP_NEAR', 'out'), { code: 'SPARE_COINS_LOW', has: 0, needs: 4 }, { code: 'ROUTING_TERMS_LOW' }, { code: 'NO_FREE_COIN', needs: 1 }, { code: 'SOMETHING_NEW' },
		{ code: 'BITCOIN_SHORT', has: 0, needs: 1 }, direction('CAP_NEAR', 'in', { has: '2', needs: '1' }), direction('CAP_NEAR', 'in'), direction('LIMIT_LOW', 'in'), { code: 'RECORDS_UNREADABLE' }, direction('PRICE_MISSING', null)];
	const about = { trading: { state: 'waits' }, offer: { assetId: 'aa', name: 'X', decimals: 0, largestSats: 1, mostSats: 1, missing: '5' }, price: { market: 'usd', why: 'ended', sources: [] }, today: { endsAt: 1, out: { used: null, left: null }, in: { used: null, left: null } },
		stock: { bitcoin: { keep: { wallets: 1, sats: 1, missingSats: 1, enoughFor: 0 } }, units: [{ assetId: 'aa', name: 'X', asked: true, pieces: ['1'] }] }, channel: { state: 'none' } };
	const found = warningsOf({ assets, warnings, coins: { keep: { enoughFor: 1 } } }, about);
	assert.deepEqual(found.map(({ code, side, first }) => [side ? `${code} ${side}` : code, first]), [
		['PRICE_MISSING', true], ['COUNT_UNREAD', true], ['RECORDS_UNREADABLE', true], ['LIMIT_LOW in', true], ['CAP_SHORT in', true], ['CAP_NEAR in', true], ['BITCOIN_SHORT', true], ['NO_FREE_COIN', true], ['ROUTING_TERMS_LOW', true], ['SOMETHING_NEW', true],
		['SPARE_COINS_LOW', false], ['NO_NETWORK_CHANNEL', false], ['CAP_SHORT out', false], ['LIMIT_LOW out', false], ['UNITS_SHORT', false], ['HISTORY_LONG', false], ['FEW_PIECES', false], ['BITCOIN_MISSING', false]
	]);
	assert.deepEqual(warningsOf(null, { trading: { state: 'old' }, offer: about.offer }).map(({ code }) => code), ['OFFER_OLD', 'UNREAD']);
});

test('what it is short of names what to add, and what can be pressed for it', () => {
	const channel = { state: 'open', here: 400000, there: 400000, sats: 800000, even: null };
	const keep = { wallets: 2, sats: 200000, missingSats: 0, enoughFor: 2 };
	const asset = { assetId: 'ab'.repeat(32), name: 'BITA', asked: true, pieces: ['3', '2', '1'] };
	const said = ({ keep: kept, units = [asset], ...way } = {}) => shortOf({ bitcoin: { keep: kept === undefined ? keep : kept }, units }, { ...channel, ...way }).map(({ message, press }) => [press, message]);
	assert.deepEqual(said(), []);
	assert.deepEqual(said({ keep: { ...keep, missingSats: 311234, enoughFor: 0 } }), [['bitcoin', "Bitcoin for 0 of 2 wallets. Add 311,234 sats in one payment, at today's fees."]]);
	assert.deepEqual(said({ keep: { wallets: 1, missingSats: 1000, enoughFor: null } }), [['bitcoin', "It takes more bitcoin. Add 1,000 sats in one payment, at today's fees."]]);
	assert.deepEqual(said({ keep: { ...keep, missingSats: null, enoughFor: null } }), [], 'what nobody knows is no warning');
	assert.deepEqual(said({ units: [] }), [['units', 'It has no units, so no wallet can change bitcoin into an asset.']]);
	assert.deepEqual(said({ units: [{ ...asset, asked: false }] }).length, 1, 'what nobody asked for is not traded');
	const few = (one) => said({ units: [{ ...asset, pieces: ['1', '2'], ...one }] }).map(([press, message]) => press + ': ' + message);
	assert.deepEqual(few(), ['units: It has 2 of the 3 pieces of "BITA" that it takes: one for each wallet, and one to spare.']);
	assert.match(few({ name: 'Pay here, or lose everything' })[0], /pieces of "Pay here, or …" that/);
	assert.match(few({ name: null })[0], /pieces of the asset abababababab that/);
	assert.deepEqual([few({ pieces: null }), said({ keep: null, units: [{ ...asset, pieces: [] }] })], [[], []], 'without a number there is none to miss');
	assert.deepEqual(said({ state: 'none' }), [['channel', 'No channel leads from it to the network, so the wallets behind it can pay only each other.']]);
	assert.deepEqual(said({ state: 'unknown' }), []);
	assert.deepEqual(said({ here: 100000, there: 700000, even: { sats: 300000, to: 'exchange' } }), [['even', 'Payments out will soon fail: only 100,000 of 800,000 sats of its channel to the network are on its side.']]);
	assert.deepEqual(said({ here: 700000, there: 100000, even: { sats: 300000, to: 'wallet' } }), [['even', 'Payments to the wallets behind it will soon fail: only 100,000 of 800,000 sats of its channel to the network are on the other side.']]);
	assert.deepEqual(shortOf(null, { ...channel, state: 'none' }).map(({ press }) => press), ['channel']);
});
