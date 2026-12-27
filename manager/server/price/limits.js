'use strict';

/**
 * Every number the price of bitcoin is judged by, each with its reason. A
 * price nobody watches decides what is bought and sold, so where a number
 * could go either way it is the one that sooner gives no price.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;

module.exports = Object.freeze({
	// Two prices agree when they are at most this far apart, in thousandths of
	// the lower: 0.5%. On a calm day Kraken and Coinbase were at most 0.02%
	// apart, and Bitfinex at most 0.1% from both.
	AGREE_THOUSANDTHS: 5n,
	// How far ask may be over bid: 1%. The middle is then at most half a percent
	// from a price somebody offers, as far as two exchanges may be apart.
	SPREAD_THOUSANDTHS: 10n,
	// A price further than this from a good one of the last HOLD_MS, or from the
	// last good one, is a jump: 3%. Ten years of one exchange's one-minute prices,
	// looked at every 30 seconds, would have had no price for about 3 to 71 minutes
	// a year since 2022, for 3 to 6 hours a year before, and for less than half an
	// hour at a time.
	JUMP_THOUSANDTHS: 30n,
	// How long a jump, or two exchanges alone after a start, have to hold, and how
	// long a good price is what a jump is measured from.
	HOLD_MS: 5 * MINUTE,
	// How many have to agree for the first price after a start to count at once.
	ENOUGH_AT_START: 3,

	// How long an answer counts: two rounds, so one that fails costs nothing.
	ANSWER_LIVES_MS: MINUTE,
	// How far an exchange's time may be ahead of ours and still mean now. A
	// clock set from the network is right to within one second.
	AHEAD_MS: 5 * SECOND,
	// How long a price that was handed over may be used.
	PRICE_LIVES_MS: 2 * MINUTE,
	// How long a price typed by hand may be used.
	TYPED_LIVES_MS: 24 * 60 * MINUTE,

	// How often the exchanges are asked while something needs the price.
	ROUND_MS: 30 * SECOND,
	// How long one request may take, from Tor to the end of the answer. Under a
	// round, so that rounds never overlap, and enough for a new circuit.
	ASK_MS: 20 * SECOND,
	// The most an answer may hold. Today's are under 1 KB.
	ANSWER_BYTES: 16 * 1024,

	// The pause after a second failure in a row, or after "too many requests".
	// It doubles with each further one, up to the longest.
	PAUSE_MS: MINUTE,
	LONGEST_PAUSE_MS: 5 * MINUTE,
	// The longest rest an exchange can ask for.
	LONGEST_REST_MS: 60 * MINUTE
});
