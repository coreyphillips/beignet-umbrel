'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * Asking an exchange, over real sockets: through the app's Tor and no other
 * way, whatever fails; each on a circuit of its own; telling it nothing of who
 * asks; and not again before its pause is over.
 */
const dns = require('node:dns');
const net = require('node:net');
const test = require('node:test');
const tls = require('node:tls');
const assert = require('node:assert/strict');
const decimal = require('./decimal');
const limits = require('./limits');
const { Asker } = require('./ask');
const { BODY, CERT, TABLE, handClock, sendJson, standInExchange, standInTor, until } = require('./stand-ins');
const electrum = require('../fixtures/electrum-test-cert');

// The stand-ins' certificate, trusted here the way a public authority's is.
tls.setDefaultCACertificates([...tls.getCACertificates('default'), CERT]);

const source = (id) => TABLE.find((s) => s.id === id);
const PRICES = { bid: '50000', ask: '50010' };
const good = (id, clock) => (req, res) => sendJson(res, BODY[id]({ ...PRICES, at: clock.now() }));

/** A Tor and one exchange behind it, taken down with the test. */
async function world(t, id, answer, { way, exchange = {}, timeoutMs = 2000, clock = handClock() } = {}) {
	const there = await standInExchange(answer || good(id, clock), exchange);
	const tor = await standInTor({ places: { [source(id).host]: there.port }, way });
	t.after(async () => {
		await tor.close();
		await there.close();
	});
	return { clock, there, tor, asker: new Asker({ torProxy: tor.address, clock, timeoutMs }) };
}

/** Everything this process connects to or looks up while `run` runs. */
async function watched(t, run) {
	const went = [];
	const connect = net.Socket.prototype.connect;
	const spy = t.mock.method(net.Socket.prototype, 'connect', function (...args) {
		const o = Array.isArray(args[0]) ? args[0][0] : args[0];
		went.push(typeof o === 'object' ? `${o.host}:${o.port}` : args.slice(0, 2).join(':'));
		return connect.apply(this, args);
	});
	const lookedUp = [];
	const lookup = dns.lookup;
	const spyLookup = t.mock.method(dns, 'lookup', (name, ...rest) => {
		lookedUp.push(name);
		return lookup(name, ...rest);
	});
	try {
		return { result: await run(), went, lookedUp };
	} finally {
		spy.mock.restore();
		spyLookup.mock.restore();
	}
}

test('every exchange is asked through Tor, by its name, on a circuit of its own', async (t) => {
	const clock = handClock();
	const there = {};
	const places = {};
	for (const s of TABLE) {
		there[s.id] = await standInExchange(good(s.id, clock));
		places[s.host] = there[s.id].port;
	}
	const tor = await standInTor({ places });
	t.after(async () => {
		await tor.close();
		for (const s of TABLE) await there[s.id].close();
	});
	const asker = new Asker({ torProxy: tor.address, clock, timeoutMs: 2000 });
	const { result, lookedUp } = await watched(t, () => Promise.all(TABLE.map((s) => asker.ask(s, 'usd'))));
	for (const r of result) {
		assert.equal(r.error, null, r.id);
		assert.equal(decimal.write(r.answer.mid), '50005', r.id);
	}
	assert.deepEqual(tor.asked.map((a) => `${a.host}:${a.port}`).sort(), TABLE.map((s) => `${s.host}:443`).sort());
	assert.ok(tor.asked.every((a) => a.byName), 'the names went to Tor unresolved');
	assert.equal(new Set(tor.asked.map((a) => `${a.user}\n${a.password}`)).size, TABLE.length, 'no two on one circuit');
	assert.ok(tor.asked.every((a) => a.user && a.password), 'Tor keeps circuits apart by both');
	assert.deepEqual(lookedUp.filter((n) => /price\.test/.test(n)), [], 'and nobody else was asked where they are');
});

