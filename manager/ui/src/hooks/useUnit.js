import { useEffect, useState } from 'react';
import { UNIT_EVENT, unit } from '../lib/units.js';

/** The unit amounts are written in, kept up with whichever total switched it. */
export function useUnit() {
	const [now, setNow] = useState(unit);
	useEffect(() => {
		const on = () => setNow(unit());
		window.addEventListener(UNIT_EVENT, on);
		return () => window.removeEventListener(UNIT_EVENT, on);
	}, []);
	return now;
}
