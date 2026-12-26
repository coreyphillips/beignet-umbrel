/**
 * One set of glyphs, drawn on the same 24 grid with the same stroke. An icon
 * is decoration beside a word, so it is hidden from a screen reader unless it
 * is given a `label` to say.
 */
const PATHS = {
	receive: <path d="M12 4v13m0 0 5.5-5.5M12 17l-5.5-5.5M5 20.5h14" />,
	send: <path d="M12 20V7m0 0 5.5 5.5M12 7l-5.5 5.5M5 3.5h14" />,
	overview: <path d="M4 10.6 12 4l8 6.6V18a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18v-7.4ZM9.5 20.5V15a2.5 2.5 0 0 1 5 0v5.5" />,
	activity: <path d="M3.5 12.5h3.8L10 5l4.2 14 2.7-6.5h3.6" />,
	assets: (
		<>
			<path d="M12 3.5 20.5 12 12 20.5 3.5 12 12 3.5Z" />
			<path d="m12 8.8 3.2 3.2-3.2 3.2L8.8 12 12 8.8Z" />
		</>
	),
	channels: <path d="M4 8.5h14m0 0L14.5 5M18 8.5 14.5 12M20 15.5H6m0 0L9.5 12M6 15.5 9.5 19" />,
	peers: (
		<>
			<circle cx="12" cy="5.8" r="2.4" />
			<circle cx="5.8" cy="17.4" r="2.4" />
			<circle cx="18.2" cy="17.4" r="2.4" />
			<path d="M10.8 8 7 15.2M13.2 8l3.8 7.2M8.4 17.4h7.2" />
		</>
	),
	offers: <path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.6M20 4v4.6h-4.6M20 12a8 8 0 0 1-13.7 5.7L4 15.4M4 20v-4.6h4.6" />,
	tools: <path d="M14.6 6.6a4.3 4.3 0 0 1 5.6-1.1l-2.8 2.8.4 2 2 .4 2.7-2.7a4.4 4.4 0 0 1-6 5.4l-6.7 6.7a2 2 0 0 1-2.9-2.9l6.7-6.7a4.4 4.4 0 0 1 1-3.9Z" transform="translate(-1.4 0)" />,
	logs: <path d="M5 6.5h14M5 12h14M5 17.5h8.5" />,
	console: <path d="m5 7 5 5-5 5M12.5 17.5H19" />,
	api: <path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5" />,
	settings: (
		<>
			<path d="M4 7.5h9M18.5 7.5H20M4 16.5h1.5M11 16.5h9" />
			<circle cx="15.7" cy="7.5" r="2.6" />
			<circle cx="8.3" cy="16.5" r="2.6" />
		</>
	),
	edit: <path d="M4 20h4.2L19 9.2a2 2 0 0 0 0-2.8L17.6 5a2 2 0 0 0-2.8 0L4 15.8V20ZM13 6.8l4.2 4.2" />,
	sun: (
		<>
			<circle cx="12" cy="12" r="3.8" />
			<path d="M12 3v1.8M12 19.2V21M3 12h1.8M19.2 12H21M5.6 5.6l1.3 1.3M17.1 17.1l1.3 1.3M18.4 5.6l-1.3 1.3M6.9 17.1l-1.3 1.3" />
		</>
	),
	moon: <path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2Z" />,
	picture: (
		<>
			<rect x="3.5" y="5" width="17" height="14" rx="3" />
			<circle cx="8.6" cy="9.7" r="1.5" />
			<path d="m4 16.6 4.3-3.5 3 2.4 4-4.2 4.9 4.6" />
		</>
	),
	search: (
		<>
			<circle cx="11" cy="11" r="6.2" />
			<path d="m20 20-4.4-4.4" />
		</>
	),
	plus: <path d="M12 5v14M5 12h14" />,
	close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
	check: <path d="m5.5 12.5 4.3 4.3 8.7-9.3" />,
	more: (
		<>
			<circle cx="5.5" cy="12" r="1.2" fill="currentColor" />
			<circle cx="12" cy="12" r="1.2" fill="currentColor" />
			<circle cx="18.5" cy="12" r="1.2" fill="currentColor" />
		</>
	),
	updown: <path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4" />,
	back: <path d="M19 12H5m0 0 5.5-5.5M5 12l5.5 5.5" />,
	forward: <path d="m9.5 6 6 6-6 6" />,
	play: <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />,
	stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />,
	trash: <path d="M4.5 7h15M9.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h2a1.5 1.5 0 0 1 1.5 1.5V7M6.5 7l.8 11a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9l.8-11M10.3 11v5M13.7 11v5" />,
	external: <path d="M8 16 17 7M9.5 6.5h8v8" />,
	chain: <path d="M10 13.5a4.4 4.4 0 0 0 6.6.4l2.6-2.6a4.4 4.4 0 0 0-6.2-6.2l-1.4 1.4M14 10.5a4.4 4.4 0 0 0-6.6-.4l-2.6 2.6a4.4 4.4 0 0 0 6.2 6.2l1.4-1.4" />,
	bolt: <path d="M13.2 3 5 13.6h6l-1 7.4 8.2-10.6h-6L13.2 3Z" />,
	info: <path d="M12 11v6M12 7.2v.1" />,
	alert: <path d="M12 6.5v7M12 17.2v.1" />
};

export default function Icon({ name, size = 20, stroke = 1.8, label, className }) {
	return (
		<svg
			className={className ? `icon ${className}` : 'icon'}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={stroke}
			strokeLinecap="round"
			strokeLinejoin="round"
			focusable="false"
			{...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
		>
			{label && <title>{label}</title>}
			{PATHS[name]}
		</svg>
	);
}