test('the request is everybody\'s: these lines and no others', async (t) => {
	const { asker, there } = await world(t, 'kraken');
	await asker.ask(source('kraken'), 'usd');
	await asker.ask(source('kraken'), 'usdt');
	assert.deepEqual(there.requests, [
		{
			line: 'GET /0/public/Ticker?pair=XBTUSD HTTP/1.1',
			headers: ['host', 'kraken.price.test', 'connection', 'close', 'accept', '*/*', 'user-agent', 'node']
		},
		{
			line: 'GET /0/public/Ticker?pair=XBTUSDT HTTP/1.1',
			headers: ['host', 'kraken.price.test', 'connection', 'close', 'accept', '*/*', 'user-agent', 'node']
		}
	]);
});

test('nothing an exchange hands out comes back to it: no cookie, no connection, no session', async (t) => {
	const clock = handClock();
	const body = BODY.coinbase({ ...PRICES, at: clock.now() });
	const { asker, there, tor } = await world(t, 'coinbase', (req, res) =>
		sendJson(res, body, { headers: { 'set-cookie': 'id=7', etag: '"7"', connection: 'keep-alive' } })
	);
	let resumed = 0;
	const { asked } = tor;
	const connect = tls.connect;
	t.mock.method(tls, 'connect', (o, ...rest) => {
		if (o.session) resumed += 1;
		return connect(o, ...rest);
	});
	for (let i = 0; i < 3; i += 1) assert.equal((await asker.ask(source('coinbase'), 'usd')).error, null);
	assert.equal(asked.length, 3, 'a connection of its own each time');
	assert.equal(resumed, 0);
	assert.ok(there.requests.every((r) => !r.headers.some((h) => /cookie|if-none/i.test(h))));
	await until(() => there.open.size === 0 && tor.open.size === 0);
});

test('without a Tor nobody is asked and nothing is opened', async (t) => {
	const asker = new Asker({ torProxy: '', clock: handClock() });
	const { result, went, lookedUp } = await watched(t, () => asker.ask(source('kraken'), 'usd'));
	assert.equal(result.answer, null);
	assert.equal(result.error.code, 'no-tor');
	assert.deepEqual(went, []);
	assert.deepEqual(lookedUp, []);
});

test('a Tor that is down, hangs up, refuses or says nothing is a failure, never a way around it', async (t) => {
	const closed = await new Promise((resolve) => {
		const s = net.createServer().listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});
	const down = new Asker({ torProxy: `127.0.0.1:${closed}`, clock: handClock(), timeoutMs: 500 });
	const seen = await watched(t, () => down.ask(source('kraken'), 'usd'));
	assert.equal(seen.result.error.code, 'tor-down');
	assert.deepEqual(seen.went, [`127.0.0.1:${closed}`], 'the proxy is all it tried');

	const ways = ['hang up', 1, 4, 5, 6, 'silent'];
	const codes = ['tor-down', 'tor-failed', 'tor-failed', 'tor-failed', 'tor-failed', 'tor-slow'];
	for (const [i, way] of ways.entries()) {
		const { asker, tor, there } = await world(t, 'kraken', null, { way: () => way, timeoutMs: 300 });
		const { result, went, lookedUp } = await watched(t, () => asker.ask(source('kraken'), 'usd'));
		assert.equal(result.error.code, codes[i], String(way));
		assert.deepEqual(went, [tor.address], String(way));
		assert.deepEqual(lookedUp.filter((n) => /price\.test/.test(n)), []);
		assert.equal(there.requests.length, 0);
		assert.equal(tor.asked.length, 1, 'and it was not tried a second time');
	}
});

test('a redirect is not followed, wherever it leads', async (t) => {
	for (const [status, location] of [
		[301, 'https://coinbase.price.test/products/BTC-USD/ticker'],
		[302, '/elsewhere'],
		[307, 'http://127.0.0.1:1/'],
		[308, 'https://api.example/']
	]) {
		const { asker, tor, there } = await world(t, 'kraken', (req, res) => {
			res.writeHead(status, { location });
			res.end(BODY.kraken(PRICES));
		});
		const { error, answer } = await asker.ask(source('kraken'), 'usd');
		assert.equal(answer, null, 'and what stands beside it is no answer');
		assert.deepEqual([error.code, error.status], ['redirect', status]);
		assert.equal(tor.asked.length, 1);
		assert.equal(there.requests.length, 1);
	}
});

