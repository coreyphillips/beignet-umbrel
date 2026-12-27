import { Children, Component, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { m, useMotionValue, useMotionValueEvent, useReducedMotion, useSpring } from 'motion/react';
import { QRCodeSVG } from 'qrcode.react';
import { useUnit } from '../hooks/useUnit.js';
import { copy, fmtSats } from '../lib/format.js';
import { springs, staggerContainer, staggerItem } from '../lib/motion.js';
import { amountParts, setUnit, unitAfter } from '../lib/units.js';
import Icon from './Icon.jsx';
import { useToast } from './Toast.jsx';

export { staggerContainer, staggerItem };

export function Card({ title, help, actions, children, className = '' }) {
	return (
		<div className={`card ${className}`}>
			{(title || actions) && (
				<div className="card-head">
					{title && (
						<h3>
							{title}
							{help && <Help>{help}</Help>}
						</h3>
					)}
					{actions && <div className="card-actions">{actions}</div>}
				</div>
			)}
			{children}
		</div>
	);
}

const grouped = (n) => n.toLocaleString('en-US');

/**
 * Spring count-up for numeric values; renders plain text under reduced motion.
 * `format` writes the whole number it has reached.
 */
export function AnimatedNumber({ value, format = grouped }) {
	const reduced = useReducedMotion();
	const n = Number(value);
	const valid = Number.isFinite(n);
	const mv = useMotionValue(valid ? n : 0);
	const spring = useSpring(mv, { stiffness: springs.soft.stiffness, damping: springs.soft.damping });
	const [display, setDisplay] = useState(valid ? n : 0);
	useEffect(() => {
		if (valid) mv.set(n);
	}, [n, valid, mv]);
	useMotionValueEvent(spring, 'change', (v) => setDisplay(v));
	if (!valid) return <>-</>;
	return <>{format(reduced ? n : Math.round(display))}</>;
}

/**
 * An amount of bitcoin given in sats, in the unit that is picked: the figure,
 * counting up to a new one, with its unit small beside it.
 */
export function AnimatedSats({ sats, unitClass = 'unit' }) {
	const unit = useUnit();
	const { prefix, suffix } = amountParts(sats, unit);
	return (
		<>
			<span>
				{prefix}
				<AnimatedNumber value={sats} format={(n) => amountParts(n, unit).figures} />
			</span>
			{suffix && <span className={unitClass}>{suffix}</span>}
		</>
	);
}

/**
 * A figure whose digits roll to their new value, for the one number a page is
 * about. Every digit is a strip of ten drawn by the stylesheet, so the text on
 * the page is the number itself, once.
 */
function RollingFigure({ text }) {
	const chars = [...text];
	// How many digits stand to the right of each place.
	const after = chars.map((_, i) => chars.slice(i + 1).filter((c) => /\d/.test(c)).length);
	return (
		<span className="roll">
			<span className="visually-hidden">{text}</span>
			<span className="roll-cells" aria-hidden="true">
				{/* Digits are keyed from the right, so a longer number grows on its
				    left and the digits that were there keep their place. The same
				    amount in BTC has the same digits, so they stay put too. */}
				{chars.map((c, i) =>
					/\d/.test(c) ? (
						<span key={after[i]} className="roll-cell" style={{ '--d': Number(c), '--i': i }} />
					) : (
						<span key={`sep${after[i]}`} className="roll-sep" data-c={c} />
					)
				)}
			</span>
		</span>
	);
}

/**
 * The total a page is about. Pressing it moves on to the next unit, from sats
 * to the bitcoin sign to BTC and round again, for every amount in the app.
 */
export function Total({ sats, className = '', unitClass = 'unit' }) {
	const unit = useUnit();
	const next = unitAfter(unit);
	const { prefix, figures, suffix } = amountParts(sats, unit);
	// About how wide it is drawn, in ems, for the stylesheet to fit it to the
	// room there is: a digit, a separator and the sign each have their own width.
	const digits = figures.replace(/\D/g, '').length;
	const ems = (digits * 0.61 + (figures.length - digits) * 0.2 + prefix.length * 0.72).toFixed(2);
	return (
		<m.button
			type="button"
			className={`total ${className}`}
			data-unit={unit}
			style={{ '--ems': ems }}
			title={`Show amounts in ${next.name}`}
			whileTap={{ scale: 0.98 }}
			transition={springs.snap}
			onClick={() => setUnit(next.id)}
		>
			<span className="total-figure">
				{prefix && <span className="total-sign">{prefix}</span>}
				<RollingFigure text={figures} />
			</span>
			{suffix && <span className={unitClass}>{suffix}</span>}
		</m.button>
	);
}

/**
 * One figure under its name. `sats` says the number is an amount of bitcoin,
 * `rail` marks it with a rail's color, and `hero` makes it the total the page
 * is about, with digits that roll.
 */
export function Stat({ label, value, num, sats = false, sub, rail, hero = false }) {
	const hasNum = num !== null && num !== undefined && Number.isFinite(Number(num));
	const unit = useUnit();
	return (
		<div className={`stat${hero ? ' hero-stat' : ''}`}>
			<div className={`stat-label${rail ? ` rail-key ${rail}` : ''}`}>{label}</div>
			{hasNum && hero ? (
				<Total sats={num} className="stat-value" unitClass="stat-unit" />
			) : (
				<div className={hasNum ? 'stat-value' : 'stat-value wraps'} data-unit={hasNum && sats ? unit : undefined}>
					{!hasNum ? value ?? '-' : sats ? <AnimatedSats sats={num} unitClass="stat-unit" /> : <AnimatedNumber value={num} />}
				</div>
			)}
			{sub && <div className="stat-sub">{sub}</div>}
		</div>
	);
}

/**
 * One amount in a Stat value made of several, such as a range or a fee: the
 * figure with its unit small beside it, the way a lone number reads. It is an
 * amount of bitcoin given in sats, unless `unit` names something else. The
 * value breaks between amounts first, and inside one only when it alone is
 * wider than the tile.
 */
export function StatAmount({ n, unit }) {
	const v = Number(n);
	const picked = useUnit();
	if (n === null || n === undefined || !Number.isFinite(v)) return <span className="stat-amount">-</span>;
	const { prefix, figures, suffix } = unit ? { prefix: '', figures: grouped(v), suffix: unit } : amountParts(v, picked);
	return (
		<span className="stat-amount">
			{prefix + figures}
			{suffix && <span className="stat-unit">{suffix}</span>}
		</span>
	);
}

export function Button({ children, variant = 'ghost', busy, disabled, className = '', ...props }) {
	return (
		<m.button
			whileTap={{ scale: 0.96 }}
			transition={springs.snap}
			className={`btn ${variant} ${busy ? 'busy ' : ''}${className}`}
			{...props}
			disabled={busy || disabled}
			aria-busy={busy || undefined}
		>
			{busy ? (
				<>
					<span className="btn-label">{children}</span>
					<span className="btn-spin" aria-hidden="true" />
				</>
			) : (
				children
			)}
		</m.button>
	);
}

export function Field({ label, hint, help, children }) {
	return (
		<label className="field">
			{label && (
				<span className="field-label">
					{label}
					{help && <Help>{help}</Help>}
				</span>
			)}
			{children}
			{hint && <span className="field-hint">{hint}</span>}
		</label>
	);
}

const HELP_EDGE = 12; // kept clear between the popover and the viewport edge
const HELP_GAP = 8; // between the "?" and the popover

/**
 * A "?" that keeps an explanation out of the way until it is asked for: hover
 * or focus shows it, a click or tap pins it (phones have no hover), and
 * Escape, a scroll or a press anywhere else puts it away.
 *
 * The trigger is a span with a button role rather than a <button>, because it
 * sits inside <label>s (checkbox rows, Field) and a <button> there becomes
 * what the label points at; its click is swallowed so it never ticks the
 * checkbox or focuses the input beside it. The text is always in the DOM in a
 * hidden span, which is what aria-describedby reads and what the render tests
 * see; hidden, it stays out of the label's accessible name. The visible copy
 * is portalled to <body> while open, since a modal's scrolling box would clip
 * it in place.
 */
export function Help({ children, label = 'More info' }) {
	const id = useId();
	const trigger = useRef(null);
	const pop = useRef(null);
	const [open, setOpen] = useState(false); // false | 'hover' | 'pinned'
	const [place, setPlace] = useState(null);

	useLayoutEffect(() => {
		if (!open) {
			setPlace(null);
			return;
		}
		const t = trigger.current.getBoundingClientRect();
		const p = pop.current.getBoundingClientRect();
		const [vw, vh] = [window.innerWidth, window.innerHeight];
		const left = Math.max(HELP_EDGE, Math.min(t.left + t.width / 2 - p.width / 2, vw - HELP_EDGE - p.width));
		const below = t.bottom + HELP_GAP;
		const above = t.top - HELP_GAP - p.height;
		setPlace({ left, top: below + p.height > vh - HELP_EDGE && above >= HELP_EDGE ? above : below });
	}, [open]);

	useEffect(() => {
		if (!open) return undefined;
		const close = () => setOpen(false);
		// Captured on window so it runs before a modal's own Escape handler,
		// and stopped there: Escape puts the explanation away, not the dialog.
		const onKey = (e) => {
			if (e.key !== 'Escape') return;
			e.stopPropagation();
			close();
		};
		const onPress = (e) => {
			if (trigger.current?.contains(e.target) || pop.current?.contains(e.target)) return;
			close();
		};
		window.addEventListener('keydown', onKey, true);
		window.addEventListener('scroll', close, true);
		window.addEventListener('resize', close);
		document.addEventListener('pointerdown', onPress, true);
		return () => {
			window.removeEventListener('keydown', onKey, true);
			window.removeEventListener('scroll', close, true);
			window.removeEventListener('resize', close);
			document.removeEventListener('pointerdown', onPress, true);
		};
	}, [open]);

	const toggle = () => setOpen((o) => (o === 'pinned' ? false : 'pinned'));
	// Events from the portalled popover still bubble through React to whatever
	// holds the "?", a clickable wallet row say; they end here.
	const swallow = (e) => {
		e.preventDefault();
		e.stopPropagation();
	};

	return (
		<>
			<span
				ref={trigger}
				role="button"
				tabIndex={0}
				className="help-btn"
				aria-label={label}
				aria-describedby={id}
				aria-expanded={!!open}
				onMouseEnter={() => setOpen((o) => o || 'hover')}
				onMouseLeave={() => setOpen((o) => (o === 'hover' ? false : o))}
				onFocus={() => setOpen((o) => o || 'hover')}
				onBlur={() => setOpen(false)}
				onClick={(e) => {
					swallow(e);
					toggle();
				}}
				onKeyDown={(e) => {
					if (e.key !== 'Enter' && e.key !== ' ') return;
					swallow(e);
					toggle();
				}}
			>
				?
			</span>
			<span id={id} hidden>
				{children}
			</span>
			{open &&
				createPortal(
					<div
						ref={pop}
						className="help-pop"
						aria-hidden
						style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: 'hidden' }}
						onClick={(e) => e.stopPropagation()}
						onMouseDown={(e) => e.stopPropagation()}
					>
						{children}
					</div>,
					document.body
				)}
		</>
	);
}

