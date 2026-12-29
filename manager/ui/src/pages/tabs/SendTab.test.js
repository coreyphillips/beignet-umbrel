/**
 * Run with: npm test (from manager/ui).
 *
 * Both bugs found in review of the send form lived in this file, and the suite
 * was green throughout, because `node --test src/lib/*.test.js` cannot reach a
 * .jsx file. These two are the ones that broke, pinned where they broke:
 *
 *   1. the string handed to /send is the one the parser settled on, not the raw
 *      contents of the box
 *   2. what was read out of a pasted request survives the rewrite that reading
 *      it causes
 *
 * The daemon is a stub object, which is the whole of what the card needs: `api`
 * is already a prop, so nothing has to be intercepted to answer for it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { blur, click, focus, render, select, settle, type } from '../../../test/render.mjs';
import { ToastProvider } from '../../components/Toast.jsx';
import SendTab from './SendTab.jsx';

const ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

/** A daemon refusal, as api.js throws it: the daemon's message and code. */
function refused(message, code) {
	const e = new Error(message);
	e.code = code;
	return e;
}
const BALANCE = 4_000_000;
// Shape only: the card's parser checks that an offer looks like one, and the
// daemon is what actually reads it. An offer carries no checksum to satisfy.
const OFFER = `lno1${'qwerty0123456789'.repeat(6)}`;

/** A channel with enough outbound to make the Lightning rail available. */
const OPEN_CHANNEL = {
	channelId: 'c'.repeat(64),
	state: 'NORMAL',
	htlcUsable: true,
	localBalanceSats: 500_000
};

// The manager, which the card reaches through the module rather than a prop:
// the wallet list it offers as destinations, and the record a direct-funding
// fallback leaves behind.
const realFetch = globalThis.fetch;
let managerCalls = [];
test.beforeEach(() => {
	managerCalls = [];
	globalThis.fetch = async (url, init = {}) => {
		managerCalls.push({
			url: String(url),
			method: init.method || 'GET',
			body: init.body ? JSON.parse(init.body) : null
		});
		return { ok: true, status: 200, json: async () => ({ ok: true, result: init.method === 'POST' ? { persisted: true } : [] }) };
	};
});
test.afterEach(() => {
	globalThis.fetch = realFetch;
});

const recorded = () =>
	managerCalls.find((c) => c.method === 'POST' && c.url.endsWith('/direct-funding/fallbacks'));

/** A daemon that records what it was asked, and answers plausibly. */
function stubApi({ channels = [], decodedOffer, offerDecodeError, sendError } = {}) {
	const calls = [];
	return {
		calls,
		get: async (path) => {
			calls.push(['GET', path]);
			if (path === '/channels') return channels;
			if (path === '/fees/estimates') return { fast: 18, normal: 7, slow: 2 };
			if (path === '/utxos') return [];
			return null;
		},
		post: async (path, body) => {
			calls.push(['POST', path, body]);
			if (path === '/send' && sendError) throw new Error(sendError);
			if (path === '/tx/quote') {
				// Priced from what was asked: the fee follows the rate, and a max
				// quote answers with what a sweep at that rate would send.
				const rate = body.satsPerVbyte ?? 7;
				const quote = { satsPerVbyte: rate, feeSats: rate * 481, vsize: 481 };
				if (body.max) quote.maxSendSats = BALANCE - quote.feeSats;
				return quote;
			}
			if (path === '/send') return { txid: 'a'.repeat(64) };
			if (path === '/offer/decode') {
				if (offerDecodeError) {
					const e = new Error(offerDecodeError);
					e.code = 'INTERNAL_ERROR';
					throw e;
				}
				return decodedOffer ?? { offerId: 'f'.repeat(64), description: 'Donations' };
			}
			if (path === '/offer/pay') return { status: 'COMPLETED', feeSats: 3 };
			throw new Error(`unexpected POST ${path}`);
		}
	};
}

async function mountSend(api, { channelCount = 0, ...props } = {}) {
	return render(ToastProvider, {
		children: createElement(SendTab, {
			id: 'w1',
			api,
			info: { onchainBalanceSats: BALANCE, channelCount },
			rec: { network: 'mainnet' },
			tick: 0,
			bump: () => {},
			...props
		})
	});
}

test('the address posted to /send is the one the parser settled on', async () => {
	const api = stubApi();
	const view = await mountSend(api);
	const box = view.$('input[placeholder^="bc1"]');

	// Copied out of a sentence, so the full stop came along. The old form told
	// the user the punctuation "was dropped" and then posted the string with it
	// still attached, which the daemon refused as an invalid address.
	await type(box, `${ADDR}.`);
	await settle(50);
	assert.equal(box.value, ADDR, 'the box holds the address the parser settled on');
	assert.match(view.text(), /Punctuation around it was dropped/);

	await type(view.$('.amount-input'), '50000');
	await settle(400);

	const send = view.$$('button').find((b) => b.textContent.trim() === 'Send');
	assert.ok(send && !send.disabled, 'Send is live');
	await click(send);
	await settle(50);

	const posted = api.calls.find(([method, path]) => method === 'POST' && path === '/send');
	assert.ok(posted, '/send was called');
	assert.equal(posted[2].address, ADDR, 'and it was given the clean address');
	assert.equal(posted[2].amountSats, 50000);
	await view.unmount();
});

test('capitals off a QR code reach the daemon in lower case', async () => {
	const api = stubApi();
	const view = await mountSend(api);
	const box = view.$('input[placeholder^="bc1"]');
	await type(box, ADDR.toUpperCase());
	await settle(50);
	assert.equal(box.value, ADDR);
	assert.match(view.text(), /converted back to lower case/);
	await view.unmount();
});

test("a pasted request's warnings survive the rewrite that reading it causes", async () => {
	const api = stubApi();
	const view = await mountSend(api);
	const box = view.$('input[placeholder^="bc1"]');

	// An unescaped & truncates the message, so what is on screen is not what the
	// payee wrote. Setting the box to the bare address re-ran the parse against a
	// string with nothing left to report, and cleared the warning before the
	// browser painted it.
	await type(box, `bitcoin:${ADDR}?amount=0.00025&message=Coffee&cake`);
	await settle(50);
	assert.equal(box.value, ADDR);
	assert.match(view.text(), /the message may be cut short/);
	assert.match(view.text(), /asks for 25,000 sats/);
	await view.unmount();
});

test('a request asking for zero says why the amount box is empty', async () => {
	const api = stubApi();
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), `bitcoin:${ADDR}?amount=0&message=Tip`);
	await settle(50);
	assert.match(view.text(), /amount of zero, which means the payer chooses/);
	assert.equal(view.$('.amount-input').value, '', 'and nothing was filled in');
	await view.unmount();
});

