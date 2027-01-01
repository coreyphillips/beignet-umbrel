'use strict';

/**
 * Run with: npm test (from manager/).
 * Taken from chicory-umbrel, server/ordinary-wallets.test.js, at f94a9e2.
 *
 * Today's wallets are what they were before the app knew the asset exchange:
 * the same records, folders and daemons, and the same answers, whether one
 * lives beside them or not. fixtures/ordinary-wallets.json was recorded on the
 * last version without it. A change to today's wallets that is wanted is
 * recorded again: RECORD=1 node --test server/ordinary-wallets.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openArchive } = require('./backup');
const { SERVER, electrum, engine, freePorts, nodeIdOf, serve, until } = require('./fixtures/stand-in');

const FIXTURE = path.join(__dirname, 'fixtures', 'ordinary-wallets.json');
const recorded = process.env.RECORD ? {} : JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const PASSPHRASE = 'correct horse battery staple';
const WORDS = {
	a: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
	b: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
	c: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong',
	d: 'jelly better achieve collect unaware mountain thought cargo oxygen act hood bridge',
	f: 'scheme spot photo card baby mountain device kick cradle pact join borrow',
	new: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
};
// How far a wallet's link to its primary, or its assets host, has come when somebody asks. What the daemon was asked for it is recorded.
const MOVING = new Set(['setup', 'setupAt', 'setupError', 'lastChannelize', 'nextCheckAt']);
const id = (letter) => `${letter.repeat(8)}-0000-0000-0000-000000000000`;
const EXCHANGE = id('f');

/** A node with everything switched on that an operator can, a wallet behind it, one of an earlier version, and a restored one. */
function records(electrumServer, port) {
	const common = { network: 'regtest', electrum: electrumServer, createdAt: '2026-05-01T10:00:00.000Z' };
	return [
		{ id: id('a'), name: 'Hub', ...common, networkMode: 'hybrid', iroh: { enabled: true, relayOnly: true }, publicHost: 'node.example.org',
			announce: true, onchainOnly: false, recovery: { mode: 'peer-storage', guardians: [], autoApply: true }, guardianServe: true,
			ffor: { settle: { enabled: true }, witness: { enabled: true }, funding: { enabled: true } }, lfbw: null, liquidityProvider: true,
			jit: { flatFeeSat: 10 }, swaps: { enabled: true, submarine: true }, port, running: true },
		{ id: id('b'), name: 'Spending', ...common, networkMode: 'clearnet', iroh: { enabled: false }, publicHost: '203.0.113.7', announce: false,
			onchainOnly: false, recovery: { mode: 'off', guardians: [] }, lfbw: { enabled: true, mode: 'internal', primaryWalletId: id('a'),
				primaryUri: null, primaryPubkey: null, trusted: true, initialChannelSats: 0, setup: 'ready' },
			port: port + 1, running: true },
		{ id: id('c'), name: 'Savings', ...common, tor: true, onchainOnly: true, assets: { enabled: false }, port: port + 2, running: true },
		{ id: id('d'), name: 'Restored', ...common, port: port + 3, running: false, lastBackupAt: '2026-06-01T10:00:00.000Z' }
	];
}

function layOut(data, list) {
	for (const record of list) {
		const base = path.join(data, 'wallets', record.id);
		const letter = record.id[0];
		for (const dir of ['home', 'data']) fs.mkdirSync(path.join(base, dir), { recursive: true });
		fs.mkdirSync(path.join(base, 'secrets'), { mode: 0o700 });
		fs.writeFileSync(path.join(base, 'secrets/mnemonic'), WORDS[letter], { mode: 0o600 });
		fs.writeFileSync(path.join(base, 'secrets/api_token'), letter.repeat(64), { mode: 0o600 });
		fs.writeFileSync(path.join(base, 'data/regtest.lock'), JSON.stringify({ pid: 7, hostname: 'an-older-container' }));
	}
	if (list.length) fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify(list, null, 2));
}

