'use strict';

/**
 * What the tests put in place of a wallet's engine and its Electrum server.
 * Taken from chicory-umbrel, server/fixtures/stand-in.js, at 6e51881.
 *
 * engine() lays out a folder the way /opt/beignet is in the image. `start`
 * answers HTTP like a daemon, `init` makes the files of a wallet with asset
 * conversion. Beside it, in notes/<wallet id>/, the stand-in leaves what it was
 * given and asked, and reads says.json at every turn, so that a test can change
 * its answers while it runs. box() puts an app over them.
 *
 * An answer is a result, a refusal ({ status, error }), 'silence' or 'exit'.
 * { after: 'silence' } or { after: 'exit' } does first what was asked. { once }
 * is an answer for the first time alone. Between daemons that share a world
 * (stand-in-lightning.js) that is Lightning.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const markers = require('../engine');
const lightning = require('./stand-in-lightning');
const { stock } = require('./stand-in-stock');
const { LIMITS, tradeIn } = require('./stand-in-trade');

const SAYS = 'says.json';
const REGTEST = '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206';
const MAINNET = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const RELAY = 'https://relay.example/';

function json(file, otherwise) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return otherwise;
	}
}

function lines(file) {
	try {
		return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
	} catch {
		return [];
	}
}

/**
 * The folder of the engine. Without `module` it has no asset library, and without `refuses` it is one that runs units
 * unserved. With `mainnet` it makes such wallets there too, and says so. `real` is the command of a real engine, which
 * then does its `init`.
 */
function engine(root, { module = true, refuses = true, mainnet = false, real } = {}) {
	const write = (file, text) => {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(path.join(root, file), text);
	};
	const literals = (...lists) => lists.flat().join('\n');
	const beignet = 'node_modules/beignet/';
	const files = {
		'cli/cli.js': `// --asset-conversion BEIGNET_EXTENSIONS\nrequire(${JSON.stringify(__filename)}).cli(${JSON.stringify({ root, real })});\n`,
		'cli/openapi.js': literals(markers.LFBW_ROUTE_MARKERS, markers.JIT_QUOTE_MARKERS, markers.PAYKIT_DF_MARKERS,
			markers.GUARDIAN_HOSTING_MARKERS, markers.GUARDIAN_ROTATION_MARKERS, markers.FFOR_ROUTE_MARKERS),
		'cli/config.js': literals(markers.RECOVERY_AUTO_APPLY_MARKERS, markers.TOR_PROXY_SCOPE_MARKERS, 'BEIGNET_IROH_RELAY_ONLY'),
		'cli/daemon-options.js': literals(markers.FFOR_ROLE_MARKERS, 'electrumTlsVerify', 'electrumTlsFingerprints'),
		'cli/electrum-tls-config.js': literals(markers.ELECTRUM_TLS_VERIFY_MARKERS),
		'cli/iroh-config.js': 'BEIGNET_IROH_RELAYS',
		'cli/beignet-node.js': 'listenIroh( irohUri irohRelayOnlyMode',
		'cli/extension.js': literals(markers.EXTENSION_API_MARKERS, 'auxiliaryChannels'),
		'lightning/channel/auxiliary-api.js': `exports.AUXILIARY_CHANNELS_API = ${JSON.stringify({ surfaces: [...(refuses ? ['finalProviderRequired:v1'] : []), ...(mainnet ? ['mainnetFinalWallets:v1'] : [])] })};`
	};
	write(beignet + 'package.json', JSON.stringify({ name: 'beignet', version: '0.47.12' }));
	for (const [file, text] of Object.entries(files)) write(beignet + 'dist/' + file, text);
	const library = 'node_modules/@doberge/beignet/';
	if (module) {
		write('node_modules/doberge/package.json', '{}');
		write(library + 'package.json', JSON.stringify({ name: '@doberge/beignet', exports: { './extension': './extension.js' } }));
		write(library + 'dist/lightning.js', '');
		write(library + 'extension.js', 'exports.createAssetExtension = (options) => ({ id: "assets", options, attach: options.attach });');
	}
	const notes = (id) => path.join(root, 'notes', id);
	return {
		root,
		bin: path.join(root, beignet, 'dist/cli/cli.js'),
		modules: path.join(root, 'node_modules'),
		library: path.join(root, library),
		/** The answers of one wallet's daemon, or of every one without its own. */
		says(answers, id = '') {
			fs.mkdirSync(notes(id), { recursive: true });
			const file = path.join(notes(id), SAYS);
			fs.writeFileSync(file + '.new', JSON.stringify(answers));
			fs.renameSync(file + '.new', file);
		},
		environment: (id) => json(path.join(notes(id), 'environment.json')),
		asked: (id) => lines(path.join(notes(id), 'asked')),
		starts: (id) => lines(path.join(notes(id), 'starts')).length,
		startedAt: (id) => fs.statSync(path.join(notes(id), 'starts')).mtimeMs,
		/** Has the daemons that start from now on share a world. */
		world: (options) => lightning.worldOf(path.join(root, 'notes'), options),
		/** How often a daemon started while another one stood at its folder. */
		clashes: (id) => lines(path.join(notes(id), 'clashes')).length,
		inits: () => lines(path.join(notes(''), 'inits')).map((line) => JSON.parse(line))
	};
}

