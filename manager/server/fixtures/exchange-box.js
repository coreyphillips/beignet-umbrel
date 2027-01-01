'use strict';

/**
 * An app with today's wallets as they can be and an asset exchange whose words
 * are confirmed, all over one stand-in world (stand-in-lightning.js). Its waits
 * are short, and it can be made to end at a chosen point (hurry.js).
 */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { ORDINARY, box, nodeIdOf, until } = require('./stand-in');

const id = (letter) => `${letter.repeat(8)}-0000-0000-0000-000000000000`;
const PHONE_PRIMARY = '02' + '33'.repeat(32);
/** Without Lightning, the primary of others, one with little, one behind a primary, and one that is stopped. */
const [SPENDING, HUB, SMALL, PHONE, AWAY] = [ORDINARY.id, ...['b', 'c', 'd', 'e'].map(id)];
const WALLETS = {
	[SPENDING]: { name: 'Spending', onchainOnly: true, running: true },
	[HUB]: { name: 'Hub', liquidityProvider: true, running: true },
	[SMALL]: { name: 'Small', running: true },
	[PHONE]: { name: 'Phone', running: true, lfbw: { enabled: true, mode: 'external', primaryWalletId: null, primaryUri: `${PHONE_PRIMARY}@127.0.0.1:9`, trusted: false, initialChannelSats: 0, setup: 'ready' } },
	[AWAY]: { name: 'Away', running: false }
};
const TIMES = { ask: 50, watch: 50, answer: 2000, act: 1500, step: 50, unseen: 700, walletsFirst: 5000 };

function layOutWallets(own, ids) {
	const common = { network: 'regtest', electrum: own.endpoint, onchainOnly: false, createdAt: '2026-05-01T10:00:00.000Z', recovery: { mode: 'off', guardians: [] }, networkMode: 'clearnet', publicHost: '203.0.113.7', iroh: { enabled: false } };
	for (const wallet of ids) {
		const base = path.join(own.data, 'wallets', wallet);
		for (const dir of ['home', 'data', 'secrets']) fs.mkdirSync(path.join(base, dir), { recursive: true });
		fs.writeFileSync(path.join(base, 'secrets/mnemonic'), ORDINARY.words);
		fs.writeFileSync(path.join(base, 'secrets/api_token'), wallet[0].repeat(64));
	}
	fs.writeFileSync(path.join(own.data, 'registry.json'), JSON.stringify(ids.map((wallet, i) => ({ id: wallet, ...common, port: own.port + i, ...WALLETS[wallet] }))));
}

/** `coins`: what each wallet has, by its ID. The exchange's own go by the ID that it gets. `times`, `prices` and `env`: see hurry.js. */
async function withExchange(t, { ids = Object.keys(WALLETS), coins = {}, server, times, prices, env: more } = {}) {
	const hurried = path.join(__dirname, 'hurry.js');
	const own = await box(t, { ports: ids.length + 2, server });
	const plan = path.join(own.root, 'hurry.json');
	const env = { CHILD_PORT_BASE: String(own.port), CHILD_PORT_MAX: String(own.port + ids.length + 1), HURRY: plan, NODE_OPTIONS: '--require=' + hurried, ...more };
	const world = own.standIn.world({ coins });
	layOutWallets(own, ids);
	const start = async (stop) => {
		fs.writeFileSync(plan, JSON.stringify({ times: { ...TIMES, ...times }, prices, stop }));
		await own.run({ env });
	};
	await start();
	await until(async () => (await own.app.call('GET', '/api/wallets')).body.result.every((one) => !one.desiredRunning || (one.healthy && (one.onchainOnly || one.nodeId))), 'the wallets');
	const { body } = await own.make();
	assert.equal(body.ok, true, JSON.stringify(body));
	const { id: made } = body.result.exchange;
	await own.reaches(made, 'ready');
	await own.ask('POST', `/${made}/phrase-saved`);
	const app = {
		own, world, id: made,
		node: nodeIdOf(path.join(own.data, 'asset-exchange', made, 'data')),
		says: (answers, wallet = made) => own.standIn.says(answers, wallet),
		ask: (method, route = '', given = undefined) => own.ask(method, `/${made}${route}`, given),
		look: async () => (await app.ask('GET')).body.result,
		wallets: async () => (await own.app.call('GET', '/api/wallets')).body.result,
		/** As when the power goes: nothing of the app is left, and what it has written is. */
		async cut() {
			own.app.kill();
			const daemons = Object.values(world.read().nodes).map(({ pid }) => String(pid));
			// A number may have gone to somebody else's program meanwhile.
			const ours = () => daemons.filter((pid) => spawnSync('ps', ['-o', 'command=', '-p', pid], { encoding: 'utf8' }).stdout.includes(own.root));
			for (const pid of ours()) process.kill(Number(pid), 'SIGKILL');
			await until(() => !ours().length, 'its daemons to end');
			await own.app.stop();
		},
		/** Starts it over what is there, to end at `stop` (hurry.js). */
		async again(stop) {
			await start(stop);
			await own.reaches(made, 'ready');
		}
	};
	return app;
}

const code = (answer) => [answer.status, answer.body.error?.code];

module.exports = { AWAY, HUB, PHONE, PHONE_PRIMARY, SMALL, SPENDING, WALLETS, code, withExchange };
