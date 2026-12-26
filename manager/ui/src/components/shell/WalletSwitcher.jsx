import { useNavigate } from 'react-router-dom';
import Icon from '../Icon.jsx';
import Menu, { MenuItem } from '../Menu.jsx';
import WalletGlyph from '../WalletGlyph.jsx';
import { manager } from '../../api.js';
import { usePoll } from '../../hooks/usePoll.js';
import { openNewWallet } from '../../lib/app-events.js';

export function statusTone(status) {
	if (status === 'running') return 'green';
	if (['starting', 'restarting', 'waiting-electrum', 'restore-required'].includes(status)) return 'yellow';
	return 'muted';
}

const WORDS = { 'waiting-electrum': 'waiting for Electrum', 'restore-required': 'waiting for a restore' };
export const statusWord = (status) => WORDS[status] || status || '';

/** The wallet this page is about, and the way to every other one. */
export default function WalletSwitcher({ rec, compact = false }) {
	const navigate = useNavigate();
	const { data: wallets } = usePoll(() => manager.listWallets().catch(() => []), 15000, []);
	const others = (wallets || []).filter((w) => w.id !== rec?.id);
	const where = [statusWord(rec?.status), rec?.network && rec.network !== 'mainnet' ? rec.network : null].filter(Boolean).join(' · ');

	return (
		<Menu
			label="Wallets"
			align="start"
			width={compact ? 290 : 264}
			trigger={(props) => (
				<button type="button" className={`switcher${compact ? ' compact' : ''}`} title="Switch wallet" {...props}>
					<WalletGlyph wallet={rec} size={compact ? 32 : 38} />
					<span className="switcher-text">
						<span className="switcher-name">{rec?.name || 'Wallet'}</span>
						<span className={`switcher-state ${statusTone(rec?.status)}`}>
							<span className="dot" />
							{where || 'loading'}
						</span>
					</span>
					<Icon name="updown" size={17} />
				</button>
			)}
		>
			{(close) => (
				<>
					<div className="menu-scroll">
						{others.map((w) => (
							<MenuItem
								key={w.id}
								className="menu-wallet"
								onClick={() => {
									close(false);
									navigate(`/w/${w.id}`, { state: { wallet: w } });
								}}
							>
								<WalletGlyph wallet={w} size={30} />
								<span className="switcher-text">
									<span className="switcher-name">{w.name}</span>
									<span className={`switcher-state ${statusTone(w.status)}`}>
										<span className="dot" />
										{[statusWord(w.status), w.network !== 'mainnet' ? w.network : null].filter(Boolean).join(' · ')}
									</span>
								</span>
							</MenuItem>
						))}
					</div>
					{others.length > 0 && <div className="menu-rule" />}
					<MenuItem
						icon="overview"
						onClick={() => {
							close(false);
							navigate('/');
						}}
					>
						All wallets
					</MenuItem>
					<MenuItem
						icon="plus"
						onClick={(e) => {
							close(false);
							openNewWallet('create', e);
						}}
					>
						New wallet
					</MenuItem>
				</>
			)}
		</Menu>
	);
}
