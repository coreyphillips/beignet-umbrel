import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';

// Where each grain falls from, how big it is and how it drifts. Worked out
// once: the eye reads a dusting, not a pattern.
const GRAINS = Array.from({ length: 38 }, (_, i) => {
	const r = (n) => {
		const v = Math.sin((i + 1) * 127.1 + n * 311.7) * 43758.5453;
		return v - Math.floor(v);
	};
	return {
		'--x': `${(r(1) * 100).toFixed(1)}%`,
		'--size': `${(2.5 + r(2) * 4.5).toFixed(1)}px`,
		'--drift': `${((r(3) - 0.5) * 60).toFixed(0)}px`,
		'--wait': `${(r(4) * 500).toFixed(0)}ms`,
		'--fall': `${(1300 + r(5) * 1100).toFixed(0)}ms`
	};
});
const LASTS_MS = 3000;

/**
 * Powdered sugar, dusted over whatever holds it when money arrives. `burst` is
 * anything that changes with each receive; what it was on arrival is not one.
 */
export default function Sugar({ burst }) {
	const reduced = useReducedMotion();
	const seen = useRef(burst);
	const [falling, setFalling] = useState(0);
	useEffect(() => {
		if (!burst || burst === seen.current) return undefined;
		seen.current = burst;
		setFalling((n) => n + 1);
		const t = setTimeout(() => setFalling(0), LASTS_MS);
		return () => clearTimeout(t);
	}, [burst]);
	if (!falling || reduced) return null;
	return (
		<span className="sugar" aria-hidden="true" key={falling}>
			{GRAINS.map((style, i) => (
				<span key={i} style={style} />
			))}
		</span>
	);
}
