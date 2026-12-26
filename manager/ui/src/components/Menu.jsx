import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'motion/react';
import Icon from './Icon.jsx';
import { springs } from '../lib/motion.js';

const EDGE = 10; // kept clear between a menu and the edge of the window
const GAP = 8; // between a menu and what opened it

/**
 * A menu that grows out of its trigger. `trigger` is a function given the
 * props its button needs; `children` is a function given `close`, and returns
 * MenuItems.
 *
 * It is portalled to <body> so no scrolling panel clips it, and it is a menu
 * to a keyboard too: opening moves to the first item, the arrows walk, Escape
 * and Tab leave, and focus goes back to the trigger.
 */
export default function Menu({ trigger, children, label, align = 'end', width }) {
	const [open, setOpen] = useState(false);
	const [place, setPlace] = useState(null);
	const anchor = useRef(null);
	const box = useRef(null);

	const close = (refocus = true) => {
		setOpen(false);
		if (refocus) anchor.current?.focus({ preventScroll: true });
	};

	useLayoutEffect(() => {
		if (!open || !anchor.current || !box.current) return;
		const a = anchor.current.getBoundingClientRect();
		const w = box.current.offsetWidth;
		const h = box.current.offsetHeight;
		const [vw, vh] = [window.innerWidth, window.innerHeight];
		const left = Math.max(EDGE, Math.min(align === 'end' ? a.right - w : a.left, vw - EDGE - w));
		const below = a.bottom + GAP;
		const up = below + h > vh - EDGE && a.top - GAP - h >= EDGE;
		setPlace({ left, top: up ? a.top - GAP - h : below, up });
	}, [open, align]);

	useEffect(() => {
		if (!open) {
			setPlace(null);
			return undefined;
		}
		const items = () => [...(box.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])];
		items()[0]?.focus({ preventScroll: true });
		const onKey = (e) => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				return close();
			}
			if (e.key === 'Tab') return close();
			const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
			if (!step && e.key !== 'Home' && e.key !== 'End') return;
			e.preventDefault();
			const all = items();
			const at = all.indexOf(document.activeElement);
			const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (at + step + all.length) % all.length;
			all[to]?.focus();
		};
		const onPress = (e) => {
			if (box.current?.contains(e.target) || anchor.current?.contains(e.target)) return;
			close(false);
		};
		const away = () => close(false);
		window.addEventListener('keydown', onKey, true);
		document.addEventListener('pointerdown', onPress, true);
		window.addEventListener('resize', away);
		return () => {
			window.removeEventListener('keydown', onKey, true);
			document.removeEventListener('pointerdown', onPress, true);
			window.removeEventListener('resize', away);
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	return (
		<>
			{trigger({
				ref: anchor,
				'aria-haspopup': 'menu',
				'aria-expanded': open,
				onClick: (e) => {
					e.stopPropagation();
					setOpen((o) => !o);
				}
			})}
			{createPortal(
				<AnimatePresence>
					{open && (
						<MenuPanel key="menu" box={box} label={label} width={width} align={align} place={place}>
							{children(close)}
						</MenuPanel>
					)}
				</AnimatePresence>,
				document.body
			)}
		</>
	);
}

/** The panel itself. Apart from Menu, which holds the ref: AnimatePresence reads its child's own. */
function MenuPanel({ box, label, width, align, place, children }) {
	return (
		<m.div
			ref={box}
			role="menu"
			aria-label={label}
			className="menu"
			style={{
				width,
				top: place?.top ?? 0,
				left: place?.left ?? 0,
				visibility: place ? 'visible' : 'hidden',
				transformOrigin: `${align === 'end' ? 'right' : 'left'} ${place?.up ? 'bottom' : 'top'}`
			}}
			initial={{ opacity: 0, scale: 0.9 }}
			animate={{ opacity: 1, scale: 1 }}
			exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.1 } }}
			transition={springs.snap}
			onClick={(e) => e.stopPropagation()}
		>
			{children}
		</m.div>
	);
}

export function MenuItem({ icon, tone, children, className = '', ...props }) {
	return (
		<button type="button" role="menuitem" className={`menu-item ${tone || ''} ${className}`} {...props}>
			{icon && <Icon name={icon} size={18} />}
			{children}
		</button>
	);
}
