'use strict';

/**
 * Loaded before the app under test by NODE_OPTIONS. Its asset exchanges wait
 * less, and it ends as at a power cut where a test wants that. HURRY names a
 * file: { times, stop }, where stop is { save: n } for the nth time that an
 * exchange is written down, or { ask: 'POST /channel/open' } for the first time
 * that a daemon is asked for this, each before it is done or `after`. With
 * `prices` its exchanges stand under price.test (price/stand-ins.js), and those
 * numbers of price/limits.js are other ones.
 */
const fs = require('node:fs');
const path = require('node:path');

if (process.argv[1] === path.join(__dirname, '..', 'index.js')) {
	const { times, prices, stop = {} } = JSON.parse(fs.readFileSync(process.env.HURRY, 'utf8'));
	if (prices) {
		const limits = require.resolve('../price/limits');
		require.cache[limits] = { ...require.cache[limits], id: limits, filename: limits, loaded: true, exports: { ...require(limits), ...prices } };
		for (const source of require('../price/sources').SOURCES) source.host = `${source.id}.price.test`;
		require('node:tls').setDefaultCACertificates([require('../price/stand-ins').CERT]);
	}
	const { AssetExchange } = require('../exchange');
	const end = () => process.kill(process.pid, 'SIGKILL');
	const { resume, call } = AssetExchange.prototype;
	AssetExchange.prototype.resume = function () {
		Object.assign(this.times, times);
		const { registry } = this;
		const save = registry.upsertPersisted;
		let saves = 0;
		registry.upsertPersisted = (rec) => {
			const now = ++saves === stop.save;
			if (now && !stop.after) end();
			save.call(registry, rec);
			if (now) end();
		};
		return resume.call(this);
	};
	AssetExchange.prototype.call = async function (rec, method, route, ...rest) {
		const now = stop.ask === `${method} ${route.split('?')[0]}`;
		if (now && !stop.after) end();
		const answer = await call.call(this, rec, method, route, ...rest);
		if (now) end();
		return answer;
	};
}
