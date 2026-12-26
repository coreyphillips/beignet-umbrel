import { createContext, useCallback, useContext, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import Icon from './Icon.jsx';
import { springs } from '../lib/motion.js';

const ToastCtx = createContext(() => {});

const MARK = { success: 'check', error: 'alert', info: 'info' };
// More than this at once is a wall; the oldest gives way.
const MOST = 4;

export function ToastProvider({ children }) {
	const [toasts, setToasts] = useState([]);
	// They come from the edge they sit at: the top on a phone, the bottom elsewhere.
	const rise = typeof window !== 'undefined' && window.innerWidth <= 760 ? -24 : 24;

	// `duration` exists for the toasts that carry news rather than confirmation.
	// "Sent" confirms a click and can go quickly; money arriving is news the
	// reader did nothing to cause, and it should survive a glance away. An error
	// is a sentence to read, so it stays longer than a confirmation.
	const push = useCallback((message, type = 'info', { duration = type === 'error' ? 6000 : 3600 } = {}) => {
		const id = Math.random().toString(36).slice(2);
		setToasts((t) => [...t, { id, message, type }].slice(-MOST));
		setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), duration);
	}, []);

	return (
		<ToastCtx.Provider value={push}>
			{children}
			{/* The region is on the page before anything is said in it, which is
			    what makes a screen reader read what arrives. */}
			<div className="toast-wrap" role="status" aria-live="polite">
				<AnimatePresence>
					{toasts.map((t) => (
						<m.div
							key={t.id}
							layout
							className={`toast ${t.type}`}
							initial={{ opacity: 0, y: rise, scale: 0.94 }}
							animate={{ opacity: 1, y: 0, scale: 1 }}
							exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.14 } }}
							transition={springs.reveal}
						>
							<span className="toast-mark">
								<Icon name={MARK[t.type] || 'info'} size={14} stroke={2.6} />
							</span>
							<span>{t.message}</span>
						</m.div>
					))}
				</AnimatePresence>
			</div>
		</ToastCtx.Provider>
	);
}

export function useToast() {
	return useContext(ToastCtx);
}