test('pressing Max asks the wallet for the sweep, and the amount follows the fee rate', async () => {
	// Max stored an updater function as the mode itself after the form state was
	// lifted out of the card: a function is truthy, so the form entered max mode,
	// but JSON.stringify drops function values, so the quote never asked for the
	// sweep, the amount's ceiling collapsed to zero, and the slider, the field
	// and the Max button all went dead with no way back out.
	const api = stubApi();
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), ADDR);
	await settle(400);

	const maxBtn = view.$$('button').find((b) => b.textContent.trim() === 'Max');
	await click(maxBtn);

	// The sweep's own figure takes a round trip. Until it lands, the last
	// ceiling holds, so the field must not collapse into a disabled slider
	// under a disabled Max button, which is a form nothing can act on.
	assert.ok(!maxBtn.disabled, 'Max stays pressable while the quote is in flight');
	assert.ok(
		!view.$('input[aria-label="Amount (sats) slider"]').disabled,
		'and the slider stays live'
	);

	await settle(400);
	const quoted = api.calls.filter(([m, p]) => m === 'POST' && p === '/tx/quote').at(-1);
	assert.equal(quoted[2].max, true, 'the daemon was asked for the sweep');
	assert.equal(
		view.$('.amount-input').value,
		String(BALANCE - 7 * 481),
		'and its answer is the amount on screen'
	);

	// Raising the fee re-asks the question, and the amount gives way to the
	// new fee so the total never exceeds the balance.
	await type(view.$('input[aria-label="Fee rate (sat/vB) slider"]'), '18');
	await settle(400);
	assert.equal(
		view.$('.amount-input').value,
		String(BALANCE - 18 * 481),
		'the amount follows the fee rate'
	);
	await view.unmount();
});

test('max mode releases: the button toggles off, and the slider comes back down', async () => {
	const api = stubApi();
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), ADDR);
	await settle(400);

	const maxBtn = view.$$('button').find((b) => b.textContent.trim() === 'Max');
	await click(maxBtn);
	await settle(400);
	assert.equal(maxBtn.getAttribute('aria-pressed'), 'true', 'max mode is on');

	// Coming back down the slider is leaving max mode, at the number reached.
	await type(view.$('input[aria-label="Amount (sats) slider"]'), '250000');
	await settle(50);
	assert.equal(maxBtn.getAttribute('aria-pressed'), 'false', 'the slider hands max mode back');
	assert.equal(view.$('.amount-input').value, '250000', 'at the amount it was dragged to');

	// And the button itself is the other way out.
	await click(maxBtn);
	await settle(400);
	assert.equal(maxBtn.getAttribute('aria-pressed'), 'true');
	await click(maxBtn);
	await settle(50);
	assert.equal(maxBtn.getAttribute('aria-pressed'), 'false', 'pressing Max again turns it off');
	await view.unmount();
});

test('an offer pasted into the on-chain box is paid from the Lightning card', async () => {
	const api = stubApi({
		channels: [OPEN_CHANNEL],
		decodedOffer: { offerId: 'f'.repeat(64), description: 'Donations', amountSats: 21000 }
	});
	const view = await mountSend(api, { channelCount: 1 });
	await settle(50);

	// Off a QR code, in capitals. It used to be answered with a note sending the
	// payer to the Offers tab; it is moved to the rail that pays it instead.
	await type(view.$('input[placeholder^="bc1"]'), OFFER.toUpperCase());
	await settle(600);

	const ln = view.$('textarea[placeholder^="lnbc"]');
	assert.ok(ln, 'the Lightning card is showing');
	assert.equal(ln.value, OFFER, 'and holds the offer, folded back to lower case');
	assert.match(view.text(), /moved here from the on-chain form/);
	assert.match(view.text(), /Donations/, 'the decoded offer is on screen');

	// An offer is not a destination, so there is no route to price yet.
	assert.ok(
		!api.calls.some(([, path]) => path === '/payment/estimate'),
		'no estimate is asked for'
	);

	const payBtn = view.$$('button').find((b) => /^Pay\s/.test(b.textContent.trim()));
	assert.ok(payBtn && !payBtn.disabled, 'Pay is live');
	await click(payBtn);
	await settle(50);

	const posted = api.calls.find(([method, path]) => method === 'POST' && path === '/offer/pay');
	assert.ok(posted, '/offer/pay was called');
	assert.equal(posted[2].offer, OFFER, 'with the offer the parser settled on');
	await view.unmount();
});

test('an offer naming no amount asks for one, and it reaches the daemon', async () => {
	const api = stubApi({
		channels: [OPEN_CHANNEL],
		decodedOffer: { offerId: 'f'.repeat(64), description: 'Tips' }
	});
	const view = await mountSend(api, { channelCount: 1 });
	await settle(50);
	await type(view.$('input[placeholder^="bc1"]'), OFFER);
	await settle(600);

	assert.match(view.text(), /offer names no amount, so it is yours to choose/);
	await type(view.$('.amount-input'), '4200');
	await settle(100);

	const payBtn = view.$$('button').find((b) => b.textContent.trim() === 'Pay');
	assert.ok(payBtn && !payBtn.disabled, 'Pay is live once an amount is chosen');
	await click(payBtn);
	await settle(50);

	const posted = api.calls.find(([method, path]) => method === 'POST' && path === '/offer/pay');
	assert.ok(posted, '/offer/pay was called');
	assert.equal(posted[2].amountSats, 4200, 'with the amount the payer chose');
	await view.unmount();
});

test('a generic daemon fault is not rewritten into a complaint about the paste', async () => {
	// From beignet 0.8.1 a bad offer comes back as a typed 400 carrying the
	// parser's reason, so a bare "Internal server error" means what it says: a
	// real fault. Translating it into "check your offer" would send the payer to
	// inspect a string that was fine.
	const api = stubApi({
		channels: [OPEN_CHANNEL],
		offerDecodeError: 'Internal server error'
	});
	const view = await mountSend(api, { channelCount: 1 });
	await settle(50);
	await type(view.$('input[placeholder^="bc1"]'), OFFER);
	await settle(600);

	assert.match(view.text(), /internal server error/i, 'shown as the daemon gave it');
	assert.doesNotMatch(view.text(), /copied in full/i, 'and not blamed on the paste');
	await view.unmount();
});