export function Badge({ children, tone = 'muted' }) {
	return <span className={`badge ${tone}`}>{children}</span>;
}

/**
 * Fee rate entry: a field to type an exact sat/vB, and a slider for the rest.
 *
 * The slider is capped, never open-ended. A careless drag on an open-ended fee
 * slider hands the balance to miners, so the ceiling is a few times the fast
 * estimate, and the caller lowers it further when the balance cannot even cover
 * the fee at that rate. `value` empty means the wallet picks the rate itself, so
 * the slider tracks the estimate it would use until the user moves it.
 */
export function FeeField({ label, hint, value, onChange, rate, max }) {
	const ceiling = Math.max(1, Math.floor(Number(max) || 1));
	const current = Math.min(Math.max(1, parseInt(rate, 10) || 1), ceiling);
	// Two controls for one value, so the label names the one that is typed into
	// and the slider carries its own. Without either, a screen reader reaching
	// these hears "edit text" with nothing to say what it wants or in what unit.
	const id = useId();

	return (
		<div className="field">
			{label && (
				<label className="field-label" htmlFor={id}>
					{label}
				</label>
			)}
			<input
				id={id}
				className="amount-input"
				inputMode="numeric"
				value={value}
				placeholder="auto"
				onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ''))}
			/>
			<input
				type="range"
				className="amount-slider"
				aria-label={label ? `${label} slider` : 'Fee rate slider'}
				min={1}
				max={ceiling}
				step={1}
				value={current}
				onChange={(e) => onChange(e.target.value)}
			/>
			<div className="amount-scale">
				<span>1 sat/vB</span>
				<span>{current} sat/vB</span>
				<span>{ceiling} sat/vB</span>
			</div>
			{hint && <span className="field-hint">{hint}</span>}
		</div>
	);
}

