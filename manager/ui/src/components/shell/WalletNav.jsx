import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { m } from 'motion/react';
import Icon from '../Icon.jsx';
import WalletSwitcher from './WalletSwitcher.jsx';
import { SearchButton, SettingsButton, ThemeButton } from './Shell.jsx';
import { Modal } from '../ui.jsx';
import { springs } from '../../lib/motion.js';

// Paying and being paid are things to do, so they are buttons at the top;
// everything else is a place, kept with the places it belongs beside.
const GROUPS = [
	[null, ['overview', 'activity', 'assets']],
	['Lightning', ['channels', 'peers', 'offers']],
	['Node', ['tools', 'logs', 'console']]
];

const ACTIONS = ['receive', 'send'];

function Count({ n }) {
	return n > 0 ? (
		<span className="nav-count" aria-hidden="true" data-testid="wnav-assets-count">
			{n}
		</span>
	) : null;
}

/**
 * A wallet's places. `tabs` is what this wallet offers (WalletPage decides);
 * a group with nothing in it is not drawn.
 */
function Places({ id, tab, tabs, assetsBusy, rawApi, scope, onGo }) {
	const labels = Object.fromEntries(tabs.map(([key, label]) => [key, label]));
	return GROUPS.map(([title, keys]) => {
		const here = keys.filter((key) => labels[key]);
		if (here.length === 0) return null;
		return (
			<div className="nav-group" key={title || 'wallet'}>
				{title && <div className="nav-title">{title}</div>}
				{here.map((key) => (
					<NavLink
						key={key}
						to={`/w/${id}/${key}`}
						className={key === tab ? 'nav-link active' : 'nav-link'}
						data-testid={`wnav-${key}`}
						aria-label={key === 'assets' && assetsBusy > 0 ? `Assets, ${assetsBusy} in progress` : undefined}
						onClick={onGo}
					>
						{key === tab && <m.span layoutId={`nav-here-${scope}`} className="nav-here" transition={springs.snap} />}
						<Icon name={key} />
						<span>{labels[key]}</span>
						{key === 'assets' && <Count n={assetsBusy} />}
					</NavLink>
				))}
				{title === 'Node' && rawApi && (
					<a className="nav-link" href={`/swagger.html?id=${id}`} target="_blank" rel="noreferrer">
						<Icon name="api" />
						<span>Raw API</span>
						<Icon name="external" size={15} className="nav-out" />
					</a>
				)}
			</div>
		);
	});
}

function Extras({ view, onEdit }) {
	return (
		<div className="nav-group nav-extras">
			{view && (
				<button type="button" className="nav-link" onClick={view.toggle}>
					<Icon name="bolt" />
					<span>{view.advanced ? 'Simple view' : 'Advanced view'}</span>
				</button>
			)}
			{onEdit && (
				<button type="button" className="nav-link" onClick={onEdit}>
					<Icon name="edit" />
					<span>Edit wallet</span>
				</button>
			)}
		</div>
	);
}

/** The sidebar, inside a wallet. */
export function WalletSide({ rec, id, tab, tabs, live, assetsBusy, rawApi, view, onEdit, status }) {
	return (
		<>
			<WalletSwitcher rec={rec} />
			{live && (
				<div className="side-actions">
					{ACTIONS.map((key) => (
						<NavLink
							key={key}
							to={`/w/${id}/${key}`}
							data-testid={`wnav-${key}`}
							className={`side-action${key === tab ? ' active' : ''}`}
						>
							<Icon name={key} size={18} stroke={2.1} />
							{key === 'receive' ? 'Receive' : 'Send'}
						</NavLink>
					))}
				</div>
			)}
			<nav className="side-nav" aria-label="Wallet">
				{live && <Places id={id} tab={tab} tabs={tabs} assetsBusy={assetsBusy} rawApi={rawApi} scope="side" />}
				<Extras view={live ? view : null} onEdit={onEdit} />
			</nav>
			{status}
		</>
	);
}

/** The same wallet on a narrow screen: which one along the top, places along the bottom. */
export function WalletTopBar({ rec }) {
	return (
		<header className="wallet-topbar">
			<WalletSwitcher rec={rec} compact />
			<div className="wallet-topbar-end">
				<SearchButton />
				<SettingsButton />
			</div>
		</header>
	);
}

const BAR = ['overview', 'receive', 'send', 'activity'];

export function WalletTabBar({ id, tab, tabs, assetsBusy, rawApi, view, onEdit }) {
	const [more, setMore] = useState(false);
	const labels = Object.fromEntries(tabs.map(([key, label]) => [key, label]));
	const bar = BAR.filter((key) => labels[key]);
	const elsewhere = !bar.includes(tab);
	return (
		<>
			<nav className="tabbar" aria-label="Wallet, main places">
				{bar.map((key) => (
					<NavLink key={key} to={`/w/${id}/${key}`} className={`tabbar-item${key === tab ? ' active' : ''}`}>
						{key === tab && <m.span layoutId="tabbar-here" className="tabbar-here" transition={springs.snap} />}
						<Icon name={key} size={22} />
						<span>{labels[key]}</span>
					</NavLink>
				))}
				<button
					type="button"
					className={`tabbar-item${elsewhere ? ' active' : ''}`}
					aria-haspopup="dialog"
					aria-expanded={more}
					onClick={() => setMore(true)}
				>
					{elsewhere && <m.span layoutId="tabbar-here" className="tabbar-here" transition={springs.snap} />}
					<Icon name="more" size={22} />
					<span>{elsewhere ? labels[tab] || 'More' : 'More'}</span>
				</button>
			</nav>
			{more && (
				<Modal title="More" onClose={() => setMore(false)}>
					<div className="more-nav" onClick={(e) => e.target.closest('.nav-link') && setMore(false)}>
						<Places id={id} tab={tab} tabs={tabs} assetsBusy={assetsBusy} rawApi={rawApi} scope="more" />
						<Extras view={view} onEdit={onEdit} />
						<div className="more-foot">
							<ThemeButton />
						</div>
					</div>
				</Modal>
			)}
		</>
	);
}
