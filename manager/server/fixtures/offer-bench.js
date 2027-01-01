'use strict';

/**
 * An asset exchange in the test's own process, with its real record, the real
 * price part and the real file by which a price is handed over. In place of the
 * world there are a module that trades (stand-in-trade.js), three exchanges that
 * say what the test lets them say, and a clock in its hand. DATA_DIR has to be
 * set before this is loaded.
 */
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../config');
const { AssetExchange } = require('../exchange');
const { priceFrom } = require('../exchange/loader');
const { exchangePaths } = require('../exchange/maker');
const { createPrices } = require('../price');
const decimal = require('../price/decimal');
const { TABLE, handClock } = require('../price/stand-ins');
const { LIMITS, empty, trader } = require('./stand-in-trade');

const ID = 'e0000000-0000-0000-0000-000000000000';
const [ASSET, OTHER] = ['a1', 'b2'].map((two) => two.repeat(32));
const UNIT = { name: 'A dollar', ticker: 'USDX', decimals: 2, source: 'issuer' };
/** Bitcoin for three wallets of 200,000 sats, and routing that costs enough. */
const COINS = { free: { sats: 900000, coins: 9 }, unconfirmed: { sats: 0, coins: 0 }, keep: { wallets: 3, sats: 200000, enoughFor: 3, missingSats: 0, split: null, reason: null }, reason: null };
const TERMS = { stated: null, charged: null, reason: null };
/** The first numbers that the form suggests, for an asset that is worth a dollar. */
const FORM = { assetId: ASSET, worth: { kind: 'dollars', amount: '1' }, earn: '1', largest: '200000', most: '400000' };

/** `limited`: on a network that limits how much may be at stake. */
function bench({ clock = handClock(), price = '100000', state = {}, record = {}, limited = false } = {}) {
	fs.rmSync(path.join(config.dataDir, 'asset-exchange.json'), { force: true });
	fs.rmSync(exchangePaths(ID).base, { recursive: true, force: true });
	const world = {
		/** What the exchanges say: one text for all of them, or one for each by its ID, or null. */
		price,
		/** What the daemon does with a route, by `METHOD /route`: 'silent', or a function in place of the module's own. */
		daemon: {},
		coins: COINS, terms: TERMS, peers: [], channels: [], info: { ready: true, role: 'primary', limits: limited ? LIMITS : null },
		/** What the module warns of beside its offers. */
		warnings: []
	};
	const state_ = Object.assign(empty(), { stock: { [ASSET]: { unit: UNIT, pieces: ['50000', '50001'], wallets: [] } }, limits: limited ? LIMITS : null }, state);
	const log = [];

	const asker = {
		restMs: () => 0,
		ask: async ({ id, name }) => {
			const said = world.price && typeof world.price === 'object' ? world.price[id] : world.price;
			return { id, name, tookMs: 1, ...(said ? { answer: { mid: decimal.read(said), at: clock.now(), up: clock.uptime() }, error: null } : { answer: null, error: { code: 'slow' } }) };
		}
	};
	const manager = { registry: { list: () => [], get: () => null }, runtime: new Map(), prices: createPrices({ clock, table: TABLE, asker }), _identities: () => [] };
	const file = exchangePaths(ID).priceFile;
	let module;
	let exchange;

	/** A daemon that has just started keeps what its module had written down, and no price. */
	const daemon = () => {
		module = trader({ state: state_, now: clock.now, price: priceFrom(file, clock) });
		Object.assign(exchange._live(ID), { proc: {}, answers: true, ready: true, reason: null, info: world.info });
	};
	const rest = () => ({ coins: world.coins, terms: world.terms, warnings: world.warnings });
	async function call(rec, method, route, timeoutMs, body) {
		const key = `${method} ${route.split('?')[0]}`;
		const own = { 'GET /peers': () => world.peers, 'GET /channels': () => world.channels, 'GET /info': () => ({}), 'GET /balance': () => ({ onchain: 0 }), ...module.routes(rest) }[key];
		const how = world.daemon[key] ?? world.daemon['*'];
		if (method === 'POST') log.push(body?.offers ? { route, offers: body.offers, priced: fs.existsSync(file) } : { route, body });
		if (how === 'silent') throw new Error('The operation was aborted due to timeout');
		const said = await (how ? how(body, own, route) : own(body));
		return said?.error ? { ok: false, error: said.error } : { ok: true, result: said };
	}
	/** The app, over the record that is there. */
	const app = () => {
		exchange?.offer.end(ID);
		exchange = new AssetExchange(manager);
		exchange.registry.load();
		exchange._log = () => {};
		exchange.call = call;
	};
	app();
	exchange.registry.upsertPersisted({ id: ID, name: 'Asset exchange', network: 'regtest', wanted: true, phrasePending: false, electrum: { host: '127.0.0.1', port: 1, tls: false }, port: 1, ...record });
	daemon();
	exchange.offer.follow(ID);

	const made = {
		clock, world, log, file, state: state_,
		get exchange() { return exchange; },
		get offer() { return exchange.offer; },
		get module() { return module; },
		get own() { return exchange.offer._own(ID); },
		get record() { return exchange.registry.get(ID); },
		/** What the disk has, whatever the memory says. */
		written: () => JSON.parse(fs.readFileSync(path.join(config.dataDir, 'asset-exchange.json'), 'utf8')).find(({ id }) => id === ID),
		daemon,
		/** The app ends and starts again beside a daemon that goes on, or that starts with it. */
		restart() {
			app();
			daemon();
			exchange.resume = () => {};
			exchange.offer.follow(ID);
		},
		/** Time goes by, the exchanges are asked and then the module asks. */
		async round(ms = 30000) {
			clock.pass(ms);
			await made.own.feed?._round();
			await module.ask();
		},
		/** So many minutes at one price. */
		async minutes(many, price = world.price) {
			world.price = price;
			for (let i = 0; i < 2 * many; i++) await made.round();
		},
		/** What the watching of the daemon does every few seconds, to its end. */
		async beat() {
			exchange.offer.beat(ID);
			await made.own.beating;
		},
		look: () => exchange.look(ID),
		/** The press on the form, with what it showed. */
		async press(form = {}, more = {}) {
			const given = { ...FORM, ...form };
			const { numbers, revision, problem } = await exchange.offer.numbers(ID, given);
			return exchange.offer.set(ID, { ...given, shown: { units: numbers?.units, revision }, ...more, ...(problem && !more.shown && { shown: { units: '1', revision } }) });
		},
		quote: (side, units, more) => module.quote(side, units, more),
		take: (one) => module.take(one)
	};
	return made;
}

module.exports = { ASSET, COINS, FORM, ID, OTHER, TERMS, UNIT, bench };
