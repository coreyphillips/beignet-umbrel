/**
 * What the command palette offers for what has been typed. Pure, so what a
 * paste turns into can be tested without a page: the palette only draws this.
 */
import { parsePayment } from './payment-uri.js';

const PLACES = [
	['overview', 'Overview'],
	['receive', 'Receive'],
	['send', 'Send'],
	['activity', 'Activity'],
	['assets', 'Assets'],
	['channels', 'Channels'],
	['peers', 'Peers'],
	['offers', 'Offers'],
	['tools', 'Tools'],
	['logs', 'Logs'],
	['console', 'Console']
];
const LIGHTNING = ['channels', 'peers', 'offers'];

const RAIL = {
	bolt11: 'Lightning invoice',
	bolt12: 'Lightning offer',
	onchain: 'Bitcoin address',
	lnurl: 'LNURL or Lightning address',
	pubky: 'Paykit identity',
	tap: 'Taproot Assets address'
};

/**
 * Whether the text is something to pay: `{ kind, label, text }`, or
 * `{ refusal }` for a payment string the parser can say is broken, or null for
 * ordinary words. A short word is never a broken payment, so a refusal is only
 * passed on for a string too long to be a search.
 */
export function readPayment(text) {
	const input = String(text || '').trim();
	if (input.length < 6) return null;
	const parsed = parsePayment(input);
	if (RAIL[parsed.kind]) return { kind: parsed.kind, label: RAIL[parsed.kind], text: input };
	if (parsed.kind === 'invalid' && input.length > 24 && !/\s/.test(input)) return { refusal: parsed.message };
	return null;
}

/** Where a payment is made: an asset address on Assets, everything else on Send. */
function payRoute(id, payment) {
	return payment.kind === 'tap'
		? { to: `/w/${id}/assets?view=send`, state: { pay: payment.text } }
		: { to: `/w/${id}/send`, state: { pay: payment.text } };
}

const matches = (label, words) => words.every((word) => label.toLowerCase().includes(word));

/**
 * The palette's groups, in the order they are shown. `here` is the id of the
 * wallet that is open, or null on the wallet list.
 */
export function paletteEntries({ text, payment, wallets = [], here = null, theme = 'dark' }) {
	const open = wallets.find((w) => w.id === here) || null;
	if (payment?.kind) {
		const able = wallets
			.filter((w) => w.status === 'running')
			.sort((a, b) => Number(b.id === here) - Number(a.id === here));
		return able.length === 0
			? []
			: [
					{
						title: payment.label,
						entries: able.map((w) => ({
							key: `pay:${w.id}`,
							wallet: w,
							label: `Pay from ${w.name}`,
							note: w.network !== 'mainnet' ? w.network : '',
							...payRoute(w.id, payment)
						}))
					}
			  ];
	}
	const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
	const keep = (entries) => entries.filter((e) => matches(`${e.label} ${e.also || ''}`, words));

	const places =
		open && open.status === 'running'
			? PLACES.filter(([key]) => !(open.onchainOnly && LIGHTNING.includes(key))).map(([key, label]) => ({
					key: `place:${key}`,
					icon: key,
					label,
					note: '',
					to: `/w/${open.id}/${key}`
			  }))
			: [];
	const others = wallets
		.filter((w) => w.id !== here)
		.map((w) => ({ key: `wallet:${w.id}`, wallet: w, label: w.name, also: `wallet ${w.network}`, to: `/w/${w.id}`, state: { wallet: w } }));
	const actions = [
		...(here ? [{ key: 'home', icon: 'overview', label: 'All wallets', also: 'home list', to: '/' }] : []),
		{ key: 'create', icon: 'plus', label: 'New wallet', also: 'create add', act: 'create' },
		{ key: 'import', icon: 'receive', label: 'Import a wallet', also: 'recovery phrase seed restore', act: 'import' },
		{ key: 'settings', icon: 'settings', label: 'Settings', also: 'electrum guardians preferences', act: 'settings' },
		{ key: 'background', icon: 'picture', label: 'Change background', also: 'wallpaper appearance picture', act: 'settings' },
		{ key: 'export', icon: 'logs', label: 'Back up all wallets', also: 'export archive', act: 'export' },
		{ key: 'restore', icon: 'offers', label: 'Restore from backup', also: 'archive', act: 'restore' },
		{
			key: 'theme',
			icon: theme === 'dark' ? 'sun' : 'moon',
			label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
			also: 'appearance mode',
			act: 'theme'
		}
	];
	return [
		{ title: open ? open.name : '', entries: keep(places) },
		{ title: here ? 'Other wallets' : 'Wallets', entries: keep(others) },
		{ title: 'App', entries: keep(actions) }
	].filter((g) => g.entries.length > 0);
}
