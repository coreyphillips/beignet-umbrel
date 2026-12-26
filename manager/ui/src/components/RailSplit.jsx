/**
 * How a balance is split between the two rails, as one bar: gold for what is
 * on-chain, bloom for what is in Lightning channels. The figures it draws are
 * always written beside it by whoever uses it.
 */
export default function RailSplit({ onchain, lightning, thin = false }) {
	const a = Math.max(0, Number(onchain) || 0);
	const b = Math.max(0, Number(lightning) || 0);
	const total = a + b;
	// A sliver still shows as a sliver: a rail with a balance is never drawn as none.
	const share = (n) => (total === 0 || n === 0 ? 0 : Math.max(2, (n / total) * 100));
	return (
		<div className={`rails${thin ? ' thin' : ''}${total === 0 ? ' none' : ''}`} aria-hidden="true">
			{a > 0 && <span className="rail-onchain" style={{ flexGrow: share(a) }} />}
			{b > 0 && <span className="rail-lightning" style={{ flexGrow: share(b) }} />}
		</div>
	);
}