/** An exchange beside them, where it would be. */
function layOutExchange(data, electrumServer, port) {
	const base = path.join(data, 'asset-exchange', EXCHANGE);
	for (const dir of ['engine', 'data', 'secrets']) fs.mkdirSync(path.join(base, dir), { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(base, 'secrets/mnemonic'), WORDS.f, { mode: 0o600 });
	fs.writeFileSync(path.join(base, 'secrets/api_token'), 'f'.repeat(64), { mode: 0o600 });
	fs.writeFileSync(path.join(data, 'asset-exchange.json'), JSON.stringify([{ id: EXCHANGE, name: 'Asset exchange', network: 'regtest',
		electrum: electrumServer, port, wanted: true, phrasePending: false, createdAt: '2026-12-29T10:00:00.000Z' }]));
}

const still = (value) => JSON.parse(JSON.stringify(value, (key, v) =>
	(MOVING.has(key) ? undefined : key === 'assets' && v ? { ...v, phase: undefined, error: undefined } : v)));

/** What of a wallet is not as the answer before said, so that the recording holds each thing once. */
function changes(before, after) {
	return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
		.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
		.map((key) => [key, after[key] ?? null]));
}

function tree(root, at = '') {
	return fs.readdirSync(path.join(root, at), { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))
		.flatMap((entry) => {
			const file = path.join(at, entry.name);
			const mode = (fs.statSync(path.join(root, file)).mode & 0o777).toString(8);
			return [`${file} ${mode}`, ...(entry.isDirectory() ? tree(root, file) : [])];
		});
}

