// Demo mode: serve every request from an in-memory mock (src/mock/mockApi.js)
// so the dashboard can be explored without a running manager/beignet backend.
// Enabled via VITE_DEMO=1, a ?demo query param, or sessionStorage (which keeps
// it on across client-side navigations that drop the query param).
if (new URLSearchParams(window.location.search).has('demo')) {
	sessionStorage.setItem('beignet-demo', '1');
}
export const DEMO =
	import.meta.env.VITE_DEMO === '1' || sessionStorage.getItem('beignet-demo') === '1';

async function request(path, { method = 'GET', body, timeoutMs, headers, keepalive } = {}) {
	if (DEMO) return (await import('./mock/mockApi.js')).mockRequest(path, { method, body, headers });
	let res;
	try {
		res = await fetch(path, {
			method,
			headers: body || headers ? { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } : undefined,
			body: body ? JSON.stringify(body) : undefined,
			signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
			keepalive
		});
	} catch (e) {
		if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
			const err = new Error('Wallet is not responding');
			err.code = 'WALLET_UNRESPONSIVE';
			throw err;
		}
		throw e;
	}
	let data = {};
	try {
		data = await res.json();
	} catch (_) {
		/* non-JSON */
	}
	if (!res.ok || data.ok === false) throw responseError(res.status, data.error);
	return data.result;
}

/**
 * A refusal as the Error every caller catches: `code`, `status`, `details`.
 *
 * A wallet's host extension (Taproot Assets, under /x/assets) refuses through
 * the daemon, which answers its own code, EXTENSION_ERROR, with the
 * extension's code and details beside it. The extension's are the ones a
 * caller acts on (INSUFFICIENT_BTC, PREVIEW_EXPIRED), so they are lifted
 * here, once, and no component has to know about the wrapper.
 */
export function responseError(status, error) {
	const e = error && typeof error === 'object' ? error : {};
	const ext = e.extension && typeof e.extension === 'object' ? e.extension : null;
	const err = new Error(e.message || `Request failed (${status})`);
	err.code = (ext && ext.code) || e.code;
	// The HTTP status rides along for the one case a route's absence is
	// an answer: a 404 from a daemon that predates a feature.
	err.status = status;
	// Structured context on a refusal (which wallets depend on a primary).
	err.details = (ext && ext.details) || e.details || null;
	if (ext) err.extension = ext.id || null;
	return err;
}

/**
 * A response that is a file rather than JSON (the backup archive). Errors
 * still come back as the usual JSON envelope, so they are read the same way.
 */
async function download(path, body) {
	if (DEMO) return (await import('./mock/mockApi.js')).mockDownload(path, body);
	const res = await fetch(path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});
	if (!res.ok) {
		let data = {};
		try {
			data = await res.json();
		} catch (_) {
			/* non-JSON */
		}
		const err = new Error((data.error && data.error.message) || `Request failed (${res.status})`);
		err.code = data.error && data.error.code;
		err.status = res.status;
		throw err;
	}
	const disposition = res.headers.get('content-disposition') || '';
	const named = /filename="([^"]+)"/.exec(disposition);
	return { blob: await res.blob(), filename: named ? named[1] : 'beignet-backup.beignet' };
}

// Manager (control plane) API
const LNURL_TIMEOUT_MS = 150000;
// A Paykit publish may sign the identity up first, and over Tor the manager
// gives it three minutes; a lookup gets ninety seconds there.
const PAYKIT_PUBLISH_TIMEOUT_MS = 200000;
const PAYKIT_LOOKUP_TIMEOUT_MS = 100000;

// The manager answers for an asset exchange only to its own page, which says so in a header.
const exchange = (path, method = 'GET', body = {}, timeoutMs = undefined, keepalive = undefined) =>
	request(`/api/asset-exchange${path}`, { method, body: method === 'GET' ? undefined : body, timeoutMs, keepalive, headers: { 'x-beignet-asset-exchange': '1' } });
// The app answers a stop within a few seconds, also when its exchange does not. After this it has not.
const STOP_TIMEOUT_MS = 30000;

