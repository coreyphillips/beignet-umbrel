'use strict';

/**
 * What the price tests put in place of the world: a clock in the test's hand,
 * a Tor that notes who asks it for what, and exchanges behind it that answer,
 * lie, stall or break off as they are told. All of it on loopback, over real
 * TLS, for hosts under price.test. The test glob (server/**\/*.test.js) does
 * not pick this file up.
 */
const https = require('https');
const net = require('net');
const { SOURCES } = require('./sources');

// Self-signed, for *.price.test, valid to 2126. Trusted by nothing but a test
// that says so (tls.setDefaultCACertificates).
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg9PXY0dcONtSWRvMW
n0mZpR5zrGlLReHoKQ7jiESS+1ihRANCAASTlt40iLM35Edn+wRxxz98gu2aIOCt
tX03qCPUYW/nFHtbkr5b1NDokGMqkN5vWqjXQscu6dcn+s+q5C0aF6b/
-----END PRIVATE KEY-----
`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIBeTCCAR+gAwIBAgIUEuUJapLN8Nb8+sQzapf1nFpI9ZEwCgYIKoZIzj0EAwIw
FTETMBEGA1UEAwwKcHJpY2UudGVzdDAgFw0yNjEyMjcxODQwMTlaGA8yMTI2MTIw
MzE4NDAxOVowFTETMBEGA1UEAwwKcHJpY2UudGVzdDBZMBMGByqGSM49AgEGCCqG
SM49AwEHA0IABJOW3jSIszfkR2f7BHHHP3yC7Zog4K21fTeoI9Rhb+cUe1uSvlvU
0OiQYyqQ3m9aqNdCxy7p1yf6z6rkLRoXpv+jSzBJMA8GA1UdEwEB/wQFMAMBAf8w
FwYDVR0RBBAwDoIMKi5wcmljZS50ZXN0MB0GA1UdDgQWBBTbQL5ZDMxUYeDCYMdN
y4U5BuP5TDAKBggqhkjOPQQDAgNIADBFAiEA3yVpT+xQk6f8UP9ypW39xZlK2jt+
PjldQk+BYROlphUCIB/O0rcJhepQZwbNbeROdUb6ChC2jKhzKPaBlcbKRuwQ
-----END CERTIFICATE-----
`;

/** The wall clock and the uptime apart, so a test can set one and not the other. */
function handClock({ now = Date.UTC(2026, 11, 27, 18), uptime = 500_000_000 } = {}) {
	let wall = now;
	let up = uptime;
	let boots = 1;
	return {
		now: () => wall,
		uptime: () => up,
		boot: () => `boot-${boots}`,
		/** Time goes by. */
		pass(ms) {
			wall += ms;
			up += ms;
		},
		/** Somebody sets the wall clock. */
		set(ms) {
			wall += ms;
		},
		/** The box restarts, and its wall clock comes back `ms` further. */
		reboot(ms = 0) {
			boots += 1;
			up = 0;
			wall += ms;
		}
	};
}

/**
 * The shipped table, with every host moved under price.test and always the same
 * three switched on. Which ones the app asks is sources.test.js's business.
 */
const TABLE = SOURCES.map((s) => ({ ...s, host: `${s.id}.price.test`, on: s.id !== 'bitfinex' }));

/** Takes a socket's bytes in pieces of the size asked for. */
function taker(socket) {
	let have = Buffer.alloc(0);
	let want = null;
	const look = () => {
		if (!want || have.length < want.size) return;
		const { size, give } = want;
		want = null;
		const piece = have.subarray(0, size);
		have = have.subarray(size);
		give(piece);
	};
	const onData = (chunk) => {
		have = Buffer.concat([have, chunk]);
		look();
	};
	socket.on('data', onData);
	return {
		take: (size) =>
			new Promise((give) => {
				want = { size, give };
				look();
			}),
		done: () => socket.off('data', onData)
	};
}

/**
 * A SOCKS5 proxy as Tor's: it takes a user name when one is offered, and
 * resolves the names itself. `places` maps a host to a port on loopback.
 * `way(asked)` may answer 'silent', 'hang up' or a SOCKS error code instead of
 * a way through. `asked` is everybody who came, and where they wanted to go.
 */