test('a typed message from the daemon is passed through untouched', async () => {
	const api = stubApi({
		channels: [OPEN_CHANNEL],
		offerDecodeError: "BOLT 12 string has invalid character 'b'"
	});
	const view = await mountSend(api, { channelCount: 1 });
	await settle(50);
	await type(view.$('input[placeholder^="bc1"]'), OFFER);
	await settle(600);

	assert.match(view.text(), /invalid character/i, 'the daemon says it better than we could');
	await view.unmount();
});

test('a refusal is held while the field is still being typed into', async () => {
	const api = stubApi();
	const view = await mountSend(api);
	const box = view.$('input[placeholder^="bc1"]');
	await focus(box);
	// Half an address, with the caret still in it.
	await type(box, ADDR.slice(0, 20));
	await settle(400);
	assert.doesNotMatch(view.text(), /checksum|not a valid address/i, 'nothing red while typing');

	// Finished, and wrong: the last character was mistyped. Long enough is the
	// point, not perfect: the rule is that a refusal waits for a string that
	// could plausibly be complete.
	await type(box, `${ADDR.slice(0, -1)}5`);
	await settle(400);
	assert.match(view.text(), /checksum/, 'a complete string that cannot be read is refused');

	// And leaving the field says it at once, however short the string.
	await type(box, 'bc1qzz');
	await settle(50);
	assert.doesNotMatch(view.text(), /not a valid address|checksum/i);
	await blur(box);
	await settle(50);
	assert.match(view.text(), /address|payment/i, 'a finished string gets an answer');
	await view.unmount();
});

/* ---------------------------------------------------------- direct funding */

import { buildBip21 } from '../../lib/payment-uri.js';
import { encodeFundingEnvelope } from '../../lib/funding-envelope.js';

const REQUEST = encodeFundingEnvelope({ nodeId: '02' + 'ab'.repeat(32), expiresAt: Date.now() + 3_600_000, amountSats: 25_000 });

/** The plain stub plus the direct-funding route, answering as told. */
function stubFundingApi(sendAnswer, { sendError } = {}) {
	const api = stubApi({ sendError });
	const post = api.post;
	api.post = async (path, body) => {
		if (path === '/direct-funding/send') {
			api.calls.push(['POST', path, body]);
			if (sendAnswer instanceof Error) throw sendAnswer;
			return sendAnswer;
		}
		if (path === '/direct-funding/prepare') {
			api.calls.push(['POST', path, body]);
			return { requestId: 'r'.repeat(32), connection: 'connecting' };
		}
		return post(path, body);
	};
	return api;
}

const prepared = (api) => api.calls.filter(([m, p]) => m === 'POST' && p === '/direct-funding/prepare');

const sendButton = (view) => view.$$('button').find((b) => /^(Send|Send max|Pay as direct funding)$/.test(b.textContent.trim()));

test('a request carrying a direct-funding request offers to pay it that way, and posts the envelope', async () => {
	const api = stubFundingApi({ status: 'MEMPOOL_SEEN', fundingTxid: 'f'.repeat(64), attested: true, receiptPreimageHex: 'b'.repeat(64) });
	const view = await mountSend(api);
	const box = view.$('input[placeholder^="bc1"]');
	await type(box, buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	assert.equal(box.value, ADDR);
	assert.match(view.text(), /asks for 25,000 sats/, 'the request\'s own amount fills in');
	assert.match(view.text(), /This request comes from a beignet wallet/);
	assert.equal(sendButton(view).textContent.trim(), 'Pay as direct funding');
	await click(sendButton(view));
	await settle(50);
	const sent = api.calls.find(([m, p]) => m === 'POST' && p === '/direct-funding/send');
	assert.deepEqual(sent[2], { request: REQUEST, amountSats: 25_000, feeHeadroomSats: 1000 });
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/send'), false);
	assert.match(view.text(), /signed a receipt/);
	assert.match(view.text(), /Receipt: b{64}/);
	await view.unmount();
});

test('a pasted request has the daemon start dialing the recipient before Send, once, and not when direct funding is declined', async () => {
	const api = stubFundingApi({ status: 'MEMPOOL_SEEN', fundingTxid: 'f'.repeat(64) });
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	assert.deepEqual(prepared(api).map(([, , body]) => body), [{ request: REQUEST }], 'the dial starts on paste');
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/direct-funding/send'), false, 'nothing is sent');
	// Declining direct funding asks for nothing more; taking it back asks again.
	await click(view.$('input[type="checkbox"]'));
	await settle(50);
	assert.equal(prepared(api).length, 1);
	await click(view.$('input[type="checkbox"]'));
	await settle(50);
	assert.equal(prepared(api).length, 2);
	await view.unmount();
});

test('a direct funding shows its steps on the card, for the request it paid (umbrel #147)', async () => {
	const T0 = Date.now() - 80_000;
	const listing = globalThis.fetch;
	globalThis.fetch = async (url, init = {}) => {
		if (!String(url).includes('/direct-funding/steps')) return listing(url, init);
		managerCalls.push({ url: String(url), method: 'GET', body: null });
		const steps = [
			{ timestamp: T0, action: 'df_send_started', data: {} },
			{ timestamp: T0 + 30_000, action: 'df_lane_skipped', data: { transportType: 2, reason: 'lane_not_established' } },
			{ timestamp: T0 + 71_500, action: 'df_send_committed', data: {} },
			{ timestamp: T0 + 73_800, action: 'df_send_completed', data: {} }
		];
		return { ok: true, status: 200, json: async () => ({ ok: true, result: steps }) };
	};
	const api = stubFundingApi({ status: 'MEMPOOL_SEEN', fundingTxid: 'f'.repeat(64), attested: true });
	const view = await mountSend(api);
	try {
		await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
		await settle(400);
		await click(sendButton(view));
		await settle(50);
		const asked = managerCalls.find((c) => c.url.includes('/direct-funding/steps'));
		assert.match(asked.url, /^\/api\/wallets\/w1\/direct-funding\/steps\?requestId=[0-9a-f]{32}$/);
		assert.deepEqual(
			view.$$('ol[aria-label="Direct funding steps"] li').map((li) => li.textContent.replace(/^.*? s /, '')),
			['Offer sent', 'Route skipped: onion message (could not connect)', 'Recipient accepted, funding signed', 'Receipt received']
		);
		assert.match(view.text(), /\+71\.5 s Recipient accepted/);
	} finally {
		await view.unmount();
	}
});

test('declining direct funding pays the address plainly, and Max turns it off', async () => {
	const api = stubFundingApi({ status: 'MEMPOOL_SEEN' });
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(view.$('input[type="checkbox"]'));
	assert.equal(sendButton(view).textContent.trim(), 'Send');
	await click(sendButton(view));
	await settle(50);
	assert.ok(api.calls.some(([m, p]) => m === 'POST' && p === '/send'));
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/direct-funding/send'), false);
	await view.unmount();
});

test('a declined Iroh request requires an explicit switch to payment by address', async () => {
	const source = Buffer.from(REQUEST, 'base64url');
	const descriptor = Buffer.concat([Buffer.from([6, 0, 34]), source.subarray(49, 82), Buffer.from([0])]);
	const funding = Buffer.concat([source.subarray(0, -66), Buffer.from([1]), descriptor, source.subarray(-65)]).toString('base64url');
	const api = stubFundingApi(refused('no route', 'NO_TRANSPORT'));
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding }));
	await settle(400);
	assert.match(view.text(), /Iroh funding/);
	await click(sendButton(view));
	await settle(50);
	assert.ok(api.calls.some(([m, p]) => m === 'POST' && p === '/direct-funding/send'));
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/send'), false);
	assert.equal(sendButton(view).textContent.trim(), 'Pay as direct funding');
	await view.unmount();
});

