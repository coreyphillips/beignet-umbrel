/**
 * The answers of "Test price sources" in words (manager: price/index.js). The
 * numbers in them are the manager's.
 */
import { fmtDuration } from './format.js';

/** "Kraken, Coinbase and Bitstamp" */
export const namesOf = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join(''));

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
/** A price to the cent. It comes as text, since it is exact. */
export const fmtDollars = (price) => dollars.format(price);

const time = (ms) => fmtDuration(ms / 1000);
const WHY = {
	'no-tor': () => 'Not asked: Tor is not available on this Umbrel.',
	'tor-down': () => "Not asked: this Umbrel's Tor does not answer.",
	'tor-failed': () => 'Tor could not reach it.',
	'tor-slow': () => 'Tor did not reach it in time.',
	slow: () => 'It did not answer in time.',
	broken: () => 'The connection to it broke off.',
	certificate: () => 'Not asked: what answered in its place has no valid certificate.',
	refused: () => 'It refuses the Tor exit it was asked from. The next try takes another one.',
	busy: ({ waitMs }) => `It had too many requests, and is left alone for ${time(waitMs)}.`,
	resting: ({ waitMs }) => `Not asked: it had too many requests, and is left alone for another ${time(waitMs)}.`,
	redirect: () => 'It pointed to another address, which is not followed.',
	http: ({ status }) => `It answered with an error (${status}).`,
	'too-big': () => 'Its answer could not be read.',
	unreadable: () => 'Its answer could not be read.',
	'wrong-market': () => 'It answered for another market.',
	'bad-prices': () => 'Its prices to buy and to sell do not fit together.',
	old: ({ by }) => `Its price is ${time(by)} old, too old to count.`,
	ahead: ({ by }) => `Its clock is ${time(by)} ahead of this Umbrel's. One of the two is wrong.`
};

/** Why an exchange gave no price. */
export const whyNone = (error) => (WHY[error.code] || (() => 'It gave no price.'))(error);

/**
 * What they came to together: whether that makes a price, and a sentence for it.
 * That of a good one follows the price, `near` being those within reach of it.
 */
export function verdict({ sources, why, agreePercent }) {
	const gave = sources.filter((s) => s.price);
	const near = sources.filter((s) => s.near);
	const far = gave.filter((s) => !s.near);
	const names = (list) => namesOf(list.map((s) => s.name));
	if (why === 'apart') {
		const middle = gave.length > 3 ? 'The two in the middle' : names(gave);
		const text = gave.length === 3 ? `No two of them agree within ${agreePercent}%` : `${middle} are more than ${agreePercent}% apart`;
		return { good: false, text: `${text}, so there is no price.` };
	}
	if (why) return { good: false, text: gave.length ? `Only ${names(gave)} gave a price. Two have to agree, so there is no price.` : 'None of them gave a price.' };
	if (near.length === sources.length) return { good: true, text: `All of them are within ${agreePercent}% of that.` };
	const rest = far.length ? ` ${names(far)} ${far.length > 1 ? 'are' : 'is'} further off.` : '';
	return { good: true, text: `${names(near)} are within ${agreePercent}% of that, and two are enough.${rest}` };
}
