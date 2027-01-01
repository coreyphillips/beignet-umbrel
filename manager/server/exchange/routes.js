'use strict';

/** Taken from chicory-umbrel, server/asset-routes.js, at f94a9e2, and changed. */
const express = require('express');
const { browserOrigin } = require('../browser-origin');

/** What the owner's page does with asset exchanges. The words are answered to one request only, which asks for nothing else. */
function exchangeRoutes(exchange) {
	const router = express.Router();
	const answer = (ask) => (req, res, next) => Promise.resolve()
		.then(() => ask(req.params.id, req.body ?? {}, req))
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
	router.post('/:id/wallets', answer((id, body) => exchange.stock.keepFor(id, body)));
	router.post('/:id/bitcoin-address', answer((id) => exchange.stock.bitcoinAddress(id)));
	router.post('/:id/sending', answer((id, body) => exchange.out.look(id, body)));
	router.post('/:id/sending/confirm', answer((id, body) => exchange.out.send(id, body)));
	router.post('/:id/sending/cancel', answer((id, body) => exchange.out.cancel(id, body)));
	router.get('/:id/assets', answer((id) => exchange.stock.held(id)));
	router.post('/:id/unit-addresses', answer((id, body) => exchange.stock.unitAddresses(id, body)));
	router.delete('/:id/unit-addresses/:address', answer((id, body, { params }) => exchange.stock.forget(id, params.address)));
	router.post('/:id/named', answer((id, body) => exchange.named.add(id, body)));
	router.delete('/:id/named/:nodeId', answer((id, body, { params }) => exchange.named.drop(id, params.nodeId)));
	router.post('/:id/offer/numbers', answer((id, body) => exchange.offer.numbers(id, body)));
	router.put('/:id/offer', answer((id, body) => exchange.offer.set(id, body)));
	router.post('/:id/offer/raise', answer((id, body) => exchange.offer.raise(id, body)));
	router.post('/:id/offer/typed', answer((id, body) => exchange.offer.typed(id, body)));
	router.put('/:id/offer/price', answer((id, body) => exchange.offer.price(id, body)));
	router.post('/:id/offer/selling', answer((id, body) => exchange.offer.selling(id, body)));
	router.post('/:id/trading/stop', answer((id) => exchange.offer.stop(id)));
	router.post('/:id/trading/start', answer((id) => exchange.offer.start(id)));
	router.get('/:id/wallet-channels/:channelId/closing', answer((id, body, { params }) => exchange.wallets.closing(id, params.channelId)));
	router.post('/:id/wallet-channels/:channelId/close', answer((id, body, { params }) => exchange.wallets.close(id, params.channelId, body)));
	router.get('/:id/network-channel', answer((id, body, { query }) => exchange.channel.offers(id, Number(query.sats))));
	router.post('/:id/network-channel', answer((id, body) => exchange.channel.open(id, body)));
	router.post('/:id/network-channel/even', answer((id, body) => exchange.channel.even(id, body)));
	router.get('/:id/network-channel/closing', answer((id) => exchange.channel.closing(id)));
	router.post('/:id/network-channel/close', answer((id, body) => exchange.channel.close(id, body)));
	return router;
}

module.exports = { exchangeRoutes };
