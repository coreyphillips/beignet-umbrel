import { useEffect, useState } from 'react';
import { WALLPAPER_EVENT, wallpaper } from '../lib/wallpaper.js';

/** The background that is picked, kept up with wherever it was picked from. */
export function useWallpaper() {
	const [now, setNow] = useState(wallpaper);
	useEffect(() => {
		const on = () => setNow(wallpaper());
		window.addEventListener(WALLPAPER_EVENT, on);
		return () => window.removeEventListener(WALLPAPER_EVENT, on);
	}, []);
	return now;
}
