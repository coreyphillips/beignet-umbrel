'use strict';

/**
 * The form of an offer: what an owner typed, read, and the sentence with which
 * it is refused. Each refusal is `{ code, field, message }`, where `field` is
 * the one that ends it, or null.
 */
const decimal = require('../price/decimal');
const { leastDaySats, leastEarnPpm, MOST_UNITS, readPercent, readSats, readWorth, satsFor, unitsFor } = require('./amounts');
const { LEAST_EARN_PPM, LEAST_WALLET_SATS, MOST_EARN_PPM, MOST_WALLET_SATS, ROOM_PPM, ROOM_TENTHS } = require('./limits');
const { amountOf, called, fullestOf, sats, waitOf } = require('./view');

const ID = /^[0-9a-f]{64}$/;
const refusal = (code, field, message) => ({ code, field, message });
/** Millionths as a percentage. */
const percent = (ppm) => decimal.write(BigInt(ppm), 4);

/** How large "largest wallet" can be. The module may name narrower bounds of its own (`limits` in GET /info). */
function boundsOf(info) {
	const { leastSats, mostSats } = info?.limits ?? {};
	return { leastSats: Math.max(LEAST_WALLET_SATS, leastSats ?? 0), mostSats: Math.min(MOST_WALLET_SATS, mostSats ?? MOST_WALLET_SATS) };
}

const WORTH = { dollars: (amount) => ({ dollars: amount }), sats: (amount) => ({ sats: amount }), usdt: () => ({ token: 'usdt' }) };

/** The fields of the form, `{ assetId, worth: { kind, amount }, earn, largest, most }`, as texts. What does not read is null, and the first of those is the problem. */
function readForm({ assetId, worth, earn, largest, most }) {
	const kind = Object.hasOwn(WORTH, worth?.kind ?? '') ? worth.kind : null;
	const amount = kind === 'usdt' ? '1' : readWorth(worth?.amount);
	const fields = {
		assetId: typeof assetId === 'string' && ID.test(assetId) ? assetId : null,
		worth: kind && amount && WORTH[kind](amount),
		earnPpm: readPercent(earn),
		largestSats: readSats(largest),
		mostSats: readSats(most)
	};
	const wholeSats = 'Type whole sats, such as 200000 or 200,000.';
	const problem = !fields.assetId ? refusal('BAD_ASSET', 'asset', 'Choose the asset.')
		: !fields.worth ? refusal('BAD_WORTH', 'worth', 'Type what one unit is worth with digits and a point, such as 1 or 0.25. Commas are not read, nor are three digits after the point, because they could be thousands.')
			: fields.earnPpm === null || fields.earnPpm < LEAST_EARN_PPM || fields.earnPpm > MOST_EARN_PPM
				? refusal('BAD_EARN', 'earn', `Type a percentage from ${percent(LEAST_EARN_PPM)} to ${percent(MOST_EARN_PPM)}, such as 1 or 1.25.`)
				: fields.largestSats === null ? refusal('BAD_LARGEST', 'largest', wholeSats)
					: fields.mostSats === null ? refusal('BAD_MOST', 'most', wholeSats) : null;
	return { fields, problem };
}

/** What is wrong with the numbers alone. */
function refuseNumbers({ earnPpm, largestSats, mostSats }, { leastSats, mostSats: mostWallet }) {
	if (largestSats < leastSats || largestSats > mostWallet)
		return refusal('BAD_LARGEST', 'largest', `The largest wallet can have from ${sats(leastSats)} to ${sats(mostWallet)} sats.`);
	if (earnPpm < leastEarnPpm(largestSats))
		return refusal('EARN_LOW', 'earn', `Earn at least ${percent(leastEarnPpm(largestSats))}%. With less, a payment of ${sats(Math.floor(largestSats / 2))} sats that comes in two parts costs you money.`);
	if (mostSats < leastDaySats(largestSats))
		return refusal('MOST_LOW', 'most', `The most a day has to be at least ${sats(leastDaySats(largestSats))} sats for a wallet of ${sats(largestSats)}. ` +
			'A full one holds up to one and a half times what it changed, and all of that has to fit into one day, or it could not change back.');
	return null;
}

