import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useSSE } from './useSSE.js';

function Probe({ url, onEvent }) {
	useSSE(url, onEvent);
	return null;
}

function mount(t) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const sources = [];
	const original = globalThis.EventSource;
	globalThis.EventSource = class extends window.EventTarget {
		static CONNECTING = 0;
		static OPEN = 1;
		static CLOSED = 2;
		constructor(url) {
			super();
			this.url = url;
			this.readyState = EventSource.CONNECTING;
			sources.push(this);
		}
		open() {
			this.readyState = EventSource.OPEN;
			this.dispatchEvent(new Event('open'));
		}
		fail(state = EventSource.CLOSED) {
			this.readyState = state;
			this.dispatchEvent(new Event('error'));
		}
		peer() {
			this.dispatchEvent(new window.MessageEvent('peer:connect', { data: '{"id":1}' }));
		}
		close() {
			this.readyState = EventSource.CLOSED;
		}
	};
	const root = createRoot(document.createElement('div'));
	const render = (url, onEvent) => act(() => root.render(createElement(Probe, { url, onEvent })));
	const unmount = () => act(() => root.unmount());
	t.after(() => {
		unmount();
		if (original === undefined) delete globalThis.EventSource;
		else globalThis.EventSource = original;
	});
	render('/a/events');
	return { sources, render, unmount, tick: (ms) => t.mock.timers.tick(ms) };
}

test('a refused stream retries on the same URL and delivers each event once to the latest handler', (t) => {
	const { sources, render, tick } = mount(t);
	const received = [];
	// EventSource exposes a 429 as a terminal error, without the HTTP status.
	sources[0].fail();
	sources[0].fail();
	render('/a/events', () => assert.fail('stale handler'));
	tick(999);
	assert.equal(sources.length, 1);
	tick(1);
	assert.equal(sources.length, 2);
	assert.equal(sources[1].url, '/a/events');
	sources[1].open();
	render('/a/events', (...args) => received.push(args));
	sources[0].peer();
	sources[1].peer();
	tick(30000);
	assert.equal(sources.length, 2);
	assert.deepEqual(received, [['peer:connect', { id: 1 }]]);
});

test('the browser owns reconnection while the source is CONNECTING', (t) => {
	const { sources, tick } = mount(t);
	sources[0].open();
	sources[0].fail(EventSource.CONNECTING);
	tick(30000);
	assert.equal(sources.length, 1);
	assert.equal(sources[0].readyState, EventSource.CONNECTING);
});

test('repeated refusals back off to 15 seconds and opening resets the delay', (t) => {
	const { sources, tick } = mount(t);
	function retryAfter(delay) {
		const count = sources.length;
		sources.at(-1).fail();
		tick(delay - 1);
		assert.equal(sources.length, count);
		tick(1);
		assert.equal(sources.length, count + 1);
	}
	for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) retryAfter(delay);
	sources.at(-1).open();
	retryAfter(1000);
});

test('switching wallets and unmounting cancel pending retries and close live sources', (t) => {
	const { sources, render, unmount, tick } = mount(t);
	sources[0].fail();
	render('/b/events');
	tick(30000);
	assert.deepEqual(sources.map((s) => s.url), ['/a/events', '/b/events']);
	sources[1].open();
	render(null);
	assert.equal(sources[1].readyState, EventSource.CLOSED);
	render('/c/events');
	sources[2].fail();
	unmount();
	tick(30000);
	assert.equal(sources.length, 3);
});
