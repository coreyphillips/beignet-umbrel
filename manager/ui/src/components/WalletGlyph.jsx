/**
 * A wallet's face: an app icon with the first letter of its name. The colour
 * says what kind of wallet it is: gold on mainnet, bloom for one that lives on
 * Lightning, slate where the coins are test coins.
 */
export function walletKind(wallet) {
	if (wallet?.network && wallet.network !== 'mainnet') return 'test';
	return wallet?.lfbw?.enabled ? 'lightning' : 'gold';
}

export default function WalletGlyph({ wallet, size = 40 }) {
	const letter = [...String(wallet?.name || '').trim()][0] || '';
	return (
		<span className={`wglyph ${walletKind(wallet)}`} style={{ '--size': `${size}px` }} aria-hidden="true">
			<span className="wglyph-letter">{letter.toUpperCase()}</span>
		</span>
	);
}