test('a rejected direct funding falls back to the plain send; a signed one never does', async () => {
	const rejected = stubFundingApi(refused('request expired', 'EXPIRED'));
	let view = await mountSend(rejected);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(sendButton(view));
	await settle(50);
	assert.ok(rejected.calls.some(([m, p]) => m === 'POST' && p === '/send'), 'the plain payment followed the rejection');
	assert.match(view.text(), /Direct funding not taken \(request expired\)/);
	await view.unmount();

	const signed = stubFundingApi({ status: 'SIGNED_PENDING', spentTxid: 'a'.repeat(64) });
	view = await mountSend(signed);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(sendButton(view));
	await settle(50);
	assert.equal(signed.calls.some(([m, p]) => m === 'POST' && p === '/send'), false, 'the witness is out: a plain send would pay twice');
	assert.match(view.text(), /signed and on its way/);
	await view.unmount();
});

test('a lost answer is asked for again, never paid to the address while unknown (umbrel #140)', async () => {
	const api = stubApi();
	const post = api.post;
	const keys = [];
	let asked = 0;
	api.post = async (path, body, opts) => {
		if (path === '/direct-funding/send') {
			api.calls.push(['POST', path, body]);
			keys.push(opts?.headers?.['X-Idempotency-Key']);
			// The mobile browser dropped the first request while the daemon kept
			// offering; asking again joins that exchange and gets its answer.
			if (++asked === 1) throw new TypeError('Failed to fetch');
			return { status: 'SIGNED_PENDING', spentTxid: 'a'.repeat(64) };
		}
		return post(path, body);
	};
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(sendButton(view));
	await settle(50);
	assert.equal(asked, 1);
	assert.match(view.text(), /did not arrive \(failed to fetch\).*Asking again/);
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/send'), false, 'a lost answer is not a refusal');
	assert.equal(recorded(), undefined, 'nothing is recorded as a fallback while the outcome is unknown');

	await settle(1100);
	assert.equal(asked, 2, 'the same funding was asked for again');
	const sends = api.calls.filter(([m, p]) => m === 'POST' && p === '/direct-funding/send');
	assert.deepEqual(sends[1][2], sends[0][2], 'with the same body');
	assert.match(keys[0], /^[0-9a-f]{32}$/);
	assert.equal(keys[1], keys[0], 'and the same idempotency key');
	assert.equal(api.calls.some(([m, p]) => m === 'POST' && p === '/send'), false);
	assert.match(view.text(), /signed and on its way/);
	assert.doesNotMatch(view.text(), /did not arrive/);
	assert.equal(recorded(), undefined);
	await view.unmount();
});

test('a fallback is recorded against the payment it became, and outlives the toast', async () => {
	const api = stubFundingApi(refused('request expired', 'EXPIRED'));
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(sendButton(view));
	await settle(50);

	const note = recorded();
	assert.ok(note, 'the reason went somewhere durable');
	assert.equal(note.url, '/api/wallets/w1/direct-funding/fallbacks');
	assert.equal(note.body.reason, 'request expired');
	// The join to the row an operator goes back to. Without it this is an
	// ordinary send in every respect, which is the whole complaint.
	assert.equal(note.body.txid, 'a'.repeat(64));
	assert.equal(note.body.address, ADDR);
	assert.equal(note.body.amountSats, 25_000);
	assert.equal(note.body.nodeId, '02' + 'ab'.repeat(32));
	assert.match(note.body.requestId, /^[0-9a-f]{32}$/);
	assert.match(view.text(), /That did not happen \(request expired\)/, 'and it is still on the card');
	await view.unmount();
});

test('the reason is kept even when the plain payment fails too, with no transaction to attach it to', async () => {
	const api = stubFundingApi(refused('request expired', 'EXPIRED'), { sendError: 'Insufficient funds' });
	const view = await mountSend(api);
	await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
	await settle(400);
	await click(sendButton(view));
	await settle(50);

	const note = recorded();
	assert.equal(note.body.reason, 'request expired');
	assert.equal(note.body.txid, null);
	assert.equal(note.body.error, 'Insufficient funds');
	assert.match(view.text(), /ordinary payment also failed \(insufficient funds\)/);
	assert.doesNotMatch(view.text(), /went out as an ordinary payment/);
	await view.unmount();
});

test('a lightning-first wallet opens on Lightning and pays addresses from its channel', async () => {
	const api = stubApi({ channels: [{ ...OPEN_CHANNEL, peerPubkey: '03' + '22'.repeat(32) }] });
	const view = await render(ToastProvider, {
		children: createElement(SendTab, {
			id: 'w1',
			api,
			info: { onchainBalanceSats: 0, channelCount: 1 },
			rec: { id: 'w1', network: 'mainnet', lfbw: { enabled: true, primaryPubkey: '03' + '22'.repeat(32), setup: 'ready' } },
			tick: 0,
			bump: () => {}
		})
	});
	await settle(50);
	const pills = view.$$('.pill').map((b) => b.textContent.trim());
	assert.ok(pills.includes('Bitcoin address'), pills.join(','));
	assert.equal(pills.includes('Keysend'), false, 'keysend belongs to the Advanced view');
	assert.ok(view.$$('.pill').find((b) => b.textContent.trim() === 'Lightning').className.includes('active'), 'opens on Lightning');
	await view.unmount();
});

// A BOLT11 spec vector (no amount in the hrp; the daemon's decode names it).
const SPEC_INVOICE =
	'lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql';
const LFBW_PK = '03' + '22'.repeat(32);

