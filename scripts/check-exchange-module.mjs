/**
 * Taken from chicory-umbrel, scripts/check-asset-module.mjs, at f94a9e2, and changed.
 *
 * node scripts/check-exchange-module.mjs <engine prefix> <the exchange's loader.js>
 *
 * Starts the packaged engine once with the packaged asset module, on a wallet
 * that is thrown away. In an image where the module does not attach, no asset
 * exchange would trade, so its build fails here. It fails too when an offer does
 * not get the price that the app writes for it, and when the module's answers
 * lack a name that the app reads. Where the engine names that it runs such a
 * wallet on mainnet, the wallet is started once more by the rules that hold
 * there, still on regtest, and the module has to name its limits and keep the
 * list of wallets that the app gives it.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const WAIT_MS = 120_000;
/** What the app reads of the module's answer (manager/server/exchange, manager/ui/src/lib/asset-exchange.js), by where it stands. */
const READ = {
	'': ['now', 'stopped', 'day', 'assets', 'coins', 'terms', 'warnings'],
	'assets.0': ['assetId', 'unit', 'offer', 'price', 'units', 'wallets', 'today', 'quoted', 'underWay'],
	'assets.0.unit': ['name', 'ticker', 'decimals', 'source'],
	'assets.0.units': ['inChannels', 'coming', 'onChain', 'pieces', 'switchable'],
	'assets.0.price': ['rate', 'reason'],
	'assets.0.today.out': ['used', 'left'],
	'assets.0.underWay.in': ['units'],
	coins: ['free', 'unconfirmed', 'withUnits', 'keep'],
	'coins.keep': ['wallets', 'sats', 'needsSats', 'missingSats', 'enoughFor', 'split', 'reason']
};
const LIMITS = ['leastSats', 'mostSats', 'walletsSats', 'mintedSince'];
const LISTED = ['named', 'walletsSats', 'mostWalletsSats'];
const WALLET = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const ASSET = '5a'.repeat(32);
const OFFER = { assetId: ASSET, spreadPpm: 10000, dailyUnits: { out: '39600', in: '39600' }, maxUnitsOut: '21780', maxUnitsIn: '39600', room: { sharePpm: 500000, maxUnits: '10890' } };
const RATE = 10001250.5;
const [prefix, loader] = process.argv.slice(2).map((name) => path.resolve(name));
const modules = path.join(prefix, 'node_modules');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exchange-module-'));
const server = net.createServer().listen(0, '0.0.0.0');
const port = await new Promise((resolve) => server.on('listening', () => resolve(server.address().port)));
await new Promise((resolve) => server.close(resolve));
const token = 'build-check';
const env = {
	PATH: process.env.PATH, HOME: home, BEIGNET_DATA_DIR: path.join(home, 'data'), BEIGNET_API_TOKEN: token,
	BEIGNET_NETWORK: 'regtest', BEIGNET_DAEMON_HOST: '127.0.0.1', BEIGNET_DAEMON_PORT: String(port),
	BEIGNET_ELECTRUM_HOST: '127.0.0.1', BEIGNET_ELECTRUM_PORT: '9', BEIGNET_ELECTRUM_TLS: 'false',
	EXCHANGE_MODULES: modules, EXCHANGE_PRICE_FILE: path.join(home, 'price.json')
};
const own = createRequire(loader);
const cli = path.join(modules, 'beignet/dist/cli/cli.js');
execFileSync(process.execPath, [cli, 'init', '--network', 'regtest', '--asset-conversion'], { env, stdio: 'ignore' });

const ask = (route, body) => fetch(`http://127.0.0.1:${port}/x/assets/${route}`,
	{ headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body && { method: 'POST', body: JSON.stringify(body) }) })
	.then((response) => response.json()).catch(() => null);

/** Starts it, and answers with what the module says of itself once it is ready. */
async function start() {
	const daemon = spawn(process.execPath, [cli, 'start'], { env: { ...env, BEIGNET_EXTENSIONS: loader }, stdio: 'inherit' });
	let answer = null;
	const until = Date.now() + WAIT_MS;
	while (daemon.exitCode === null && Date.now() < until && (!answer || answer.result?.ready === false)) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		answer = await ask('info');
	}
	const { ready, role } = answer?.result ?? {};
	return { daemon, answer, runs: daemon.exitCode === null && ready === true && role === 'primary' };
}
const stop = (daemon) => new Promise((resolve) => (daemon.exitCode === null && daemon.kill('SIGKILL') ? daemon.once('exit', resolve) : resolve()));

/** What the app reads where the network limits an exchange, and is not there. */
async function unlimited() {
	const file = path.join(home, '.beignet/config.json');
	const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ ...settings, mainnetRulesOnRegtest: true }));
	const { daemon, answer, runs } = await start();
	const { limits } = answer?.result ?? {};
	const list = runs && (await ask('primary/wallets', { wallets: [WALLET] }))?.result;
	await stop(daemon);
	return [...LIMITS.filter((name) => !limits?.[name]).map((name) => `limits.${name}`), ...LISTED.filter((name) => list?.[name] == null), ...(isDeepStrictEqual(list?.named, [WALLET]) ? [] : ['the wallet that was named'])];
}

const { daemon, answer, runs } = await start();
let said = runs && (await ask('primary/coins', { keep: { wallets: 2, sats: 200000 } }));
const [offer] = said?.ok ? [(await ask('primary/offers', { offers: [OFFER] }))?.result?.assets?.[0]?.offer] : [];
if (offer) {
	const { systemClock: clock } = own('../price/clock');
	own('../price/file').writeRate(env.EXCHANGE_PRICE_FILE, { asset: ASSET, rate: String(RATE), price: '100012.505', market: 'usd', from: ['kraken', 'coinbase'], typed: null, at: clock.now(), up: clock.uptime() }, clock);
	// It asks for the price whenever it is told an offer.
	await ask('primary/offers', { offers: [OFFER] });
	for (const end = Date.now() + 5000; Date.now() < end && said?.result?.assets?.[0]?.price?.rate !== RATE;) {
		await new Promise((resolve) => setTimeout(resolve, 200));
		said = await ask('primary');
	}
}
await stop(daemon);
const missing = runs && own('../engine').assetWalletsOnMainnet(cli) ? await unlimited() : [];
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
if (!runs) {
	console.error('The asset module does not run on this engine: ' + JSON.stringify(answer));
	process.exit(1);
}
const at = (where) => where.split('.').filter(Boolean).reduce((part, name) => part?.[name], said?.result);
const unknown = Object.entries(READ).flatMap(([where, names]) => names.filter((name) => !Object.hasOwn(at(where) ?? {}, name)).map((name) => `${where}.${name}`));
if (!isDeepStrictEqual(offer, OFFER) || at('assets.0.price')?.rate !== RATE || unknown.length) {
	console.error(`The asset module does not take the offer or its price${unknown.length ? `, or does not say ${unknown.join(', ')}` : ''}: ` + JSON.stringify(said));
	process.exit(1);
}
if (missing.length) {
	console.error(`The engine makes such a wallet on mainnet too, and by the rules of it the asset module does not say ${missing.join(', ')}.`);
	process.exit(1);
}
console.log('The asset module runs on this engine, and takes an offer with its price.');