/**
 * Sat amount entry: a field to type an exact number, a slider for everything
 * else, and a Max button.
 *
 * `max` is the largest amount that can actually be spent, already net of the
 * mining fee, so the slider cannot be dragged to a number the wallet will then
 * reject. The fee moves with the fee rate, which means `max` moves too, so a
 * caller holding Max re-derives the amount from it on every render rather than
 * freezing whatever it was when the button was pressed.
 *
 * Not wrapped in <Field>: that renders a <label> around its children, and a
 * label holding two inputs would hand every click on it to the first one. The
 * label here points at the field it names instead, which gets the same click
 * behaviour without claiming the button and the slider as well.
 */
export function AmountField({
	label,
	hint,
	value,
	onChange,
	max,
	isMax,
	onMax,
	disabled
}) {
	const ceiling = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.floor(Number(max)) : 0;
	const current = Math.min(parseInt(value, 10) || 0, ceiling);
	const pct = ceiling > 0 ? Math.round((current / ceiling) * 100) : 0;
	const usable = !disabled && ceiling > 0;
	const id = useId();

	return (
		<div className="field">
			{label && (
				<label className="field-label" htmlFor={id}>
					{label}
				</label>
			)}
			<div className="amount-row">
				<input
					id={id}
					className="amount-input"
					inputMode="numeric"
					value={value}
					disabled={disabled}
					// Digits only: a stray character would silently parse to NaN and
					// disable the submit button with nothing on screen to explain why.
					onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ''))}
				/>
				<button
					type="button"
					className={`btn sm ${isMax ? 'primary' : ''}`}
					onClick={onMax}
					disabled={!usable}
					aria-pressed={!!isMax}
				>
					Max
				</button>
			</div>
			<input
				type="range"
				className="amount-slider"
				aria-label={label ? `${label} slider` : 'Amount slider'}
				min={0}
				max={ceiling}
				step={1}
				value={current}
				disabled={!usable}
				onChange={(e) => onChange(e.target.value)}
			/>
			<div className="amount-scale">
				<span>0</span>
				<span>{pct}%</span>
				<span>{ceiling > 0 ? fmtSats(ceiling, 'sats') : '-'}</span>
			</div>
			{hint && <span className="field-hint">{hint}</span>}
		</div>
	);
}