/** A lightning-first wallet's daemon: a home channel, and funds on the way. */
function stubLfbwApi({ amountSats, utxos = [], balance, liquidity } = {}) {
	const calls = [];
	const home = { ...OPEN_CHANNEL, peerPubkey: LFBW_PK, localBalanceSats: 100_000, remoteBalanceSats: 400_000 };
	return {
		calls,
		get: async (path) => {
			calls.push(['GET', path]);
			if (path === '/channels') return [home];
			if (path === '/balance') return balance ?? { onchain: 100_000, lightning: 100_000, total: 200_000, splicingSats: 0 };
			if (path === '/liquidity') return liquidity ?? { sendableSats: 100_000, totalLocalBalanceSats: 100_000 };
			if (path === '/utxos') return utxos;
			if (path === '/fees/estimates') return { fast: 18, normal: 7, slow: 2 };
			return null;
		},
		post: async (path, body) => {
			calls.push(['POST', path, body]);
			if (path === '/invoice/decode') {
				return { amountSats, payeeNodeKey: '02' + 'ab'.repeat(32), description: 'Rent', timestamp: Math.floor(Date.now() / 1000), expiry: 3600, warnings: [] };
			}
			if (path === '/payment/estimate') return { estimatedFeeSats: 3, successProbabilityPct: 90, hopCount: 2 };
			if (path === '/invoice/pay-safe') return { status: 'COMPLETED', feeSats: 3 };
			return null;
		}
	};
}

async function mountLfbwSend(api) {
	const view = await render(ToastProvider, {
		children: createElement(SendTab, {
			id: 'w1',
			api,
			info: { onchainBalanceSats: 100_000, channelCount: 1 },
			rec: { id: 'w1', network: 'mainnet', lfbw: { enabled: true, primaryPubkey: LFBW_PK, setup: 'ready' } },
			tick: 0,
			bump: () => {}
		})
	});
	await settle(50);
	return view;
}

test('a lightning-first wallet says what is arriving when an invoice exceeds Can send but not Total, and keeps it', async () => {
	const api = stubLfbwApi({ amountSats: 150_000, utxos: [{ txid: 'a'.repeat(64), vout: 0, valueSats: 100_000, height: 908_000 }] });
	const view = await mountLfbwSend(api);
	try {
		const box = view.$('textarea[placeholder^="lnbc"]');
		await type(box, SPEC_INVOICE);
		await settle(600);
		const note = view.$('[data-testid="arriving-funds"]');
		assert.ok(note, 'the arriving note is on screen');
		assert.match(note.textContent, /50,000 sats more than you can send right now/);
		assert.match(note.textContent, /100,000 sats are moving into your channel, about one block from now/);
		assert.equal(view.$('textarea[placeholder^="lnbc"]').value, SPEC_INVOICE, 'the invoice stays in the box');
		const pay = view.$$('button').find((b) => /^Pay/.test(b.textContent.trim()));
		assert.equal(pay.disabled, true, 'nothing is attempted against funds that are not there yet');
		assert.equal(view.$('[data-testid="over-total"]'), null);
	} finally {
		await view.unmount();
	}
});

test('a lightning-first wallet refuses an invoice above Total outright', async () => {
	const api = stubLfbwApi({ amountSats: 250_000 });
	const view = await mountLfbwSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await settle(600);
		assert.equal(view.$('[data-testid="arriving-funds"]'), null);
		const over = view.$('[data-testid="over-total"]');
		assert.ok(over);
		assert.match(over.textContent, /more than this wallet holds in total/);
		assert.equal(view.$$('button').find((b) => /^Pay/.test(b.textContent.trim())).disabled, true);
	} finally {
		await view.unmount();
	}
});

test('a lightning-first wallet pays an invoice within Can send without a note', async () => {
	const api = stubLfbwApi({ amountSats: 50_000 });
	const view = await mountLfbwSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await settle(600);
		assert.equal(view.$('[data-testid="arriving-funds"]'), null);
		assert.equal(view.$('[data-testid="over-total"]'), null);
		assert.equal(view.$$('button').find((b) => /^Pay/.test(b.textContent.trim())).disabled, false);
	} finally {
		await view.unmount();
	}
});

for (const failure of ['offline', 'memory-only']) {
	test(`an unsuccessful ${failure} fallback record does not hide or repeat a successful payment`, async () => {
		const fetch = globalThis.fetch;
		globalThis.fetch = async (url, init = {}) => {
			if (init.method === 'POST' && String(url).endsWith('/direct-funding/fallbacks')) {
				if (failure === 'offline') throw new Error('offline');
				return { ok: true, status: 200, json: async () => ({ ok: true, result: { persisted: false } }) };
			}
			return fetch(url, init);
		};
		const api = stubFundingApi(refused('request expired', 'EXPIRED'));
		const view = await mountSend(api);
		try {
			await type(view.$('input[placeholder^="bc1"]'), buildBip21({ address: ADDR, funding: REQUEST }));
			await settle(400);
			await click(sendButton(view));
			await settle(50);
			assert.match(view.text(), /Broadcast:/);
			assert.match(view.text(), /fallback reason could not be saved/);
			assert.match(view.text(), /request expired/);
			assert.equal(api.calls.filter(([m, p]) => m === 'POST' && p === '/send').length, 1);
		} finally {
			await view.unmount();
		}
	});
}

// ── A payment the daemon cannot price ────────────────────────────────────
//
// The field case: a wallet with 96,713 sats over two channels could not pay
// 50,000, because the invoice was reachable only through the peer it held
// 10,033 with, and the other channel led to a node with no way onward. The
// daemon said NO_ROUTE and the card said nothing.

const HUB = '025501f56b72e7b999443b836ae1bff4c6fff514943d3f6677302a9189949bd99c';
const DEAD_END = '031c4ec487a36eed013f62d6cf7c43fbedc1615c39b7351853994afb36c529b394';
const PHONE = '030c3d68347ea93d924b68a1cc207e02fd10d1def79c3e12b515cf37d1d2118b57';
// "Please send $3 for a cup of coffee to the same peer, within one minute":
// the second BOLT11 spec vector, a different invoice for the same box.
const COFFEE_INVOICE =
	'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh';