/** The units that a switch takes: those that the wallet gets, and those that the exchange brings along for itself. */
const takesFor = (units) => units + (units * BigInt(ROOM_PPM)) / 1000000n;

const some = (units) => units !== '0';
/** Whether anything of this asset is with a wallet, or on its way to or from one. What does not read may be. */
const isOut = ({ wallets, units, underWay, quoted }) => !wallets || wallets.length > 0 || some(units?.inChannels) || !underWay || !quoted ||
	['out', 'in'].some((side) => some(underWay[side].units) || some(quoted[side]));

/** Why an exchange that has traded another asset cannot offer this one yet, or null. */
function refuseOther(assetId, { assets }) {
	const other = assets.find((one) => one.assetId !== assetId && isOut(one));
	return other ? refusal('OTHER_ASSET', 'asset', `A wallet still holds ${called({ assetId: other.assetId, name: other.unit?.ticker ?? other.unit?.name })}. You can offer another asset when every wallet has changed back or closed its channel.`) : null;
}

/**
 * What is wrong with an offer at this price, with what the exchange has and who
 * is behind it. `before` is the last offer, or null, and `primary` what the
 * module says. What an exchange has to have for a wallet is asked for
 * only before the first one of that size can come: later it is a warning.
 */
function refuseOffer(fields, { bid, before, primary, asset, bounds }) {
	const { largestSats, mostSats } = fields;
	const units = unitsFor(largestSats, bid);
	const name = called(asset);
	const show = (amount) => amountOf(amount, asset.decimals);
	if (!units) return refusal('UNITS_TOO_LARGE', 'worth', `At this price ${sats(largestSats)} sats do not buy the smallest unit.`);
	if (unitsFor(mostSats, bid) > MOST_UNITS || (units * BigInt(ROOM_TENTHS)) / 10n > MOST_UNITS) return refusal('TOO_MANY_UNITS', 'most', 'That is more units than an offer can hold.');
	const wrong = refuseOther(fields.assetId, primary) ?? refuseNumbers(fields, bounds);
	if (wrong) return wrong;
	const here = primary.assets.find(({ assetId }) => assetId === fields.assetId);
	if (here && !here.wallets) return refusal('UNREAD', null, 'What the wallets behind it hold cannot be read now. Try again in a minute.');
	const fullest = fullestOf(here?.wallets ?? []);
	const needs = Math.ceil((satsFor(fullest, bid) * ROOM_TENTHS) / 10);
	if (mostSats < needs)
		return refusal('MOST_LOW', 'most', `A wallet behind it has ${show(fullest)} ${name} in its channel. The most a day has to be at least ${sats(needs)} sats, or it could not change back.`);
	if (before?.assetId === fields.assetId && largestSats <= before.largestSats) return null;
	const keep = primary.coins?.keep;
	const change = 'Change that first, under "Add bitcoin".';
	if (!keep) return refusal('NO_BITCOIN_KEPT', 'largest', `It is not said yet for how many wallets it keeps bitcoin. ${change}`);
	if (keep.sats < largestSats) return refusal('BITCOIN_KEPT_SMALL', 'largest', `It keeps its bitcoin for wallets of ${sats(keep.sats)} sats. ${change}`);
	if (!keep.enoughFor) {
		const then = keep.missingSats > 0 ? `Add ${sats(keep.missingSats)} sats.` : waitOf(keep) ?? 'Look again in a minute.';
		return refusal('NO_BITCOIN', null, `It has bitcoin for no wallet yet. ${then}`);
	}
	const takes = takesFor(units);
	const has = here?.units?.switchable ?? null;
	if (has === null) return refusal('UNREAD', null, 'What it has of the asset cannot be read now. Try again in a minute.');
	if (BigInt(has) < takes) return refusal('UNITS_SHORT', null, `Not enough ${name} for a wallet of ${sats(largestSats)} sats. Add ${show(takes - BigInt(has))}.`);
	return null;
}

module.exports = { boundsOf, percent, readForm, refusal, refuseOffer, refuseOther, takesFor };
