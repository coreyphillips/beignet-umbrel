'use strict';

/**
 * Asking an exchange for its price: through the app's Tor, whatever network
 * mode the wallets are in, with a request that says nothing of who asks.
 *
 * There is no other way out of here. Without Tor nothing is opened; the name
 * is Tor's to look up; a redirect is not followed and a failure not repeated.
 * Each exchange has a circuit of its own, so that the questions do not travel
 * together, and a new one after a failure: some exchanges refuse some of Tor's
 * exits, and the same exit would be refused again.
 */
const { SocksClient } = require('socks');
const { Client } = require('undici');
const { socksConnector } = require('../outbound');
const { systemClock } = require('./clock');
const { ANSWER_BYTES, ASK_MS, LONGEST_PAUSE_MS, LONGEST_REST_MS, PAUSE_MS } = require('./limits');
const { parse, readAnswer, Refusal } = require('./sources');

// All that is said besides the host and the path. The name is the one Node's
// own fetch gives, whatever program uses it.
const HEADERS = { accept: '*/*', 'user-agent': 'node' };

/** A header that counts seconds, in milliseconds: 0 without one, NaN for one that is no number. */
const seconds = (header = '0') => (/^\d+$/.test(header) ? header * 1000 : NaN);

/**
 * Why nothing was answered, from whatever was thrown on the way. `through` is
 * whether Tor had reached the exchange, `late` whether the time was up.
 */
function failure(e, through, late) {
	if (e.badCertificate) return 'certificate';
	if (e.code === 'UND_ERR_RES_EXCEEDED_MAX_SIZE' || e.code === 'UND_ERR_HEADERS_OVERFLOW') return 'too-big';
	if (through) return late ? 'slow' : 'broken';
	if (late || /timed out/.test(e.message)) return 'tor-slow';
	return /rejected connection/.test(e.message) ? 'tor-failed' : 'tor-down';
}

class Asker {
	constructor({ torProxy = '', clock = systemClock, timeoutMs = ASK_MS } = {}) {
		this.torProxy = torProxy;
		this.clock = clock;
		this.timeoutMs = timeoutMs;
		this.kept = new Map(); // an exchange's id -> { circuit, fails, until, told }
	}

	_of({ id }) {
		if (!this.kept.has(id)) this.kept.set(id, { circuit: 1, fails: 0, until: 0, told: false });
		return this.kept.get(id);
	}

	/** How much longer an exchange is to be left alone, in milliseconds. */
	restMs(source) {
		return Math.max(0, this._of(source).until - this.clock.uptime());
	}

	/**
	 * Ask one exchange once for the price in `market`. Gives `{ id, name, answer,
	 * error, tookMs }`: the answer as `readAnswer` has it, or `error`, a `code`
	 * and what belongs to it. One that said "too many requests" is not asked
	 * before its rest is over, whoever wants to know; to keep a pause after
	 * other failures is up to the caller (`restMs`).
	 */
	async ask(source, market) {
		const own = this._of(source);
		const began = performance.now();
		const askedUp = this.clock.uptime();
		const result = (answer, error) => ({ id: source.id, name: source.name, answer, error, tookMs: Math.round(performance.now() - began) });
		if (own.told && this.restMs(source)) return result(null, { code: 'resting', waitMs: this.restMs(source) });
		try {
			const { said, held } = await this._get(source, market, own.circuit);
			const answer = readAnswer(source, market, said, { askedUp, held }, this.clock);
			Object.assign(own, { fails: 0, until: 0, told: false });
			return result(answer, null);
		} catch (e) {
			// What an answer does to the code that reads it is this exchange's failure, not the others'.
			return result(null, this._failed(own, askedUp, e instanceof Refusal ? { ...e } : { code: 'unreadable' }));
		}
	}

	/** Take note of a failure: another circuit next time, and how long to leave the exchange alone. */
	_failed(own, askedUp, { wait, ...error }) {
		if (error.code === 'no-tor' || error.code === 'tor-down') return error; // nobody was asked
		own.circuit += 1;
		own.fails += 1;
		own.told = error.code === 'busy';
		const doubled = own.fails - (own.told ? 1 : 2);
		const pause = doubled < 0 ? 0 : Math.min(PAUSE_MS * 2 ** doubled, LONGEST_PAUSE_MS);
		if (!own.told) {
			own.until = askedUp + pause;
			return error;
		}
		const waitMs = Math.max(pause, Math.min(wait, LONGEST_REST_MS));
		own.until = this.clock.uptime() + waitMs;
		return { ...error, waitMs };
	}

	/** One GET through Tor: what the exchange said, and how long a cache on the way had held it. */
	async _get(source, market, circuit) {
		if (!this.torProxy) throw new Refusal('no-tor');
		const signal = AbortSignal.timeout(this.timeoutMs);
		let through = false;
		const connect = socksConnector(this.torProxy, {
			timeoutMs: this.timeoutMs,
			circuit: `price-${source.id}-${circuit}`,
			signal,
			createConnection: async (options) => {
				const way = await SocksClient.createConnection(options);
				through = true;
				return way;
			}
		});
		const origin = `https://${source.host}`;
		const path = source.path(source.markets[market].ask);
		const client = new Client(origin, { connect, maxResponseSize: ANSWER_BYTES });
		let answer;
		let text;
		try {
			answer = await client.request({ method: 'GET', path, headers: HEADERS, reset: true, signal });
			text = await answer.body.text();
		} catch (e) {
			throw new Refusal(failure(e, through, signal.aborted));
		} finally {
			client.destroy().catch(() => {});
		}
		let said;
		try {
			said = parse(text);
		} catch (_) {
			/* no JSON: a page that says no, or half an answer */
		}
		const { statusCode: status, headers } = answer;
		// Its Retry-After may be a date, which is left to our own pause.
		if (status === 429 || source.busy(said)) throw new Refusal('busy', { wait: seconds(headers['retry-after']) || 0 });
		// Back to where it came from is a guard's test for a cookie, which some
		// exits are put to. No cookie is kept here, so it is a refusal.
		const tested = headers.location === origin + path;
		if (tested || status === 401 || status === 403 || status === 451) throw new Refusal('refused', { status });
		if (status >= 300 && status < 400) throw new Refusal('redirect', { status });
		if (status !== 200) throw new Refusal('http', { status });
		const held = seconds(headers.age);
		// An Age that cannot be read may be any age.
		if (said === undefined || Number.isNaN(held)) throw new Refusal('unreadable');
		return { said, held };
	}
}

module.exports = { Asker };
