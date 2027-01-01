'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * Who can reach an asset exchange, and what the rest of the app knows of it:
 * its port and its words are taken, a backup says that it is not in it, and
 * no route of a wallet answers for it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ORDINARY, SERVER, box } = require('../fixtures/stand-in');
const { buildPayload, openArchive, payloadFiles, sealArchive } = require('../backup');

const HEADER = { 'x-beignet-asset-exchange': '1' };
const PASSPHRASE = 'a long passphrase for a test';
const code = (answer) => [answer.status, answer.body.error?.code];

async function ready(t, options) {
	const own = await (await box(t, options)).run();
	const { body } = await own.make();
	assert.equal(body.ok, true, JSON.stringify(body));
	const { id } = body.result.exchange;
	await own.reaches(id, 'ready');
	return { own, id, app: own.app, words: own.folder(id) + '/secrets/mnemonic' };
}

const routesOf = (id) => [['GET', ''], ['POST', '', { network: 'regtest' }], ['GET', '/' + id], ['PATCH', '/' + id, { electrum: { host: 'x', port: 1 } }],
	['POST', `/${id}/recovery-phrase`], ['POST', `/${id}/phrase-saved`], ['POST', `/${id}/start`], ['POST', `/${id}/stop`],
	['DELETE', '/' + id, { name: 'Asset exchange' }],
	['POST', `/${id}/named`, { wallet: '02' + 'ab'.repeat(32), name: 'Anna' }], ['DELETE', `/${id}/named/:nodeId`],
	['POST', `/${id}/wallets`, { wallets: 1, sats: 100000 }], ['POST', `/${id}/bitcoin-address`], ['GET', `/${id}/assets`],
	['POST', `/${id}/sending`, { address: 'bcrt1qsomebodyelse' }], ['POST', `/${id}/sending/confirm`, { requestId: 'x' }], ['POST', `/${id}/sending/cancel`, { requestId: 'x' }],
	['POST', `/${id}/unit-addresses`, { assetId: 'ab'.repeat(32), units: '1', pieces: 1 }], ['DELETE', `/${id}/unit-addresses/:address`],
	['POST', `/${id}/offer/numbers`], ['PUT', `/${id}/offer`], ['POST', `/${id}/offer/raise`], ['POST', `/${id}/offer/typed`], ['PUT', `/${id}/offer/price`], ['POST', `/${id}/offer/selling`],
	['POST', `/${id}/trading/stop`], ['POST', `/${id}/trading/start`],
	['GET', `/${id}/wallet-channels/:channelId/closing`], ['POST', `/${id}/wallet-channels/:channelId/close`, { by: 'force', sure: true }],
	['GET', `/${id}/network-channel`], ['POST', `/${id}/network-channel`, { walletId: ORDINARY.id }], ['POST', `/${id}/network-channel/even`],
	['GET', `/${id}/network-channel/closing`], ['POST', `/${id}/network-channel/close`], ['GET', '/anything/else']];