export const manager = {
	config: () => request('/api/config'),
	getSettings: () => request('/api/settings'),
	updateSettings: (body) => request('/api/settings', { method: 'PUT', body }),
	// The Electrum presets, each probed for whether it is there and what it
	// serves, and a server the user typed, probed before it is saved. Both
	// talk to real servers with a bound of a few seconds each, so they carry
	// a timeout like the daemon reads do. `scope: 'public'` asks the public
	// servers for `network` instead of the presets.
	discoverElectrum: (refresh, { scope, network } = {}) => {
		const q = new URLSearchParams();
		if (refresh) q.set('refresh', '1');
		if (scope) q.set('scope', scope);
		if (network) q.set('network', network);
		const qs = q.toString();
		return request(`/api/electrum/discover${qs ? `?${qs}` : ''}`, { timeoutMs: 8000 });
	},
	testElectrum: (body) => request('/api/electrum/test', { method: 'POST', body, timeoutMs: 8000 }),
	// What bitcoin costs, asked of each exchange once over Tor. The manager
	// gives up on one that takes too long, so this waits for its answer.
	testPriceSources: () => request('/api/price/test', { method: 'POST' }),
	assetExchanges: () => exchange(''),
	assetExchange: (id) => exchange(`/${id}`),
	makeAssetExchange: (body) => exchange('', 'POST', body),
	changeAssetExchange: (id, body) => exchange(`/${id}`, 'PATCH', body),
	assetExchangePhrase: (id) => exchange(`/${id}/recovery-phrase`, 'POST'),
	assetExchangePhraseSaved: (id) => exchange(`/${id}/phrase-saved`, 'POST'),
	startAssetExchange: (id) => exchange(`/${id}/start`, 'POST'),
	stopAssetExchange: (id) => exchange(`/${id}/stop`, 'POST'),
	removeAssetExchange: (id, name) => exchange(`/${id}`, 'DELETE', { name }),
	assetExchangeWallets: (id, body) => exchange(`/${id}/wallets`, 'POST', body),
	assetExchangeBitcoinAddress: (id) => exchange(`/${id}/bitcoin-address`, 'POST'),
	lookAtAssetExchangeSending: (id, address) => exchange(`/${id}/sending`, 'POST', { address }),
	confirmAssetExchangeSending: (id, requestId) => exchange(`/${id}/sending/confirm`, 'POST', { requestId }),
	// Also asked while the browser leaves the page.
	cancelAssetExchangeSending: (id, requestId) => exchange(`/${id}/sending/cancel`, 'POST', { requestId }, undefined, true),
	assetExchangeAssets: (id) => exchange(`/${id}/assets`),
	assetExchangeUnitAddresses: (id, body) => exchange(`/${id}/unit-addresses`, 'POST', body),
	forgetAssetExchangeUnitAddress: (id, address) => exchange(`/${id}/unit-addresses/${encodeURIComponent(address)}`, 'DELETE'),
	nameAssetExchangeWallet: (id, body) => exchange(`/${id}/named`, 'POST', body),
	dropAssetExchangeWallet: (id, nodeId) => exchange(`/${id}/named/${nodeId}`, 'DELETE'),
	assetExchangeChannelOffers: (id, sats) => exchange(`/${id}/network-channel?sats=${sats}`),
	openAssetExchangeChannel: (id, body) => exchange(`/${id}/network-channel`, 'POST', body),
	evenAssetExchangeChannel: (id, body) => exchange(`/${id}/network-channel/even`, 'POST', body),
	assetExchangeChannelClosing: (id) => exchange(`/${id}/network-channel/closing`),
	closeAssetExchangeChannel: (id, body) => exchange(`/${id}/network-channel/close`, 'POST', body),
	assetExchangeOfferNumbers: (id, body) => exchange(`/${id}/offer/numbers`, 'POST', body),
	setAssetExchangeOffer: (id, body) => exchange(`/${id}/offer`, 'PUT', body),
	raiseAssetExchangeOffer: (id, body) => exchange(`/${id}/offer/raise`, 'POST', body),
	assetExchangeTypedPrice: (id, dollars) => exchange(`/${id}/offer/typed`, 'POST', { dollars }),
	setAssetExchangePrice: (id, body) => exchange(`/${id}/offer/price`, 'PUT', body),
	assetExchangeSelling: (id, selling) => exchange(`/${id}/offer/selling`, 'POST', { selling }, STOP_TIMEOUT_MS),
	stopAssetExchangeTrading: (id) => exchange(`/${id}/trading/stop`, 'POST', {}, STOP_TIMEOUT_MS),
	startAssetExchangeTrading: (id) => exchange(`/${id}/trading/start`, 'POST'),
	assetExchangeWalletClosing: (id, channelId) => exchange(`/${id}/wallet-channels/${channelId}/closing`),
	closeAssetExchangeWalletChannel: (id, channelId, body) => exchange(`/${id}/wallet-channels/${channelId}/close`, 'POST', body),
	listWallets: () => request('/api/wallets'),
	getWallet: (id) => request(`/api/wallets/${id}`),
	createWallet: (body) => request('/api/wallets', { method: 'POST', body }),
	importWallet: (body) => request('/api/wallets/import', { method: 'POST', body }),
	updateWallet: (id, body) => request(`/api/wallets/${id}`, { method: 'PATCH', body }),
	// The wallet's seed, read back for its owner to write down again.
	recoveryPhrase: (id) => request(`/api/wallets/${id}/recovery-phrase`, { method: 'POST' }),
	// LNURL: the manager reads the link and talks to the service over the
	// wallet's own route, Tor included, so these get a timeout well past the
	// manager's own (60 s a hop over Tor) and its message arrives first.
	lnurlResolve: (id, input) =>
		request(`/api/wallets/${id}/lnurl/resolve`, { method: 'POST', body: { input }, timeoutMs: LNURL_TIMEOUT_MS }),
	lnurlPay: (id, body) => request(`/api/wallets/${id}/lnurl/pay`, { method: 'POST', body, timeoutMs: LNURL_TIMEOUT_MS }),
	lnurlSuccess: (id, body) => request(`/api/wallets/${id}/lnurl/success`, { method: 'POST', body, timeoutMs: 15000 }),
	lnurlWithdraw: (id, body) =>
		request(`/api/wallets/${id}/lnurl/withdraw`, { method: 'POST', body, timeoutMs: LNURL_TIMEOUT_MS }),
	lnurlAuth: (id, body) => request(`/api/wallets/${id}/lnurl/auth`, { method: 'POST', body, timeoutMs: LNURL_TIMEOUT_MS }),
	paykitStatus: (id) => request(`/api/wallets/${id}/paykit`),
	paykitPublish: (id) =>
		request(`/api/wallets/${id}/paykit/publish`, { method: 'POST', timeoutMs: PAYKIT_PUBLISH_TIMEOUT_MS }),
	paykitSetAutoRefresh: (id, autoRefresh) => request(`/api/wallets/${id}/paykit`, { method: 'PATCH', body: { autoRefresh } }),
	paykitLookup: (id, pubky) =>
		request(`/api/wallets/${id}/paykit/lookup`, { method: 'POST', body: { pubky }, timeoutMs: PAYKIT_LOOKUP_TIMEOUT_MS }),
	paykitPhrase: (id) => request(`/api/wallets/${id}/paykit/phrase`, { method: 'POST' }),
	startWallet: (id) => request(`/api/wallets/${id}/start`, { method: 'POST' }),
	stopWallet: (id) => request(`/api/wallets/${id}/stop`, { method: 'POST' }),
	deleteWallet: (id, purge) =>
		request(`/api/wallets/${id}${purge ? '?purge=true' : ''}`, { method: 'DELETE' }),
	logs: (id) => request(`/api/wallets/${id}/logs`),
	// Re-run a lightning-first wallet's setup with its primary node.
	lfbwSetup: (id) => request(`/api/wallets/${id}/lfbw/setup`, { method: 'POST' }),
	// One channelize pass now, past the fee wait ("Move now anyway").
	lfbwChannelize: (id) => request(`/api/wallets/${id}/lfbw/channelize`, { method: 'POST' }),
	// Close the channel with the previous primary so its funds move home.
	lfbwMoveHome: (id) => request(`/api/wallets/${id}/lfbw/move-home`, { method: 'POST' }),
	// Close the home channel, optionally turning lightning-first off first.
	lfbwCloseHome: (id, body) => request(`/api/wallets/${id}/lfbw/close-home`, { method: 'POST', body }),
	// Everything that is not on the chain (records, settings, seeds, tokens)
	// in one passphrase-encrypted archive, and the two halves of putting it
	// back: a preview that writes nothing, then the restore itself.
	exportBackup: (passphrase) => download('/api/backup/export', { passphrase }),
	inspectBackup: (passphrase, archive) =>
		request('/api/backup/inspect', { method: 'POST', body: { passphrase, archive } }),
	restoreBackup: (passphrase, archive, confirm) =>
		request('/api/backup/restore', { method: 'POST', body: { passphrase, archive, confirm } }),
	// A beignet node's Lightning URI to a guardian entry, asked through any
	// running wallet's daemon (beignet #699). Adopts nothing.
	resolveGuardian: (uri) => request('/api/recovery/resolve-guardian', { method: 'POST', body: { uri } }),
	// The wallets on this Umbrel that serve as guardians, with their addresses.
	guardianCandidates: () => request('/api/guardians/candidates'),
	// Move a wallet to a new guardian set with its channels running (beignet #701).
	rotateGuardians: (id, guardians) =>
		request(`/api/wallets/${id}/recovery/rotate`, { method: 'POST', body: { guardians } }),
	// FFOR offline receive (beignet #729): the siblings a wallet can pick as
	// its settlement peer, and a manual re-run of the reconcile the manager
	// performs with that peer after every start.
	fforCandidates: (id) => request(`/api/wallets/${id}/ffor/candidates`),
	fforReturn: (id, body) => request(`/api/wallets/${id}/ffor/return`, { method: 'POST', body }),
	// Enforce an epoch on-chain through the manager, which reads the refusal
	// the daemon answers inside a 200 and answers the enforce warning.
	fforEnforce: (id, body) => request(`/api/wallets/${id}/ffor/enforce`, { method: 'POST', body }),
	// Start an epoch with witnesses and an issuer in one go, or provision
	// them on an epoch that is already running. Both take as long as the
	// signing and the provisioning round trips, so no timeout.
	fforEpoch: (id, body) => request(`/api/wallets/${id}/ffor/epoch`, { method: 'POST', body }),
	fforProvision: (id, body) => request(`/api/wallets/${id}/ffor/provision`, { method: 'POST', body }),
	errors: (id, since) =>
		request(`/api/wallets/${id}/errors${since ? `?since=${since}` : ''}`),
	channelEvents: (id, channelId) =>
		request(
			`/api/wallets/${id}/channel-events${channelId ? `?channelId=${channelId}` : ''}`
		),
	// Direct fundings that degraded into an ordinary payment (umbrel #121).
	// Only the payer's browser sees both halves, so it is the one that reports
	// them; the Activity tab reads them back onto the payment they became.
	directFundingFallbacks: (id) => request(`/api/wallets/${id}/direct-funding/fallbacks`),
	recordDirectFundingFallback: (id, body) =>
		request(`/api/wallets/${id}/direct-funding/fallbacks`, { method: 'POST', body, timeoutMs: 5000 }),
	// The latest attempt to pay a direct-funding request, step by step (umbrel #147).
	directFundingSteps: (id, requestId) =>
		request(`/api/wallets/${id}/direct-funding/steps?requestId=${encodeURIComponent(requestId)}`, { timeoutMs: 10000 })
};

// Per-wallet beignet daemon API (proxied; bearer token injected server-side).
// Reads carry a timeout because a deadlocked daemon holds the socket open
// without answering, and a page that awaits it without one shows skeletons
// forever for every wallet, not just the sick one. Writes stay unbounded:
// channel opens and payments legitimately take long, and cutting them off
// client-side would abandon an action the daemon may still complete.
const DAEMON_READ_TIMEOUT_MS = 10000;
export function walletApi(id) {
	const base = `/wallets/${id}/api`;
	return {
		get: (path) => request(base + path, { timeoutMs: DAEMON_READ_TIMEOUT_MS }),
		// `headers` carries an X-Idempotency-Key for a write that may be asked
		// again after its answer was lost.
		post: (path, body, { headers } = {}) => request(base + path, { method: 'POST', body, headers }),
		// The daemon's removal routes take their target in the query string and
		// carry no body, so this takes a path already carrying it.
		del: (path) => request(base + path, { method: 'DELETE' }),
		eventsUrl: () => (DEMO ? `demo:${id}` : `${base}/events`)
	};
}
