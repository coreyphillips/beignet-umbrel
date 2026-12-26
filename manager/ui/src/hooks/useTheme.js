import { useEffect, useState } from 'react';
import { THEME_EVENT, theme } from '../lib/app-events.js';

/** The theme in force, kept up with whichever button changed it. */
export function useTheme() {
	const [now, setNow] = useState(theme);
	useEffect(() => {
		const on = () => setNow(theme());
		window.addEventListener(THEME_EVENT, on);
		return () => window.removeEventListener(THEME_EVENT, on);
	}, []);
	return now;
}