function cli({ root, real }) {
	const command = process.argv[2];
	const wallet = path.basename(path.dirname(process.env.BEIGNET_DATA_DIR));
	const all = path.join(root, 'notes');
	const own = path.join(all, wallet);
	const says = () => ({ ...json(path.join(all, SAYS), {}), ...json(path.join(own, SAYS), {}) });
	const print = (packet) => process.stdout.write(JSON.stringify(packet).slice(0, says().cut) + '\n');
	const refuse = (code, message) => {
		print({ ok: false, error: { code, message } });
		process.exitCode = 1;
	};
	fs.mkdirSync(own, { recursive: true });
	if (command === 'init') {
		fs.appendFileSync(path.join(all, 'inits'), JSON.stringify({ args: process.argv.slice(3), env: process.env }) + '\n');
		const { init, stays, stopInit } = says();
		if (stopInit) stopAtWrite(stopInit);
		if (stays) return setInterval(() => {}, 1000);
		if (real) return require(real);
		return init === undefined ? makeWallet(print, refuse) : refuse('FATAL', init);
	}
	fs.appendFileSync(path.join(own, 'starts'), 'start\n');
	fs.writeFileSync(path.join(own, 'environment.json'), JSON.stringify(process.env));
	const lock = path.join(process.env.BEIGNET_DATA_DIR, process.env.BEIGNET_NETWORK + '.lock');
	const holder = json(lock);
	if (holder?.hostname === os.hostname() && alive(holder.pid)) {
		fs.appendFileSync(path.join(own, 'clashes'), holder.pid + '\n');
		return refuse('START_FAILED', `Another beignet instance (pid ${holder.pid} on ${holder.hostname}) is already using this wallet`);
	}
	fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, hostname: os.hostname() }));
	process.on('exit', () => fs.rmSync(lock, { force: true }));
	const { start, stays, deaf } = says();
	const refusal = Array.isArray(start) ? start[lines(path.join(own, 'starts')).length - 1] : start;
	if (refusal && stays) setInterval(() => {}, 1000);
	if (refusal) return refuse('START_FAILED', refusal);
	process.on('SIGTERM', () => {
		if (!deaf) setTimeout(() => process.exit(0), says().ending ?? 0);
	});
	const world = path.join(all, 'world.json');
	const node = fs.existsSync(world) ? lightning.join(world, { nodeId: nodeIdOf(process.env.BEIGNET_ALIAS ?? process.env.BEIGNET_DATA_DIR), wallet,
		listen: Number(process.env.BEIGNET_LISTEN_PORT) || null, says }) : {};
	const held = stock(own, world);
	const { BEIGNET_EXTENSIONS: loader, EXCHANGE_MODULES: modules } = process.env;
	// The price comes to it the way it comes to the module: by the app's own loader.
	const trades = loader && modules && tradeIn(path.join(own, 'trade.json'), require(loader).beignetExtension({ network: process.env.BEIGNET_NETWORK, env: process.env }).options.price, limitsOf(process.env));
	http.createServer(async (req, res) => {
		const { pathname, searchParams } = new URL(req.url, 'http://daemon');
		const route = req.method + ' ' + pathname;
		fs.appendFileSync(path.join(own, 'asked'), req.method + ' ' + req.url + '\n');
		let body = '';
		for await (const chunk of req) body += chunk;
		let said = says()[route];
		if (said?.once !== undefined) {
			const { [route]: first, ...rest } = json(path.join(own, SAYS), {});
			fs.writeFileSync(path.join(own, SAYS), JSON.stringify(rest));
			said = first.once;
		}
		const asked = JSON.parse(body || '{}');
		const done = said === undefined || said.after ? await (node[route]?.(asked, searchParams) ?? usual(held, asked, trades)[route]?.(asked)) : undefined;
		if (req.method !== 'GET') trades?.keep();
		const answer = said?.after ?? said ?? done ?? (req.method === 'GET' ? [] : {});
		if (answer === 'silence' || says().silent) return;
		if (answer === 'exit') process.exit(1);
		// A sweep that nobody took has an `error` too, and is a result.
		const refused = !!answer.error && typeof answer.error === 'object';
		res.writeHead(refused ? answer.status ?? 200 : 200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(refused ? { ok: false, error: answer.error } : { ok: true, result: answer }));
	}).listen(Number(process.env.BEIGNET_DAEMON_PORT), process.env.BEIGNET_DAEMON_HOST, () =>
		print({ ok: true, result: { message: 'Node started' } }));
}

