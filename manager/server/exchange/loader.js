'use strict';

/**
 * What the wallet engine loads into an asset exchange's daemon, and nowhere
 * else: the asset module in the role of the primary. The library is installed
 * beside the engine, and this is the only file that names it.
 */
const { createRequire } = require('node:module');
const path = require('node:path');
const { readRate } = require('../price/file');

const ENTRY = '@doberge/beignet/extension';

const from = (modules) => createRequire(path.join(modules, 'exchange.js'));

/** Whether this folder of packages has the library, with the entry that this needs. */
function libraryThere(modules) {
	try {
		return !!from(modules).resolve(ENTRY);
	} catch {
		return false;
	}
}

/** Where proofs are left and fetched: over Tor and never direct, but on regtest, where it is a machine nearby. */
function proofServer(network, { EXCHANGE_PROOF_SERVER: server, BEIGNET_TOR_PROXY: torProxy }) {
	if (!server) return {};
	const { courier, rest, ca } = JSON.parse(server);
	const near = network === 'regtest';
	const { createNet } = require('../assets-host/fetch');
	const { courierFetch } = createNet({ cfg: { mode: near ? 'clearnet' : 'tor', torProxy, allowPrivate: near, caFile: near ? ca : undefined } });
	return { courier: { address: courier, endpoint: rest }, fetch: courierFetch };
}

/**
 * The rate of an asset as the module asks for it, from the file that the app
 * hands it over by. A typed price counts from the moment it is asked for, so it
 * is newer to the module than one of the exchanges that follows it: when it was
 * let go, there is no price once, and the module forgets it.
 */
function priceFrom(file, clock) {
	let typed = false;
	return async (assetId) => {
		const read = readRate(file, assetId, clock);
		const was = typed;
		typed = !!read.typed;
		return read.why || (was && !typed) ? null : { rate: read.rate, time: read.time };
	};
}

/** The engine passes on nothing of a refusal but its sentence, so the code goes before it. */
function named(err) {
	return err?.extensionCode ? new Error(`${err.extensionCode}: ${err.message}`, { cause: err }) : err;
}

function beignetExtension({ network, env }) {
	const { createAssetExtension } = from(env.EXCHANGE_MODULES)(ENTRY);
	const { EXCHANGE_PRICE_FILE: file } = env;
	const extension = createAssetExtension({ role: 'primary', ...proofServer(network, env), ...(file && { price: priceFrom(file) }) });
	return {
		...extension,
		async attach(context) {
			try {
				return await extension.attach(context);
			} catch (err) {
				throw named(err);
			}
		}
	};
}

module.exports = { LOADER: __filename, beignetExtension, libraryThere, priceFrom };
