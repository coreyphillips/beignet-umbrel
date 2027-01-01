'use strict';

/**
 * Taken from chicory-umbrel, server/asset-wallets.js, at f94a9e2, and changed.
 *
 * The asset exchange: a second kind of wallet beside today's. It is the node
 * that asset wallets connect to, change bitcoin into an asset with, and pay
 * through. The engine runs it with a module of its own (loader.js).
 *
 * It has a list, a folder and a process table of its own, so nothing that acts
 * on wallets ever meets one. What the app has to know of both is asked here:
 * the ports in use, the processes, the words, and what a backup leaves out.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { hostProblem } = require('../assets');
const { seedDigest } = require('../backup');
const { config, publicUniverseServers } = require('../config');
const { electrumTlsEnv } = require('../electrum-tls');
const { assetExchangeAvailable, assetWalletsOnMainnet, assetsModulesDir } = require('../engine');
const { Registry } = require('../registry');
const { LEFTOVER_SATS, askChain, endOf } = require('./end');
const { LOADER, libraryThere } = require('./loader');
const { FOLDER, MAKES_ON, NAME, checkDisk, exchangePaths, filesDigest, httpError, makeExchange, remember } = require('./maker');
const { Named } = require('./named');
const { NetworkChannel, underWay } = require('./network');
const { Offer } = require('./offer');
const { Stock } = require('./stock');
const { chainFault, linkOf, over, sentence, twin, warningsOf } = require('./view');
const { Wallets } = require('./wallets');

const INFO = '/x/assets/info';
const PRIMARY = '/x/assets/primary';
const TIMES = {
	ask: 250,
	watch: 5000,
	answer: 3000,
	// How long a daemon may take to its first answer before it counts as silent, and stay silent before it is started again.
	firstAnswer: 120000,
	hangs: 300000,
	electrum: 5000,
	keep: 30000,
	// What is asked for an act, and how often an act that goes on is looked after. An opening that no look finds for `unseen` is none.
	act: 20000,
	step: 15000,
	unseen: 60000,
	// One that was well for this long starts counting its failures anew.
	well: 60000,
	refusedExit: 5000,
	walletsFirst: 60000,
	// The first wait after a failure, which doubles up to the second.
	retry: [2000, 300000]
};
const DEVICE_TRIES = 5;
const STALLS = 3;
const SETTLED_BLOCKS = 6;
// A payment that was on its way when its channel ended can come back for this long.
const LATE_BLOCKS = 4320;

const REASONS = {
	STOPPED: 'You turned it off.',
	STARTING: 'It is starting.',
	WALLETS_FIRST: 'It is starting. After a restart of the app your wallets start first.',
	ELECTRUM_UNREACHABLE: 'Its Electrum server does not answer. It starts when the server does.',
	START_FAILED: 'It is not running. The app keeps trying to start it.',
	MODULE_FAILED: 'The part that trades assets is not running. The app keeps trying to start it.',
	NOT_ANSWERING: 'It does not answer. The app starts it again if that lasts.',
	MODULE_MISSING: 'It cannot trade: this version of the app lacks a part that it needs. Update the app.',
	MODULE_REFUSED: 'The part that trades assets cannot run here.',
	WRONG_NETWORK: 'This version of the app cannot run it on this network. Update the app soon: until it runs, nobody watches its channels.',
	CANNOT_START_HERE: 'Its files are not the ones it was made with: they were copied, moved, restored or damaged. It can never start here again.'
};

// What the engine says when its files are not what they were, and when the network is not.
const OTHER_FILES = /original wallet device|Original opening signer files have changed/;
const OTHER_NETWORK = /Final wallet requires .*encrypted local SQLite|the enrolled \w+ final wallet identity|This final wallet generation requires|Final wallet binding does not match/;
// What the module says of itself, within the engine's words for it, and when that will not pass (loader.js puts the code there).
const MODULE_SAYS = /Extension "\w+" failed: (?:\w+: )?([^]*)$/;
const MODULE_NEVER = /\b(?:ENGINE_UNSUPPORTED|NETWORK_UNSUPPORTED|WALLET_UNSUPPORTED|OLDER_RECORDS): ([^]*)$/;

class AssetExchange {
	constructor(manager) {
		this.manager = manager;
		this.registry = new Registry(path.join(config.dataDir, 'asset-exchange.json'));
		this.times = { ...TIMES };
		this.making = new Map();
		this.turns = new Map();
		this.live = new Map();
		this.waiting = null;
		this.ending = false;
		this.fits = assetExchangeAvailable();
		this.onMainnet = assetWalletsOnMainnet();
		this.channel = new NetworkChannel(this);
		this.stock = new Stock(this);
		this.offer = new Offer(this);
		this.named = new Named(this);
		this.wallets = new Wallets(this);
	}

	/** Starts what should run, when the wallets that should run are well or a minute has passed. */
	resume() {
		const wanted = this.registry.list().filter((rec) => rec.wanted);
		for (const { id } of wanted) {
			this._say(this._live(id), 'WALLETS_FIRST', { retrying: true });
			this.offer.follow(id);
		}
		const end = Date.now() + this.times.walletsFirst;
		const look = () => {
			const late = this.manager.registry.list().some(({ id, running }) => running && !this.manager.runtime.get(id)?.healthy);
			if (late && Date.now() < end) this.waiting = setTimeout(look, this.times.ask);
			else for (const { id } of wanted) this._start(id);
		};
		look();
	}

	/** The end of the app. Bounded, so that nothing holds it up. */
	async shutdown() {
		this.ending = true;
		clearTimeout(this.waiting);
		for (const { id } of this.registry.list()) this.offer.end(id);
		await Promise.all([...this.live.values()].map((live) => {
			live.stopping = true;
			this._silence(live);
			return live.proc && this.manager._killProc(live.proc);
		}));
	}

	// ── What the rest of the app has to know ──

	ports() {
		return this.registry.list().map(({ port }) => port);
	}

	/** The highest one, because an app from before the exchange gives out the lowest and does not know of this one. */
	freePort() {
		const used = new Set([...this.manager.registry.list().map(({ port }) => port), ...this.ports()]);
		for (let port = config.childPortMax; port >= config.childPortBase; port--) if (!used.has(port)) return port;
		throw httpError(507, 'NO_PORT', 'No free wallet port available');
	}

	/** Whether a wallet or another exchange than `id` has these words. */
	wordsInUse(digest, id) {
		return this.manager._identities().some(({ seedHash }) => seedHash === digest) || this._digests(id).includes(digest);
	}

	/** Two nodes with the same words lose each other's money. `whose` begins the sentence. */
	refuseWords(phrases, whose = 'These are') {
		const taken = this._digests();
		if (!phrases.some((words) => taken.includes(seedDigest(String(words).toLowerCase().trim().replace(/\s+/g, ' '))))) return;
		throw httpError(409, 'EXCHANGE_WORDS', `${whose} the words of ${this.registry.loadError
			? 'an asset exchange on this Umbrel. A second wallet with them can lose money. The list of asset exchanges cannot be read, so it is not known whether that one is still here.'
			: 'the asset exchange on this Umbrel. A second wallet with them can lose money. Remove the exchange first.'}`);
	}

	/** While the list cannot be read, every folder counts. */
	_digests(but) {
		const ids = this.registry.loadError ? folders() : this.registry.list().map(({ id }) => id);
		return ids.filter((id) => id !== but).map(digestOf).filter(Boolean);
	}

	/**
	 * The wallets that an app from before the exchange let in with its words. Neither of the two is stopped for it, because
	 * either may have channels to watch. One that never starts again harms nobody.
	 */
	_twins(id) {
		const digest = this._live(id).reason?.code !== 'CANNOT_START_HERE' && digestOf(id);
		return digest ? this.manager._identities().filter(({ seedHash }) => seedHash === digest).map(twin) : [];
	}

	/** What a backup file does not have in it. */
	leftOut() {
		return this.registry.loadError ? [{ name: NAME, network: null }] : this.registry.list().map(({ name, network }) => ({ name, network }));
	}

	// ── What its owner's page does ──

	/** The networks on which this app can make one. */
	networks() {
		return this._module().problem ? [] : Object.keys(MAKES_ON).filter((network) => network !== 'mainnet' || this.onMainnet);
	}

	overview() {
		this._refuseIfUnread();
		return { networks: this.networks(), exchanges: this.registry.list().map(({ id }) => this.state(id)) };
	}

	/**
	 * `running`: its daemon answers. While it does not, nothing watches its
	 * channels. `ready`: its module says that it runs. `reason` says why it is
	 * not ready.
	 */
	state(id) {
		const { name, network, electrum, phrasePending, createdAt, wanted } = this._record(id);
		const { answers, ready, reason } = this._live(id);
		return { id, name, network, electrum, phrasePending, createdAt, wanted, running: answers, ready, reason };
	}

	/** Its state, and once its words are confirmed also what it offers, its link, what the network limits, the wallets behind it, what it holds and what it is short of. */
	async look(id) {
		const rec = this._record(id);
		const unsaid = { trading: null, offer: null, form: null, price: null, today: null, link: null, linkProblem: null, limits: null, named: null, wallets: null, warnings: null, stock: null, channel: null };
		if (rec.phrasePending) return { ...this.state(id), ...unsaid };
		const twins = this._twins(id);
		// How it is stopped stands there also while nobody answers.
		if (!this._live(id).ready) return { ...this.state(id), ...unsaid, ...this.offer.view(id, null), warnings: twins.length ? twins : null };
		const [info, peers, channels, primary, balance] = await Promise.all(['/info', '/peers', '/channels', PRIMARY, '/balance'].map((route) => this._read(rec, route)));
		const stock = this.stock.view(id, primary, channels, balance);
		const channel = this.channel.view(this._record(id), channels);
		// What its module lets be at stake, or null where it limits nothing.
		const { limits = null, failing } = this._live(id).info ?? {};
		const offer = this.offer.view(id, primary, !!limits && !!chainFault(failing));
		const raise = (side, needs) => this.offer.raiseFor(id, side, needs, primary);
		const named = this.named.view(this._record(id), primary, limits);
		return { ...this.state(id), ...offer, ...linkOf(info), limits, named, wallets: this.wallets.view(id, peers, channels, primary, { limits, named }),
			warnings: [...twins, ...warningsOf(primary, { ...offer, stock, channel, raise, limits, named, failing, channels })], stock, channel };
	}

	/** The record of one that can take money: its words are confirmed, and it runs. */
	ready(id) {
		const rec = this._record(id);
		if (rec.phrasePending) throw httpError(409, 'PHRASE_PENDING', 'Write down the words of the exchange first.');
		const { ready, reason } = this._live(id);
		if (!ready) throw httpError(409, 'NOT_READY', `That cannot be done now. ${reason.message}`);
		return rec;
	}

	/** One for each network. Whoever asks while it is being made gets the same one. */
	make(input) {
		const { network } = input;
		if (!this.making.has(network)) this.making.set(network, this._make(input).finally(() => this.making.delete(network)));
		return this.making.get(network);
	}

	async _make({ network, electrum }) {
		this._refuseIfUnread();
		if (this.manager.registry.loadError) throw httpError(409, 'REGISTRY_UNREADABLE', 'The list of wallets on this Umbrel could not be read.');
		const there = this.registry.list().find((rec) => rec.network === network);
		if (there) return { exchange: await this.look(there.id), made: false };
		if (!this.networks().includes(network))
			throw httpError(409, 'EXCHANGE_UNAVAILABLE', 'This version of the app cannot make an asset exchange on this network.');
		const server = await this._checked(this.manager._resolveElectrum(electrum), network);
		// Without a free port nothing is to be written.
		this.freePort();
		const id = await makeExchange(this, network, server);
		this._start(id);
		return { exchange: await this.look(id), made: true };
	}

	/** Another Electrum server. The old one stays until the new one was found to be one for this exchange. */
	edit(id, patch) {
		return this._turn(id, async (rec, live) => {
			if (Object.keys(patch).join() !== 'electrum') throw httpError(400, 'BAD_EDIT', 'Of an asset exchange only the Electrum server can be changed.');
			const electrum = this.manager._normalizeElectrum(patch.electrum);
			if (!this.manager._electrumChanged(rec.electrum, electrum)) return;
			this._save(rec, { electrum: await this._checked(electrum, rec.network) });
			await this._afresh(id, live);
		});
	}

	recoveryPhrase(id) {
		this._record(id);
		let mnemonic;
		try {
			mnemonic = fs.readFileSync(exchangePaths(id).mnemonicFile, 'utf8').trim();
		} catch (err) {
			if (err.code !== 'ENOENT') throw err;
			throw httpError(404, 'NO_SEED', 'The words of this asset exchange are not on this Umbrel.');
		}
		this._log(id, 'recovery phrase shown in the dashboard');
		return { mnemonic };
	}

	phraseSaved(id) {
		return this._turn(id, (rec) => this._save(rec, { phrasePending: false }));
	}

	/** The owner's start tries again whatever was found before. */
	start(id) {
		return this._turn(id, async (rec, live) => {
			this._save(rec, { wanted: true });
			this.offer.follow(id);
			if (live.ready || (live.proc && live.reason.code === 'STARTING')) return;
			await this._afresh(id, live);
		});
	}

	/** Only while no wallet has a channel with it: its side of a channel is safe as long as it runs and watches. */
	stop(id) {
		return this._turn(id, async (rec, live) => {
			const lost = live.reason?.code === 'CANNOT_START_HERE';
			if (rec.wanted && !lost) await this._refuseIfChannels(rec, live, 'turned off');
			this._save(rec, { wanted: false });
			this.offer.follow(id);
			if (!lost) this._say(live, 'STOPPED');
			await this._halt(live);
		});
	}

	/**
	 * Takes it off the list when it holds nothing any more, or when it can never
	 * start here again. Its folder stays, with its words.
	 */
	remove(id, { name } = {}) {
		return this._turn(id, async (rec, live) => {
			if (name !== rec.name) throw httpError(400, 'NAME_MISMATCH', `Type "${rec.name}" to remove it.`);
			if (live.reason?.code !== 'CANNOT_START_HERE') {
				await this._refuseIfChannels(rec, live, 'removed');
				await this._refuseIfMoney(rec);
				// A wallet may have opened one meanwhile.
				await this._refuseIfChannels(rec, live, 'removed');
			}
			remember(rec.network, null);
			this.registry.removePersisted(id);
			this.offer.end(id);
			this.wallets.end(id);
			await this._halt(live);
			this.live.delete(id);
			this.turns.delete(id);
		}, () => ({ deleted: true }));
	}

	/** Nobody watches a channel once its node is gone or stopped, so its end has to be buried first. */
	async _refuseIfChannels(rec, live, what) {
		const cannot = `The asset exchange cannot be ${what}`;
		const unknown = () => httpError(409, 'CHANNELS_UNKNOWN', `${cannot} now: whether a wallet still has a channel with it cannot be read. Try again when it runs.`);
		const ask = async (route) => {
			const rows = live.ready ? await this._read(rec, route, 20000) : null;
			if (!Array.isArray(rows)) throw unknown();
			return rows;
		};
		const rows = await ask('/channels');
		const open = rows.filter((row) => !over(row));
		const network = this.channel.of(rec, rows);
		if (open.length > network.length)
			throw httpError(409, 'EXCHANGE_HAS_CHANNELS', `${cannot} while a wallet has a channel with it. Close it first, on this page, in the row of that wallet.${
				open.some(({ localDataLoss }) => localDataLoss) ? ' Of one it has an older copy, and only its wallet can close that.' : ''}`);
		const { state, wallet, runs } = this.channel.view(rec, rows);
		if (network.length)
			throw httpError(409, 'NETWORK_CHANNEL_OPEN', `${cannot} while its channel to the network is there. ${state === 'open' ? 'Close that one first, on this page.' : 'That one has to be closed first. Its row on this page says how it stands.'}`);
		if (rec.channel?.asked)
			throw httpError(409, 'CHANNEL_OPENING', `${cannot} now: its channel to the network is being opened. Try again ${runs || !wallet ? 'in two minutes.' : `once ${wallet} runs: only that wallet knows what came of it.`}`);
		const ended = rows.filter(({ fundingTxid }) => fundingTxid);
		const own = new Set(ended.length ? (await ask('/transactions')).map(({ txid }) => txid) : []);
		for (const row of ended) {
			// The bitcoin of an asset channel stays under its units and never comes into the wallet.
			const { depth } = await endOf((questions) => askChain(rec.electrum, questions), row.auxiliary ? { ...row, localBalanceSats: 0 } : row, own)
				.catch(() => { throw unknown(); });
			if (depth < SETTLED_BLOCKS)
				throw httpError(409, 'CHANNEL_CLOSING', `${cannot} yet: a channel with it was closed, and the Bitcoin chain has to settle that first. That takes from an hour to two weeks.`);
			if (row.htlcCount && depth < LATE_BLOCKS)
				throw httpError(409, 'PAYMENT_LATE', `${cannot} yet: a payment was on its way when a channel with it was closed, and can still come back. That takes up to a month.`);
		}
	}

	async _refuseIfMoney(rec) {
		// Until its first sync a wallet says that it holds nothing. This one waits for a sync, or fails.
		const answers = [];
		// The bitcoin that closed channels still bring comes first: what comes in meanwhile is in the balance after that.
		for (const [method, route] of [['POST', '/wallet/refresh'], ['GET', '/info'], ['GET', '/balance'], ['GET', PRIMARY]]) {
			answers.push(await this.call(rec, method, route, 120000).catch(() => null));
		}
		const [, info, balance, primary] = answers.map((answer) => (answer?.ok ? answer.result : null));
		// Every figure of the balance but the sum of two of them, the one entry that is no figure, and the channels whose balance the engine does not know.
		const { total, conflictedIncludesSplice, unknownBalanceChannels = 0, ...figures } = balance ?? {};
		const sats = [info?.pendingCloseBalanceSats, ...Object.values(figures)];
		// A switch that is signed and has no block yet holds units that stand nowhere else.
		const units = (Array.isArray(primary?.assets) ? primary.assets : [{}]).flatMap((asset) => [
			...['inChannels', 'coming', 'onChain'].map((where) => asset.units?.[where]), ...['out', 'in'].map((side) => asset.underWay?.[side]?.units)]);
		const read = answers.every((answer) => answer?.ok) && Number.isFinite(figures.onchain) && sats.every(Number.isFinite) && unknownBalanceChannels === 0 &&
			units.every((held) => /^\d+$/.test(held)) && warningsOf(primary).every(({ code }) => !['UNREAD', 'RECORDS_UNREADABLE'].includes(code));
		if (!read) throw httpError(409, 'HOLDINGS_UNKNOWN', 'The asset exchange cannot be removed now: what it holds cannot be read. Try again in a minute.');
		if (sats.reduce((sum, figure) => sum + figure, 0) >= LEFTOVER_SATS || units.some((held) => held !== '0'))
			throw httpError(409, 'EXCHANGE_HAS_MONEY', 'The asset exchange cannot be removed: it still holds bitcoin or units of an asset.');
		// Units on their way to an address stand nowhere yet, and only this node can take them in.
		const { waiting } = this.stock.view(rec.id, primary);
		if (!waiting.length) return;
		const [these, one, them] = waiting.length === 1 ? ['an address for units waits', 'it', 'it'] : [`${waiting.length} addresses for units wait`, 'one', 'them'];
		throw httpError(409, 'UNITS_AWAITED', `The asset exchange cannot be removed now: ${these} for a payment, and units that were sent to ${one} would be lost. If nobody will pay ${them}, take ${them} off the list first, under "Add units".`);
	}

	// ── Its daemon ──

	/** Asks its daemon, or that of a wallet. Resolves with the answer, also when that is a refusal, and rejects when there is none. */
	async call(rec, method, route, timeoutMs, body) {
		const token = this.registry.get(rec.id) ? this._token(rec.id) : this.manager.token(rec.id);
		const response = await fetch(`http://127.0.0.1:${rec.port}${route}`, {
			method,
			headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
			body: body && JSON.stringify(body),
			signal: AbortSignal.timeout(timeoutMs)
		});
		return response.json();
	}

	/** One answer of its daemon, or null. */
	_read(rec, route, timeoutMs = this.times.answer) {
		return this.call(rec, 'GET', route, timeoutMs).then(({ ok, result }) => (ok ? result : null), () => null);
	}

	/** Everything its daemon is told. Built from nothing, so that no setting of a wallet or of the app reaches it. */
	environment(rec, modules = null) {
		const p = exchangePaths(rec.id);
		const [proofs] = publicUniverseServers(rec.network);
		return {
			PATH: process.env.PATH,
			HOME: p.engine,
			BEIGNET_DATA_DIR: p.data,
			BEIGNET_API_TOKEN: this._token(rec.id),
			BEIGNET_NETWORK: rec.network,
			BEIGNET_DAEMON_HOST: '127.0.0.1',
			BEIGNET_DAEMON_PORT: String(rec.port),
			BEIGNET_ELECTRUM_HOST: rec.electrum.host,
			BEIGNET_ELECTRUM_PORT: String(rec.electrum.port),
			BEIGNET_ELECTRUM_TLS: String(!!rec.electrum.tls),
			...electrumTlsEnv(rec.electrum),
			BEIGNET_LOG_LEVEL: process.env.BEIGNET_LOG_LEVEL || 'info',
			// Its only way in: a link over a relay, which does not give away the address of this Umbrel.
			BEIGNET_IROH: 'true',
			BEIGNET_IROH_RELAY_ONLY: 'true',
			BEIGNET_IROH_DISCOVERY: 'true',
			...(config.torProxy && { BEIGNET_TOR_PROXY: config.torProxy }),
			...(modules && {
				BEIGNET_EXTENSIONS: LOADER,
				EXCHANGE_MODULES: modules,
				EXCHANGE_PRICE_FILE: p.priceFile,
				...(proofs && { EXCHANGE_PROOF_SERVER: JSON.stringify({ courier: proofs.courier, rest: proofs.rest, ca: proofs.ca }) })
			})
		};
	}

	/** Where the packages stand that the engine is to load, or the reason why it is not told to. */
	_module() {
		const modules = assetsModulesDir();
		if (!this.fits || !libraryThere(modules)) return { modules: null, problem: { code: 'MODULE_MISSING' } };
		const why = hostProblem(LOADER);
		return why ? { modules: null, problem: { code: 'MODULE_REFUSED', why } } : { modules, problem: null };
	}

	_token(id) {
		return fs.readFileSync(exchangePaths(id).tokenFile, 'utf8').trim();
	}

	_log(id, line) {
		process.stdout.write(`asset exchange ${id.slice(0, 8)}: ${line}\n`);
	}

	/** A list that could not be read looks empty. */
	_refuseIfUnread() {
		if (this.registry.loadError) throw httpError(409, 'REGISTRY_UNREADABLE', 'The list of asset exchanges on this Umbrel could not be read.');
	}

	_record(id) {
		const rec = this.registry.get(id);
		if (!rec) {
			this._refuseIfUnread();
			throw httpError(404, 'NOT_FOUND', 'Asset exchange not found');
		}
		return rec;
	}

	/** Its process and its timers, and what is known of it now. */
	_live(id) {
		if (!this.live.has(id)) this.live.set(id, { proc: null, ended: null, starting: null, stopping: false, again: null, asking: null, ...nothingKnown() });
		return this.live.get(id);
	}

	/** Over the record as it is now: what was read before a wait can be old. What did not reach the disk is not so, and one that is removed stays so. */
	_save({ id }, change) {
		const now = this.registry.get(id);
		if (now) this.registry.upsertPersisted({ ...now, ...change });
	}

	/** One change at a time, each on what the one before left. The page shows the answer as it shows a look. */
	async _turn(id, change, answer = () => this.look(id)) {
		this._record(id);
		const turn = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
			await change(this._record(id), this._live(id));
			return answer();
		});
		this.turns.set(id, turn);
		return turn;
	}

	/** A server that answers and is on this chain. The engine binds the exchange to its network, so there is no "anyway". */
	async _checked(server, network) {
		const { electrum, reachable, chainMatches } = await this.manager.testElectrum({ ...server, network });
		const at = `The Electrum server at ${electrum.host}:${electrum.port}`;
		if (!reachable) throw httpError(409, 'ELECTRUM_UNREACHABLE', `${at} does not answer.`);
		if (chainMatches !== true) throw httpError(400, 'ELECTRUM_WRONG_CHAIN', `${at} does not say that it is on ${network}.`);
		return electrum;
	}

	/** `why` is what the engine or the module said. */
	_say(live, code, { why, retrying = false } = {}) {
		live.reason = {
			code: code === 'WALLETS_FIRST' ? 'STARTING' : code,
			message: REASONS[code] + (why ? ` The reason: ${sentence(why)}` : ''),
			retrying
		};
	}

	/** Its daemon is gone, or is to be: what it said last counts no more. */
	_silence(live) {
		for (const timer of ['again', 'asking']) {
			clearTimeout(live[timer]);
			live[timer] = null;
		}
		Object.assign(live, { answers: false, ready: false });
		if (!live.reason) this._say(live, 'STARTING', { retrying: true });
	}

	/** Ends its daemon, and resolves when the process has ended, however long that takes: two may never stand at one folder. */
	async _halt(live) {
		live.stopping = true;
		this._silence(live);
		await live.starting;
		if (!live.proc) return;
		await this.manager._killProc(live.proc);
		await live.ended;
	}

	/** A start that the owner asked for. What went wrong before does not count for it. */
	async _afresh(id, live) {
		await this._halt(live);
		Object.assign(live, nothingKnown());
		this._start(id);
	}

	_wait(times) {
		const [first, most] = this.times.retry;
		return Math.min(most, first * 2 ** (times - 1));
	}

	/** Runs what nobody waits for. An error that nobody catches would end the app, and every wallet with it. */
	async _alone(id, run) {
		try {
			await run();
		} catch (err) {
			this._log(id, `went wrong: ${err.message}`);
		}
	}

	/** Starts it again later. One that answers is not ended while it has a payment under way. */
	_again(id, live, ms) {
		clearTimeout(live.again);
		const again = setTimeout(() => this._alone(id, async () => {
			const later = live.answers && !(await this._quiet(id));
			if (live.again !== again) return;
			if (later) return this._again(id, live, ms);
			await this._halt(live);
			this._start(id);
		}), ms);
		live.again = again;
	}

	/** Whether no payment and no splice is under way. A switch may wait for the module, so it does not keep the module away. */
	async _quiet(id) {
		const rows = await this._read(this.registry.get(id), '/channels');
		return Array.isArray(rows) && rows.every(({ htlcCount, pendingSpliceTxid, state }) => !htlcCount && !pendingSpliceTxid && state !== 'SPLICING');
	}

	_start(id) {
		if (!this.registry.get(id)?.wanted || this.ending) return;
		const live = this._live(id);
		if (live.proc || live.starting) return;
		live.stopping = false;
		const start = () => this._spawn(id, live).catch((err) => live.stopping || this._failed(this.registry.get(id), live, err.message));
		live.starting = this._alone(id, start).finally(() => { live.starting = null; });
	}

	async _spawn(id, live) {
		if (!this.fits) return this._say(live, 'MODULE_MISSING');
		// What it is tried again for stays its reason until it is ready.
		if (!live.reason.retrying || live.reason.code === 'STARTING') this._say(live, 'STARTING', { retrying: true });
		// An app from before the exchange may have given its port to a wallet.
		if (this.manager.registry.list().some(({ port }) => port === this.registry.get(id).port)) this._save(this.registry.get(id), { port: this.freePort() });
		const rec = this.registry.get(id);
		const reached = await this.manager._probeElectrum(rec.electrum);
		if (live.stopping) return;
		if (!reached) {
			this._say(live, 'ELECTRUM_UNREACHABLE', { retrying: true });
			return this._again(id, live, this.times.electrum);
		}
		if (live.reason.code === 'ELECTRUM_UNREACHABLE') this._say(live, 'STARTING', { retrying: true });
		// Told to load a file that is gone, the engine refuses to start. Told nothing, it runs one that holds no units.
		const { modules, problem } = this._module();
		const p = exchangePaths(id);
		fs.rmSync(path.join(p.engine, '.beignet', 'daemon.pid'), { force: true });
		const log = (line) => this._log(id, line);
		this.manager._clearStaleInstanceLock(rec, p, undefined, log);
		log(`starting on 127.0.0.1:${rec.port} (network ${rec.network}, electrum ${rec.electrum.host}:${rec.electrum.port})`);
		const proc = spawn(process.execPath, [process.env.BEIGNET_BIN, 'start'], { cwd: p.engine, env: this.environment(rec, modules) });
		Object.assign(live, { proc, problem, startedAt: Date.now(), heardAt: null, readyAt: null, refusal: null, stalls: 0 });
		live.ended = new Promise((resolve) => {
			const ended = (how) => {
				if (live.proc !== proc) return;
				live.proc = null;
				this._silence(live);
				resolve();
				if (live.stopping) return;
				log(`exited ${how}`);
				void this._alone(id, () => this._failed(this.registry.get(id), live, live.refusal?.message ?? `The engine ended (${how}).`));
			};
			proc.on('close', (code, signal) => ended(`code=${code} signal=${signal}`));
			// A process that was never there does not close.
			proc.on('error', (err) => proc.pid === undefined && ended(err.message));
		});
		for (const stream of [proc.stdout, proc.stderr]) {
			readline.createInterface({ input: stream }).on('line', (line) => {
				log(line.trim());
				const message = refusalIn(line);
				if (message) live.refusal = { message, at: Date.now() };
			});
		}
		void this._watch(id, live, proc);
	}

	/** Looks at its daemon as long as that one runs. */
	async _watch(id, live, proc) {
		await this._alone(id, () => this._ask(id, live, proc));
		if (live.proc !== proc || live.stopping) return;
		live.asking = setTimeout(() => this._watch(id, live, proc), live.readyAt || live.without === proc ? this.times.watch : this.times.ask);
	}

	/** Why it does not run, and when it is tried again. */
	_failed(rec, live, said) {
		const never = MODULE_NEVER.exec(said);
		if (OTHER_NETWORK.test(said)) return this._say(live, 'WRONG_NETWORK');
		if (OTHER_FILES.test(said)) return this._otherFiles(rec, live, said);
		if (live.problem && /extension/i.test(said)) return this._say(live, live.problem.code, live.problem);
		if (never) return this._say(live, 'MODULE_REFUSED', { why: never[1] });
		this._retry(rec, live, /extension/i.test(said) ? 'MODULE_FAILED' : 'START_FAILED', MODULE_SAYS.exec(said)?.[1] ?? said);
	}

	/** Tries again later, without end. What was well meanwhile, or failed in another way, waits as little as at first. */
	_retry(rec, live, code, why) {
		const times = live.failed.code === code ? live.failed.times + 1 : 1;
		live.failed = { code, times };
		this._say(live, code, { why, retrying: true });
		this._again(rec.id, live, this._wait(times));
		return live.failed;
	}

	/**
	 * The engine says the same of one whose files are copies and of one whose
	 * signer it could not read just now. The first is over for good.
	 */
	async _otherFiles(rec, live, said) {
		const p = exchangePaths(rec.id);
		const failed = this._retry(rec, live, 'START_FAILED', said);
		let same;
		try {
			same = filesDigest(p, rec.network) === rec.files;
		} catch (err) {
			same = err.code !== 'ENOENT';
		}
		if (same) {
			if (failed.times < DEVICE_TRIES) return;
			// A full or broken disk is no reason to give it up.
			const works = await checkDisk(path.join(p.data, '.disk-check')).then(() => true, () => false);
			if (!works || live.failed !== failed || live.starting || live.proc || live.stopping) return;
		}
		clearTimeout(live.again);
		this._say(live, 'CANNOT_START_HERE');
	}

	/** Only the module's last answer makes it ready, and nothing else is asked of its daemon before. */
	async _ask(id, live, proc) {
		const rec = this.registry.get(id);
		const said = await this.call(rec, 'GET', INFO, this.times.answer).catch(() => null);
		if (live.proc !== proc || live.stopping) return;
		const now = Date.now();
		const info = said?.ok ? said.result : null;
		live.answers = !!said;
		live.ready = info?.ready === true && info.role === 'primary';
		live.info = info;
		if (said) live.heardAt = now;
		if (live.ready) {
			clearTimeout(live.again);
			Object.assign(live, { again: null, reason: null, without: null });
			live.readyAt ??= now;
			if (now - live.readyAt > this.times.well) live.failed = { code: null, times: 0 };
			this.offer.beat(id);
			if (now - live.keptAt >= this.times.keep) {
				live.keptAt = now;
				void this._alone(id, () => this._keep(rec, live, proc));
				void this._alone(id, () => this._behind(id));
			}
			if (underWay(rec) && !live.stepping && now - live.steppedAt >= this.times.step) {
				Object.assign(live, { stepping: true, steppedAt: now });
				void this._alone(id, () => this.channel.step(id)).finally(() => { live.stepping = false; });
			}
		} else if (info) {
			// Its module tries that again by itself.
			const why = Array.isArray(info.failing) ? info.failing.find((fault) => fault?.step === 'start')?.code : null;
			this._say(live, why ? 'MODULE_FAILED' : 'STARTING', { why, retrying: true });
		} else if (!said) {
			// The engine may refuse a start and not end (coreyphillips/beignet#2408).
			if (now - live.refusal?.at > this.times.refusedExit) proc.kill('SIGKILL');
			const silent = now - (live.heardAt ?? live.startedAt);
			if (live.heardAt || silent > this.times.firstAnswer) this._say(live, 'NOT_ANSWERING', { retrying: true });
			if (silent > (live.heardAt ? this.times.hangs : Math.max(this.times.hangs, this.times.firstAnswer))) return this._anew(id, live, 'it does not answer');
		} else if (live.without !== proc) {
			live.without = proc;
			this._log(id, `its module does not run: ${said.error?.message}`);
			await this._failed(rec, live, `Extension: ${said.error?.message}`);
		}
	}

	/** Sees who is there and which addresses were paid, also while nobody looks at the page. Not of one that nobody is behind and that waits for nothing. */
	async _behind(id) {
		const rec = this.registry.get(id);
		if (!rec || !(rec.offer || this.wallets.any(rec) || rec.addresses?.length)) return;
		const [peers, channels, primary] = await Promise.all(['/peers', '/channels', PRIMARY].map((route) => this._read(rec, route)));
		if (!this.registry.get(id)) return;
		this.stock.view(id, primary);
		this.wallets.view(id, peers, channels, primary);
	}

	/** What one that is ready needs from outside: blocks from its Electrum server, and a link that a wallet can reach. */
	async _keep(rec, live, proc) {
		const [health, info] = await Promise.all(['/health', '/info'].map((route) => this._read(rec, route)));
		// Connected and still at block 0, while its server is not: it lost the server's headers, and only a new start asks for them again.
		const stalled = health?.electrumConnected === true && health.blockHeight === 0 && (await this.manager._electrumTip(rec.electrum)) > 0;
		live.stalls = stalled ? live.stalls + 1 : 0;
		// The engine does not open a link again that it could not open.
		const closed = info?.irohListenError?.state === 'failed';
		if (info && !closed && Date.now() - live.readyAt > this.times.well) live.unlinked = 0;
		const relink = closed && Date.now() - live.readyAt >= this._wait(live.unlinked + 1) && (await this._quiet(rec.id));
		if (live.proc !== proc || live.stopping) return;
		if (live.stalls >= STALLS) return this._anew(rec.id, live, 'electrum connected but block height stuck at 0');
		if (!relink) return;
		live.unlinked++;
		await this._anew(rec.id, live, `its link is closed: ${info.irohListenError.message}`);
	}

	async _anew(id, live, why) {
		this._log(id, `${why}; starting again`);
		await this._halt(live);
		this._start(id);
	}
}

/** What tells its words from others. Null when they cannot be read. */
function digestOf(id) {
	try {
		return seedDigest(fs.readFileSync(exchangePaths(id).mnemonicFile, 'utf8'));
	} catch {
		return null;
	}
}

function folders() {
	try {
		return fs.readdirSync(FOLDER);
	} catch {
		return [];
	}
}

/** The sentence with which the engine refused to start, when this line is one. */
function refusalIn(line) {
	if (!/^\s*\{"ok":false/.test(line)) return null;
	try {
		return String(JSON.parse(line).error.message);
	} catch {
		return null;
	}
}

function nothingKnown() {
	return {
		answers: false,
		ready: false,
		reason: { code: 'STOPPED', message: REASONS.STOPPED, retrying: false },
		readyAt: null,
		heardAt: null,
		keptAt: 0,
		refusal: null,
		// What its module last said of itself.
		info: null,
		// Why its daemon was not told to load the module, and the daemon whose module does not run.
		problem: null,
		without: null,
		failed: { code: null, times: 0 },
		stalls: 0,
		unlinked: 0,
		// When the last step of an opening or a half was taken, and since when an opening is not found.
		steppedAt: 0,
		unseen: null
	};
}

module.exports = { AssetExchange };