function alive(pid) {
	try {
		return process.kill(pid, 0);
	} catch {
		return false;
	}
}

/** The node ID of the daemon of a wallet with this name. */
const nodeIdOf = (name) => '02' + crypto.createHash('sha256').update(name).digest('hex');

/** What the module limits on a network. */
const limitsOf = ({ BEIGNET_NETWORK: network }) => (network === 'mainnet' ? LIMITS : null);

/** What a daemon and its module answer when a test says nothing, in the shapes of the engine's and the module's own types. */
function usual(held, asked, trades) {
	const { env } = process;
	const nodeId = nodeIdOf(env.BEIGNET_ALIAS ?? env.BEIGNET_DATA_DIR);
	const link = env.BEIGNET_IROH === 'true' && { irohUri: `${nodeId}@iroh:${nodeId.slice(2)}?relay=${encodeURIComponent(RELAY)}`,
		...(env.BEIGNET_IROH_RELAY_ONLY === 'true' && { irohRelayOnly: true, irohRelayOnlyMode: 'native' }) };
	const terms = { feeBaseMsat: 1000, feeProportionalMillionths: 1, cltvExpiryDelta: 40 };
	const module = (answer) => () => (env.BEIGNET_EXTENSIONS ? answer() : { status: 404, error: { code: 'NOT_FOUND', message: 'No route' } });
	const rest = () => ({ terms: { stated: terms, charged: terms, reason: null }, ...held.bitcoin() });
	const primary = () => trades.view(rest());
	return {
		'GET /health': () => ({ status: 'ready', uptime: 1, blockHeight: 101, electrumConnected: true, peerCount: 0,
			channelCount: 0, readyChannelCount: 0 }),
		'GET /info': () => ({ nodeId, alias: env.BEIGNET_ALIAS, network: env.BEIGNET_NETWORK, listening: !!env.BEIGNET_LISTEN_PORT, ...(trades && { pendingCloseBalanceSats: 0 }), ...link }),
		'GET /balance': () => ({ onchain: 0, lightning: 0, total: 0, unsettledSats: 0, splicingSats: 0 }),
		'POST /address/new': () => held.address(),
		'GET /x/assets/info': module(() => ({ role: 'primary', ready: true, reason: null, network: env.BEIGNET_NETWORK, converts: true,
			limits: limitsOf(env), primary: null, backup: { state: 'missing' }, failing: [], now: 1 })),
		...trades?.routes(rest),
		'GET /x/assets/primary': module(primary),
		'POST /x/assets/primary/coins': module(() => {
			held.keep(asked.keep);
			return primary();
		}),
		'POST /x/assets/primary/address': module(() => held.unitAddress(asked))
	};
}

/** What `init` leaves, in its order. Stopped, it goes on with the words of a database that is there, or takes new ones. */
function makeWallet(print, refuse) {
	const network = process.argv[process.argv.indexOf('--network') + 1];
	const dir = path.join(process.env.HOME, '.beignet');
	const data = process.env.BEIGNET_DATA_DIR;
	const file = path.join(dir, 'config.json');
	const pending = path.join(dir, 'final-wallet-init.pending');
	const databases = [network + '.db', network + '.db.opening-signer'].map((name) => path.join(data, name));
	if (!process.argv.includes('--asset-conversion')) return refuse('FATAL', 'not a wallet with asset conversion');
	if (network === 'mainnet' && !process.argv.includes('--accept-device-bound')) return refuse('FATAL', 'on mainnet such a wallet takes --accept-device-bound');
	if (fs.existsSync(file)) return print({ ok: true, result: { message: 'Config already exists', network } });
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const write = (to, text) => {
		fs.writeFileSync(to + '.tmp', text, { mode: 0o600 });
		fs.renameSync(to + '.tmp', to);
	};
	const mnemonic = (fs.existsSync(databases[0]) && json(pending)?.mnemonic) || require('bip39').generateMnemonic();
	const config = JSON.stringify({ mnemonic, dataDir: data, network, finalTaprootWallet: true, assetConversion: true });
	write(pending, config);
	for (const database of databases) if (!fs.existsSync(database)) write(database, 'stand-in');
	write(file, config);
	fs.rmSync(pending);
	print({ ok: true, result: { message: 'Initialized', network, mnemonic } });
}

