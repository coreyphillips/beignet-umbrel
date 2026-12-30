'use strict';

/** What the owner is told of an asset exchange that runs, from what its engine and its module answer. */

const OVER = new Set(['CLOSED', 'FORCE_CLOSED']);
/** Whether the engine counts a channel as ended. That says nothing about when its money is home. */
const over = ({ state }) => OVER.has(state);

/** What somebody else said, as a sentence of its own. */
const sentence = (said) => String(said).trim().replace(/[.\s]+$/, '') + '.';

const sats = (amount) => Number(amount).toLocaleString('en-US');

function linkOf(info) {
	const without = (linkProblem) => ({ link: null, linkProblem });
	if (!info) return without('Its link cannot be read now.');
	const { irohUri, irohRelayOnly, irohListenError } = info;
	if (irohListenError)
		return without(`Its link does not work now, so no wallet can reach it. The app tries again. The reason: ${sentence(irohListenError.message)}`);
	if (!irohUri) return without('Its link is not ready yet. That can take half a minute.');
	if (irohRelayOnly !== true) return without('Its link is not shown, because it would give away the address of this Umbrel.');
	return { link: irohUri, linkProblem: null };
}

/** Every node with a channel that has not ended, and every node that is connected. Null when it cannot be read. */
function walletsOf(peers, channels) {
	if (!Array.isArray(peers) || !Array.isArray(channels)) return null;
	const connected = new Set(peers.filter(({ state }) => state === 'ready').map(({ pubkey }) => pubkey));
	const withChannel = new Set(channels.filter((row) => !over(row)).map(({ peerPubkey }) => peerPubkey));
	return [...new Set([...withChannel, ...connected])]
		.map((nodeId) => ({ nodeId, connected: connected.has(nodeId), channel: withChannel.has(nodeId) }));
}

const WARNINGS = {
	NO_FREE_COIN: ({ needs }) => `It has no bitcoin coin of at least ${sats(needs)} sats free for fees, so no wallet can change to an asset or back.`,
	SPARE_COINS_LOW: ({ has, needs }) => `It has ${sats(has)} of the ${sats(needs)} small bitcoin coins that it keeps ready for fees, so payments in an asset can be refused.`,
	RECORDS_UNREADABLE: () => 'Some of its records cannot be read, so not everything is shown.'
};

/** That a wallet of the app has its words. */
const twin = ({ name }) => ({
	code: 'WORDS_IN_USE',
	message: `The wallet "${name}" on this Umbrel has the words of this exchange, and two with the same words can lose money. Close that wallet's channels, if it has any, then delete it.`
});

/** What the module warns of, in words. */
function warningsOf(primary) {
	if (!Array.isArray(primary?.warnings)) return [{ code: 'UNREAD', message: 'What it is short of cannot be read now.' }];
	const said = new Map();
	for (const warning of primary.warnings) {
		const { code } = warning;
		const message = Object.hasOwn(WARNINGS, code) ? WARNINGS[code](warning) : `It reports a problem that this version of the app has no words for: ${code}.`;
		said.set(message, { code, message });
	}
	return [...said.values()];
}

module.exports = { linkOf, over, sentence, twin, walletsOf, warningsOf };
