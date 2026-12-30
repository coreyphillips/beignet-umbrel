// An asset exchange from its making to its removal: the node of an asset
// wallet reaches it by its link and finds that it can switch there, it stays
// itself over a stop and a start, it is not removed with money in it, and its
// words, imported as a wallet, bring back the bitcoin that was left in it.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { api, check, done, mine, raw, refusal, sendTo, w, waitFor } from './lib.mjs';

// The engine of the wallet's node, which runs beside this script.
const BIN = process.env.BEIGNET_BIN || path.resolve(import.meta.dirname, '../../.engine-prefix/node_modules/beignet/dist/cli/cli.js');
const DATA = process.env.DATA_DIR || path.join(import.meta.dirname, '.state/data');
// A manager in a container keeps the exchange's daemon and its files there. In the image the data folder is /data.
const CONTAINER = process.env.MANAGER_CONTAINER;
const inside = (...args) =>
	CONTAINER ? execFileSync('docker', ['exec', CONTAINER, ...args], { encoding: 'utf8' }) : execFileSync(args[0], args.slice(1), { encoding: 'utf8' });

const exchange = (route = '', method = 'GET', body = {}) =>
	api('/asset-exchange' + route, { method, body: method === 'GET' ? undefined : body, headers: { 'x-beignet-asset-exchange': '1' } });
const refused = async (code, ask) => {
	const said = await refusal(ask);
	return check(`refused with ${code}`, said?.code === code, said?.message);
};
const ready = (id) => waitFor('the exchange runs', async () => (await exchange('/' + id)).ready);
const linkOf = (id) =>
	waitFor('its link is there', async () => {
		const { link, linkProblem } = await exchange('/' + id);
		if (!link) throw new Error(linkProblem);
		return link;
	});

