'use strict';

/**
 * Prices without floating point: whole numbers of 10^-10, as bigint. A text
 * has at most 8 decimals, so the middle of two prices, and the middle of two
 * middles, are whole too and nothing is rounded on the way.
 */
const PLACES = 10;
const FORM = /^(0|[1-9]\d{0,8})(?:\.(\d{1,8}))?$/;

/** The price a text says, or null when it is not digits with at most 8 decimals. */
function read(text) {
	const parts = typeof text === 'string' ? FORM.exec(text) : null;
	return parts && BigInt(parts[1] + (parts[2] || '').padEnd(PLACES, '0'));
}

/** The text of a whole number of 10^-places, without zeros at its end. */
function write(value, places = PLACES) {
	const digits = String(value).padStart(places + 1, '0');
	const fraction = digits.slice(-places).replace(/0+$/, '');
	return digits.slice(0, -places) + (fraction && `.${fraction}`);
}

module.exports = { read, write };
