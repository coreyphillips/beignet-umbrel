/**
 * The pictures behind the app, and the one that is picked. The choice belongs
 * to the browser it was made in, as the theme does. What each one looks like,
 * by night and by day, is in styles/wallpapers.css.
 */
export const WALLPAPERS = [
	{ id: 'dusk', name: 'Dusk' },
	{ id: 'bayou', name: 'Bayou' },
	{ id: 'iris', name: 'Iris' },
	{ id: 'dunes', name: 'Dunes' },
	{ id: 'aurora', name: 'Aurora' },
	{ id: 'contour', name: 'Contour' },
	{ id: 'sugar', name: 'Sugar' },
	{ id: 'plain', name: 'Plain' }
];

export const WALLPAPER_EVENT = 'beignet:wallpaper';
const KEY = 'beignet-wallpaper';

const known = (id) => (WALLPAPERS.some((w) => w.id === id) ? id : WALLPAPERS[0].id);

let picked = null;

/** The picture in use: the saved one, or the first when none is saved or it is gone. */
export function wallpaper() {
	if (picked === null) {
		let saved = null;
		try {
			saved = localStorage.getItem(KEY);
		} catch (_) {
			/* no storage, no memory of the choice */
		}
		picked = known(saved);
	}
	return picked;
}

/** Pick a picture, and remember it. */
export function setWallpaper(id) {
	picked = known(id);
	try {
		localStorage.setItem(KEY, picked);
	} catch (_) {
		/* it still holds until the page is closed */
	}
	window.dispatchEvent(new CustomEvent(WALLPAPER_EVENT, { detail: { wallpaper: picked } }));
}

/**
 * Resolves once the pictures of a wallpaper are here to be shown, or after a
 * second and a half without them: a slow picture is better late than a pick
 * that seems to do nothing.
 */
export function picturesReady(id) {
	const probe = document.createElement('div');
	probe.className = 'wallpaper';
	probe.dataset.wallpaper = id;
	probe.hidden = true;
	document.body.append(probe);
	const shown = [null, '::before'].map((part) => getComputedStyle(probe, part).backgroundImage || '').join(' ');
	probe.remove();
	const urls = [...shown.matchAll(/url\("([^"]+)"\)/g)].map((found) => found[1]);
	const loads = urls.map((url) => {
		const image = new Image();
		image.src = url;
		return image.decode().catch(() => {});
	});
	return Promise.race([Promise.all(loads), new Promise((done) => setTimeout(done, 1500))]);
}