/** Everything one app does with these wallets, as plain values. */
async function record(t, count, { exchange = false } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-ordinary-'));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const data = path.join(root, 'data');
	fs.mkdirSync(data);
	const { close, open, ...endpoint } = await electrum(t);
	const port = await freePorts(t);
	layOut(data, records(endpoint, port).slice(0, count));
	if (exchange) layOutExchange(data, endpoint, port + SERVER - 1);
	const standIn = engine(path.join(root, 'engine'));
	const app = await serve(t, { port: port + SERVER, data, bin: standIn.bin, env: { CHILD_PORT_BASE: String(port),
		CHILD_PORT_MAX: String(port + SERVER - 1), PUBLIC_PORT_BASE: '19101', TOR_PROXY_IP: '127.0.0.1', TOR_PROXY_PORT: '9', BEIGNET_ROUTING_FEE_PPM: '5' } });

	const done = [];
	const known = new Map();
	const ask = async (method, route, body) => {
		const { status, body: said } = await app.call(method, '/' + route, body);
		const answer = still(said);
		const wallet = answer.result?.record?.id ?? answer.result?.id;
		const one = answer.result?.record ?? answer.result;
		done.push({ step: `${method} /${route}`, status,
			answer: known.has(wallet) ? { of: wallet, changed: changes(known.get(wallet), one) } : answer });
		for (const seen of [one].flat()) if (seen?.id) known.set(seen.id, seen);
		return answer.result;
	};
	// The app sets the link of a wallet to its primary up again after either has started, a moment after both are healthy.
	const linked = ({ id, lfbw }) => !lfbw || (lfbw.setup === 'ready' &&
		[id, lfbw.primaryWalletId].every((one) => !one || standIn.startedAt(one) <= Date.parse(lfbw.setupAt)));
	// A wallet that was renamed is healthy a moment before the app has read its new node ID.
	const settled = () => until(async () => {
		const { body } = await app.call('GET', '/api/wallets');
		return body.result.every((w) => !w.desiredRunning || (w.healthy && linked(w) &&
			(w.onchainOnly || (w.nodeId === nodeIdOf(w.name) && w.listening !== null)))) && body.result;
	}, 'the wallets to run');
	/** The exchange runs from before the first step until after the last one, in one process, and is asked for nothing but itself. */
	const beside = async () => {
		if (!exchange) return;
		const list = () => app.call('GET', '/api/asset-exchange', undefined, { 'x-beignet-asset-exchange': '1' });
		await until(async () => (await list()).body.result.exchanges[0].ready, 'the exchange to run');
		assert.equal(standIn.starts(EXCHANGE), 1);
		// It is ready a moment before the app has asked it for the last of these.
		const asked = () => [...new Set(standIn.asked(EXCHANGE))].sort();
		await until(() => asked().length > 2, 'the exchange to be asked for its health');
		assert.deepEqual(asked(), ['GET /health', 'GET /info', 'GET /x/assets/info']);
	};
	const make = { network: 'regtest', electrum: endpoint };

	await settled();
	await beside();
	for (const route of ['health', 'config', 'settings', 'wallets', 'guardians/candidates', 'wallets/unknown']) await ask('GET', 'api/' + route);
	await ask('GET', 'wallets/unknown/api/info');
	await ask('PUT', 'api/settings', { defaultNetwork: 'regtest', defaultElectrum: endpoint });
	await ask('POST', 'api/wallets', { name: 'Second', onchainOnly: true });
	await ask('POST', 'api/wallets', { ...make, network: 'nowhere' });
	await ask('POST', 'api/wallets/import', { ...make, name: 'Brought', mnemonic: WORDS.new });
	await ask('POST', 'api/wallets/import', { ...make, name: 'Twice', mnemonic: WORDS.new, onchainOnly: true });
	await ask('POST', 'api/wallets/import', { ...make, mnemonic: 'no words' });
	await settled();
	for (const wallet of await ask('GET', 'api/wallets')) {
		const own = 'api/wallets/' + wallet.id;
		for (const route of ['', '/paykit', '/ffor/candidates', '/errors', '/channel-events', '/direct-funding/fallbacks']) await ask('GET', own + route);
		await ask('POST', own + '/recovery-phrase');
		await ask('GET', `wallets/${wallet.id}/api/info?x=1`);
		await ask('POST', `wallets/${wallet.id}/api/label`, { label: 'x' });
		await ask('PATCH', own, { name: wallet.name + ' 2' });
		await settled();
		await ask('POST', own + '/stop');
		await ask('GET', `wallets/${wallet.id}/api/info`);
		if (wallet.desiredRunning) await ask('POST', own + '/start');
		await settled();
	}

	const { body: archive } = await app.call('POST', '/api/backup/export', { passphrase: PASSPHRASE });
	const payload = openArchive(archive, PASSPHRASE);
	done.push({ step: 'the backup file', status: 200, answer: { ...payload, files: Object.fromEntries(Object.entries(payload.files)
		.map(([name, entry]) => [name, readable(name, entry)])) } });
	const file = { passphrase: PASSPHRASE, archive: archive.toString('base64') };
	await ask('POST', 'api/backup/inspect', file);
	const [last] = (await settled()).slice(-1);
	await ask('DELETE', `api/wallets/${last.id}?purge=true`);
	await ask('DELETE', 'api/wallets/' + last.id);
	await ask('POST', 'api/backup/restore', file);
	await ask('POST', 'api/backup/restore', { ...file, confirm: true });
	await ask('POST', `api/wallets/${last.id}/start`);
	await settled();
	await beside();
	await app.stop();

	const own = JSON.parse(fs.readFileSync(path.join(data, 'registry.json'), 'utf8'));
	const result = plain({
		steps: done,
		registry: own,
		files: tree(data).filter((line) => !line.startsWith('asset-exchange')),
		daemons: own.map((rec) => ({
			id: rec.id,
			environment: machineless(standIn.environment(rec.id)),
			asked: [...new Set(standIn.asked(rec.id).filter((line) => !line.startsWith('GET ')))].sort()
		}))
	}, { root, electrumPort: endpoint.port, port });
	result.files.sort();
	return result;
}

function readable(name, entry) {
	const text = Buffer.from(entry.data ?? entry, 'base64').toString();
	return name.endsWith('.json') ? JSON.parse(text) : text;
}

