/**
 * Taken from chicory-umbrel, scripts/check-asset-module.mjs, at f94a9e2, and changed.
 *
 * node scripts/check-exchange-module.mjs <engine prefix> <the exchange's loader.js>
 *
 * Starts the packaged engine once with the packaged asset module, on a wallet
 * that is thrown away. In an image where the module does not attach, no asset
 * exchange would trade, so its build fails here. It fails too when the module's
 * answer about the exchange's bitcoin lacks a name that the app reads.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const WAIT_MS = 120_000;
/** What the app reads of `coins.keep` (manager/server/exchange, manager/ui/src/lib/asset-exchange.js). */
const KEEP = ['wallets', 'sats', 'needsSats', 'missingSats', 'enoughFor', 'split', 'reason'];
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
	EXCHANGE_MODULES: modules
};
const cli = path.join(modules, 'beignet/dist/cli/cli.js');
execFileSync(process.execPath, [cli, 'init', '--network', 'regtest', '--asset-conversion'], { env, stdio: 'ignore' });
const daemon = spawn(process.execPath, [cli, 'start'], { env: { ...env, BEIGNET_EXTENSIONS: loader }, stdio: 'inherit' });

const ask = (route, body) => fetch(`http://127.0.0.1:${port}/x/assets/${route}`,
	{ headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body && { method: 'POST', body: JSON.stringify(body) }) })
	.then((response) => response.json()).catch(() => null);

let answer = null;
const until = Date.now() + WAIT_MS;
while (daemon.exitCode === null && Date.now() < until && (!answer || answer.result?.ready === false)) {
	await new Promise((resolve) => setTimeout(resolve, 200));
	answer = await ask('info');
}
const { ready, role } = answer?.result ?? {};
const runs = daemon.exitCode === null && ready === true && role === 'primary';
const kept = runs && (await ask('primary/coins', { keep: { wallets: 2, sats: 200000 } }));
daemon.kill('SIGKILL');
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
if (!runs) {
	console.error('The asset module does not run on this engine: ' + JSON.stringify(answer));
	process.exit(1);
}
const unknown = KEEP.filter((name) => !Object.hasOwn(kept?.result?.coins?.keep ?? {}, name));
if (unknown.length) {
	console.error(`The asset module does not say ${unknown.join(', ')} of the bitcoin that it keeps: ` + JSON.stringify(kept));
	process.exit(1);
}
console.log('The asset module runs on this engine.');