test("a guard's cookie test, which leads back to the same address, is a refusal", async (t) => {
	const { asker, there, tor } = await world(t, 'kraken', (req, res) => {
		res.writeHead(302, { location: `https://${req.headers.host}${req.url}`, 'set-cookie': 'visit=7' });
		res.end('<html>Loading</html>');
	});
	assert.deepEqual((await asker.ask(source('kraken'), 'usd')).error, { code: 'refused', status: 302 });
	await asker.ask(source('kraken'), 'usd');
	assert.equal(there.requests.length, 2, 'it is not taken');
	assert.ok(there.requests.every((r) => !r.headers.includes('cookie')));
	assert.notEqual(tor.asked[0].user, tor.asked[1].user, 'another exit may not be tested');
});

test('only the exchange itself can answer: another certificate is refused before anything is asked', async (t) => {
	const forged = { key: electrum.KEY, cert: electrum.CERT };
	const { asker, there } = await world(t, 'kraken', null, { exchange: forged });
	assert.equal((await asker.ask(source('kraken'), 'usd')).error.code, 'certificate', 'signed by nobody we trust');
	assert.equal(there.requests.length, 0);

	const before = tls.getCACertificates('default');
	tls.setDefaultCACertificates([...before, electrum.CERT]);
	t.after(() => tls.setDefaultCACertificates(before));
	const other = await world(t, 'kraken', null, { exchange: forged });
	assert.equal((await other.asker.ask(source('kraken'), 'usd')).error.code, 'certificate', 'trusted, but for another name');
	assert.equal(other.there.requests.length, 0);
});

test('an answer that is too big, cut short, garbled or no answer at all is a failure, and is asked for once', async (t) => {
	const whole = BODY.kraken(PRICES);
	const cases = {
		'too big, and says so': [(req, res) => sendJson(res, `${whole.slice(0, -1)},"pad":"${'x'.repeat(limits.ANSWER_BYTES)}"}`), 'too-big'],
		'without end': [
			(req, res) => {
				res.writeHead(200);
				const more = () => res.write('x'.repeat(4096), () => !res.destroyed && setImmediate(more));
				more();
			},
			'too-big'
		],
		'cut short': [
			(req, res) => {
				res.writeHead(200, { 'content-length': whole.length });
				res.write(whole.slice(0, 40));
				setTimeout(() => res.destroy(), 20);
			},
			'broken'
		],
		'hung up on': [(req, res) => res.destroy(), 'broken'],
		'no JSON': [(req, res) => sendJson(res, '<html>One moment, please</html>'), 'unreadable'],
		empty: [(req, res) => sendJson(res, ''), 'unreadable'],
		'half of it': [(req, res) => sendJson(res, whole.slice(0, -2)), 'unreadable'],
		'no HTTP': [(req, res) => res.socket.end('what do you want\r\n\r\n'), 'broken'],
		'for another market': [(req, res) => sendJson(res, BODY.kraken({ ...PRICES, market: 'XXBTZEUR' })), 'wrong-market'],
		'an error of theirs': [(req, res) => sendJson(res, whole, { status: 500 }), 'http'],
		'a refusal': [(req, res) => sendJson(res, whole, { status: 403 }), 'refused'],
		'old in a cache': [(req, res) => sendJson(res, whole, { headers: { age: '61' } }), 'old'],
		'older than a cache can count': [(req, res) => sendJson(res, whole, { headers: { age: '2147483648' } }), 'old'],
		'of an age that is no number': [(req, res) => sendJson(res, whole, { headers: { age: '59.5' } }), 'unreadable'],
		'of two ages': [(req, res) => sendJson(res, whole, { headers: { age: ['61', '61'] } }), 'unreadable']
	};
	for (const [name, [answer, code]] of Object.entries(cases)) {
		const { asker, there } = await world(t, 'kraken', answer);
		const result = await asker.ask(source('kraken'), 'usd');
		assert.equal(result.error && result.error.code, code, name);
		assert.equal(result.answer, null, name);
		assert.equal(there.requests.length, 1, `${name}: no retry`);
		await until(() => there.open.size === 0);
	}
});

