'use strict';

/**
 * A price typed by hand, for when the exchanges cannot be asked. Nothing
 * checks it, so it is over after 24 hours: by the wall clock, by the uptime,
 * or when the machine restarts, since no clock then says how long it was off.
 */
const { ageOf } = require('./clock');
const decimal = require('./decimal');
const { TYPED_LIVES_MS } = require('./limits');

/**
 * What was typed, with the moment it was, to be kept as it is. Whole dollars,
 * or dollars with one or two digits for the cents: "50.000" is fifty thousand
 * to some and fifty to others, so it is refused.
 */
function typePrice(text, clock) {
	const price = typeof text === 'string' ? text.trim() : '';
	if (!/^\d+(\.\d{1,2})?$/.test(price) || !decimal.read(price)) {
		throw Object.assign(new Error('Type the price in dollars, with digits and a point for the cents only, such as 50000 or 50000.50.'), {
			statusCode: 400,
			code: 'BAD_PRICE'
		});
	}
	return { price, at: clock.now(), up: clock.uptime(), boot: clock.boot() };
}

/** When a typed price is over, by the wall clock, or null when it is, or never was one. */
function typedEnd(typed, clock) {
	if (!decimal.read(typed?.price) || typed.boot !== clock.boot()) return null;
	if (!Number.isSafeInteger(typed.at) || !Number.isSafeInteger(typed.up)) return null;
	const left = TYPED_LIVES_MS - ageOf(typed, clock);
	return left > 0 ? clock.now() + left : null;
}

module.exports = { typePrice, typedEnd };
