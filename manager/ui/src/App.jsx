import { useEffect, useState } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, m } from 'motion/react';
import { manager } from './api.js';
import { BACKUP_EVENT } from './lib/backup.js';
import { NEW_WALLET_EVENT, PALETTE_EVENT, SETTINGS_EVENT, openPalette } from './lib/app-events.js';
import { curves, durations } from './lib/motion.js';
import { useUnit } from './hooks/useUnit.js';
import { useToast } from './components/Toast.jsx';
import BackupModal from './components/BackupModal.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import Shell from './components/shell/Shell.jsx';
import Palette from './components/shell/Palette.jsx';
import WalletsPage, { NewWalletFlow } from './pages/WalletsPage.jsx';
import WalletPage from './pages/WalletPage.jsx';

/** Run `handler` with an event's detail for as long as the app is up. */
function useAppEvent(name, handler) {
	useEffect(() => {
		const on = (e) => handler(e.detail || {});
		window.addEventListener(name, on);
		return () => window.removeEventListener(name, on);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [name]);
}

export default function App() {
	const location = useLocation();
	const navigate = useNavigate();
	const toast = useToast();
	// Amounts are written by plain functions (lib/format.js) all over the app, so
	// a change of unit draws everything again from here.
	useUnit();
	// The dialogs any page can ask for (lib/app-events.js). They are held here,
	// over whatever page is showing, so one can be open while the page changes.
	const [settings, setSettings] = useState(null); // the app's config, while it is open
	const [backup, setBackup] = useState(null); // { mode, origin } | null
	const [creating, setCreating] = useState(null); // { config, mode, origin } | null
	const [palette, setPalette] = useState(false);
	// Key pages on `/w/:id` (not the tab segment) so switching tabs animates
	// inside WalletPage instead of remounting the whole page.
	const pageKey = location.pathname.split('/').slice(0, 3).join('/') || '/';
	const inWallet = pageKey.startsWith('/w/');

	// Settings and New wallet both work from the app's config, read fresh each
	// time so neither shows a default someone has just changed.
	const withConfig = (then) =>
		manager
			.config()
			.then(then)
			.catch((e) => toast(e.message, 'error'));

	useAppEvent(BACKUP_EVENT, ({ mode, origin }) => setBackup({ mode: mode || 'export', origin }));
	useAppEvent(SETTINGS_EVENT, () => withConfig(setSettings));
	useAppEvent(NEW_WALLET_EVENT, ({ mode, origin }) => withConfig((config) => setCreating({ config, mode, origin })));
	useAppEvent(PALETTE_EVENT, () => setPalette(true));

	useEffect(() => {
		const onKey = (e) => {
			if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
			e.preventDefault();
			// The same key puts it away again. Over any other dialog it does
			// nothing: going somewhere else would walk away from a half-filled form.
			if (document.querySelector('.palette')) setPalette(false);
			else if (!document.querySelector('[role="dialog"]')) openPalette();
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, []);

	return (
		<Shell inWallet={inWallet}>
			<div className="page-stack">
			<AnimatePresence initial={false}>
				{/* Opacity only at the page root: a transform here would become the box
				    every fixed overlay inside the page is laid out in. */}
				<m.div
					key={pageKey}
					className={`page-root${inWallet ? ' beside' : ''}`}
					initial={{ opacity: 0 }}
					animate={{ opacity: 1, transition: { duration: durations.move, ease: curves.enter, delay: 0.06 } }}
					exit={{ opacity: 0, transition: { duration: 0.1, ease: curves.exit } }}
				>
					<Routes location={location}>
						<Route path="/" element={<WalletsPage />} />
						<Route path="/w/:id" element={<WalletPage />} />
						<Route path="/w/:id/:tab" element={<WalletPage />} />
						<Route path="*" element={<WalletsPage />} />
					</Routes>
				</m.div>
			</AnimatePresence>
			</div>

			<AnimatePresence>{palette && <Palette key="palette" onClose={() => setPalette(false)} />}</AnimatePresence>
			{creating && (
				<NewWalletFlow
					config={creating.config}
					mode={creating.mode}
					origin={creating.origin}
					onClose={() => setCreating(null)}
					onOpen={(w) => navigate(`/w/${w.id}`, { state: { wallet: w } })}
				/>
			)}
			{settings && (
				<SettingsModal
					config={settings}
					onClose={() => setSettings(null)}
					onSaved={(c) => {
						setSettings(null);
						toast('Settings saved', 'success');
						// Let any mounted page (WalletsPage) refresh its copy of config.
						window.dispatchEvent(new CustomEvent('beignet:config', { detail: c }));
					}}
				/>
			)}
			{backup && (
				<BackupModal
					mode={backup.mode}
					origin={backup.origin}
					onClose={() => setBackup(null)}
					onRestored={() => {
						// The Settings dialog this may have been opened over is
						// holding the defaults the restore just replaced; saving
						// it now would put them straight back.
						setSettings(null);
						toast('Wallets restored. Start each one when you are ready.', 'success');
					}}
				/>
			)}
		</Shell>
	);
}