test('a body that breaks the reading of it is a failure like any other', async (t) => {
	for (const body of ['{"error":[{"toString":1}]}', '{"error":[[{"toString":1}]]}', '{"error":[{"toString":"x","valueOf":"y"}]}']) {
		const { asker, tor } = await world(t, 'kraken', (req, res) => sendJson(res, body));
		const s = source('kraken');
		assert.equal((await asker.ask(s, 'usd')).error.code, 'unreadable', body);
		await asker.ask(s, 'usd');
		assert.ok(asker.restMs(s) > 0, 'and it is left alone after the second');
		assert.notEqual(tor.asked[0].user, tor.asked[1].user);
	}
	// Whatever else may throw while an answer is read.
	const { asker } = await world(t, 'kraken');
	const odd = { ...source('kraken'), busy: () => null.x };
	assert.equal((await asker.ask(odd, 'usd')).error.code, 'unreadable');
});

test('an exchange that is slow is given up on after the time limit, wherever it stalls, and let go of', async (t) => {
	const drip = (req, res) => {
		res.writeHead(200);
		const timer = setInterval(() => res.write(' '), 20);
		res.on('close', () => clearInterval(timer));
	};
	for (const [name, answer] of [
		['says nothing', () => {}],
		['drips', drip]
	]) {
		const { asker, there, tor } = await world(t, 'kraken', answer, { timeoutMs: 250 });
		const { error, tookMs } = await asker.ask(source('kraken'), 'usd');
		assert.equal(error.code, 'slow', name);
		assert.ok(tookMs >= 200 && tookMs < 1500, `${name}: ${tookMs} ms`);
		await until(() => there.open.size === 0 && tor.open.size === 0);
	}
	// One that takes the connection and never answers the TLS handshake.
	const deaf = net.createServer(() => {});
	await new Promise((r) => deaf.listen(0, '127.0.0.1', r));
	const tor = await standInTor({ places: { [source('kraken').host]: deaf.address().port } });
	t.after(async () => {
		await tor.close();
		deaf.close();
	});
	const asker = new Asker({ torProxy: tor.address, clock: handClock(), timeoutMs: 250 });
	assert.equal((await asker.ask(source('kraken'), 'usd')).error.code, 'slow');
	await until(() => tor.open.size === 0);
});

test('an answer that took its time is as old as the question', async (t) => {
	const clock = handClock();
	const late = (req, res) => {
		clock.pass(17_000);
		sendJson(res, BODY.kraken(PRICES));
	};
	const { asker } = await world(t, 'kraken', late, { clock });
	const { answer } = await asker.ask(source('kraken'), 'usd');
	assert.equal(clock.uptime() - answer.up, 17_000);
	assert.equal(clock.now() - answer.at, 17_000);
});

test('after a failure the next request takes another circuit; after an answer it keeps its own', async (t) => {
	let refuse = false;
	const { asker, tor } = await world(t, 'kraken', (req, res) => sendJson(res, BODY.kraken(PRICES), { status: refuse ? 403 : 200 }));
	const circuit = async () => {
		const { error } = await asker.ask(source('kraken'), 'usd');
		const { user, password } = tor.asked.at(-1);
		return { on: `${user}:${password}`, error: error && error.code };
	};
	const first = await circuit();
	assert.deepEqual(await circuit(), first);
	refuse = true;
	assert.deepEqual(await circuit(), { ...first, error: 'refused' });
	refuse = false;
	const next = await circuit();
	assert.notEqual(next.on, first.on);
	assert.deepEqual(await circuit(), next);
});

