import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { LazyMotion, domMax } from 'motion/react';
import { click, render, settle } from '../../test/render.mjs';
import Menu, { MenuItem } from './Menu.jsx';

const press = (key) =>
	act(async () => {
		window.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	});
const menu = () => document.querySelector('[role="menu"]');

const mount = (picked) =>
	render(LazyMotion, {
		features: domMax,
		strict: true,
		children: h(Menu, {
			label: 'Main',
			trigger: (props) => h('button', { type: 'button', ...props }, 'More'),
			children: (close) =>
				['Open', 'Stop', 'Delete'].map((label) =>
					h(MenuItem, { key: label, icon: 'plus', onClick: () => { close(); picked.push(label); } }, label)
				)
		})
	});

test('a menu is walked with the arrows and gives focus back on Escape', async () => {
	const view = await mount([]);
	const button = view.$('button');
	assert.equal(menu(), null);
	await click(button);
	await settle(20);
	assert.ok(menu(), 'it opened');
	assert.equal(button.getAttribute('aria-expanded'), 'true');
	assert.match(document.activeElement.textContent, /Open/);
	await press('ArrowDown');
	assert.match(document.activeElement.textContent, /Stop/);
	await press('End');
	assert.match(document.activeElement.textContent, /Delete/);
	await press('ArrowDown');
	assert.match(document.activeElement.textContent, /Open/, 'and round again');
	await press('Escape');
	assert.equal(button.getAttribute('aria-expanded'), 'false');
	assert.equal(document.activeElement, button);
	await view.unmount();
});

test('choosing an item closes the menu and does the one thing', async () => {
	const picked = [];
	const view = await mount(picked);
	await click(view.$('button'));
	await settle(20);
	await click([...menu().querySelectorAll('[role="menuitem"]')].find((b) => /Stop/.test(b.textContent)));
	assert.deepEqual(picked, ['Stop']);
	assert.equal(view.$('button').getAttribute('aria-expanded'), 'false');
	await view.unmount();
});