const FIELD_CHANNELS = [
	{ ...OPEN_CHANNEL, channelId: 'a'.repeat(64), peerPubkey: HUB, localBalanceSats: 10_033, remoteBalanceSats: 105_000, capacitySats: 115_033, isPrivate: true },
	{ ...OPEN_CHANNEL, channelId: 'b'.repeat(64), peerPubkey: DEAD_END, localBalanceSats: 86_680, remoteBalanceSats: 5_000, capacitySats: 91_680, isPrivate: false }
];
const FIELD_GRAPH = { [HUB]: { alias: 'Powdered Sugar', channelCount: 1 }, [DEAD_END]: { channelCount: 1 }, [PHONE]: null };
const NO_ROUTE = () => refused('Unable to estimate payment (no route or invalid invoice)', 'NO_ROUTE');
const GOOD_ESTIMATE = { estimatedFeeSats: 3, successProbabilityPct: 90, hopCount: 2 };

/** What the daemon decodes the field invoice to: 50,000 sats, hinted through the hub. */
const fieldDecoded = (amountSats = 50_000) => ({
	amountSats,
	payeeNodeKey: PHONE,
	description: '',
	timestamp: Math.floor(Date.now() / 1000),
	expiry: 3600,
	routingHints: [[{ pubkey: HUB, shortChannelId: 'f1e3ec71b6c0e830', feeBaseMsat: 1000, feeProportionalMillionths: 1, cltvExpiryDelta: 40 }]]
});

/**
 * A daemon that prices, or refuses to price, a payment. `estimate` and
 * `decoded` may be functions of the invoice, for a test that changes it.
 */
function stubRouteApi({ estimate = NO_ROUTE(), decoded = fieldDecoded(), channels = FIELD_CHANNELS, liquidity, peers, graph = FIELD_GRAPH, graphInfo, paySafe } = {}) {
	const calls = [];
	const answer = (value, bolt11) => (typeof value === 'function' ? value(bolt11) : value);
	return {
		calls,
		get: async (path) => {
			calls.push(['GET', path]);
			if (path === '/channels') return channels;
			if (path === '/liquidity') return liquidity ?? { sendableSats: 94_191, reserveSats: 2_522, totalLocalBalanceSats: 96_713 };
			if (path === '/peers') return peers ?? [{ pubkey: HUB, state: 'ready' }, { pubkey: DEAD_END, state: 'ready' }];
			if (path === '/graph/info') return graphInfo ?? { nodeCount: 10_388, channelCount: 35_399 };
			if (path.startsWith('/graph/node?pubkey=')) {
				const node = graph[path.slice('/graph/node?pubkey='.length)];
				if (node == null) throw refused('Node not found in graph', 'NOT_FOUND');
				return node;
			}
			if (path === '/fees/estimates') return { fast: 18, normal: 7, slow: 2 };
			if (path === '/utxos') return [];
			return null;
		},
		post: async (path, body) => {
			calls.push(['POST', path, body]);
			if (path === '/invoice/decode') return answer(decoded, body.bolt11);
			if (path === '/payment/estimate') {
				const e = answer(estimate, body.bolt11);
				if (e instanceof Error) throw e;
				return e;
			}
			if (path === '/invoice/pay-safe') return paySafe ?? { status: 'COMPLETED', feeSats: 1 };
			return null;
		}
	};
}

/** A plain wallet with two channels, opened on its Lightning rail. */
async function mountRouteSend(api) {
	const view = await render(ToastProvider, {
		children: createElement(SendTab, {
			id: 'w1',
			api,
			info: { onchainBalanceSats: 0, channelCount: 2 },
			rec: { id: 'w1', network: 'mainnet' },
			tick: 0,
			bump: () => {}
		})
	});
	await settle(50);
	await click(view.$$('.pill').find((b) => b.textContent.trim() === 'Lightning'));
	await settle(50);
	return view;
}

const payButton = (view) => view.$$('button').find((b) => /^Pay/.test(b.textContent.trim()));
// The decode and the estimate each debounce 300 ms, and a state update lands
// only when its act() ends, so one long settle leaves the estimate's timer
// unstarted. Two settles let the decode commit first.
const priced = async () => {
	await settle(350);
	await settle(450);
};
const gets = (api, path) => api.calls.filter(([method, p]) => method === 'GET' && p === path).length;

test('a NO_ROUTE estimate says which node the invoice needs and what sits on the channel with it', async () => {
	const api = stubRouteApi();
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		const note = view.$('[data-testid="no-route"]');
		assert.ok(note, 'the reason is on screen');
		assert.match(note.textContent, /No route found for 50,000 sats/);
		assert.match(note.textContent, /through Powdered Sugar \(025501…9bd99c\), and this wallet holds 10,033 sats on its channel with that node/);
		assert.match(note.textContent, /The other 86,680 sats sit on a channel with 031c4e…29b394/);
		assert.match(note.textContent, /whose only public channel in the map is this one/);
		assert.ok(note.querySelector('.help-btn'), 'the remedy sits behind the "?"');
		assert.equal(payButton(view).disabled, false, 'Pay stays available: the daemon may still split the payment');
		assert.equal(gets(api, '/liquidity'), 1);
		assert.equal(gets(api, '/peers'), 1);
		assert.equal(gets(api, '/graph/info'), 1);
		assert.equal(gets(api, `/graph/node?pubkey=${HUB}`), 1);
		assert.equal(gets(api, `/graph/node?pubkey=${DEAD_END}`), 1);
		assert.doesNotMatch(view.text(), /Estimate/, 'no estimate row for a payment that has none');
	} finally {
		await view.unmount();
	}
});

test('too little to send at all holds Pay', async () => {
	const api = stubRouteApi({ liquidity: { sendableSats: 40_000, reserveSats: 2_522, totalLocalBalanceSats: 42_522 } });
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		const note = view.$('[data-testid="no-route"]');
		assert.ok(note);
		assert.match(note.textContent, /can send up to 40,000 sats over Lightning right now/);
		assert.equal(note.querySelector('.help-btn'), null, 'nothing to move onto one channel here');
		assert.equal(payButton(view).disabled, true);
	} finally {
		await view.unmount();
	}
});

test('a priced payment shows its estimate and asks the wallet nothing more', async () => {
	const api = stubRouteApi({ estimate: GOOD_ESTIMATE });
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		assert.match(view.text(), /Estimate/);
		assert.equal(view.$('[data-testid="no-route"]'), null);
		assert.equal(gets(api, '/liquidity'), 0, 'the facts are read only once an estimate has failed');
		assert.equal(payButton(view).disabled, false);
	} finally {
		await view.unmount();
	}
});

