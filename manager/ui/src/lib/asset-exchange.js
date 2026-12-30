/** What the page says of an asset exchange. */
import { fmtUnits, unitOf } from './asset-amount.js';
import { shortId } from './format.js';

export const WARNING =
	"Everything here lives on this Umbrel's disk alone. If the disk is lost, or you uninstall the app, move it or restore Umbrel from a backup, your units and all money in channels are gone. The words bring back only bitcoin on the chain. The wallets behind it then have to close the slow way. Put in only what you can lose.";

/** Its state in one line. */
export function stateLine({ phrasePending, ready, reason }) {
	if (phrasePending) return 'Its words are not confirmed yet.';
	return ready ? 'It runs.' : reason.message;
}

const named = ({ name, network }) => (network ? `${name} (${network})` : name);

/** What a backup file does not hold, from the app's list or from the file. Null when it holds everything. */
export function leftOutLine(list) {
	if (!list?.length) return null;
	return `Not in this file: ${list.map(named).join(', ')}. An asset exchange can only run on the disk it was made on.`;
}

/** What a backup made now would leave out. Of a list that cannot be read, there may be one. */
export function leftOutNow({ exchanges, error }) {
	return error?.code === 'REGISTRY_UNREADABLE' ? [{ name: 'Asset exchange' }] : exchanges;
}

/**
 * The rows of its section in Settings: one for each exchange, or else the way
 * to make one, on a network where the app can. None for no section at all.
 */
export function settingsRows({ networks, exchanges, error }, network) {
	if (error) return error.code === 'REGISTRY_UNREADABLE' ? [{ text: error.message }] : [];
	const rows = exchanges.map((one) => ({ text: `${named(one)}: ${stateLine(one)}`, press: 'Open', id: one.id, network: one.network }));
	if (networks.includes(network) && !exchanges.some((one) => one.network === network))
		rows.push({ text: 'A wallet of its own that asset wallets connect to, to change bitcoin into an asset and to pay.', press: 'Set up', id: null, network });
	return rows;
}

export const sats = (amount) => `${Number(amount).toLocaleString('en-US')} sats`;
const number = (count) => Number(count).toLocaleString('en-US');
const many = (count, one, more) => `${number(count)} ${count === 1 ? one : more}`;

/** What an asset is called: the name that its issuer gave it, or else its ID. */
export const assetName = ({ assetId, name }) => (name ? unitOf({ name }) : shortId(assetId));

/** An amount of an asset. Without the asset's decimal places the figure is in its smallest unit, and says so. */
export function assetAmount(units, asset) {
	const { decimals } = asset;
	return decimals === null ? `${fmtUnits(units)} smallest units of ${assetName(asset)}` : `${fmtUnits(units, decimals)} ${assetName(asset)}`;
}

/** Its bitcoin. What is missing stands in the exchange's warnings. */
export function bitcoinLines({ freeSats, comingSats, keeps, keep }) {
	const lines = [];
	if (keep && !(keep.missingSats > 0)) {
		const all = `${many(keep.wallets, 'wallet', 'wallets')} of ${sats(keep.sats)}`;
		lines.push(keep.enoughFor === null ? `For ${all}. Whether it is enough is not known now.`
			: keep.enoughFor < keep.wallets ? `Bitcoin for ${number(keep.enoughFor)} of ${all}.` : `Bitcoin for ${all}.`);
	}
	if (freeSats === null) lines.push('What it has cannot be read now.');
	else lines.push(`${sats(freeSats)} are free.${keep?.needsSats ? ` It takes ${sats(keep.needsSats)} in all, at today's fees.` : ''}`);
	if (comingSats > 0) lines.push(`${sats(comingSats)} more wait for their block.`);
	if (keep?.split) {
		const { confirmations, needed, feeSats } = keep.split;
		lines.push(`Making coins of the right size. That takes about an hour and costs ${sats(feeSats)}. The wallets behind it can go on meanwhile.`);
		lines.push(confirmations ? `${number(confirmations)} of ${number(needed)} blocks are there.` : 'It waits for its first block. If fees have risen since, that takes until they fall.');
	}
	if (keep?.waits) lines.push(keep.waits);
	if (!keeps) lines.push('This version of the app does not keep them in coins of the right size.');
	else if (!keep) lines.push('Say for how many wallets it has to be enough, and it keeps them in coins of the right size.');
	return lines;
}

/** Its units, and what still waits for some. */
export function unitLines({ units, waiting }) {
	const lines = [];
	for (const one of units) {
		const { pieces, worn, coming, inChannels, onChain, asked } = one;
		const called = assetName(one);
		if (!asked) {
			lines.push(`Not asked for here: ${onChain === null ? called : assetAmount(onChain, one)}. It is kept, and nothing is traded with it.`);
			continue;
		}
		if (!pieces) lines.push(`What it has of ${called} cannot be read now.`);
		else if (pieces.length) {
			// The largest comes first.
			const [most, least] = [pieces[0], pieces[pieces.length - 1]].map((amount) => assetAmount(amount, one));
			lines.push(`${many(pieces.length, 'piece', 'pieces')} of ${called}: ${most === least ? most : `from ${least} to ${most}`}.`);
		}
		if (worn) lines.push(`${many(worn, 'more piece', 'more pieces')} of ${called} went through too many hands for a switch.`);
		if (inChannels && inChannels !== '0') lines.push(`${assetAmount(inChannels, one)} are in channels with wallets.`);
		if (coming && coming !== '0') lines.push(`${assetAmount(coming, one)} are on their way back to it.`);
	}
	if (waiting.length) lines.push(waiting.length === 1 ? 'One address waits for units.' : `${number(waiting.length)} addresses wait for units.`);
	return lines;
}

/** Its way to the network. */
export function channelLines({ state, wallet: name, runs, sats: size, here, there, note, half }) {
	const wallet = name ?? 'a wallet that this app no longer has';
	const to = half?.to === 'exchange' ? 'the exchange' : wallet;
	const lines = {
		unknown: ['It cannot be read now.'],
		none: note === 'NOT_OPENED' ? ['The channel was not opened, and nothing was paid.'] : note === 'CLOSED' ? ['It was closed.'] : ['There is none yet.'],
		asked: [`One of ${sats(size)} is being opened by ${wallet}.`],
		opening: [`One of ${sats(size)}, opened by ${wallet}. It can be used once it has a few blocks, in about half an hour.`],
		open: [`One of ${sats(size)} with ${wallet}: ${sats(here)} on this side, ${sats(there)} on the other.`],
		away: [`One of ${sats(size)} with ${wallet}. The two do not reach each other now.`],
		closing: [`The one with ${wallet} is being closed.`],
		broken: [`The one with ${wallet} is broken and carries no payments. Close it on the page of that wallet.`]
	}[state];
	if (['asked', 'opening', 'away'].includes(state) && !runs) lines.push(`That wallet does not run now${state === 'asked' ? ', so whether it has opened it is not known' : ''}.`);
	if (half?.state === 'due') lines.push(`${state === 'open' ? 'Next' : 'After that'}, ${sats(half.sats)} move to ${to}.`);
	if (half?.state === 'asked') lines.push(`${sats(half.sats)} are on their way to ${to}.`);
	if (half?.state === 'stuck') lines.push(`${half.to === 'exchange' && here === 0 ? 'Half of it has' : `${sats(half.sats)} have`} not moved over yet.`);
	return lines;
}

/** What a press costs and does that moves money of a wallet to the exchange. */
export const STAYS =
	'What has moved belongs to the exchange from then on. Only "Even it out" can bring some of it back. When the channel is closed, it stays in the exchange, which cannot send bitcoin out yet.';
