import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { LazyMotion, domMax } from 'motion/react';
import { click, render, settle } from '../../test/render.mjs';
import WallpaperPicker from './WallpaperPicker.jsx';
import Wallpaper from './shell/Wallpaper.jsx';
import { WALLPAPERS, setWallpaper, wallpaper } from '../lib/wallpaper.js';

const mount = () =>
	render(LazyMotion, { features: domMax, strict: true, children: h('div', null, h(Wallpaper), h(WallpaperPicker)) });
const checked = (view) => view.$$('input[type="radio"]').filter((r) => r.checked).map((r) => r.value);

test('picking a background marks it, remembers it and puts it up', async () => {
	setWallpaper('dusk');
	const view = await mount();
	try {
		assert.equal(view.$$('input[type="radio"]').length, WALLPAPERS.length);
		assert.deepEqual(checked(view), ['dusk']);
		await click(view.$('input[value="aurora"]'));
		assert.deepEqual(checked(view), ['aurora'], 'marked at once, before its picture is here');
		assert.equal(localStorage.getItem('beignet-wallpaper'), 'aurora');
		await settle(50);
		assert.equal(document.documentElement.dataset.wallpaper, 'aurora');
		assert.ok(view.$('.wallpaper[data-wallpaper="aurora"]'));
	} finally {
		await view.unmount();
	}
});

test('of two quick picks the last one stays', async () => {
	setWallpaper('dusk');
	const view = await mount();
	try {
		await click(view.$('input[value="sugar"]'));
		await click(view.$('input[value="iris"]'));
		await settle(50);
		assert.deepEqual(checked(view), ['iris']);
		assert.equal(document.documentElement.dataset.wallpaper, 'iris');
	} finally {
		await view.unmount();
	}
});

test('a background that is not on offer is the first one', () => {
	setWallpaper('gone');
	assert.equal(wallpaper(), WALLPAPERS[0].id);
});