/**
 * Segmented pill control with a morphing active indicator. `id` scopes the
 * shared layoutId so multiple groups can coexist. `options` is
 * [key, label, disabled?, hint?][]; `hint` is shown as a tooltip when disabled.
 */
export function Segmented({ id, options, value, onChange }) {
	return (
		<div className="pills">
			{options.map(([key, label, disabled, hint]) => (
				<button
					key={key}
					type="button"
					disabled={disabled}
					title={disabled ? hint : undefined}
					aria-pressed={value === key}
					className={`pill ${value === key ? 'active' : ''}`}
					onClick={() => !disabled && onChange(key)}
				>
					{value === key && (
						<m.span
							layoutId={`pill-${id}`}
							className="pill-indicator"
							transition={springs.snap}
						/>
					)}
					{label}
				</button>
			))}
		</div>
	);
}

export function Skeleton({ height = 60, width = '100%', className = '', style }) {
	return <div className={`skeleton ${className}`} style={{ height, width, ...style }} aria-hidden />;
}

export function BalanceBar({ local, remote }) {
	const total = Number(local) + Number(remote) || 1;
	const localPct = (Number(local) / total) * 100;
	return (
		<div className="balbar" title={`local ${local} / remote ${remote}`}>
			<div className="balbar-local" style={{ width: `${localPct}%` }} />
		</div>
	);
}

