/**
 * The app's motion vocabulary, shared with the Chicory phone app: every
 * spring, curve and stagger comes from here, so two things that move for the
 * same reason move the same way. The CSS half is in styles/tokens.css.
 */

/** Physical springs, named for what they move. */
export const springs = {
	/** Presses, chips, indicators sliding between tabs. */
	snap: { type: 'spring', stiffness: 420, damping: 32, mass: 0.9 },
	/** Panels, shared elements, a card growing into a page. */
	pane: { type: 'spring', stiffness: 260, damping: 30 },
	/** Things popping in: a check, a menu, a receipt. */
	reveal: { type: 'spring', stiffness: 300, damping: 24 },
	/** Levels and figures finding their value. */
	soft: { type: 'spring', stiffness: 120, damping: 22 }
};

/** Enter lands softly; exit gets out of the way. */
export const curves = {
	enter: [0.05, 0.7, 0.1, 1],
	exit: [0.3, 0, 0.8, 0.15]
};

/** Seconds, as Motion counts them. */
export const durations = { exit: 0.12, enter: 0.24, move: 0.32 };

/** One view handing over to the next: old out fast, new rising into place. */
export const viewMotion = {
	initial: { opacity: 0, y: 12 },
	animate: { opacity: 1, y: 0, transition: { duration: durations.move, ease: curves.enter } },
	exit: { opacity: 0, y: -4, transition: { duration: durations.exit, ease: curves.exit } }
};

export const staggerContainer = {
	hidden: {},
	show: { transition: { staggerChildren: 0.035 } }
};

export const staggerItem = {
	hidden: { opacity: 0, y: 12 },
	show: { opacity: 1, y: 0, transition: springs.pane }
};
