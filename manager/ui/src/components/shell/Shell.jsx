import { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { AnimatePresence, m, useIsPresent } from 'motion/react';
import Icon from '../Icon.jsx';
import Wallpaper from './Wallpaper.jsx';
import { useTheme } from '../../hooks/useTheme.js';
import { PALETTE_KEY, openPalette, openSettings, toggleTheme } from '../../lib/app-events.js';
import { springs } from '../../lib/motion.js';

const SideSlot = createContext(null);

/**
 * What a page puts in the sidebar. The page keeps the state and the shell
 * keeps the panel, so the panel stays put while pages change inside it. A page
 * on its way out gives the slot up to the one coming in. With no shell around
 * it (a test rendering the page alone) it is drawn in place.
 */
export function Side({ children }) {
	const slot = useContext(SideSlot);
	const present = useIsPresent();
	if (!slot) return children;
	return slot.node && present ? createPortal(children, slot.node) : null;
}

export function ThemeButton() {
	const dark = useTheme() === 'dark';
	const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
	return (
		<button type="button" className="icon-btn" title={label} aria-label={label} onClick={toggleTheme}>
			<AnimatePresence mode="wait" initial={false}>
				<m.span
					key={dark ? 'moon' : 'sun'}
					className="theme-face"
					initial={{ rotate: -60, scale: 0.4, opacity: 0 }}
					animate={{ rotate: 0, scale: 1, opacity: 1 }}
					exit={{ rotate: 60, scale: 0.4, opacity: 0, transition: { duration: 0.1 } }}
					transition={springs.reveal}
				>
					<Icon name={dark ? 'moon' : 'sun'} />
				</m.span>
			</AnimatePresence>
		</button>
	);
}

export function SettingsButton() {
	return (
		<button type="button" className="icon-btn" title="Settings" aria-label="Settings" onClick={openSettings}>
			<Icon name="settings" />
		</button>
	);
}

export function SearchButton({ wide = false }) {
	return wide ? (
		<button type="button" className="search-btn" onClick={openPalette} aria-keyshortcuts="Meta+K Control+K">
			<Icon name="search" size={17} />
			<span>Search or pay</span>
			<kbd>{PALETTE_KEY}</kbd>
		</button>
	) : (
		<button type="button" className="icon-btn" title="Search or pay" aria-label="Search or pay" onClick={openPalette}>
			<Icon name="search" />
		</button>
	);
}

export function Brand() {
	return (
		<Link to="/" className="brand" aria-label="Beignet, all wallets">
			<img src="/icon.svg" alt="" />
			<span>Beignet</span>
		</Link>
	);
}

/**
 * The frame every page sits in. The wallet list is a lobby with a bar across
 * the top; inside a wallet the sidebar slides in and stays, holding that
 * wallet's places.
 */
export default function Shell({ inWallet, children }) {
	const [node, setNode] = useState(null);
	return (
		<SideSlot.Provider value={{ node }}>
			<a className="skip-link" href="#main">
				Skip to content
			</a>
			<div className={`shell${inWallet ? ' in-wallet' : ''}`}>
				<Wallpaper />
				<AnimatePresence initial={false}>
					{inWallet && (
						<m.aside
							key="side"
							className="side"
							initial={{ x: -40, opacity: 0 }}
							animate={{ x: 0, opacity: 1 }}
							exit={{ x: -40, opacity: 0, transition: { duration: 0.16 } }}
							transition={springs.pane}
						>
							<div className="side-head">
								<Brand />
							</div>
							<div className="side-slot" ref={setNode} />
							<div className="side-foot">
								<SearchButton wide />
								<div className="side-foot-row">
									<SettingsButton />
									<ThemeButton />
								</div>
							</div>
						</m.aside>
					)}
				</AnimatePresence>
				<main id="main" tabIndex={-1}>
					{children}
				</main>
			</div>
		</SideSlot.Provider>
	);
}