/** The two overlapping sheets everyone recognises as "copy". */
function CopyIcon({ done }) {
	return done ? (
		<Icon name="check" size={14} stroke={2.4} className="copy-icon" />
	) : (
		<svg
			className="copy-icon"
			viewBox="0 0 16 16"
			width="14"
			height="14"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden
		>
			<rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
			<path d="M10.5 5.5V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v6A1.5 1.5 0 0 0 4 10.5h1.5" />
		</svg>
	);
}

/**
 * `label` shows something shorter than what gets copied, for places where the
 * full value would not fit (a short node id that still hands over all 66
 * characters). The icon turns into a check for a moment, where the eye is.
 */
export function CopyText({ value, label, mono = true, truncate = false }) {
	const toast = useToast();
	const [done, setDone] = useState(false);
	const timer = useRef(null);
	useEffect(() => () => clearTimeout(timer.current), []);
	return (
		<button
			type="button"
			className={`copytext ${mono ? 'mono' : ''} ${truncate ? 'trunc' : ''}${done ? ' copied' : ''}`}
			title="Copy"
			onClick={async () => {
				const ok = await copy(value);
				toast(ok ? 'Copied' : 'Copy failed', ok ? 'info' : 'error');
				if (!ok) return;
				setDone(true);
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setDone(false), 1600);
			}}
		>
			<span className="copytext-value">{label ?? value}</span>
			<CopyIcon done={done} />
		</button>
	);
}

/** A label and its value, for the detail views. */
export function DetailRow({ label, children }) {
	return (
		<div className="detail-row">
			<div className="detail-label">{label}</div>
			<div className="detail-value">{children}</div>
		</div>
	);
}

/**
 * A link out to a block explorer. Renders nothing when there is nowhere to go,
 * which is the case on regtest: it is a chain only this machine can see.
 */
export function ExplorerLink({ url, children }) {
	if (!url) return null;
	return (
		<a className="explorer-link" href={url} target="_blank" rel="noreferrer noopener">
			{children} ↗
		</a>
	);
}

class QRFallback extends Component {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? (
			<span className="field-hint">
				This address is too long for a QR code. Copy the address instead.
			</span>
		) : (
			this.props.children
		);
	}
}

/**
 * `title` is what the code is, said aloud, since a QR is a picture of a string
 * and a screen reader gets nothing from it otherwise.
 *
 * `caps` is for bech32 strings and only for them. Bech32 reads the same in
 * either case, and a QR code packs capitals and digits far tighter than lower
 * case, so a long address in capitals is a coarser code that a phone reads
 * from further away. The string on screen and in the clipboard stays lower
 * case; only the picture is capitalised.
 *
 * `fluid` lets the code shrink with a narrow card instead of overflowing it.
 */
export function QR({ value, size = 180, title, caps = false, fluid = false }) {
	if (!value) return null;
	return (
		<div className={`qr${fluid ? ' fluid' : ''}`} role="img" aria-label={title || 'QR code'}>
			<QRFallback key={value}>
				<QRCodeSVG
					value={caps ? value.toUpperCase() : value}
					size={size}
					title={title}
					bgColor="#ffffff"
					fgColor="#111111"
					includeMargin
				/>
			</QRFallback>
		</div>
	);
}

/**
 * An "Enlarge" button that opens the same code as large as the screen allows,
 * for scanning across a room or off a small laptop.
 */
