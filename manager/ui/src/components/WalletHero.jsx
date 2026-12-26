import { m } from 'motion/react';
import { Stat, staggerContainer, staggerItem } from './ui.jsx';
import RailSplit from './RailSplit.jsx';
import Sugar from './Sugar.jsx';
import { springs } from '../lib/motion.js';

/**
 * What the wallet holds, at the size it matters. The surface under it is the
 * same one the wallet's card has on the list, so opening a wallet grows its
 * card into this. `burst` changes each time money arrives, and dusts it.
 */
export default function WalletHero({ id, burst, label, num, sub, onchain, lightning, children }) {
	return (
		<section className="hero" aria-label={label}>
			<m.span layoutId={`wallet-surface-${id}`} className="hero-surface" style={{ borderRadius: 28 }} transition={springs.pane} />
			<Sugar burst={burst} />
			<Stat hero label={label} num={num} suffix=" sats" sub={sub} />
			<RailSplit onchain={onchain} lightning={lightning} />
			<m.div className="hero-stats" variants={staggerContainer} initial="hidden" animate="show">
				{children.map((stat) => (
					<m.div key={stat.key} variants={staggerItem}>
						{stat}
					</m.div>
				))}
			</m.div>
		</section>
	);
}
