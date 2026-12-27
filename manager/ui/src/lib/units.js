/**
 * How amounts of bitcoin are written, which a press on the total switches:
 *
 * - `sats`:   1,234,567 sats
 * - `symbol`: ₿1,234,567, the same whole number with the sign in front (BIP 177)
 * - `btc`:    0.01234567 BTC, always with all eight decimals
 *
 * The choice belongs to the browser it was made in, as the theme does, and
 * every amount on screen follows it. What is typed is always in sats, so the
 * limits given for a field stay in sats beside it.
 */
export const UNITS = [
	{ id: 'sats', name: 'sats' },
	{ id: 'symbol', name: '₿' },
	{ id: 'btc', name: 'BTC' }
];

export const UNIT_EVENT = 'beignet:unit';
const KEY = 'beignet-unit';

const known = (id) => (UNITS.some((u) => u.id === id) ? id : UNITS[0].id);

let picked = null;

/** The unit in use: the saved one, or sats when none is saved. */
export function unit() {
	if (picked === null) {
		let saved = null;
		try {
			saved = localStorage.getItem(KEY);
		} catch (_) {
			/* no storage, no memory of the choice */
		}
		picked = known(saved);
	}
	return picked;
}

/** Pick a unit, and remember it. */
export function setUnit(id) {
	picked = known(id);
	try {
		localStorage.setItem(KEY, picked);
	} catch (_) {
		/* it still holds until the page is closed */
	}
	window.dispatchEvent(new CustomEvent(UNIT_EVENT, { detail: { unit: picked } }));
}

/** The unit a press moves on to. */
export const unitAfter = (id) => UNITS[(UNITS.findIndex((u) => u.id === id) + 1) % UNITS.length];

/** Sats as bitcoin, cut from the digits rather than divided, so none are lost. */
function btcFigures(n) {
	if (!Number.isFinite(n)) return n.toLocaleString('en-US');
	const digits = String(Math.round(n)).padStart(9, '0');
	return `${Number(digits.slice(0, -8)).toLocaleString('en-US')}.${digits.slice(-8)}`;
}

/** An amount in its parts: what stands before the figures, the figures, and what stands after. */
export function amountParts(sats, as = unit()) {
	const n = Number(sats);
	const size = Math.abs(n);
	return {
		prefix: `${n < 0 ? '-' : ''}${as === 'symbol' ? '₿' : ''}`,
		figures: as === 'btc' ? btcFigures(size) : size.toLocaleString('en-US'),
		suffix: as === 'btc' ? 'BTC' : as === 'symbol' ? '' : 'sats'
	};
}