function machineless(environment) {
	if (!environment) return null;
	const { PATH, __CF_USER_TEXT_ENCODING, ...rest } = environment;
	return Object.fromEntries(Object.entries(rest).sort());
}

/** The same value on every machine and in every run: folders, ports, ids, times and secrets get names. */
function plain(value, { root, electrumPort, port }) {
	const seen = new Map();
	const named = (kind, found) => {
		if (!seen.has(found)) seen.set(found, `<${kind} ${[...seen.values()].filter((n) => n.startsWith('<' + kind)).length + 1}>`);
		return seen.get(found);
	};
	const server = path.dirname(__dirname);
	const number = (n) => {
		if (n === electrumPort) return '<electrum>';
		if (n >= port && n < port + 60) return `<port ${n - port}>`;
		if (n >= port + 6000 && n < port + 6060) return `<listen ${n - port - 6000}>`;
		return n > 1.7e12 ? '<ms>' : n;
	};
	const text = (s) => s.replaceAll(fs.realpathSync(root), '<root>').replaceAll(root, '<root>').replaceAll(server, '<app>')
		.replace(/\b(?!2026-(0[56]-01|12-29)T10:00:00)\d{4}-\d\d-\d\dT\d\d[:-]\d\d[:-]\d\d[.-]\d{3}Z/g, '<time>')
		.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g, (uuid) => named('wallet', uuid))
		.replace(/\b(?!(.)\1{63}\b)[0-9a-f]{64,66}\b/g, (hex) => named('hex', hex))
		.replace(/\b[13-9a-km-uw-z]{52}\b/g, (key) => named('pubky', key))
		.replace(/^([a-z]{3,8} ){11,23}[a-z]{3,8}$/, (words) => (Object.values(WORDS).includes(words) ? words : named('words', words)))
		.replace(/\b\d{5}\b/g, (digits) => number(Number(digits)));
	const walk = (v) => {
		if (typeof v === 'string') return text(v);
		if (typeof v === 'number') return number(v);
		if (Array.isArray(v)) return v.map(walk);
		if (!v || typeof v !== 'object') return v;
		return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
	};
	return walk(still(value));
}

test("today's wallets stay as they were", { concurrency: true }, async (t) => {
	const cases = [['no wallet', 0], ['one wallet', 1], ['several wallets', 4]].map(([name, count]) =>
		t.test(`in an app with ${name}`, async (t) => {
			const result = await record(t, count);
			if (process.env.RECORD) recorded[name] = result;
			else compare(result, recorded[name]);
		}));
	cases.push(t.test('beside an asset exchange, but for what a backup says of it', { skip: !!process.env.RECORD }, async (t) => {
		const result = await record(t, 4, { exchange: true });
		const said = [];
		const without = JSON.parse(JSON.stringify(result, (key, value) => {
			if (key !== 'leftOut') return value;
			said.push(value);
		}));
		assert.deepEqual(said, Array(3).fill([{ name: 'Asset exchange', network: 'regtest' }]), 'the file, its inspection and its restore');
		assert.equal(JSON.stringify(result).includes(WORDS.f), false);
		compare(without, recorded['several wallets']);
	}));
	await Promise.all(cases);
	if (process.env.RECORD) {
		const rows = (list) => '[\n' + list.map((row) => JSON.stringify(row)).join(',\n') + '\n]';
		fs.writeFileSync(FIXTURE, '{\n' + Object.entries(recorded).sort().map(([name, parts]) =>
			`${JSON.stringify(name)}: {${Object.entries(parts).map(([key, list]) => `${JSON.stringify(key)}: ${rows(list)}`).join(',\n')}}`)
			.join(',\n') + '\n}\n');
	}
});

function compare(result, before) {
	for (const [i, { step, status, answer }] of before.steps.entries()) {
		assert.deepEqual(result.steps[i], { step, status, answer }, `step ${i}: ${step}`);
	}
	for (const key of ['steps', 'registry', 'files', 'daemons']) assert.deepEqual(result[key], before[key], key);
}
