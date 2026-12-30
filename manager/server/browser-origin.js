'use strict';

/** Taken from chicory-umbrel, server/browser-origin.js, at f94a9e2. */
function browserOrigin(header, message) {
	return (req, res, next) => {
		res.set('Cache-Control', 'no-store');
		const source = req.get('origin');
		let sameOrigin = !source;
		if (source) {
			try {
				const origin = new URL(source);
				sameOrigin = origin.origin === source && origin.host === req.get('host') && origin.protocol === req.protocol + ':';
			}
			catch { sameOrigin = false; }
		}
		// app_proxy can rewrite Host. Sec-Fetch-Site is browser-controlled and
		// preserves the browser's view of the origin in that case.
		const site = req.get('sec-fetch-site');
		if (site && site !== 'same-origin') sameOrigin = false;
		else if (site === 'same-origin') sameOrigin = true;
		if (!sameOrigin || req.get(header) !== '1'
			|| (req.method !== 'GET' && !req.is('application/json')))
			return res.status(403).json({ ok: false, error: { code: 'FORBIDDEN', message: message } });
		return next();
	};
}

module.exports = { browserOrigin };
