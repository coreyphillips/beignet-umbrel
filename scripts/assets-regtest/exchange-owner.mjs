// What the owner of an asset exchange presses on its page, as the requests that
// the page sends for it. EXCHANGE_OWNER names a module with other hands: one
// that does the same in a browser, for example.
import { exchange } from './exchange-lib.mjs';
import { waitFor } from './lib.mjs';

export function owner(id) {
	const ask = (route, body, method = 'POST') => exchange(`/${id}${route}`, method, body);
	return {
		/** Something has come about that is worth seeing. `facts` is what the scenario knows of it. */
		see: async (name, facts) => {},
		async offer(form) {
			const { numbers, revision } = await waitFor('the numbers of the offer', async () => {
				const said = await ask('/offer/numbers', form);
				if (said.problem) throw new Error(said.problem.message);
				return said.numbers && said;
			});
			await ask('/offer', { ...form, shown: { units: numbers.units, revision } }, 'PUT');
		},
		stop: () => ask('/trading/stop'),
		start: () => ask('/trading/start'),
		sell: (selling) => ask('/offer/selling', { selling }),
		/** A price in dollars, or null for that of the exchanges. */
		async price(dollars) {
			const { revision } = dollars === null ? (await exchange(`/${id}`)).offer : await ask('/offer/typed', { dollars });
			await ask('/offer/price', { dollars, sure: true, revision }, 'PUT');
		},
		/** The most a day, to what stands beside the button of a warning. */
		async raise() {
			const { mostSats, units, revision } = (await exchange(`/${id}`)).warnings.find((one) => one.raise).raise;
			await ask('/offer/raise', { mostSats, units, revision });
			return mostSats;
		},
		/** Puts a wallet on the list of those that it sells to, by its ID or its link, or takes one off. */
		name: (wallet, name) => ask('/named', { wallet, name }),
		unname: (nodeId) => ask(`/named/${nodeId}`, {}, 'DELETE'),
		/** Another Electrum server. */
		server: (electrum) => ask('', { electrum }, 'PATCH'),
		/** Ends the channel of a wallet, 'together' or by 'force', for what is said of it before. */
		async close(channelId, by) {
			const said = (await ask(`/wallet-channels/${channelId}/closing`, undefined, 'GET'))[by];
			await ask(`/wallet-channels/${channelId}/close`, { by, sure: true, holdsSats: said.holdsSats, units: said.units, feeSats: said.feeSats });
			return said;
		}
	};
}
