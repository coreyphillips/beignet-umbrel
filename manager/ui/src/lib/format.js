import { amountParts } from './units.js';

/**
 * An amount given in sats, written in the unit that is picked (lib/units.js).
 * `as` names one instead, for the limits of a field that is typed in sats.
 */
export function fmtSats(n, as) {
	if (n === null || n === undefined) return '-';
	const { prefix, figures, suffix } = amountParts(n, as);
	return `${prefix}${figures}${suffix && ` ${suffix}`}`;
}

/** The same without the word after it, for a second amount in a sentence that has just said it. */
export function fmtSatsAgain(n) {
	const { prefix, figures } = amountParts(n);
	return `${prefix}${figures}`;
}

export function shortId(hex, n = 6) {
	if (!hex) return '-';
	const s = String(hex);
	if (s.length <= n * 2 + 1) return s;
	return `${s.slice(0, n)}…${s.slice(-n)}`;
}

export function fmtDate(ts) {
	if (!ts) return '-';
	const d = new Date(Number(ts));
	if (Number.isNaN(d.getTime())) return '-';
	return d.toLocaleString();
}

const DAY_MS = 86_400_000;
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** The day a moment falls on, the way it is said: Today, Yesterday, Monday, March 3. */
export function fmtDay(ts, now = Date.now()) {
	const d = new Date(Number(ts));
	if (!ts || Number.isNaN(d.getTime())) return 'No date yet';
	const ago = Math.round((midnight(new Date(now)) - midnight(d)) / DAY_MS);
	if (ago === 0) return 'Today';
	if (ago === 1) return 'Yesterday';
	if (ago > 1 && ago < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
	const sameYear = d.getFullYear() === new Date(now).getFullYear();
	return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The time of day alone, for a row already under its day. */
export function fmtTime(ts) {
	const d = new Date(Number(ts));
	if (!ts || Number.isNaN(d.getTime())) return '-';
	return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * A span of seconds in the largest unit that still reads as a number rather
 * than a measurement: "3 minutes" and "2 days", never "0.05 hours".
 */
export function fmtDuration(seconds) {
	const s = Math.abs(Math.round(Number(seconds) || 0));
	if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
	const minutes = Math.round(s / 60);
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
	const days = Math.round(hours / 24);
	return `${days} day${days === 1 ? '' : 's'}`;
}

export function pct(n) {
	if (n === null || n === undefined) return '-';
	return `${Math.round(Number(n))}%`;
}

export async function copy(text) {
	// Umbrel serves apps over plain HTTP on the LAN, which is not a secure
	// context, so navigator.clipboard is often unavailable. Fall back to a
	// hidden textarea + execCommand.
	try {
		if (navigator.clipboard && window.isSecureContext) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch (_) {
		/* fall through */
	}
	try {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.position = 'fixed';
		ta.style.top = '-1000px';
		ta.style.opacity = '0';
		document.body.appendChild(ta);
		ta.focus();
		ta.select();
		const ok = document.execCommand('copy');
		document.body.removeChild(ta);
		return ok;
	} catch (_) {
		return false;
	}
}