/** Asks the exchange's own daemon, which the app has no way to do for a page. */
function daemon(id, method, route, body) {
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
async function make() {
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

async function deposit(id, sats) {
	const { address } = daemon(id, 'POST', '/address/new', {});
	sendTo(address, sats);
	mine(1);
	await waitFor(`the exchange has ${sats} sats`, () => {
		daemon(id, 'POST', '/wallet/refresh', {});
		return daemon(id, 'GET', '/balance').onchain === sats;
	});
}

/** Imports the words as an ordinary wallet, which has to find these sats. */
async function bringBack(mnemonic, sats, kind = {}) {
	const { record } = await api('/wallets/import', { method: 'POST', body: { name: 'From an exchange', network: 'regtest', mnemonic, ...kind } });
	const found = await waitFor('the imported wallet sees bitcoin', async () => (await w(record.id, '/balance')).onchain || null, { timeoutMs: 180000 });
	check(`its words bring back the ${sats} sats that were in it${kind.onchainOnly ? ', also without Lightning' : ''}`, found === sats, `${found}`);
	return record.id;
}

/** The node of an asset wallet, in the module's own role for one. */
async function walletNode(primary) {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exchange-wallet-'));
	const server = net.createServer().listen(0, '0.0.0.0');
	const port = await new Promise((resolve) => server.on('listening', () => resolve(server.address().port)));
	await new Promise((resolve) => server.close(resolve));
	const loader = path.join(home, 'loader.js');
	const library = createRequire(BIN).resolve('@doberge/beignet/extension');
	fs.writeFileSync(loader, `exports.beignetExtension = require(${JSON.stringify(library)}).createAssetExtension({ role: 'wallet', primaryPeer: () => '${primary}', backup: 'app' });`, { mode: 0o600 });
	const env = {
		PATH: process.env.PATH, HOME: home, BEIGNET_DATA_DIR: path.join(home, 'data'), BEIGNET_API_TOKEN: 'regtest', BEIGNET_NETWORK: 'regtest',
		BEIGNET_DAEMON_HOST: '127.0.0.1', BEIGNET_DAEMON_PORT: String(port), BEIGNET_ELECTRUM_HOST: process.env.DEFAULT_ELECTRUM_HOST || '127.0.0.1',
		BEIGNET_ELECTRUM_PORT: process.env.DEFAULT_ELECTRUM_PORT || '60501', BEIGNET_ELECTRUM_TLS: 'false', BEIGNET_IROH: 'true'
	};
	execFileSync(process.execPath, [BIN, 'init', '--network', 'regtest', '--asset-conversion'], { env, stdio: 'ignore' });
	const proc = spawn(process.execPath, [BIN, 'start'], { env: { ...env, BEIGNET_EXTENSIONS: loader }, stdio: 'ignore' });
	const ask = (route, method = 'GET', body) => raw(`http://127.0.0.1:${port}${route}`, { method, body, headers: { Authorization: 'Bearer regtest' } });
	await waitFor("the wallet's module runs", async () => (await ask('/x/assets/info')).ready);
	return { ask, primary: async () => (await ask('/x/assets/info')).primary, end: () => { proc.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); } };
}

const there = await exchange();
if (!check('this app can make an exchange on regtest', there.networks.includes('regtest')) || !check('and has none yet', !there.exchanges.length)) done();

const first = await make();
const link = await linkOf(first.id);
const [, nodeId, endpointId, relay] = /^([0-9a-f]{66})@iroh:([0-9a-f]{64})\?relay=(.+)$/.exec(link) || [];
check('its link names its node and a relay', !!relay, link);
check('no route of a wallet knows it', (await refusal(() => w(first.id, '/info')))?.status === 404 && (await refusal(() => api(`/wallets/${first.id}`)))?.status === 404);

const node = await walletNode(nodeId);
try {
	await node.ask('/peer/connect', 'POST', { pubkey: nodeId, transport: 'iroh', endpointId, relayUrl: decodeURIComponent(relay) });
	const seen = await waitFor('the wallet sees an exchange that can switch', async () => {
		const primary = await node.primary();
		return primary?.connected && primary.converts && primary;
	});
	check('an asset wallet can switch through its link', true, JSON.stringify(seen));
	const [peer] = (await node.ask('/peers')).filter(({ pubkey }) => pubkey === nodeId);
	check('and is connected to it by the relay alone', peer?.iroh?.path === 'relay', JSON.stringify(peer?.iroh));
	const own = (await node.ask('/info')).nodeId;
	const behind = (await exchange('/' + first.id)).wallets;
	check('the exchange lists that wallet', behind.length === 1 && behind[0].nodeId === own && behind[0].connected && !behind[0].channel, JSON.stringify(behind));
	check('the network was told nothing of it', (await refusal(() => node.ask(`/graph/node?pubkey=${nodeId}`)))?.code === 'NOT_FOUND');

	const stopped = await exchange(`/${first.id}/stop`, 'POST');
	check('it stops', stopped.reason?.code === 'STOPPED' && !stopped.running);
	await waitFor('the wallet sees that it is gone', async () => !(await node.primary())?.connected);
	await exchange(`/${first.id}/start`, 'POST');
	await ready(first.id);
	check('and starts with the same link', (await linkOf(first.id)) === link);
	await waitFor('the wallet comes back by itself', async () => (await node.primary())?.converts, { timeoutMs: 300000 });
} finally {
	node.end();
}

await deposit(first.id, 50000);
await refused('EXCHANGE_HAS_MONEY', () => exchange('/' + first.id, 'DELETE', { name: 'Asset exchange' }));
await refused('EXCHANGE_WORDS', () => api('/wallets/import', { method: 'POST', body: { name: 'x', network: 'regtest', mnemonic: first.mnemonic, onchainOnly: true } }));

// Its files, copied: the engine never runs them again, and says so.
const folder = `${CONTAINER ? '/data' : DATA}/asset-exchange/${first.id}/data`;
await exchange(`/${first.id}/stop`, 'POST');
inside('sh', '-c', `cp -a '${folder}' '${folder}-copy' && mv '${folder}' '${folder}-first' && mv '${folder}-copy' '${folder}'`);
await exchange(`/${first.id}/start`, 'POST');
const lost = await waitFor('it says that it can never start here again', async () => {
	const state = await exchange('/' + first.id);
	return state.reason?.code === 'CANNOT_START_HERE' && state;
});
check('and is not tried again', lost.reason.retrying === false, lost.reason.message);
await refused('NAME_MISMATCH', () => exchange('/' + first.id, 'DELETE', { name: 'x' }));
check('it is removed all the same', (await exchange('/' + first.id, 'DELETE', { name: 'Asset exchange' })).deleted === true);
const wallets = [await bringBack(first.mnemonic, 50000)];

const second = await make();
check('the next one is another', second.id !== first.id && second.mnemonic !== first.mnemonic);
await deposit(second.id, 900);
check('one with next to nothing in it is removed', (await exchange('/' + second.id, 'DELETE', { name: 'Asset exchange' })).deleted === true);
check('and is on no list any more', !(await exchange()).exchanges.length);
wallets.push(await bringBack(second.mnemonic, 900, { onchainOnly: true }));
done({ wallets });