export function QRZoom({ value, title, caps = false, label = 'Enlarge' }) {
	const [origin, setOrigin] = useState(null);
	if (!value) return null;
	return (
		<>
			<button type="button" className="btn sm" data-testid="qr-zoom-open" onClick={(e) => setOrigin({ x: e.clientX, y: e.clientY })}>
				{label}
			</button>
			{/* Through a portal: the button can sit in a panel that is still
			    moving, and a transform would make that panel the box a fixed
			    overlay is laid out in. */}
			{origin &&
				createPortal(
					<Modal title={title || 'QR code'} origin={origin} onClose={() => setOrigin(null)} wide>
						<div className="qr-zoom" data-testid="qr-zoom">
							<QR value={value} size={420} title={title} caps={caps} />
						</div>
					</Modal>,
					document.body
				)}
		</>
	);
}

const CLOSE_MS = 160;

// Open modals, oldest first. A dialog can open over another one, and every
// open modal listens on window, so Escape is left to the newest.
const openModals = [];

// What Tab can land on inside a dialog.
const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * A dialog that grows out of its trigger. Pass `origin` ({x, y} client
 * coords from the opening click) to make it fly in from that point; without
 * it, it scales from center. Closing plays a short exit before onClose fires,
 * so call sites can keep conditional rendering.
 *
 * `sheet` is the other shape a dialog takes: the full height of the window,
 * sliding in from the right, for settings with sections of their own. `foot`
 * stays in sight under the scrolling body, for the button that ends the job.
 *
 * A modal opened over another is rendered after it, as a sibling rather than
 * a child: the box's transform would pin a nested overlay to the box.
 *
 * It is a dialog to assistive technology too: named by its title, focus is
 * moved into it when it opens and handed back to whatever had it when it
 * closes, and Tab stays inside the one in front. Without that a keyboard
 * walks out of the dialog into the page behind it, which is still there and
 * cannot be seen.
 */
