'use strict';

/**
 * Run with: npm test (from manager/), and with ASSETS_ENGINE_PREFIX for the
 * engine that the image installs. Without it this is skipped.
 * Taken from chicory-umbrel, server/asset-init.test.js, at f94a9e2.
 *
 * The app can end while the engine's own `init` runs. Here that one is killed
 * before each of its writes, and the next try has to end in one exchange.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PREFIX = process.env.ASSETS_ENGINE_PREFIX;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-exchange-init-'));
const data = path.join(root, 'data');
process.env.DATA_DIR = data;
const { engine, layOut } = require('../fixtures/stand-in');
const standIn = engine(path.join(root, 'engine'), { real: PREFIX && path.resolve(PREFIX, 'node_modules/beignet/dist/cli/cli.js') });
process.env.BEIGNET_BIN = standIn.bin;
const { WalletManager } = require('../wallet-manager');
const { makeExchange } = require('./maker');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const read = (...file) => fs.readFileSync(path.join(data, 'asset-exchange', ...file), 'utf8');
function make() {
	const { exchange } = new WalletManager();
	exchange.registry.load();
	return makeExchange(exchange, 'regtest', { host: '127.0.0.1', port: 9, tls: false });
}
function fresh(stopInit) {
	fs.rmSync(data, { recursive: true, force: true });
	layOut(data);
	standIn.says({ stopInit });
}

test('killed at any write of the real init, the next try ends in one exchange', { skip: !PREFIX && 'set ASSETS_ENGINE_PREFIX' }, async () => {
	const count = path.join(root, 'writes');
	fresh({ count });
	await make();
	const writes = Number(fs.readFileSync(count, 'utf8'));
	assert.ok(writes > 20, `only ${writes} writes were seen`);
	for (let at = 1; at <= writes; at++) {
		fresh({ at });
		await assert.rejects(make(), { code: 'MAKING_FAILED' }, `write ${at}`);
		standIn.says({});
		const id = await make();
		const records = JSON.parse(fs.readFileSync(path.join(data, 'asset-exchange.json')));
		assert.deepEqual(records.map((rec) => rec.id), [id], `write ${at}`);
		assert.deepEqual(fs.readdirSync(path.join(data, 'asset-exchange')), [id], `write ${at}`);
		assert.equal(read(id, 'secrets/mnemonic'), JSON.parse(read(id, 'engine/.beignet/config.json')).mnemonic);
		const settled = fs.readdirSync(path.join(data, 'asset-exchange', id, 'engine/.beignet')).filter((name) => !name.endsWith('.tmp'));
		assert.deepEqual(settled, ['config.json'], `write ${at}`);
	}
});