test('the reason leaves with the invoice it was about', async () => {
	const api = stubRouteApi({
		estimate: (bolt11) => (bolt11 === SPEC_INVOICE ? NO_ROUTE() : GOOD_ESTIMATE),
		// The second asks for less than the channels hold, so it prices: one
		// above what they can send is refused before any estimate is shown.
		decoded: (bolt11) => (bolt11 === SPEC_INVOICE ? fieldDecoded() : fieldDecoded(25_000))
	});
	const view = await mountRouteSend(api);
	try {
		const box = view.$('textarea[placeholder^="lnbc"]');
		await type(box, SPEC_INVOICE);
		await priced();
		assert.ok(view.$('[data-testid="no-route"]'), 'the reason is on screen for the first invoice');
		await type(box, COFFEE_INVOICE);
		await settle(50);
		assert.equal(view.$('[data-testid="no-route"]'), null, 'gone the moment the invoice changed');
		await priced();
		assert.equal(view.$('[data-testid="no-route"]'), null, 'and not back for an invoice that prices');
		assert.match(view.text(), /Estimate/);
	} finally {
		await view.unmount();
	}
});

test('a payment that finds no route after an estimate that did gets the same reading', async () => {
	const api = stubRouteApi({
		estimate: GOOD_ESTIMATE,
		paySafe: { paymentHash: 'e'.repeat(64), status: 'FAILED', failureDescription: '[NO_ROUTE] No route found to destination' }
	});
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		assert.equal(view.$('[data-testid="no-route"]'), null);
		await click(payButton(view));
		await settle(100);
		assert.match(view.text(), /Payment FAILED/);
		assert.match(view.text(), /\[NO_ROUTE\] No route found to destination/, "the daemon's own line stays as the record");
		const note = view.$('[data-testid="no-route"]');
		assert.ok(note, 'and the reason appears above the button');
		assert.match(note.textContent, /Powdered Sugar/);
	} finally {
		await view.unmount();
	}
});

// Pinned from the field: 20,000 sats on one channel with the hub, an invoice
// naming no amount, and Max filled in 20,000. The channel refused it locally
// as "Insufficient balance for HTLC": the reserve cannot leave, and Max had
// summed the raw local balance instead of what the channel can send.
const RESERVED_CHANNEL = {
	...OPEN_CHANNEL,
	channelId: 'a'.repeat(64),
	peerPubkey: HUB,
	localBalanceSats: 20_000,
	maxSendableSats: 19_646,
	remoteBalanceSats: 15_400,
	capacitySats: 35_400
};
const reservedApi = () =>
	stubRouteApi({
		channels: [RESERVED_CHANNEL],
		decoded: () => ({ ...fieldDecoded(), payeeNodeKey: HUB, amountSats: null }),
		estimate: { estimatedFeeSats: 0, successProbabilityPct: 95, hopCount: 1 }
	});

test('Max on an amountless invoice stops at what the channel can send, not its balance', async () => {
	const view = await mountRouteSend(reservedApi());
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		assert.match(view.text(), /up to the 19,646 sats your channels can send right now/);
		await click(view.$$('button').find((b) => b.textContent.trim() === 'Max'));
		await settle(50);
		assert.equal(view.$('.amount-input').value, '19646', 'Max is the channel ceiling');
		assert.equal(view.$('[data-testid="over-sendable"]'), null, 'and Max itself is never refused');
		assert.ok(!payButton(view).disabled, 'so Pay stays live');
	} finally {
		await view.unmount();
	}
});

test('an amount above what the channels can send is refused before Pay, with the reason', async () => {
	const api = reservedApi();
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		await type(view.$('.amount-input'), '20000');
		await settle(50);
		const note = view.$('[data-testid="over-sendable"]');
		assert.ok(note, 'the over-sendable note shows');
		assert.match(note.textContent, /can send up to 19,646 sats over Lightning right now/);
		assert.match(note.textContent, /channel\s+reserve/);
		assert.ok(payButton(view).disabled, 'and Pay is held back rather than left to fail');
		await click(payButton(view));
		await settle(50);
		assert.equal(
			api.calls.find(([method, path]) => method === 'POST' && path === '/invoice/pay-safe'),
			undefined,
			'nothing reaches the daemon'
		);
	} finally {
		await view.unmount();
	}
});

// The field channel exactly: the hub opened 2,006,977 sats, the wallet holds
// 20,000 of it, and the 1% reserve is 20,069, so nothing can leave at all.
// The daemon still estimated 95% over one hop (its router planned over the
// channel's public gossip copy), and the payment died in addHtlc.
const FIELD_RESERVE_CHANNEL = {
	...OPEN_CHANNEL,
	channelId: '7a242db2e140be5779f2ec08c3743a9c335c639a948f658778d4cf34c123bf16',
	peerPubkey: HUB,
	localBalanceSats: 20_000,
	maxSendableSats: 0,
	localReserveWaived: false,
	isOpener: false,
	localReserveSats: 20_069,
	remoteBalanceSats: 1_986_977,
	capacitySats: 2_006_977
};

test('a balance still filling the channel reserve says so, and the estimate that disagrees is left out', async () => {
	const api = stubRouteApi({
		channels: [FIELD_RESERVE_CHANNEL],
		decoded: () => ({ ...fieldDecoded(), payeeNodeKey: HUB, amountSats: null }),
		estimate: { estimatedFeeSats: 0, successProbabilityPct: 95, hopCount: 1 }
	});
	const view = await mountRouteSend(api);
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), SPEC_INVOICE);
		await priced();
		await type(view.$('.amount-input'), '20000');
		await priced();
		const note = view.$('[data-testid="over-sendable"]');
		assert.ok(note, 'the card refuses the amount');
		assert.match(note.textContent, /Nothing can be sent over Lightning yet/);
		assert.match(note.textContent, /20,000 sats\) is\s+still below the channel reserve \(20,069 sats\)/);
		assert.doesNotMatch(view.text(), /95% success/, 'no estimate contradicting it');
		assert.ok(payButton(view).disabled, 'and Pay is held back');
	} finally {
		await view.unmount();
	}
});

// The send flow, smoothed: the on-chain card opens on its destination alone,
// the Lightning card offers the other wallets here as destinations, and a
// unified request pasted into the Lightning box is paid over Lightning.

const amountlessDecoded = () => ({ ...fieldDecoded(), amountSats: null });

