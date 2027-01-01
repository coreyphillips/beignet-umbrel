/** What the page says of an asset exchange. */
import { fmtUnits, unitOf } from './asset-amount.js';
import { shortId } from './format.js';

export const WARNING =
	'Its channels and its units live on this one disk. If the disk is lost, or you uninstall the app, move it or restore Umbrel from a backup, they are gone, and the wallets behind it have to close the slow way. The words bring back only bitcoin on the chain. Do not leave this Umbrel or the exchange off for more than a few hours, and never while a payment is under way. Never put an older copy of the disk back while a channel is open. Put in only what you can lose.';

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

/** Whether nothing has come in yet: no bitcoin, no unit and no channel. */
export function isEmpty({ stock, channel }) {
	if (!stock || channel.state !== 'none') return false;
	const { bitcoin, units } = stock;
	return bitcoin.freeSats === 0 && bitcoin.comingSats === 0 && units.every(({ onChain, coming, inChannels }) => [onChain, coming, inChannels].every((held) => held === '0'));
}

// So many sats lie under each piece of units anyway. More than that came back with a wallet's channel.
const UNDER_A_PIECE = 1000;

/** Its bitcoin. What is missing stands in the exchange's warnings. */
export function bitcoinLines({ freeSats, comingSats, closingSats, closingWaits, underUnits, keeps, keep }) {
	const lines = [];
	if (keep && !(keep.missingSats > 0)) {
		const all = `${many(keep.wallets, 'wallet', 'wallets')} of ${sats(keep.sats)}`;
		lines.push(keep.enoughFor === null ? `For ${all}. Whether it is enough is not known now.`
			: keep.enoughFor < keep.wallets ? `Bitcoin for ${number(keep.enoughFor)} of ${all}.` : `Bitcoin for ${all}.`);
	}
	if (freeSats === null) lines.push('What it has cannot be read now.');
	else lines.push(`${sats(freeSats)} are free.`);
	if (comingSats > 0) lines.push(`${sats(comingSats)} more wait for their block.`);
	if (underUnits?.sats > underUnits?.count * UNDER_A_PIECE) lines.push(`${sats(underUnits.sats)} more lie under its units. They can be used again once a wallet takes those.`);
	if (closingSats > 0) lines.push(`${sats(closingSats)} more are on their way back from channels that are closing. After a close by force that takes about a day.`);
	if (closingWaits) lines.push('Blocks cost much now, so what comes back from a close by force waits until they cost less.');
	// What it takes is said for one payment, so a sum of several says nothing.
	if (keep?.missingSats > 0 && keep.needsSats && freeSats + comingSats >= keep.needsSats) lines.push('That would be enough in one coin. It lies in smaller ones, and they are never joined.');
	if (keep?.missingSats === 0 && keep.enoughFor !== null && keep.enoughFor < keep.wallets && !keep.split && !keep.waits) lines.push('They are split into coins of the right size next.');
	if (keep?.split) {
		const { confirmations, needed, feeSats } = keep.split;
		lines.push(`Making coins of the right size. That takes about an hour and costs ${sats(feeSats)}.`);
		lines.push(confirmations ? `${number(confirmations)} of ${number(needed)} blocks are there.` : 'It waits for its first block. If fees have risen since, that takes until they fall.');
	}
	if (keep?.waits) lines.push(keep.waits);
	if (!keeps) lines.push('This version of the app does not keep them in coins of the right size.');
	else if (!keep) lines.push('Say for how many wallets it has to be enough, and it keeps them in coins of the right size.');
	return lines;
}

