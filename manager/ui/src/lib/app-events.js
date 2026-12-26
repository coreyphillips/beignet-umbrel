/**
 * What any page can ask the shell for: the settings, the command palette, a
 * new wallet. They live at the top of the app and outlive the page that asked,
 * so they are asked for with an event, the way the backup dialog is.
 */
export const SETTINGS_EVENT = 'beignet:settings';
export const PALETTE_EVENT = 'beignet:palette';
export const NEW_WALLET_EVENT = 'beignet:new-wallet';
export const THEME_EVENT = 'beignet:theme';

/** Where a click landed, for a dialog to grow out of. A key press has no such place. */
export const clickOrigin = (e) => (e && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : null);

const ask = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));

export const openSettings = () => ask(SETTINGS_EVENT);
export const openPalette = () => ask(PALETTE_EVENT);
/** `mode` is 'create' or 'import'. */
export const openNewWallet = (mode = 'create', e) => ask(NEW_WALLET_EVENT, { mode, origin: clickOrigin(e) });

export const theme = () => document.documentElement.dataset.theme || 'dark';

/** Switch between light and dark, and remember it. */
export function toggleTheme() {
	const next = theme() === 'dark' ? 'light' : 'dark';
	document.documentElement.dataset.theme = next;
	try {
		localStorage.setItem('beignet-theme', next);
	} catch (_) {
		/* no storage, no memory of the choice */
	}
	ask(THEME_EVENT, { theme: next });
}

/** What the platform calls the key that opens the palette. */
export const PALETTE_KEY = /Mac|iPhone|iPad/.test((typeof navigator !== 'undefined' && navigator.platform) || '') ? '⌘K' : 'Ctrl K';
