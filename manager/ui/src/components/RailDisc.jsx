import Icon from './Icon.jsx';

/**
 * What moved and on which rail, as one mark: an arrow for the way it went on
 * the rail's own color. `rail` is said aloud, since the color says it only to
 * those who can see it.
 */
export default function RailDisc({ rail, type, size = 38 }) {
	const received = type === 'received';
	return (
		<span className={`rail-disc ${rail === 'Lightning' ? 'lightning' : 'onchain'}`} style={{ width: size, height: size }}>
			<Icon name={received ? 'receive' : 'send'} size={Math.round(size * 0.48)} stroke={2.1} label={rail} />
		</span>
	);
}
