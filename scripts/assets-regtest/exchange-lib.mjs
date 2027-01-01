// Shared by the scenarios of an asset exchange: the app's routes for it, its
// own daemon, one whose words are confirmed, and the node of an asset wallet.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { api, check, mine, raw, refusal, sendTo, waitFor } from './lib.mjs';

// The engine of a wallet's node, which runs beside the script.
const BIN = process.env.BEIGNET_BIN || path.resolve(import.meta.dirname, '../../.engine-prefix/node_modules/beignet/dist/cli/cli.js');
export const DATA = process.env.DATA_DIR || path.join(import.meta.dirname, '.state/data');
// A manager in a container keeps the exchange's daemon and its files there. In the image the data folder is /data.
export const CONTAINER = process.env.MANAGER_CONTAINER;
export const inside = (...args) =>
	CONTAINER ? execFileSync('docker', ['exec', CONTAINER, ...args], { encoding: 'utf8' }) : execFileSync(args[0], args.slice(1), { encoding: 'utf8' });

export const exchange = (route = '', method = 'GET', body = {}) =>
	api('/asset-exchange' + route, { method, body: method === 'GET' ? undefined : body, headers: { 'x-beignet-asset-exchange': '1' } });
export const refused = async (code, ask) => {
	const said = await refusal(ask);
	return check(`refused with ${code}`, said?.code === code, said?.message);
};
export const ready = (id) => waitFor('the exchange runs', async () => (await exchange('/' + id)).ready);
export const linkOf = (id) =>
	waitFor('its link is there', async () => {
		const { link, linkProblem } = await exchange('/' + id);
		if (!link) throw new Error(linkProblem);
		return link;
	});

/** Asks the exchange's own daemon, which the app has no way to do for a page. */
export function daemon(id, method, route, body) {
	const folder = CONTAINER ? '/data' : DATA;
	const { port } = JSON.parse(inside('cat', `${folder}/asset-exchange.json`)).find((rec) => rec.id === id);
	const token = inside('cat', `${folder}/asset-exchange/${id}/secrets/api_token`).trim();
	const ask = `fetch('http://127.0.0.1:${port}${route}', { method: '${method}', headers: { Authorization: 'Bearer ${token}', 'Content-Type': 'application/json' },
		body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then((r) => r.text()).then(console.log)`;
	const answer = JSON.parse(inside('node', '-e', ask));
	if (!answer.ok) throw new Error(`${method} ${route}: ${answer.error.message}`);
	return answer.result;
}

/** Makes one, confirms its words and gives back both. */
export async function make() {
	const [one, two] = await Promise.all([1, 2].map(() => exchange('', 'POST', { network: 'regtest' })));
	const { id } = one.exchange;
	check('two requests make one exchange', two.exchange.id === id);
	await ready(id);
	const before = await exchange('/' + id);
	check('no link before its words are confirmed', before.phrasePending && before.link === null);
	const { mnemonic } = await exchange(`/${id}/recovery-phrase`, 'POST');
	check('its words are 12', mnemonic.split(' ').length === 12);
	await exchange(`/${id}/phrase-saved`, 'POST');
	return { id, mnemonic };
}

export async function deposit(id, sats) {
	const { address } = daemon(id, 'POST', '/address/new', {});
	sendTo(address, sats);
	mine(1);
	await waitFor(`the exchange has ${sats} sats`, () => {
		daemon(id, 'POST', '/wallet/refresh', {});
		return daemon(id, 'GET', '/balance').onchain === sats;
	});
}

/** Has an engine that keeps its settings in this file go by the rules of mainnet on regtest. It reads that at each start, and neither the app nor the engine writes it. */
const withRules = (file) =>
	`const fs = require('fs'); const file = ${JSON.stringify(file)}; fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), mainnetRulesOnRegtest: true }));`;
/** The same for an exchange that no wallet has a channel with yet. */
export async function byMainnetsRules(id) {
	await exchange(`/${id}/stop`, 'POST');
	inside('node', '-e', withRules(`${CONTAINER ? '/data' : DATA}/asset-exchange/${id}/engine/.beignet/config.json`));
	await exchange(`/${id}/start`, 'POST');
	await ready(id);
}

/** The node of an asset wallet, in the module's own role for one. With `rules` it goes by those of mainnet. */
export async function walletNode(primary, { rules = false, electrum = { host: process.env.DEFAULT_ELECTRUM_HOST || '127.0.0.1', port: process.env.DEFAULT_ELECTRUM_PORT || '60501' } } = {}) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exchange-wallet-'));
	const server = net.createServer().listen(0, '0.0.0.0');
	const port = await new Promise((resolve) => server.on('listening', () => resolve(server.address().port)));
	await new Promise((resolve) => server.close(resolve));
	const loader = path.join(home, 'loader.js');
	const library = createRequire(BIN).resolve('@doberge/beignet/extension');
	fs.writeFileSync(loader, `exports.beignetExtension = require(${JSON.stringify(library)}).createAssetExtension({ role: 'wallet', primaryPeer: () => '${primary}', backup: 'app' });`, { mode: 0o600 });
	const env = {
		PATH: process.env.PATH, HOME: home, BEIGNET_DATA_DIR: path.join(home, 'data'), BEIGNET_API_TOKEN: 'regtest', BEIGNET_NETWORK: 'regtest',
		BEIGNET_DAEMON_HOST: '127.0.0.1', BEIGNET_DAEMON_PORT: String(port), BEIGNET_ELECTRUM_HOST: electrum.host,
		BEIGNET_ELECTRUM_PORT: String(electrum.port), BEIGNET_ELECTRUM_TLS: 'false', BEIGNET_IROH: 'true'
	};
	execFileSync(process.execPath, [BIN, 'init', '--network', 'regtest', '--asset-conversion'], { env, stdio: 'ignore' });
	if (rules) execFileSync(process.execPath, ['-e', withRules(path.join(home, '.beignet/config.json'))]);
	const ask = (route, method = 'GET', body) => raw(`http://127.0.0.1:${port}${route}`, { method, body, headers: { Authorization: 'Bearer regtest' } });
	let proc;
	process.on('exit', () => proc?.kill('SIGKILL'));
	const start = async () => {
		proc = spawn(process.execPath, [BIN, 'start'], { env: { ...env, BEIGNET_EXTENSIONS: loader }, stdio: 'ignore' });
		await waitFor("the wallet's module runs", async () => (await ask('/x/assets/info')).ready);
	};
	await start();
	const { nodeId } = await ask('/info');
	return {
		nodeId, ask, start, stop: () => proc.kill('SIGKILL'), pause: () => proc.kill('SIGSTOP'), primary: async () => (await ask('/x/assets/info')).primary,
		end: () => { proc.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); }
	};
}

/** Connects it to an exchange by its link. */
export const connect = (node, link) => {
	const [, pubkey, endpointId, relay] = /^([0-9a-f]{66})@iroh:([0-9a-f]{64})\?relay=(.+)$/.exec(link);
	return node.ask('/peer/connect', 'POST', { pubkey, transport: 'iroh', endpointId, relayUrl: decodeURIComponent(relay) });
};