test('every one of its routes is in this test', () => {
	const source = fs.readFileSync(path.join(__dirname, 'routes.js'), 'utf8');
	const known = new Set(routesOf(':id').map(([method, route]) => `${method} ${route || '/'}`));
	const found = [...source.matchAll(/router\.(get|post|patch|put|delete)\('([^']+)'/g)].map(([, method, route]) => `${method.toUpperCase()} ${route}`);
	assert.ok(found.length >= 34);
	assert.deepEqual(found.filter((route) => !known.has(route)), []);
});

test('another program on the network of the apps reaches none of its routes, also before the app knows its proxy', async (t) => {
	const lan = Object.values(os.networkInterfaces()).flat().find((one) => one.family === 'IPv4' && !one.internal)?.address;
	if (!lan && !process.env.CI) return t.skip('this machine has no address but its own');
	const own = await box(t);
	const names = path.join(own.root, 'no-names.js');
	fs.writeFileSync(names, "require('node:dns').promises.lookup = async () => { throw new Error('no names here'); };");
	const env = { CHILD_PORT_BASE: String(own.port), CHILD_PORT_MAX: String(own.port + 3), BEIGNET_TRUST_ALL: '', NODE_OPTIONS: '--require=' + names };
	await own.run({ env });
	const { id } = (await own.make()).body.result.exchange;
	await own.reaches(id, 'ready');
	const before = own.records();
	const from = (method, route, body) => fetch(`http://${lan}:${own.port + SERVER}${route}`, {
		method, headers: { ...HEADER, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {})
	});
	assert.equal((await from('GET', '/api/wallets')).status, 200, 'the app does not know its proxy yet');
	for (const [method, route, body] of routesOf(id)) {
		const answer = await from(method, '/api/asset-exchange' + route, body);
		assert.equal(answer.status, 403, `${method} ${route}`);
		assert.deepEqual(await answer.json(), { ok: false, error: { code: 'FORBIDDEN', message: 'Forbidden' } });
	}
	assert.deepEqual(own.records(), before);
	assert.equal((await own.ask('GET', '/' + id)).status, 200);
});

test('a page from elsewhere reaches none of its routes', async (t) => {
	const { own, id, app } = await ready(t);
	const before = own.records();
	const there = { ...HEADER, Origin: app.origin };
	for (const [what, headers] of Object.entries({
		'without the page\'s header': {},
		'from another origin': { ...HEADER, Origin: 'http://evil.example' },
		'from the origin of a file': { ...HEADER, Origin: 'null' },
		'said to be from another site': { ...there, 'Sec-Fetch-Site': 'cross-site' },
		'said to be from the same site': { ...there, 'Sec-Fetch-Site': 'same-site' }
	})) for (const [method, route, body] of routesOf(id)) {
		const answer = await app.call(method, '/api/asset-exchange' + route, body, headers);
		assert.deepEqual(code(answer), [403, 'FORBIDDEN'], `${what}: ${method} ${route}`);
		assert.equal(answer.headers.get('cache-control'), 'no-store');
	}
	const plain = await fetch(app.origin + `/api/asset-exchange/${id}/recovery-phrase`, { method: 'POST', headers: { ...HEADER, 'Content-Type': 'text/plain' }, body: '{}' });
	assert.equal(plain.status, 403, 'a form can be sent from anywhere');
	assert.deepEqual(own.records(), before);
	assert.equal((await app.call('GET', '/api/asset-exchange', undefined, there)).status, 200);
});

test('no route of a wallet knows it', async (t) => {
	const { own, id, app } = await ready(t);
	const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
	const lnurl = [...source.matchAll(/\['(\w+)', 'lnurl\w+'\]/g)].map(([, name]) => name);
	assert.equal(lnurl.length, 5);
	const written = [...source.matchAll(/api\.(get|post|patch|put|delete)\(\s*['`](\/wallets\/:id[^'`]*)['`]/g)];
	const others = source.match(/app\.(?:get|use)\('(?:\/api)?\/wallets\/:id/g).length;
	assert.equal(written.length, source.match(/\/wallets\/:id/g).length - others, 'a route is written in a way that this does not find');
	const routes = written.flatMap(([, method, route]) => (route.endsWith('/${route}') ? lnurl.map((name) => route.replace('${route}', name)) : [route])
		.map((one) => [method.toUpperCase(), '/api' + one]));
	routes.push(['GET', '/wallets/:id/api/info'], ['GET', '/wallets/:id/api/transactions'], ['POST', '/wallets/:id/api/send'], ['GET', '/wallets/:id/api/x/assets/primary']);
	const nobody = crypto.randomUUID();
	const starts = own.standIn.starts(id);
	const asked = () => own.standIn.asked(id).filter((line) => !['GET /x/assets/info', 'GET /health', 'GET /info'].includes(line));
	const before = asked();
	for (const [method, route] of routes) {
		const answer = async (one) => {
			const { status, body } = await app.call(method, route.replace(':id', one), {});
			return { status, body: JSON.parse(JSON.stringify(body).replaceAll(one, '<id>')) };
		};
		const expected = await answer(nobody);
		assert.deepEqual(await answer(id), expected, `${method} ${route}`);
		if (route.startsWith('/wallets/')) assert.equal(expected.status, 404, route);
	}
	assert.deepEqual(asked(), before);
	assert.equal((await own.state(id)).ready, true);
	assert.equal(own.standIn.starts(id), starts);
	assert.deepEqual(own.wallets().map((rec) => rec.id), [ORDINARY.id]);
});

test('its port is taken for a new wallet and for a restored one', async (t) => {
	const { own, id, app } = await ready(t);
	const wallet = (name) => app.call('POST', '/api/wallets', { name, network: 'regtest', electrum: own.endpoint, onchainOnly: true, recoveryMode: 'off' });
	for (const port of [0, 1, 2]) assert.equal((await wallet('w' + port)).body.result.record.id.length, 36);
	assert.deepEqual(own.wallets().map(({ port }) => port).sort(), [3101, own.port, own.port + 1, own.port + 2].sort());
	assert.deepEqual(code(await wallet('one more')), [507, 'NO_PORT']);
	const [, last] = own.wallets();
	assert.equal((await app.call('DELETE', `/api/wallets/${last.id}?purge=false`)).status, 200);

	const archive = archiveOf(t, [{ id: crypto.randomUUID(), name: 'Restored', port: own.port + 3, words: ORDINARY.words }]);
	const { body } = await app.call('POST', '/api/backup/restore', { passphrase: PASSPHRASE, archive, confirm: true });
	assert.equal(body.ok, true, JSON.stringify(body));
	assert.equal(body.result.restored[0].port, last.port);
	assert.equal((await own.state(id)).ready, true);
});

test('a wallet with its words, which an app from before the exchange let in, is named', async (t) => {
	const { own, id, app, words } = await ready(t);
	const warnings = async () => (await own.ask('GET', '/' + id)).body.result.warnings?.filter(({ press }) => !press) ?? null;
	await own.ask('POST', `/${id}/phrase-saved`);
	assert.deepEqual(await warnings(), []);
	fs.copyFileSync(words, path.join(own.data, 'wallets', ORDINARY.id, 'secrets/mnemonic'));
	const named = [{ code: 'WORDS_IN_USE', message: 'The wallet "Spending" on this Umbrel has the words of this exchange, and two with the same words can lose money. Close that wallet\'s channels, if it has any, then delete it.' }];
	assert.deepEqual(await warnings(), named);
	await own.ask('POST', `/${id}/stop`);
	assert.deepEqual(await warnings(), named, 'also while it is stopped');
	assert.equal((await app.call('DELETE', `/api/wallets/${ORDINARY.id}?purge=false`)).status, 200);
	assert.equal(await warnings(), null);
});

test('its words are refused as a wallet while it is here', async (t) => {
	const { own, id, app, words } = await ready(t);
	const mnemonic = fs.readFileSync(words, 'utf8');
	const before = own.wallets();
	const archive = archiveOf(t, [{ id: crypto.randomUUID(), name: 'Other', port: 3102, words: 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong' },
		{ id: crypto.randomUUID(), name: 'The same', port: 3103, words: mnemonic + '\n' }]);
	const tries = {
		import: () => app.call('POST', '/api/wallets/import', { name: 'x', network: 'regtest', electrum: own.endpoint, mnemonic: ` ${mnemonic.toUpperCase()}  ` }),
		inspection: () => app.call('POST', '/api/backup/inspect', { passphrase: PASSPHRASE, archive }),
		restore: () => app.call('POST', '/api/backup/restore', { passphrase: PASSPHRASE, archive }),
		'restore, confirmed': () => app.call('POST', '/api/backup/restore', { passphrase: PASSPHRASE, archive, confirm: true })
	};
	const refused = async (what, end) => {
		for (const [name, ask] of Object.entries(tries)) {
			const answer = await ask();
			assert.deepEqual(code(answer), [409, 'EXCHANGE_WORDS'], `${what}: ${name}`);
			assert.match(answer.body.error.message, end);
			assert.equal(answer.body.error.message.includes(mnemonic.split(' ').slice(0, 2).join(' ')), false);
		}
		assert.deepEqual(own.wallets(), before);
	};
	await refused('while it is here', /Remove the exchange first\.$/);
	await app.stop();
	const list = path.join(own.data, 'asset-exchange.json');
	const records = fs.readFileSync(list);
	fs.writeFileSync(list, '[');
	await own.run();
	tries.import = () => own.app.call('POST', '/api/wallets/import', { name: 'x', network: 'regtest', electrum: own.endpoint, mnemonic });
	tries.inspection = () => own.app.call('POST', '/api/backup/inspect', { passphrase: PASSPHRASE, archive });
	tries.restore = tries['restore, confirmed'] = () => own.app.call('POST', '/api/backup/restore', { passphrase: PASSPHRASE, archive, confirm: true });
	await refused('while its list cannot be read', /cannot be read, so it is not known whether that one is still here\.$/);
	await own.app.stop();
	fs.writeFileSync(list, records);
	await own.run();
	await own.reaches(id, 'ready');
	assert.equal((await own.remove(id)).status, 200);
	const { body } = await tries.import();
	assert.equal(body.ok, true, 'once it is removed, its words are a wallet: ' + JSON.stringify(body));
});

test('a backup file has nothing of it, and says so by name', async (t) => {
	const { own, id, app, words } = await ready(t);
	const file = await app.call('POST', '/api/backup/export', { passphrase: PASSPHRASE });
	assert.equal(file.status, 200);
	const payload = openArchive(file.body, PASSPHRASE);
	assert.deepEqual(payload.leftOut, [{ name: 'Asset exchange', network: 'regtest' }]);
	const inside = [...payloadFiles(payload)].map(([name, { data }]) => name + '\n' + data.toString('utf8')).join('\n');
	assert.ok(inside.includes(ORDINARY.words));
	for (const secret of [id, 'asset-exchange', fs.readFileSync(words, 'utf8')]) assert.equal(inside.includes(secret), false, secret);
	const inspected = await app.call('POST', '/api/backup/inspect', { passphrase: PASSPHRASE, archive: file.body.toString('base64') });
	assert.deepEqual(inspected.body.result.leftOut, payload.leftOut);
	const exported = async () => openArchive((await own.app.call('POST', '/api/backup/export', { passphrase: PASSPHRASE })).body, PASSPHRASE);
	await app.stop();
	const list = path.join(own.data, 'asset-exchange.json');
	const records = fs.readFileSync(list);
	fs.writeFileSync(list, '[');
	await own.run();
	assert.deepEqual((await exported()).leftOut, [{ name: 'Asset exchange', network: null }], 'also when its list cannot be read');
	await own.app.stop();
	fs.writeFileSync(list, records);
	await own.run();
	await own.reaches(id, 'ready');
	assert.equal((await own.remove(id)).status, 200);
	assert.equal('leftOut' in await exported(), false);
});

/** A backup file of these wallets, as the app writes one. */
function archiveOf(t, wallets) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-archive-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const records = wallets.map(({ words, ...rec }) => ({ network: 'regtest', electrum: { host: '127.0.0.1', port: 9, tls: false }, onchainOnly: true, running: false, ...rec }));
	fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify(records));
	fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
	for (const { id, words } of wallets) {
		const secrets = path.join(dir, 'wallets', id, 'secrets');
		fs.mkdirSync(secrets, { recursive: true });
		fs.writeFileSync(path.join(secrets, 'mnemonic'), words);
		fs.writeFileSync(path.join(secrets, 'api_token'), 'b'.repeat(64));
	}
	const payload = buildPayload({ dataDir: dir, walletIds: wallets.map(({ id }) => id), app: 'x', engine: 'x', createdAt: new Date().toISOString() });
	return sealArchive(payload, PASSPHRASE).toString('base64');
}