test('a source that fails is left alone for longer each time, up to 5 minutes, until it answers', async (t) => {
	let status = 500;
	const { asker, clock } = await world(t, 'kraken', (req, res) => sendJson(res, BODY.kraken(PRICES), { status }));
	const s = source('kraken');
	const pauses = [];
	for (let i = 0; i < 7; i += 1) {
		assert.equal((await asker.ask(s, 'usd')).error.code, 'http');
		pauses.push(Math.round(asker.restMs(s) / 1000));
		clock.pass(asker.restMs(s));
		assert.equal(asker.restMs(s), 0);
	}
	assert.deepEqual(pauses, [0, 60, 120, 240, 300, 300, 300], 'seconds after each failure; 0 is the next round');
	status = 200;
	assert.equal((await asker.ask(s, 'usd')).error, null);
	assert.equal(asker.restMs(s), 0);
	status = 500;
	await asker.ask(s, 'usd');
	assert.equal(asker.restMs(s), 0, 'and it starts from the beginning');
	assert.equal(asker.restMs(source('coinbase')), 0, 'the others never waited');
});

test('a Tor that is down is not held against the exchange, which was not asked', async (t) => {
	const { asker, tor } = await world(t, 'kraken');
	const s = source('kraken');
	assert.equal((await asker.ask(s, 'usd')).error, null);
	const circuit = tor.asked[0].user;
	asker.torProxy = '127.0.0.1:1';
	for (let i = 0; i < 5; i += 1) assert.equal((await asker.ask(s, 'usd')).error.code, 'tor-down');
	assert.equal(asker.restMs(s), 0);
	asker.torProxy = tor.address;
	assert.equal((await asker.ask(s, 'usd')).error, null);
	assert.equal(tor.asked[1].user, circuit);
});

test('"too many requests" is a rest nobody shortens, as long as the exchange says', async (t) => {
	let answer;
	const { asker, clock, there } = await world(t, 'kraken', (req, res) => answer(res));
	const s = source('kraken');
	const busy = async (next) => {
		answer = next;
		const { error } = await asker.ask(s, 'usd');
		assert.equal(error.code, 'busy');
		const rest = asker.restMs(s);
		assert.equal(error.waitMs, rest);
		return rest;
	};
	assert.equal(await busy((res) => sendJson(res, 'slow down', { status: 429 })), 60_000);

	// By hand too: the exchange is not asked, and the answer says until when.
	const asked = there.requests.length;
	clock.pass(59_000);
	const again = await asker.ask(s, 'usd');
	assert.deepEqual([again.error.code, again.error.waitMs, again.answer], ['resting', 1000, null]);
	assert.equal(there.requests.length, asked, 'nobody was asked');
	clock.pass(1000);

	assert.equal(await busy((res) => sendJson(res, '{"error":["EAPI:Rate limit exceeded"]}')), 120_000, 'longer the second time');
	clock.pass(120_000);
	assert.equal(await busy((res) => sendJson(res, '', { status: 429, headers: { 'retry-after': '600' } })), 600_000);
	clock.pass(600_000);
	assert.equal(await busy((res) => sendJson(res, '', { status: 429, headers: { 'retry-after': '86400' } })), 3_600_000, 'an hour at most');
	clock.pass(3_600_000);
	assert.equal(await busy((res) => sendJson(res, '', { status: 429, headers: { 'retry-after': '1' } })), 300_000, 'never shorter than our own');
	clock.pass(300_000);
	assert.equal(await busy((res) => sendJson(res, '', { status: 429, headers: { 'retry-after': 'Mon, 28 Dec 2026 07:28:00 GMT' } })), 300_000, 'a date is left to our own');
	clock.pass(300_000);
	answer = (res) => sendJson(res, BODY.kraken(PRICES));
	assert.equal((await asker.ask(s, 'usd')).error, null);
	assert.equal(asker.restMs(s), 0);
});

test('a source that merely failed can be asked again by hand at once', async (t) => {
	let status = 500;
	const { asker, there } = await world(t, 'kraken', (req, res) => sendJson(res, BODY.kraken(PRICES), { status }));
	await asker.ask(source('kraken'), 'usd');
	await asker.ask(source('kraken'), 'usd');
	assert.ok(asker.restMs(source('kraken')) > 0);
	status = 200;
	assert.equal((await asker.ask(source('kraken'), 'usd')).error, null);
	assert.equal(there.requests.length, 3);
});
