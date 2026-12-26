import { useWallpaper } from '../hooks/useWallpaper.js';
import { WALLPAPERS, setWallpaper } from '../lib/wallpaper.js';
import Icon from './Icon.jsx';

/** The backgrounds, each as a small picture of itself in the theme in use. */
export default function WallpaperPicker() {
	const picked = useWallpaper();
	return (
		<div className="wallpaper-picks" role="radiogroup" aria-label="Background">
			{WALLPAPERS.map(({ id, name }) => (
				<label key={id} className="wallpaper-pick">
					<input
						type="radio"
						name="wallpaper"
						className="visually-hidden"
						value={id}
						checked={id === picked}
						onChange={(e) => {
							// Safari leaves focus where it was when a radio is clicked, and
							// the dialog clears its backdrop while focus is in here.
							e.target.focus({ preventScroll: true });
							setWallpaper(id);
						}}
					/>
					<span className="wallpaper-thumb" data-wallpaper={id}>
						<span className="wallpaper-mark" aria-hidden="true">
							<Icon name="check" />
						</span>
					</span>
					<span className="wallpaper-name">{name}</span>
				</label>
			))}
		</div>
	);
}
