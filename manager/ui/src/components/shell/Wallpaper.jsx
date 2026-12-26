import { useEffect, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { useWallpaper } from '../../hooks/useWallpaper.js';
import { picturesReady } from '../../lib/wallpaper.js';

/**
 * The picture behind everything. A new pick fades in over the old one once it
 * has arrived, so there is never a blank in between. The glass takes its tint
 * from the attribute on the root, which changes along with the picture.
 */
export default function Wallpaper() {
	const picked = useWallpaper();
	const [shown, setShown] = useState(picked);

	useEffect(() => {
		if (picked === shown) return undefined;
		let current = true;
		picturesReady(picked).then(() => {
			if (!current) return;
			document.documentElement.dataset.wallpaper = picked;
			setShown(picked);
		});
		return () => {
			current = false;
		};
	}, [picked, shown]);

	return (
		<AnimatePresence initial={false}>
			<m.div
				key={shown}
				className="wallpaper"
				data-wallpaper={shown}
				aria-hidden="true"
				initial={{ opacity: 0 }}
				animate={{ opacity: 1 }}
				// The old picture stays whole underneath until the new one covers it.
				exit={{ opacity: 0, transition: { delay: 0.6, duration: 0.01 } }}
				transition={{ duration: 0.6, ease: 'easeInOut' }}
			/>
		</AnimatePresence>
	);
}
