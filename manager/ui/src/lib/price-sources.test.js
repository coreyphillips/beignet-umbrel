/**
 * Run with: npm test (from manager/ui).
 *
 * What "Test price sources" says. Every way an exchange can fail to give a
 * price has a sentence of its own, and what they came to together is said the
 * way the manager judged it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtDollars, namesOf, verdict, whyNone } from './price-sources.js';

const NAMES = ['Kraken', 'Coinbase', 'Bitstamp'];
const FOUR = [...NAMES, 'Bitfinex'];

/** The manager's answer: per exchange a price that agrees, one that is far off (`!`), or none. */
const answer = (prices, why = null) => ({
	why,
	price: why ? null : '50000',
	agreePercent: 0.5,
	sources: prices.map((p, i) => ({ name: FOUR[i], price: p && p.replace('!', ''), near: !why && !!p && !p.endsWith('!'), error: p ? null : { code: 'slow' } }))
});

test('names are listed the way they are said', () => {
	assert.equal(namesOf(['Kraken']), 'Kraken');
	assert.equal(namesOf(['Kraken', 'Coinbase']), 'Kraken and Coinbase');
	assert.equal(namesOf(NAMES), 'Kraken, Coinbase and Bitstamp');
});

test('a price is shown to the cent, whatever its digits', () => {
	assert.equal(fmtDollars('50288.485'), '$50,288.49');
	assert.equal(fmtDollars('50288'), '$50,288.00');
	assert.equal(fmtDollars('0.00000001'), '$0.00');
});

test('every failure the manager knows has a sentence, with its numbers', () => {
	const said = {
		'no-tor': "Not asked: Tor is not available on this Umbrel.",
		'tor-down': "Not asked: this Umbrel's Tor does not answer.",
		'tor-failed': 'Tor could not reach it.',
		'tor-slow': 'Tor did not reach it in time.',
		slow: 'It did not answer in time.',
		broken: 'The connection to it broke off.',
		certificate: 'Not asked: what answered in its place has no valid certificate.',
		refused: 'It refuses the Tor exit it was asked from. The next try takes another one.',
		busy: 'It had too many requests, and is left alone for 5 minutes.',
		resting: 'Not asked: it had too many requests, and is left alone for another 3 minutes.',
		redirect: 'It pointed to another address, which is not followed.',
		http: 'It answered with an error (503).',
		'too-big': 'Its answer could not be read.',
		unreadable: 'Its answer could not be read.',
		'wrong-market': 'It answered for another market.',
		'bad-prices': 'Its prices to buy and to sell do not fit together.',
		old: 'Its price is 4 minutes old, too old to count.',
		ahead: "Its clock is 20 seconds ahead of this Umbrel's. One of the two is wrong."
	};
	const more = { busy: { waitMs: 300_000 }, resting: { waitMs: 180_000 }, http: { status: 503 }, old: { by: 240_000 }, ahead: { by: 20_000 } };
	for (const [code, sentence] of Object.entries(said)) {
		assert.equal(whyNone({ code, ...more[code] }), sentence);
	}
	assert.equal(whyNone({ code: 'something new' }), 'It gave no price.');
});

test('what they came to together', () => {
	assert.deepEqual(verdict(answer(['50000', '50010', '50020'])), { good: true, text: 'All of them are within 0.5% of that.' });
	assert.deepEqual(verdict(answer(['50000', '50010', null])), {
		good: true,
		text: 'Kraken and Coinbase are within 0.5% of that, and two are enough.'
	});
	assert.deepEqual(verdict(answer(['50000', '51000!', '50020'])), {
		good: true,
		text: 'Kraken and Bitstamp are within 0.5% of that, and two are enough. Coinbase is further off.'
	});
	assert.deepEqual(verdict(answer(['50000', '51000', '52000'], 'apart')), { good: false, text: 'No two of them agree within 0.5%, so there is no price.' });
	assert.deepEqual(verdict(answer(['50000', null, '52000'], 'apart')), {
		good: false,
		text: 'Kraken and Bitstamp are more than 0.5% apart, so there is no price.'
	});
	assert.deepEqual(
		verdict(answer(['50000', '50010', '51000', '51010'], 'apart')),
		{ good: false, text: 'The two in the middle are more than 0.5% apart, so there is no price.' },
		'of four, others may well agree'
	);
	assert.deepEqual(verdict(answer([null, '50000', null], 'few')), { good: false, text: 'Only Coinbase gave a price. Two have to agree, so there is no price.' });
	assert.deepEqual(verdict(answer([null, null, null], 'few')), { good: false, text: 'None of them gave a price.' });
});
