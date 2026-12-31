// The three exchanges that an asset exchange asks for the price of bitcoin, and
// the Tor that it asks them through, on this machine. Only a manager that is
// started with the certificate of `stack.sh prices` trusts them.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const own = createRequire(import.meta.url);
const { BODY, sendJson, standInExchange, standInTor } = own('../../manager/server/price/stand-ins.js');
const { SOURCES } = own('../../manager/server/price/sources.js');
const STATE = process.env.ASSETS_REGTEST_STATE || path.join(import.meta.dirname, '.state');

export async function priceServers() {
	const [key, cert] = ['prices.key', 'prices.pem'].map((name) => fs.readFileSync(path.join(STATE, name)));
	const says = new Map();
	const places = {};
	const all = [];
	for (const { id, host } of SOURCES) {
		const server = await standInExchange((req, res) => {
			const dollars = says.get(id);
			// Asked, and never answered.
			if (dollars) sendJson(res, BODY[id]({ bid: `${dollars - 1}.00`, ask: `${dollars + 1}.00`, at: Date.now() }));
		}, { key, cert });
		places[host] = server.port;
		all.push(server);
	}
	const tor = await standInTor({ places, port: Number(process.env.PRICES_TOR_PORT || 19150) });
	return {
		/** What each of them says from now on, in dollars, or null for nothing. One number is said by all three. */
		say: (...dollars) => SOURCES.forEach(({ id }, i) => says.set(id, dollars.length === 1 ? dollars[0] : dollars[i])),
		/** Everything that was asked for over this Tor. */
		asked: tor.asked,
		close: () => Promise.all([tor, ...all].map((one) => one.close()))
	};
}