/** The manager, answering with sibling wallets and a sibling's invoice. */
function withSiblings({ invoiceError } = {}) {
	globalThis.fetch = async (url, init = {}) => {
		const path = String(url);
		const method = init.method || 'GET';
		managerCalls.push({ url: path, method, body: init.body ? JSON.parse(init.body) : null });
		const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
		if (path === '/api/wallets') {
			return ok([
				{ id: 'w1', name: 'Spending', network: 'mainnet', status: 'running' },
				{ id: 'w2', name: 'Savings', network: 'mainnet', status: 'running' },
				{ id: 'w3', name: 'Cold', network: 'mainnet', status: 'running', onchainOnly: true },
				{ id: 'w4', name: 'Test', network: 'testnet', status: 'running' }
			]);
		}
		if (path === '/wallets/w2/api/invoice/create') {
			if (invoiceError) return { ok: false, status: 500, json: async () => ({ ok: false, error: { message: invoiceError } }) };
			return ok({ bolt11: SPEC_INVOICE, paymentHash: 'e'.repeat(64) });
		}
		return ok(method === 'POST' ? { persisted: true } : []);
	};
}

test('the on-chain card opens on the destination alone, and grows the rest once one is read', async () => {
	const view = await mountSend(stubApi());
	try {
		const box = view.$('input[placeholder^="bc1"]');
		const sendBtn = () => view.$$('button').find((b) => b.textContent.trim() === 'Send');
		assert.equal(view.$('.amount-input'), null, 'no amount before a destination');
		assert.doesNotMatch(view.text(), /Fee rate/);
		assert.equal(sendBtn(), undefined, 'no Send before a destination');

		await type(box, ADDR);
		await settle(50);
		assert.ok(view.$('.amount-input'), 'the amount appears once an address is read');
		assert.match(view.text(), /Fee rate/);
		assert.ok(sendBtn(), 'and Send with it');

		// A stray keystroke mid-edit leaves the box unreadable for a moment.
		await type(box, `${ADDR}x`);
		await settle(50);
		assert.ok(view.$('.amount-input'), 'the fields stay while the address is edited');

		await type(box, '');
		await settle(50);
		assert.equal(view.$('.amount-input'), null, 'an empty box puts them away');
	} finally {
		await view.unmount();
	}
});

test('the Lightning card offers the other wallets here, and picking one fills in its invoice', async () => {
	withSiblings();
	const api = stubRouteApi({ decoded: amountlessDecoded(), estimate: GOOD_ESTIMATE });
	const view = await mountRouteSend(api);
	try {
		const dest = view.$('select');
		assert.ok(dest, 'the Lightning card has a Send to');
		const options = [...dest.options].map((o) => o.textContent.trim());
		assert.deepEqual(options, ['Invoice or offer', 'Savings (mainnet)'], 'itself, on-chain only and other-network wallets are left out');

		await select(dest, 'w2');
		await settle(50);
		const asked = managerCalls.find((c) => c.method === 'POST' && c.url === '/wallets/w2/api/invoice/create');
		assert.ok(asked, 'the sibling was asked for an invoice');
		assert.equal(asked.body.amountSats, undefined, 'naming no amount, so the payer chooses it here');
		assert.equal(view.$('textarea[placeholder^="lnbc"]').value, SPEC_INVOICE);

		await priced();
		await type(view.$('.amount-input'), '1500');
		await settle(400);
		await click(payButton(view));
		await settle(50);
		const paid = api.calls.find(([m, p]) => m === 'POST' && p === '/invoice/pay-safe');
		assert.equal(paid[2].bolt11, SPEC_INVOICE);
		assert.equal(paid[2].amountSats, 1500);

		// Typing over it goes back to a custom invoice.
		await type(view.$('textarea[placeholder^="lnbc"]'), '');
		await settle(50);
		assert.equal(view.$('select').value, 'custom');
	} finally {
		await view.unmount();
	}
});

test('a sibling that cannot make an invoice says so, and the choice goes back to custom', async () => {
	withSiblings({ invoiceError: 'Wallet is not responding' });
	const view = await mountRouteSend(stubRouteApi());
	try {
		await select(view.$('select'), 'w2');
		await settle(50);
		assert.match(view.text(), /Could not get an invoice: Wallet is not responding/);
		assert.equal(view.$('select').value, 'custom');
		assert.equal(view.$('textarea[placeholder^="lnbc"]').value, '');
	} finally {
		await view.unmount();
	}
});

test('a unified request pasted into the Lightning box is paid over Lightning, at its own amount', async () => {
	const api = stubRouteApi({ decoded: amountlessDecoded(), estimate: GOOD_ESTIMATE });
	const view = await mountRouteSend(api);
	try {
		const unified = buildBip21({ address: ADDR, amountSats: 21_000, lightning: SPEC_INVOICE });
		await type(view.$('textarea[placeholder^="lnbc"]'), unified);
		await settle(50);
		const pill = view.$$('.pill').find((b) => b.textContent.trim() === 'Lightning');
		assert.ok(pill.className.includes('active'), 'still on Lightning');
		assert.equal(view.$('textarea[placeholder^="lnbc"]').value, SPEC_INVOICE, 'holding the invoice out of the request');
		assert.match(view.text(), /Read the Lightning invoice out of that payment request/);

		await priced();
		assert.equal(view.$('.amount-input').value, '21000', "the request's amount, since the invoice names none");
		await click(payButton(view));
		await settle(50);
		const paid = api.calls.find(([m, p]) => m === 'POST' && p === '/invoice/pay-safe');
		assert.equal(paid[2].amountSats, 21_000);
	} finally {
		await view.unmount();
	}
});

test('a request with no Lightning half pasted into the Lightning box moves to the on-chain card', async () => {
	const view = await mountRouteSend(stubRouteApi());
	try {
		await type(view.$('textarea[placeholder^="lnbc"]'), buildBip21({ address: ADDR, amountSats: 21_000 }));
		await settle(50);
		assert.equal(view.$('textarea[placeholder^="lnbc"]'), null, 'the Lightning card is gone');
		assert.equal(view.$('input[placeholder^="bc1"]').value, ADDR);
		assert.match(view.text(), /That is an on-chain payment request, so it was moved here/);
		assert.equal(view.$('.amount-input').value, '21000');
	} finally {
		await view.unmount();
	}
});

test('a payment pasted into the search box arrives on Send filled in, once', async () => {
	const api = stubApi();
	const went = [];
	const view = await mountSend(api, {
		route: { state: { pay: `bitcoin:${ADDR}?amount=0.00025` } },
		go: (...args) => went.push(args)
	});
	await settle(50);
	assert.equal(view.$('input[placeholder^="bc1"]').value, ADDR);
	assert.equal(view.$('.amount-input').value.replace(/,/g, ''), '25000');
	// The request is dropped from the address, so a reload does not fill the
	// form again, and nothing is sent by arriving.
	assert.deepEqual(went, [['send', { replace: true }]]);
	assert.ok(!api.calls.some(([method, path]) => method === 'POST' && path === '/send'));
	await view.unmount();
});