export function Modal({ title, help, onClose, children, foot, wide = false, sheet = false, origin = null }) {
	const [closing, setClosing] = useState(false);
	const closeTimer = useRef(null);
	const self = useRef(null);
	const box = useRef(null);
	const titleId = useId();
	const reduced = useReducedMotion();
	// Read during the first render, before anything inside can take focus by
	// itself (an autoFocus field does so as it mounts).
	const [opener] = useState(() => (typeof document !== 'undefined' ? document.activeElement : null));

	const close = () => {
		if (closing) return;
		if (reduced) return onClose();
		setClosing(true);
		closeTimer.current = setTimeout(onClose, CLOSE_MS);
	};

	useEffect(() => () => clearTimeout(closeTimer.current), []);
	useEffect(() => {
		openModals.push(self);
		return () => openModals.splice(openModals.indexOf(self), 1);
	}, []);
	useEffect(() => {
		// A field that asked for focus already has it, and keeps it.
		if (box.current && !box.current.contains(document.activeElement)) box.current.focus({ preventScroll: true });
		return () => {
			if (opener && opener !== document.body && document.contains(opener) && typeof opener.focus === 'function') {
				opener.focus({ preventScroll: true });
			}
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		const onKey = (e) => {
			if (openModals[openModals.length - 1] !== self) return;
			if (e.key === 'Escape') return close();
			if (e.key !== 'Tab' || !box.current) return;
			const stops = [...box.current.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest('[hidden]'));
			if (stops.length === 0) {
				e.preventDefault();
				box.current.focus({ preventScroll: true });
				return;
			}
			const first = stops[0];
			const last = stops[stops.length - 1];
			const at = document.activeElement;
			// Focus that has wandered out, or sits on the box itself, is brought
			// to the end Tab was heading for.
			const outside = !box.current.contains(at) || at === box.current;
			if (e.shiftKey && (outside || at === first)) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && (outside || at === last)) {
				e.preventDefault();
				first.focus();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [closing]);

	// Fly in from the trigger: offset toward the click point, damped so it
	// reads as growth rather than teleportation.
	const [vw, vh] = [window.innerWidth, window.innerHeight];
	const narrow = vw <= 760;
	const from = narrow
		? { x: 0, y: 80, scale: 1 }
		: sheet
		? { x: 120, y: 0, scale: 1 }
		: origin
		? { x: (origin.x - vw / 2) * 0.4, y: (origin.y - vh / 2) * 0.4, scale: 0.8 }
		: { x: 0, y: 14, scale: 0.95 };

	return (
		<m.div
			className={sheet ? 'modal sheet' : 'modal'}
			initial={{ opacity: 0 }}
			animate={{ opacity: closing ? 0 : 1 }}
			transition={{ duration: 0.16 }}
			onMouseDown={(e) => e.target.classList.contains('modal') && close()}
		>
			<m.div
				ref={box}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				tabIndex={-1}
				className={`modal-box ${wide ? 'wide' : ''}`}
				initial={{ opacity: 0, ...from }}
				animate={
					closing
						? { opacity: 0, x: from.x * 0.5, y: from.y * 0.5, scale: Math.min(1, from.scale + 0.12) }
						: { opacity: 1, x: 0, y: 0, scale: 1 }
				}
				transition={
					closing
						? { duration: CLOSE_MS / 1000, ease: 'easeIn' }
						: springs.pane
				}
			>
				<div className="modal-head">
					<h3 id={titleId}>
						{title}
						{help && <Help>{help}</Help>}
					</h3>
					<button type="button" className="icon-btn" onClick={close}>
						<Icon name="close" />
						<span className="visually-hidden">Close</span>
					</button>
				</div>
				<div className="modal-body">{children}</div>
				{foot && <div className="modal-foot">{foot}</div>}
			</m.div>
		</m.div>
	);
}

/* ------------------------------------------------------------- progress */

const TL_MARK = { done: '\u2713', current: '\u2026', pending: '', failed: '\u2715' };
const TL_SAID = { done: 'done', current: 'in progress', pending: 'not started', failed: 'failed' };

function fmtClock(at) {
	const d = new Date(Number(at));
	if (Number.isNaN(d.getTime())) return '';
	return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * The steps something goes through, in order, with where it has got to.
 *
 * `steps` is [{ key, label, state, detail, at }] with state one of done,
 * current, pending, failed. Each mark is a glyph as well as a colour, and the
 * state is said in words for a screen reader, so nothing rests on telling
 * green from yellow.
 *
 * `live` is one sentence about what just changed. It goes in a polite live
 * region of its own, so a step completing is announced once, as a sentence,
 * instead of the whole list being read again.
 *
 * `compact` is the one-line-per-step form for a list of things in progress.
 */
export function Timeline({ label, steps, compact = false, live, testId }) {
	return (
		<>
			<ol className={`timeline${compact ? ' compact' : ''}`} aria-label={label} data-testid={testId}>
				{(steps || []).map((s) => (
					<li
						key={s.key}
						className={`tl-step ${s.state}`}
						data-state={s.state}
						data-step={s.key}
						aria-current={s.state === 'current' ? 'step' : undefined}
					>
						<span className="tl-mark" aria-hidden="true">
							{TL_MARK[s.state]}
						</span>
						<span className="tl-body">
							<span className="tl-label">
								{s.label}
								<span className="visually-hidden">, {TL_SAID[s.state]}</span>
							</span>
							{s.detail && <span className="tl-detail">{s.detail}</span>}
						</span>
						{s.at && (
							<time className="tl-time mono" dateTime={new Date(Number(s.at)).toISOString()}>
								{fmtClock(s.at)}
							</time>
						)}
					</li>
				))}
			</ol>
			{live !== undefined && (
				<div className="visually-hidden" role="status" aria-live="polite">
					{live}
				</div>
			)}
		</>
	);
}

/**
 * Confirmations as segments: one per block needed, filled as they arrive.
 * Six on a real chain, one on regtest. The count is in its label, so the bar
 * is a picture of a number that is also there as a number.
 */
export function ConfirmationMeter({ have, need }) {
	const total = Math.max(1, Math.min(24, Math.floor(Number(need) || 1)));
	const got = Math.max(0, Math.min(total, Math.floor(Number(have) || 0)));
	return (
		<span className="conf-meter" role="img" aria-label={`${got} of ${total} confirmations`} data-testid="conf-meter" data-have={got}>
			{Array.from({ length: total }, (_, i) => (
				<span key={i} className={`conf-seg${i < got ? ' on' : ''}`} />
			))}
		</span>
	);
}

/**
 * Time running out on something that is only good for a while, such as a
 * quoted price: a draining bar and the seconds left.
 *
 * It is spoken three times and no more: when it starts, at ten seconds, and
 * when it ends. A counter read aloud every second would bury the thing it is
 * counting down to.
 */
export function Countdown({ until, total, label = 'Time left', onExpire }) {
	const [now, setNow] = useState(() => Date.now());
	const fired = useRef(null);
	useEffect(() => {
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), 250);
		return () => clearInterval(t);
	}, [until]);
	const left = Math.max(0, Math.ceil((Number(until) - now) / 1000));
	const span = Math.max(1, Number(total) || left || 1);
	useEffect(() => {
		if (left === 0 && fired.current !== until) {
			fired.current = until;
			if (onExpire) onExpire();
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [left, until]);
	const said = left === 0 ? `${label}: expired` : left <= 10 ? `${label}: 10 seconds` : `${label}: about ${fmtSpan(span)}`;
	const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
	return (
		<span className={`countdown${left <= 10 ? ' low' : ''}`} data-testid="countdown" data-left={left}>
			<span className="countdown-bar" aria-hidden="true">
				<span className="countdown-fill" style={{ width: `${Math.min(100, (left / span) * 100)}%` }} />
			</span>
			<span className="countdown-clock mono" aria-hidden="true">
				{clock}
			</span>
			<span className="visually-hidden" role="status" aria-live="polite">
				{said}
			</span>
		</span>
	);
}

function fmtSpan(seconds) {
	if (seconds < 60) return `${Math.round(seconds)} seconds`;
	const minutes = Math.round(seconds / 60);
	return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function Empty({ children }) {
	return <div className="empty">{children}</div>;
}

export function ErrorNote({ error }) {
	if (!error) return null;
	// A refusal, announced as soon as it appears: it is the reason the thing the
	// reader was doing has stopped.
	return (
		<div className="error-note" role="alert">
			{error.message || String(error)}
		</div>
	);
}

/**
 * A row of four Stat tiles, such as the balances at the top of a wallet's
 * Overview: four abreast while their figures fit and two by two when they do
 * not. A figure holds one line, so the row goes by what its figures need
 * rather than by the screen: the wallet's sidebar and the size of a figure
 * both change the room. The tiles go in pairs, and a pair moves to its own
 * line before its tiles would run past the edge. `stagger` brings the tiles
 * in one after another, as the balance rows do.
 */
export function StatRow({ children, style, stagger = false }) {
	const tiles = Children.toArray(children);
	const pairs = [];
	for (let i = 0; i < tiles.length; i += 2) pairs.push(tiles.slice(i, i + 2));
	const Box = stagger ? m.div : 'div';
	const rowMotion = stagger ? { variants: staggerContainer, initial: 'hidden', animate: 'show' } : {};
	const tileMotion = stagger ? { variants: staggerItem } : {};
	return (
		<Box className="stat-row" style={style} {...rowMotion}>
			{pairs.map((pair, i) => (
				<div key={i} className="stat-pair">
					{pair.map((tile) => (
						<Box key={tile.key} {...tileMotion}>
							{tile}
						</Box>
					))}
				</div>
			))}
		</Box>
	);
}

/** A recovery phrase as numbered words, in the order they are written down. */
export function SeedWords({ mnemonic }) {
	const words = String(mnemonic || '').split(' ').filter(Boolean);
	return (
		<m.div className="seed-grid" variants={staggerContainer} initial="hidden" animate="show" data-testid="seed-words">
			{words.map((w, i) => (
				<m.div key={i} variants={staggerItem} className="seed-word">
					<span>{i + 1}</span>
					{w}
				</m.div>
			))}
		</m.div>
	);
}
