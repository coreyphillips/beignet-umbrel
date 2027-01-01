'use strict';

/**
 * Every number that an offer of an asset exchange is held to, each with its
 * reason. Where one could go either way it is the one that sooner refuses, or
 * that sooner lets a wallet change back.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;

module.exports = Object.freeze({
	// How an offer is written down and how its price is found. Raise it when
	// either changes: an offer from before then waits for the owner's press.
	OFFER_FORM: 1,

	// What is earned on each trade, in millionths of the price: 0.5% to 10%.
	// Bitcoin moves by 0.24% on an ordinary day in the 12 minutes that a quote
	// can be behind. Over a tenth is a slip of the finger.
	LEAST_EARN_PPM: 5000,
	MOST_EARN_PPM: 100000,
	// The bitcoin that goes along with each payment in the asset for good, from
	// whoever pays to whoever is paid. The price covers it once.
	PART_SATS: 355,

	// The largest wallet, in sats, as the module takes it for the coins that it
	// keeps (POST /primary/coins). Its own limit may be lower (boundsOf in form.js).
	LEAST_WALLET_SATS: 100000,
	MOST_WALLET_SATS: 1000000000,
	// What the form begins with: the largest wallet that there can be where the network
	// limits it. "Most a day" is so many times that.
	SUGGESTED: Object.freeze({ earn: '1', walletSats: 1000000, days: 2 }),

	// What a full wallet holds for each unit that it changed to, in tenths: the
	// exchange brings half as much of its own, so that it can be paid at once.
	FULL_TENTHS: 15,
	ROOM_PPM: 500000,
	// How far the price may go before a wallet of the largest size no longer
	// fits, in tenths over the size itself. The limits are posted anew once it
	// has gone half as far, in hundredths.
	ROOM_TENTHS: 11,
	POST_AGAIN_HUNDREDTHS: 5n,

	// From one day to the next that is traded on, the units of a day grow by a
	// tenth at the most, however long nothing was traded between the two. Else
	// exchanges that lie together at the start of a day, or a price that is typed
	// wrong after a stop, could have as many of them sold as they like.
	DAY_GROWS_TENTHS: 11n,
	// How long before a day began a quote can have been made that is still out:
	// ten minutes, on a price that was two minutes old, and some more.
	QUOTES_OUT_MS: 15 * MINUTE,
	// So long after a stop that the module has not heard of can anything still
	// be traded: the last price ends, and then the last quote by it.
	STOP_TAKES_MS: 12 * MINUTE,

	// How far apart what was shown and what is taken may be, in hundredths.
	SHOWN_HUNDREDTHS: 1n,
	// A price that was typed, or another worth, that is further from the last one
	// than this takes a second press, in hundredths.
	FAR_HUNDREDTHS: 10n,
	// What a close by force costs the exchange, for the page's estimate alone: the
	// claim of its own side, in vB as the engine reckons it. The wallet opened the
	// channel, so it pays for the closing transaction. The engine claims at one and
	// a half times its estimate for six blocks, and at 10 sat/vB at the least.
	CLAIM_VBYTES: Object.freeze({ asset: 147, bitcoin: 126 }),
	CLAIM_RATE_TENTHS: 15,
	LEAST_CLAIM_RATE: 10,
	// By the rules of mainnet the engine claims at its estimate alone, and what it signs
	// only once, as the claim of units, at so much more. If blocks do not take the closing
	// transaction at the fee that it was signed with, the engine adds bitcoin of its own:
	// with units one sum for all of it, more for each payment that is open, and without
	// units so large a part of what is the exchange's (beignet, docs/CLOSING-ON-CHAIN.md).
	SIGNED_ONCE_RATE: 1,
	RAISE_SATS: Object.freeze({ asset: 25000, payment: 15000, most: 265000 }),
	RAISE_PART: 10,
	// Where the estimate is so many tenths of the fee that it was signed with, or more, the
	// engine adds at once what brings the two to the estimate. In vB, as the engine reckons
	// them: the closing transaction, more for each payment that is open, and the addition.
	RAISE_FROM_TENTHS: 15,
	RAISE_VBYTES: Object.freeze({ closing: 242, payment: 43, added: 167 }),
	// What is enough for the first such addition, in sats for each sat/vB of the estimate,
	// which counts as so many at the least. By the same page.
	RAISE_COIN: Object.freeze({ sats: 660, payment: 65, leastRate: 7 }),
	// What the exchange pays at the most when the two close a channel together that can
	// switch: a closing transaction of its own, at the engine's estimate for six blocks.
	// So many vB is what the engine reckons for one that pays the exchange to an address
	// of its wallet (P2WPKH) and the other side to a taproot one.
	CLOSE_VBYTES: 181,
	// How much dearer a close may have become since it was shown, in tenths.
	DEARER_TENTHS: 11,

	// How wrong a price is that nobody notices for a day, for the sum beside
	// "most a day": a tenth.
	WRONG_TENTH: 10
});
