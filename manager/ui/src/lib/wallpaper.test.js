import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { WALLPAPERS } from './wallpaper.js';

const at = (path) => new URL(path, import.meta.url);
const css = readFileSync(at('../styles/wallpapers.css'), 'utf8');

test('every background on offer has its pictures, by night and by day', () => {
	assert.equal(new Set(WALLPAPERS.map((w) => w.id)).size, WALLPAPERS.length);
	for (const { id, name } of WALLPAPERS) {
		assert.ok(name);
		assert.ok(css.includes(`\n[data-wallpaper='${id}'] {`), `${id} has a dark version`);
		assert.ok(css.includes(`[data-theme='light'] [data-wallpaper='${id}'] {`), `${id} has a light version`);
		for (const theme of ['dark', 'light'])
			for (const kind of ['', '-soft', '-thumb']) {
				const file = `../wallpaper/${id}-${theme}${kind}.webp`;
				assert.ok(css.includes(`url('${file}')`), `${file} is used`);
				assert.ok(existsSync(at(file)), `${file} is here`);
			}
	}
});

test('nothing is styled that cannot be picked', () => {
	const styled = new Set([...css.matchAll(/data-wallpaper='([^']+)'/g)].map((m) => m[1]));
	assert.deepEqual([...styled].sort(), WALLPAPERS.map((w) => w.id).sort());
});
