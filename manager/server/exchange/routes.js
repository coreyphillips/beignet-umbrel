'use strict';

/** Taken from chicory-umbrel, server/asset-routes.js, at f94a9e2, and changed. */
const express = require('express');
const { browserOrigin } = require('../browser-origin');

/** What the owner's page does with asset exchanges. The words are answered to one request only, which asks for nothing else. */
function exchangeRoutes(exchange) {
	const router = express.Router();
	const answer = (ask) => (req, res, next) => Promise.resolve()
		.then(() => ask(req.params.id, req.body ?? {}))
		.then((result) => res.json({ ok: true, result }))
		.catch(next);
	router.use(browserOrigin('x-beignet-asset-exchange', 'Open the asset exchange in Beignet.'), express.json({ limit: '10kb' }));
	router.get('/', answer(() => exchange.overview()));
	router.post('/', answer((_, body) => exchange.make(body)));
	router.get('/:id', answer((id) => exchange.look(id)));
	router.patch('/:id', answer((id, body) => exchange.edit(id, body)));
	router.post('/:id/recovery-phrase', answer((id) => exchange.recoveryPhrase(id)));
	router.post('/:id/phrase-saved', answer((id) => exchange.phraseSaved(id)));
	router.post('/:id/start', answer((id) => exchange.start(id)));
	router.post('/:id/stop', answer((id) => exchange.stop(id)));
	router.delete('/:id', answer((id, body) => exchange.remove(id, body)));
	return router;
}

module.exports = { exchangeRoutes };