const WRITES = ['appendFileSync', 'chmodSync', 'closeSync', 'fsyncSync', 'linkSync', 'mkdirSync', 'mkdtempSync',
	'openSync', 'renameSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'writeFileSync', 'writeSync'];

/** Calls `at(n)` before the nth call that writes. Gives back the way to undo it. */
function watchWrites(at) {
	let n = 0;
	let inside = false;
	const before = WRITES.map((name) => [name, fs[name]]);
	for (const [name, write] of before) {
		fs[name] = (...args) => {
			if (inside || (name === 'openSync' && (args[1] ?? 'r') === 'r')) return write.apply(fs, args);
			at(++n);
			inside = true;
			try {
				return write.apply(fs, args);
			} finally {
				inside = false;
			}
		};
	}
	return () => before.forEach(([name, write]) => { fs[name] = write; });
}

/** Kills this process before its nth write. `count` is a file that gets the number of writes instead. */
function stopAtWrite({ at, count }) {
	let n = 0;
	watchWrites((write) => {
		n = write;
		if (write === at) process.kill(process.pid, 'SIGKILL');
	});
	if (count) process.on('exit', () => fs.writeFileSync(count, String(n)));
}

/** An Electrum server that knows which chain it is on, and what `blocks` says is on it. */
async function electrum(t, { chain = 'regtest', blocks } = {}) {
	const results = {
		'server.version': ['Stand-in 1.0', '1.4'],
		'blockchain.headers.subscribe': { height: 101, hex: '' },
		'server.features': { genesis_hash: { regtest: REGTEST, mainnet: MAINNET }[chain] }
	};
	const sockets = new Set();
	const server = net.createServer((socket) => {
		sockets.add(socket);
		let rest = '';
		socket.on('error', () => {});
		socket.on('close', () => sockets.delete(socket));
		socket.on('data', (bytes) => {
			const asked = (rest + bytes).split('\n');
			rest = asked.pop();
			for (const { id, method, params } of asked.map((line) => JSON.parse(line))) {
				socket.write(JSON.stringify({ id, result: blocks?.answer(method, params) ?? results[method] ?? null }) + '\n');
			}
		});
	});
	const listen = (port) => new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));
	await listen(0);
	const { port } = server.address();
	const close = () => new Promise((resolve) => {
		for (const socket of sockets) socket.destroy();
		server.close(resolve);
	});
	t.after(close);
	return { host: '127.0.0.1', port, tls: false, close, open: () => listen(port) };
}

/**
 * The first of 60 ports in a row that are free: 59 for wallets, and SERVER after them for the app itself. The one before
 * them is held until the test ends, so that no other test gets this row.
 */
const SERVER = 59;
async function freePorts(t) {
	const listen = (port) => new Promise((resolve) => {
		const server = net.createServer();
		server.once('error', () => resolve(null));
		server.listen(port, '0.0.0.0', () => resolve(server));
	});
	const close = (server) => new Promise((resolve) => server.close(resolve));
	for (;;) {
		// All below 32768. From there on Linux gives the ports to connections that go out, and a daemon that starts again can find its own taken.
		const first = 20000 + 61 * crypto.randomInt(200);
		const held = await listen(first);
		if (!held) continue;
		const row = await Promise.all(Array.from({ length: 60 }, (_, i) => listen(first + 1 + i)));
		await Promise.all(row.filter(Boolean).map(close));
		if (row.every(Boolean)) {
			t.after(() => close(held));
			return first + 1;
		}
		await close(held);
	}
}