async function standInTor({ places = {}, way = () => null } = {}) {
	const asked = [];
	const open = new Set();
	const serve = async (client) => {
		const bytes = taker(client);
		const [, count] = await bytes.take(2);
		const methods = await bytes.take(count);
		let user = null;
		let password = null;
		if (methods.includes(2)) {
			client.write(Buffer.from([5, 2]));
			const text = async () => (await bytes.take((await bytes.take(1))[0])).toString('utf8');
			await bytes.take(1);
			user = await text();
			password = await text();
			client.write(Buffer.from([1, 0]));
		} else client.write(Buffer.from([5, 0]));
		const [, , , kind] = await bytes.take(4);
		const byName = kind === 3;
		const host = byName
			? (await bytes.take((await bytes.take(1))[0])).toString('utf8')
			: Array.from(await bytes.take(kind === 1 ? 4 : 16)).join('.');
		const port = (await bytes.take(2)).readUInt16BE();
		const visit = { user, password, host, port, byName };
		asked.push(visit);
		const how = way(visit, asked.length);
		if (how === 'silent') return;
		if (how === 'hang up') return client.destroy();
		if (how || !places[host]) return client.end(Buffer.from([5, how || 4, 0, 1, 0, 0, 0, 0, 0, 0]));
		const upstream = net.connect(places[host], '127.0.0.1', () => {
			bytes.done();
			client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
			client.pipe(upstream).pipe(client);
		});
		upstream.on('error', () => client.destroy());
		client.on('close', () => upstream.destroy());
	};
	const server = net.createServer((client) => {
		open.add(client);
		client.on('close', () => open.delete(client));
		client.on('error', () => {});
		serve(client).catch(() => client.destroy());
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	return {
		asked,
		open,
		places,
		port: server.address().port,
		address: `127.0.0.1:${server.address().port}`,
		close: () => {
			for (const s of open) s.destroy();
			return new Promise((r) => server.close(r));
		}
	};
}

/** A TLS server that notes every request, line for line, and leaves the answer to `answer(req, res, nth)`. */
async function standInExchange(answer, { key = KEY, cert = CERT } = {}) {
	const requests = [];
	const open = new Set();
	const server = https.createServer({ key, cert }, (req, res) => {
		requests.push({ line: `${req.method} ${req.url} HTTP/${req.httpVersion}`, headers: req.rawHeaders });
		answer(req, res, requests.length);
	});
	server.on('connection', (s) => {
		open.add(s);
		s.on('close', () => open.delete(s));
	});
	server.on('tlsClientError', () => {});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	return {
		requests,
		open,
		port: server.address().port,
		close: () => {
			for (const s of open) s.destroy();
			return new Promise((r) => server.close(r));
		}
	};
}

/** Each exchange's answer as its documentation shows it, for a bid, an ask and a moment (milliseconds). */
const BODY = {
	kraken: ({ bid, ask, market = 'XXBTZUSD' }) =>
		JSON.stringify({
			error: [],
			result: {
				[market]: {
					a: [ask, '1', '1.000'],
					b: [bid, '3', '3.000'],
					c: [ask, '0.00067643'],
					v: ['744.86841210', '1552.65217930'],
					p: ['50123.51', '50001.29'],
					t: [22340, 43127],
					l: ['49100.00000', '49100.00000'],
					h: ['50550.00000', '50550.00000'],
					o: '49912.30000'
				}
			}
		}),
	coinbase: ({ bid, ask, at }) =>
		JSON.stringify({
			ask,
			bid,
			volume: '5957.11914015',
			trade_id: 86326522,
			price: ask,
			size: '0.00698254',
			time: new Date(at).toISOString(),
			rfq_volume: '78.069651'
		}),
	bitstamp: ({ bid, ask, at }) =>
		JSON.stringify({
			timestamp: String(Math.floor(at / 1000)),
			open: '49912',
			high: '50550',
			low: '49100',
			last: ask,
			volume: '213.26801100',
			vwap: '50001.29',
			bid,
			ask,
			side: '0',
			open_24: '49571.02',
			percent_change_24: '1.45',
			market_type: 'SPOT'
		}),
	bitfinex: ({ bid, ask }) => `[${bid},11.39085837,${ask},10.6776026,582,0.01170202,${ask},586.93835523,50419,48976,1552298737974]`
};

const sendJson = (res, text, { status = 200, headers = {} } = {}) => {
	res.writeHead(status, { 'content-type': 'application/json', ...headers });
	res.end(text);
};

/** Resolves once `is()` holds, for what a socket does a moment later. */
async function until(is, ms = 2000) {
	const end = Date.now() + ms;
	while (!is()) {
		if (Date.now() > end) throw new Error('what was waited for did not come');
		await new Promise((r) => setTimeout(r, 5));
	}
}

/** The same numbers for the same seed, so a failing run can be run again. */
function dice(seed) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		chance: (p) => next() < p,
		between: (low, high) => low + next() * (high - low),
		pick: (list) => list[Math.floor(next() * list.length)]
	};
}

module.exports = { KEY, CERT, TABLE, BODY, handClock, standInTor, standInExchange, sendJson, until, dice };
