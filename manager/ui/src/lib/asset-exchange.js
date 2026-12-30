/** What the page says of an asset exchange, where more than one place says it. */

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