/** Waits for an answer that is not false, null or undefined. */
async function until(ask, what, ms = 30000) {
	const end = Date.now() + ms;
	for (;;) {
		const answer = await ask();
		if (answer) return answer;
		if (Date.now() > end) throw new Error('Waited in vain for ' + what);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Runs the app's real server over a data folder, in an environment built from nothing. `server` is another version's folder. */
async function serve(t, { port, data, bin = '', env = {}, server = path.join(__dirname, '..') }) {
	const child = spawn(process.execPath, [path.join(server, 'index.js')], {
		env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: data, BEIGNET_TRUST_ALL: '1', BEIGNET_BIN: bin, ...env },
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let output = '';
	for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
	const gone = once(child, 'exit');
	const stop = async () => {
		child.kill('SIGTERM');
		const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
		await gone;
		clearTimeout(timer);
	};
	t.after(stop);
	await until(() => {
		if (child.exitCode !== null) throw new Error('The server ended: ' + output);
		return /listening on :/.test(output);
	}, 'the server');
	const origin = 'http://127.0.0.1:' + port;
	return {
		origin,
		port,
		pid: child.pid,
		stop,
		kill: () => child.kill('SIGKILL'),
		output: () => output,
		async call(method, route, body, headers = {}) {
			const response = await fetch(origin + route, {
				method,
				headers: { ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers },
				body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
			});
			const bytes = Buffer.from(await response.arrayBuffer());
			const isJson = /json/.test(response.headers.get('content-type'));
			return { status: response.status, body: isJson ? JSON.parse(bytes) : bytes, headers: response.headers };
		}
	};
}

const ORDINARY = {
	id: 'aaaaaaaa-0000-0000-0000-000000000000',
	words: 'legal winner thank year wave sausage worth useful legal winner thank yellow'
};

/** A data folder with one ordinary wallet, which is stopped. */
function layOut(data) {
	const base = path.join(data, 'wallets', ORDINARY.id);
	for (const dir of ['home', 'data', 'secrets']) fs.mkdirSync(path.join(base, dir), { recursive: true });
	fs.writeFileSync(path.join(base, 'secrets/mnemonic'), ORDINARY.words);
	fs.writeFileSync(path.join(base, 'secrets/api_token'), 'a'.repeat(64));
	fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify([{ id: ORDINARY.id, name: 'Spending', network: 'regtest',
		electrum: { host: '127.0.0.1', port: 9, tls: false }, onchainOnly: true, port: 3101, running: false }]));
}

/** The app over such a folder, with an engine and an Electrum server beside it. */
async function box(t, { server = {}, env = {}, ports = 4, ...engineOptions } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-'));
	let own = null;
	// First its app and the daemons, which write into it until they have ended.
	t.after(async () => {
		await own?.app?.stop();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const data = path.join(root, 'data');
	fs.mkdirSync(data);
	layOut(data);
	const standIn = engine(path.join(root, 'engine'), engineOptions);
	const { close, open, ...endpoint } = await electrum(t, server);
	const port = await freePorts(t);
	const range = { CHILD_PORT_BASE: String(port), CHILD_PORT_MAX: String(port + ports - 1) };
	own = {
		root, data, standIn, endpoint, close, open, port,
		records: () => json(path.join(data, 'asset-exchange.json'), []),
		wallets: () => json(path.join(data, 'registry.json'), []),
		folder: (id) => path.join(data, 'asset-exchange', id),
		async run(more = {}) {
			own.app = await serve(t, { port: port + SERVER, data, bin: standIn.bin, env: { ...range, ...env }, ...more });
			return own;
		},
		/** One request of the owner's page. */
		ask: (method, route = '', body = undefined) => own.app.call(method, '/api/asset-exchange' + route, body, { 'x-beignet-asset-exchange': '1' }),
		make: (more) => own.ask('POST', '', { network: 'regtest', electrum: endpoint, ...more }),
		remove: (id, body = { name: 'Asset exchange' }) => own.ask('DELETE', '/' + id, body),
		/** Its state without what only a look at itself reads. */
		async state(id) {
			const { result } = (await own.ask('GET')).body;
			const state = result.exchanges.find((one) => one.id === id);
			assert.equal(!state.reason, state.ready, 'it says why it is not ready, and nothing else: ' + JSON.stringify(state));
			assert.ok(state.running || !state.ready, 'ready, and nobody answers');
			return state;
		},
		/** Waits until it says this reason, or until it is ready. */
		reaches: (id, code, ms) => until(async () => {
			const state = await own.state(id);
			return (code === 'ready' ? state.ready : state.reason?.code === code) && state;
		}, `the exchange to say ${code}`, ms),
		/** Every reason that it gives until `done` resolves. */
		async reasons(id, done) {
			const seen = new Set();
			let ended = false;
			const wait = done.finally(() => { ended = true; });
			while (!ended) seen.add((await own.state(id)).reason?.code ?? 'ready');
			await wait;
			return [...seen];
		}
	};
	return own;
}

module.exports = { ORDINARY, SERVER, box, cli, electrum, engine, freePorts, layOut, nodeIdOf, serve, until, watchWrites };
