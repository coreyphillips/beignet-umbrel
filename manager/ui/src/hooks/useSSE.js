import { useEffect, useRef } from 'react';
import { ASSET_EVENTS } from '../lib/assets-api.js';

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 15000;

/**
 * Subscribes to a wallet's SSE event stream. Calls onEvent(name, data) for each
 * named beignet event (payment:*, invoice:settled, channel:*, peer:*,
 * node:ready). The proxy injects the bearer token.
 */
export function useSSE(url, onEvent) {
	const handler = useRef(onEvent);
	handler.current = onEvent;

	useEffect(() => {
		if (!url) return () => {};
		if (url.startsWith('demo:')) {
			// Demo mode: the mock event bus stands in for the SSE stream.
			let unsub = () => {};
			let alive = true;
			import('../mock/mockApi.js').then(({ mockEvents }) => {
				if (alive) unsub = mockEvents.subscribe(url.slice(5), (name, data) => handler.current && handler.current(name, data));
			});
			return () => {
				alive = false;
				unsub();
			};
		}
		const names = [
			'payment:received',
			'payment:sent',
			'payment:failed',
			// Fires alongside payment:received when the settled receive is an
			// invoice this wallet issued, carrying the bolt11 and the hash the
			// Receive tab matches its on-screen invoice against.
			'invoice:settled',
			// On-chain arrivals and confirmations (beignet 0.8.2+), carrying the
			// same shape /transactions answers with. Older daemons never send
			// them, and the receive watcher's poll covers the gap.
			'transaction:received',
			'transaction:confirmed',
			'channel:ready',
			'channel:closed',
			// Every on-chain output of a close swept (beignet 0.9.0+): the
			// terminal event of a closed channel's story.
			'channel:resolved',
			'peer:connect',
			'peer:disconnect',
			'node:ready',
			// Channel backup (the Recovery Protocol, beignet 0.9.1+). Named
			// events, so each must be listed or EventSource never delivers it.
			// guardian_unreachable is spelled with an underscore on the wire.
			'recovery:durable',
			'recovery:fenced',
			'recovery:backfill-lost',
			'recovery:guardian_unreachable',
			'recovery:restore-progress',
			'recovery:restored',
			// A storage peer returned a channel checkpoint (beignet #690).
			'recovery:capsule-retrieved',
			// Lightning-first progress (beignet #669): a funding this wallet
			// fronts for another (JIT, when it is a liquidity provider) or
			// receives as a direct funding. Older daemons never send them.
			'jit:intent',
			'jit:intent-superseded',
			'jit:intercepted',
			'jit:funding',
			'jit:forwarded',
			'jit:failed',
			'direct-funding:offer:accepted',
			'direct-funding:offer:declined',
			'direct-funding:offer:failed',
			'direct-funding:offer:completed',
			// FFOR offline receive (beignet #729): the epoch's committed state
			// changes, a settlement this wallet made for a sibling or its
			// refusal, a peer contradicting an ACTIVE epoch at reconnect, and
			// the witness and issuer roles' events. Older daemons never send
			// them.
			'ffor:state',
			'ffor:settled',
			'ffor:delegated-failed',
			'ffor:enforce',
			'ffor:witness-provisioned',
			'ffor:witness-recorded',
			'ffor:witness-released',
			'ffor:issuer-provisioned',
			'ffor:issuer-issued',
			// Taproot Assets (the app's assets host, on the same stream): a
			// mint, a transfer, a receive or a proof moving on a step, a
			// balance changing, and the asset channel, invoice and payment
			// events. A daemon without the host never sends them.
			...ASSET_EVENTS
		];
		let source;
		let retryTimer;
		let retryMs = RETRY_MIN_MS;

		function onMessage(event) {
			let data = null;
			try {
				data = event.data ? JSON.parse(event.data) : null;
			} catch (_) {
				/* ignore */
			}
			handler.current && handler.current(event.type, data);
		}

		function onOpen() {
			retryMs = RETRY_MIN_MS;
		}

		function onError() {
			// The browser retries while CONNECTING. A refusal such as HTTP 429
			// leaves the source CLOSED, so only then do we need a new one.
			if (source.readyState !== EventSource.CLOSED) return;
			disconnect();
			retryTimer = setTimeout(connect, retryMs);
			retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
		}

		function connect() {
			try {
				source = new EventSource(url);
			} catch (_) {
				return;
			}
			source.addEventListener('open', onOpen);
			source.addEventListener('error', onError);
			for (const name of names) source.addEventListener(name, onMessage);
		}

		function disconnect() {
			if (!source) return;
			source.removeEventListener('open', onOpen);
			source.removeEventListener('error', onError);
			for (const name of names) source.removeEventListener(name, onMessage);
			source.close();
			source = null;
		}

		connect();
		return () => {
			clearTimeout(retryTimer);
			disconnect();
		};
	}, [url]);
}
