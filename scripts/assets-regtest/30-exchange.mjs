// An asset exchange from its making to its removal: the node of an asset
// wallet reaches it by its link and finds that it can switch there, it stays
// itself over a stop and a start, it is not removed with money in it, and its
// words, imported as a wallet, bring back the bitcoin that was left in it.
import { api, check, done, refusal, w, waitFor } from './lib.mjs';
import { CONTAINER, DATA, connect, daemon, deposit, exchange, inside, linkOf, make, ready, refused, walletNode } from './exchange-lib.mjs';

/** Imports the words as an ordinary wallet, which has to find these sats. */
async function bringBack(mnemonic, sats, kind = {}) {
	const { record } = await api('/wallets/import', { method: 'POST', body: { name: 'From an exchange', network: 'regtest', mnemonic, ...kind } });
	const found = await waitFor('the imported wallet sees bitcoin', async () => (await w(record.id, '/balance')).onchain || null, { timeoutMs: 180000 });
	check(`its words bring back the ${sats} sats that were in it${kind.onchainOnly ? ', also without Lightning' : ''}`, found === sats, `${found}`);
	return record.id;
}

const there = await exchange();
if (!check('this app can make an exchange on regtest', there.networks.includes('regtest')) || !check('and has none yet', !there.exchanges.length)) done();

const first = await make();
const link = await linkOf(first.id);
const [, nodeId] = /^([0-9a-f]{66})@iroh:[0-9a-f]{64}\?relay=.+$/.exec(link) || [];
check('its link names its node and a relay', !!nodeId, link);
check('no route of a wallet knows it', (await refusal(() => w(first.id, '/info')))?.status === 404 && (await refusal(() => api(`/wallets/${first.id}`)))?.status === 404);

const node = await walletNode(nodeId);
try {
	await connect(node, link);
	const seen = await waitFor('the wallet sees an exchange that can switch', async () => {
		const primary = await node.primary();
		return primary?.connected && primary.converts && primary;
	});
	check('an asset wallet can switch through its link', true, JSON.stringify(seen));
	const [peer] = (await node.ask('/peers')).filter(({ pubkey }) => pubkey === nodeId);
	check('and is connected to it by the relay alone', peer?.iroh?.path === 'relay', JSON.stringify(peer?.iroh));
	const own = (await node.ask('/info')).nodeId;
	const behind = (await exchange('/' + first.id)).wallets;
	check('the exchange lists that wallet', behind.length === 1 && behind[0].nodeId === own && behind[0].connected && !behind[0].channel, JSON.stringify(behind));
	check('the network was told nothing of it', (await refusal(() => node.ask(`/graph/node?pubkey=${nodeId}`)))?.code === 'NOT_FOUND');

	const stopped = await exchange(`/${first.id}/stop`, 'POST');
	check('it stops', stopped.reason?.code === 'STOPPED' && !stopped.running);
	await waitFor('the wallet sees that it is gone', async () => !(await node.primary())?.connected);
	await exchange(`/${first.id}/start`, 'POST');
	await ready(first.id);
	check('and starts with the same link', (await linkOf(first.id)) === link);
	await waitFor('the wallet comes back by itself', async () => (await node.primary())?.converts, { timeoutMs: 300000 });
} finally {
	node.end();
}

await deposit(first.id, 50000);
await refused('EXCHANGE_HAS_MONEY', () => exchange('/' + first.id, 'DELETE', { name: 'Asset exchange' }));
await refused('EXCHANGE_WORDS', () => api('/wallets/import', { method: 'POST', body: { name: 'x', network: 'regtest', mnemonic: first.mnemonic, onchainOnly: true } }));

// Its files, copied: the engine never runs them again, and says so.
const folder = `${CONTAINER ? '/data' : DATA}/asset-exchange/${first.id}/data`;
await exchange(`/${first.id}/stop`, 'POST');
inside('sh', '-c', `cp -a '${folder}' '${folder}-copy' && mv '${folder}' '${folder}-first' && mv '${folder}-copy' '${folder}'`);
await exchange(`/${first.id}/start`, 'POST');
const lost = await waitFor('it says that it can never start here again', async () => {
	const state = await exchange('/' + first.id);
	return state.reason?.code === 'CANNOT_START_HERE' && state;
});
check('and is not tried again', lost.reason.retrying === false, lost.reason.message);
await refused('NAME_MISMATCH', () => exchange('/' + first.id, 'DELETE', { name: 'x' }));
check('it is removed all the same', (await exchange('/' + first.id, 'DELETE', { name: 'Asset exchange' })).deleted === true);
const wallets = [await bringBack(first.mnemonic, 50000)];

const second = await make();
check('the next one is another', second.id !== first.id && second.mnemonic !== first.mnemonic);
await deposit(second.id, 900);
check('one with next to nothing in it is removed', (await exchange('/' + second.id, 'DELETE', { name: 'Asset exchange' })).deleted === true);
check('and is on no list any more', !(await exchange()).exchanges.length);
wallets.push(await bringBack(second.mnemonic, 900, { onchainOnly: true }));
done({ wallets });
