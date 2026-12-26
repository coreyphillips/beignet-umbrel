import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { m, useReducedMotion } from 'motion/react';
import Icon from '../Icon.jsx';
import WalletGlyph from '../WalletGlyph.jsx';
import { manager } from '../../api.js';
import { openBackup } from '../../lib/backup.js';
import { openNewWallet, openSettings, theme, toggleTheme } from '../../lib/app-events.js';
import { springs } from '../../lib/motion.js';
import { paletteEntries, readPayment } from '../../lib/palette.js';
import { statusWord } from './WalletSwitcher.jsx';

/**
 * One box for getting anywhere: a wallet, a place inside the wallet that is
 * open, something the app can do, or a payment. Anything payable pasted here
 * goes to Send already filled in; nothing is ever paid from this box.
 */
export default function Palette({ onClose }) {
	const navigate = useNavigate();
	const location = useLocation();
	const reduced = useReducedMotion();
	const [text, setText] = useState('');
	const [at, setAt] = useState(0);
	const [wallets, setWallets] = useState([]);
	const list = useRef(null);
	const box = useRef(null);
	const [opener] = useState(() => document.activeElement);

	useEffect(() => {
		// Focused here and not with autoFocus: giving focus back on the way out
		// would otherwise be the last word when an effect is run twice.
		box.current?.focus();
		let alive = true;
		manager
			.listWallets()
			.then((found) => alive && setWallets(found || []))
			.catch(() => {});
		return () => {
			alive = false;
			if (opener && opener !== document.body && document.contains(opener)) opener.focus?.({ preventScroll: true });
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const here = /^\/w\/([^/]+)/.exec(location.pathname)?.[1] || null;
	const payment = useMemo(() => readPayment(text), [text]);
	const groups = useMemo(
		() => paletteEntries({ text, payment, wallets, here, theme: theme() }),
		[text, payment, wallets, here]
	);
	const flat = groups.flatMap((g) => g.entries);
	const current = Math.min(at, Math.max(0, flat.length - 1));

	useEffect(() => {
		list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	}, [current, flat.length]);

	const run = (entry, e) => {
		if (!entry) return;
		onClose();
		if (entry.to) return navigate(entry.to, { state: entry.state });
		if (entry.act === 'settings') return openSettings(e);
		if (entry.act === 'theme') return toggleTheme();
		if (entry.act === 'create' || entry.act === 'import') return openNewWallet(entry.act, e);
		if (entry.act === 'export' || entry.act === 'restore') return openBackup(entry.act);
		return undefined;
	};

	// Escape leaves from wherever focus has got to; the rest is for the box.
	useEffect(() => {
		const onKey = (e) => {
			if (e.key !== 'Escape') return;
			e.stopPropagation();
			onClose();
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	});

	const onKeyDown = (e) => {
		// The box holds the only stop: the list is walked with the arrows.
		if (e.key === 'Tab') return e.preventDefault();
		if (e.key === 'Enter') {
			e.preventDefault();
			return run(flat[current]);
		}
		const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (step && flat.length) {
			e.preventDefault();
			setAt((current + step + flat.length) % flat.length);
		}
		return undefined;
	};

	let n = -1;
	return (
		<m.div
			className="palette-scrim"
			initial={{ opacity: 0 }}
			animate={{ opacity: 1 }}
			exit={{ opacity: 0, transition: { duration: 0.12 } }}
			transition={{ duration: 0.16 }}
			onMouseDown={(e) => e.target === e.currentTarget && onClose()}
		>
			<m.div
				className="palette"
				role="dialog"
				aria-modal="true"
				aria-label="Search or pay"
				initial={reduced ? false : { y: -18, scale: 0.96 }}
				animate={{ y: 0, scale: 1 }}
				exit={{ y: -10, scale: 0.98, transition: { duration: 0.12 } }}
				transition={springs.snap}
				onKeyDown={onKeyDown}
			>
				<div className="palette-box">
					<Icon name="search" />
					<input
						ref={box}
						role="combobox"
						aria-expanded="true"
						aria-controls="palette-list"
						aria-activedescendant={flat[current] ? `palette-${current}` : undefined}
						aria-label="Search, or paste something to pay"
						placeholder="Search, or paste something to pay"
						spellCheck={false}
						autoComplete="off"
						value={text}
						onChange={(e) => {
							setText(e.target.value);
							setAt(0);
						}}
					/>
				</div>
				<div className="palette-list" id="palette-list" role="listbox" ref={list}>
					{flat.length === 0 && (
						<div className="empty">{payment?.refusal || 'Nothing by that name. An address, invoice or offer works here too.'}</div>
					)}
					{groups.map((group) => (
						<div key={group.title} role="group" aria-label={group.title}>
							<div className="palette-title">{group.title}</div>
							{group.entries.map((entry) => {
								n += 1;
								const index = n;
								return (
									<div
										key={entry.key}
										id={`palette-${index}`}
										role="option"
										aria-selected={index === current}
										className={`palette-item${index === current ? ' active' : ''}`}
										onMouseMove={() => index !== current && setAt(index)}
										onClick={(e) => run(entry, e)}
									>
										{entry.wallet ? (
											<WalletGlyph wallet={entry.wallet} size={28} />
										) : (
											<span className="palette-icon">
												<Icon name={entry.icon} size={18} />
											</span>
										)}
										<span className="palette-label">{entry.label}</span>
										<span className="palette-note">
											{entry.note ?? (entry.wallet ? statusWord(entry.wallet.status) : null)}
										</span>
									</div>
								);
							})}
						</div>
					))}
				</div>
			</m.div>
		</m.div>
	);
}