/** Its units, and what still waits for some. `limited`: by the rules of mainnet, where units count once they are as deep as a proof of them has to be. */
export function unitLines({ units, waiting }, limited = false) {
	const lines = [];
	for (const one of units) {
		const { pieces, worn, coming, inChannels, onChain, asked } = one;
		const called = assetName(one);
		if (!asked) {
			lines.push(`Not asked for here: ${onChain === null ? called : assetAmount(onChain, one)}. It is kept, and nothing is traded with it.`);
			continue;
		}
		if (!pieces) lines.push(`What it has of ${called} cannot be read now.`);
		else if (pieces.length === 1) lines.push(`1 piece of ${called}: ${assetAmount(pieces[0], one)}.`);
		else if (pieces.length) {
			const { decimals } = one;
			// The largest comes first.
			const [most, least] = [pieces[0], pieces[pieces.length - 1]].map((amount) => (decimals === null ? fmtUnits(amount) : fmtUnits(amount, decimals)));
			lines.push(`${number(pieces.length)} pieces of ${called}, ${most === least ? most : `between ${least} and ${most}`}${decimals === null ? ' smallest units' : ''} each.`);
		}
		if (worn) lines.push(`${many(worn, 'more piece', 'more pieces')} of ${called} went through too many hands for a switch.`);
		if (inChannels && inChannels !== '0') lines.push(`${assetAmount(inChannels, one)} are in channels with wallets.`);
		if (coming && coming !== '0') lines.push(`${assetAmount(coming, one)} are on their way to it.${limited ? ' They count once they have six blocks, in about an hour.' : ''}`);
	}
	if (waiting.length) lines.push(waiting.length === 1 ? 'One address waits for units.' : `${number(waiting.length)} addresses wait for units.`);
	return lines;
}

/** How its last payment out stands. */
export function sendingLines(sending) {
	const amount = sats(sending?.status === 'review' ? sending.amountSats + sending.feeSats : sending?.amountSats);
	return {
		unread: ['Whether a payment out of it is under way cannot be read now.'],
		review: [`${amount} are held for a payment that was looked at and not sent, for ten minutes at most.`],
		waiting: [`The network has not said yet that it took this payment of ${amount}. The app offers the same one again until it does.`],
		sent: [`${amount} are on their way out and wait for their block. More can go once they have it.`],
		confirmed: [`The last payment out is confirmed: ${amount}.`]
	}[sending?.status] ?? [];
}

/** Its way to the network. */
export function channelLines({ state, wallet: name, runs, sats: size, here, there, note, half }) {
	const wallet = name ?? 'a wallet that this app no longer has';
	const to = half?.to === 'exchange' ? 'the exchange' : wallet;
	const lines = {
		unknown: ['It cannot be read now.'],
		none: note === 'NOT_OPENED' ? ['The channel was not opened, and nothing was paid.'] : note === 'CLOSED' ? ['It was closed.'] : ['There is none yet.'],
		asked: [`One of ${sats(size)} is being opened by ${wallet}.`],
		opening: [`One of ${sats(size)}, opened by ${wallet}. It can be used once it has a few blocks${runs ? ', in about half an hour' : ' and that wallet runs again'}.`],
		open: [`One of ${sats(size)} with ${wallet}: ${sats(here)} on this side, ${sats(there)} on the other.`],
		away: [`One of ${sats(size)} with ${wallet}. The two do not reach each other now${runs ? '' : ', because that wallet does not run'}.`],
		closing: [`The one with ${wallet} is being closed.`],
		broken: [`The one with ${wallet} is broken and carries no payments. Close it on the page of that wallet.`]
	}[state];
	if (state === 'asked' && !runs) lines.push('That wallet does not run now, so whether it has opened it is not known.');
	if (half?.state === 'due') lines.push(`${{ open: 'Next', away: 'Once they do' }[state] ?? 'After that'}, ${sats(half.sats)} move to ${to}.`);
	if (half?.state === 'asked') lines.push(`${sats(half.sats)} are on their way to ${to}.`);
	if (half?.state === 'stuck') lines.push(`${half.to === 'exchange' && here === 0 ? 'Half of it has' : `${sats(half.sats)} have`} not moved over yet.`);
	return lines;
}

/** What a press costs and does that moves money of a wallet to the exchange. */
export const STAYS =
	'What has moved belongs to the exchange from then on. Only "Even it out" can bring some of it back. When the channel is closed, it stays in the exchange until you send it out.';
