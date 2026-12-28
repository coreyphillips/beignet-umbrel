import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AnimatePresence, m } from 'motion/react';
import { manager, walletApi } from '../api.js';
import { usePoll } from '../hooks/usePoll.js';
import { describeReceive, useReceiveWatch } from '../hooks/useReceiveWatch.js';
import { useToast } from '../components/Toast.jsx';
import {
	AnimatedSats,
	Button,
	Field,
	Help,
	Modal,
	SeedWords,
	Segmented,
	Skeleton,
	Total,
	staggerContainer,
	staggerItem
} from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import Menu, { MenuItem } from '../components/Menu.jsx';
import RailSplit from '../components/RailSplit.jsx';
import Sugar from '../components/Sugar.jsx';
import WalletGlyph from '../components/WalletGlyph.jsx';
import { Brand, SearchButton, SettingsButton, ThemeButton } from '../components/shell/Shell.jsx';
import { statusTone, statusWord } from '../components/shell/WalletSwitcher.jsx';
import ElectrumFields, { electrumBody } from '../components/ElectrumFields.jsx';
import { ChainMismatchNote, chainKey } from '../components/ElectrumStatus.jsx';
import LfbwFields, { EMPTY_LFBW, lfbwBody, lfbwComplete, primaryCandidates } from '../components/LfbwFields.jsx';
import GuardianServeField from '../components/GuardianServeField.jsx';
import NetworkModeField from '../components/NetworkModeField.jsx';
import FforSettleField from '../components/FforSettleField.jsx';
import RecoveryModeField from '../components/RecoveryModeField.jsx';
import RecoveryAutoApplyField from '../components/RecoveryAutoApplyField.jsx';
import { clickOrigin, openNewWallet } from '../lib/app-events.js';
import { assetChannelBitcoin } from '../lib/asset-lightning.js';
import { openBackup } from '../lib/backup.js';
import { bitcoinChannels, openBitcoinChannelCount } from '../lib/channels.js';
import { copy, fmtSats } from '../lib/format.js';
import { heldSats, isHeldChannel } from '../lib/held-channel.js';
import { irohBody } from '../lib/iroh.js';
import { springs, viewMotion } from '../lib/motion.js';
import { usesOnion, usesPublic } from '../lib/node-uris.js';
import { assetsNotArchived, deleteAssetsNote } from '../lib/wallet-assets.js';

const RESTORE_HOLD = 'restore-required';
const isUp = (w) => w.status === 'running' || w.status === RESTORE_HOLD;

/** Tell the list its wallets have changed. The dialog that changed them is held above the page. */
const WALLETS_EVENT = 'beignet:wallets';
const announceWallets = () => window.dispatchEvent(new CustomEvent(WALLETS_EVENT));

/**
 * Renders nothing; watches one running wallet for money arriving. The list
 * page is where balances are stared at, and it used to be the one page a
 * receive said nothing on: the figure changed on the next poll and nothing
 * pointed at it. Named per wallet, because more than one can be running.
 */
// The list page announces receives by POLLING alone, never by holding an
// event stream per wallet. A browser allows six connections per origin, and
// an EventSource holds one open for as long as the page lives: with seven
// running wallets every later request (creating a wallet, opening Settings,
// the transaction polls themselves) queued behind the streams and the page
// read as stuck. The wallet page holds the one stream for the wallet it
// shows; here the watcher's ten-second poll is the whole of it.
function ReceiveWatcher({ wallet, onReceive }) {
	const toast = useToast();
	const api = useMemo(() => walletApi(wallet.id), [wallet.id]);
	useReceiveWatch(api, true, (r) => {
		toast(describeReceive(r, wallet.name), 'success', { duration: 8000 });
		onReceive?.();
	});
	return null;
}

const balanceOf = (info) => (info ? (info.onchainBalanceSats || 0) + (info.lightningBalanceSats || 0) : null);

/** What there is to say of a wallet besides its balance, shortest first. */
function facts(w, info) {
	const said = [];
	if (w.network !== 'mainnet') said.push(w.network);
	if (w.onchainOnly) said.push('on-chain only');
	else if (info) {
		const channels = info.openChannelCount ?? info.channelCount;
		said.push(`${channels} channel${channels === 1 ? '' : 's'}`, `${info.peerCount} peer${info.peerCount === 1 ? '' : 's'}`);
	}
	if (w.lfbw?.enabled) said.push('lightning first');
	if (w.lfbwDependents?.length > 0) said.push(`primary for ${w.lfbwDependents.length}`);
	return said;
}

function WalletCard({ wallet: w, info, received, onOpen, onStart, onStop, onDelete }) {
	const up = isUp(w);
	const total = balanceOf(info);
	const refused = w.lastStartError && (w.status === 'restarting' || w.status === 'stopped');
	return (
		<m.article
			variants={staggerItem}
			className={`wcard${up ? '' : ' idle'}`}
			whileHover={{ y: -4 }}
			transition={springs.snap}
			data-testid={`wallet-card-${w.id}`}
		>
			{/* The surface alone is shared with the wallet's own page, so the card
			    grows into it while the words on either side just change over. */}
			<m.span layoutId={`wallet-surface-${w.id}`} className="wcard-surface" style={{ borderRadius: 28 }} transition={springs.pane} />
			<Sugar burst={received} />
			<div className="wcard-head">
				<WalletGlyph wallet={w} size={44} />
				<div className="wcard-id">
					<Link
						to={`/w/${w.id}`}
						state={{ wallet: w, info: info || null }}
						className="wcard-name"
						onClick={(e) => {
							if (e.metaKey || e.ctrlKey || e.shiftKey) return;
							e.preventDefault();
							onOpen(w);
						}}
					>
						{w.name}
					</Link>
					<span className={`switcher-state ${statusTone(w.status)}`}>
						<span className="dot" />
						{statusWord(w.status)}
					</span>
				</div>
				<Menu
					label={`${w.name}, actions`}
					trigger={(props) => (
						<button type="button" className="icon-btn wcard-menu" aria-label={`Actions for ${w.name}`} {...props}>
							<Icon name="more" />
						</button>
					)}
				>
					{(close) => (
						<>
							<MenuItem icon="forward" onClick={() => { close(false); onOpen(w); }}>
								Open
							</MenuItem>
							{!up && w.status === 'stopped' && (
								<MenuItem icon="play" onClick={() => { close(); onStart(w); }}>
									Start
								</MenuItem>
							)}
							{w.status !== 'stopped' && (
								<MenuItem icon="stop" onClick={() => { close(); onStop(w); }}>
									Stop
								</MenuItem>
							)}
							<div className="menu-rule" />
							<MenuItem icon="trash" tone="danger" onClick={(e) => { const origin = clickOrigin(e); close(); onDelete(w, origin); }}>
								Delete
							</MenuItem>
						</>
					)}
				</Menu>
			</div>

			<div className="wcard-balance">
				{total !== null ? (
					<AnimatedSats sats={total} />
				) : w.status === 'running' ? (
					<Skeleton height={30} width={150} />
				) : (
					<span className="wcard-off">{w.status === 'stopped' ? 'Not running' : 'Not open yet'}</span>
				)}
			</div>
			{info && <RailSplit thin onchain={info.onchainBalanceSats} lightning={info.lightningBalanceSats} />}
			<div className="wcard-foot">
				<span>{facts(w, info).join(' · ')}</span>
				{w.status === 'stopped' && (
					<Button className="sm" onClick={() => onStart(w)}>
						Start
					</Button>
				)}
			</div>

			{w.lfbw?.enabled && w.lfbw.setup === 'failed' && (
				<div className="wallet-meta">Primary node setup failed: {w.lfbw.setupError}</div>
			)}
			{w.status === RESTORE_HOLD && <div className="wallet-meta">Channels waiting to be restored from guardians</div>}
			{/* Kept while the wallet is stopped too: a start that was refused leaves it stopped, and this is why. */}
			{refused && (
				<div className="wallet-meta" data-testid="wallet-start-error" data-code={w.lastStartError.code || undefined}>
					{w.status === 'stopped' && w.lastStartError.code ? 'Not started: ' : 'Last start failed: '}
					{w.lastStartError.message}
				</div>
			)}
			<AssetsBackupLine wallet={w} />
			<AssetChannelBitcoinLine wallet={w} balance={info?.balance} />
			{heldSats(info?.balance) > 0 && (
				<div className="wallet-meta" data-testid={`wallet-held-sats-${w.id}`}>
					+ {fmtSats(heldSats(info.balance))} on hold in a channel: its page says why
				</div>
			)}
		</m.article>
	);
}

/** The box's first screen: nothing here yet, and the three ways something can be. */
function FirstRun() {
	const ways = [
		{ icon: 'plus', title: 'Create a wallet', body: 'A new recovery phrase, made on this device.', go: (e) => openNewWallet('create', e) },
		{ icon: 'receive', title: 'Import a wallet', body: 'You have 12 or 24 words from another wallet.', go: (e) => openNewWallet('import', e) },
		{
			icon: 'offers',
			title: 'Restore from backup',
			body: 'Put every wallet back from an archive made here before.',
			testId: 'first-run-restore',
			go: (e) => openBackup('restore', clickOrigin(e))
		}
	];
	return (
		<m.div className="first-run" variants={staggerContainer} initial="hidden" animate="show">
			<m.img src="/icon.svg" alt="" variants={staggerItem} />
			<m.h1 variants={staggerItem}>Start with a wallet</m.h1>
			<m.p variants={staggerItem}>Bitcoin and Lightning, run from your own Umbrel. The keys never leave it.</m.p>
			<div className="first-run-ways">
				{ways.map((way) => (
					<m.button key={way.title} type="button" className="choice" variants={staggerItem} data-testid={way.testId} onClick={way.go}>
						<span className="choice-icon">
							<Icon name={way.icon} />
						</span>
						<span className="choice-title">{way.title}</span>
						<span className="choice-body">{way.body}</span>
					</m.button>
				))}
			</div>
		</m.div>
	);
}

// The list as it was last seen, so coming back to it from a wallet lands on the
// list and not on its loading state. The first poll replaces it.
let lastSeen = { config: null, data: null };

export default function WalletsPage() {
	const toast = useToast();
	const navigate = useNavigate();
	const [config, setConfig] = useState(lastSeen.config);
	const { data: fresh, refresh } = usePoll(
		async () => {
			const list = await manager.listWallets();
			const infos = {};
			await Promise.all(
				list
					.filter((w) => w.status === 'running')
					.map(async (w) => {
						try {
							const api = walletApi(w.id);
							const info = await api.get('/info');
							// The daemon's /info channelCount is every channel it has ever
							// had, closed ones included, so a wallet whose channels all
							// closed still reads "2 channels" forever. Count open ones from
							// the list itself; on any hiccup fall back to the daemon figure
							// rather than showing nothing.
							// Bitcoin channels only: an asset channel, open or closing, is
							// no channel of this count (lib/channels.js).
							let held = false;
							try {
								const channels = await api.get('/channels').then(bitcoinChannels);
								info.openChannelCount = openBitcoinChannelCount(channels) ?? info.channelCount;
								held = channels.some(isHeldChannel);
							} catch (_) {
								info.openChannelCount = info.channelCount;
							}
							// The bitcoin on a wallet's side of its asset channels, and of a
							// channel on hold, is in no figure of /info. It is asked for only
							// where a wallet can have one, so another asks nothing more.
							if (held || (config?.assetChannelsAvailable && !w.onchainOnly)) {
								info.balance = await api.get('/balance').catch(() => null);
							}
							infos[w.id] = info;
						} catch (_) {
							/* not ready */
						}
					})
			);
			return { list, infos };
		},
		4000,
		[]
	);
	const data = fresh || lastSeen.data;
	useEffect(() => {
		lastSeen = { config, data };
	}, [config, data]);
	const wallets = data?.list;
	const infos = data?.infos || {};
	const [deleting, setDeleting] = useState(null); // { wallet, origin } | null
	// When each wallet last received something, which is what dusts its card.
	const [received, setReceived] = useState({});

	useEffect(() => {
		manager.config().then(setConfig).catch((e) => toast(e.message, 'error'));
		// The Settings dialog broadcasts saved config so ours stays fresh.
		const onCfg = (e) => setConfig(e.detail);
		const onWallets = () => refresh();
		window.addEventListener('beignet:config', onCfg);
		window.addEventListener(WALLETS_EVENT, onWallets);
		return () => {
			window.removeEventListener('beignet:config', onCfg);
			window.removeEventListener(WALLETS_EVENT, onWallets);
		};
	}, [toast, refresh]);

	const act = async (fn) => {
		try {
			await fn();
			await refresh();
		} catch (e) {
			toast(e.message, 'error');
		}
	};

	const openWallet = (w) => navigate(`/w/${w.id}`, { state: { wallet: w, info: infos[w.id] || null } });

	const loading = !config || !wallets;
	const real = (wallets || []).filter((w) => w.network === 'mainnet');
	const tests = (wallets || []).filter((w) => w.network !== 'mainnet');
	// Only what has answered is counted, and the line under the figure says how
	// many that is: a stopped wallet's coins are there, and not known from here.
	const counted = real.filter((w) => infos[w.id]);
	const sum = (key) => counted.reduce((total, w) => total + (infos[w.id][key] || 0), 0);
	const onchain = sum('onchainBalanceSats');
	const lightning = sum('lightningBalanceSats');
	const held = counted.reduce((total, w) => total + heldSats(infos[w.id].balance), 0);

	const grid = (list) => (
		<m.div className="wcards" variants={staggerContainer} initial="hidden" animate="show">
			{list.map((w) => (
				<WalletCard
					key={w.id}
					wallet={w}
					info={infos[w.id]}
					received={received[w.id]}
					onOpen={openWallet}
					onStart={(x) => act(() => manager.startWallet(x.id))}
					onStop={(x) => act(() => manager.stopWallet(x.id))}
					onDelete={(wallet, origin) => setDeleting({ wallet, origin })}
				/>
			))}
		</m.div>
	);

	return (
		<div className="home">
			<header className="home-bar">
				<Brand />
				<div className="home-bar-end">
					<SearchButton wide />
					<SettingsButton />
					<ThemeButton />
				</div>
			</header>

			{(wallets || [])
				.filter((w) => w.status === 'running')
				.map((w) => (
					<ReceiveWatcher key={w.id} wallet={w} onReceive={() => setReceived((r) => ({ ...r, [w.id]: Date.now() }))} />
				))}

			{loading ? (
				<div className="home-loading">
					<Skeleton height={120} width="60%" />
					<div className="wcards">
						<Skeleton height={210} />
						<Skeleton height={210} />
						<Skeleton height={210} />
					</div>
				</div>
			) : wallets.length === 0 ? (
				<FirstRun />
			) : (
				<>
					<section className="home-hero" aria-label="Total balance">
						<div className="home-total">
							<div className="home-total-head">
								<h1 className="figure-label">{real.length > 0 ? 'Total balance' : 'Your wallets'}</h1>
								{real.length > 0 && (
									<span>
										{counted.length === real.length
											? `${real.length} wallet${real.length === 1 ? '' : 's'}`
											: counted.length === 0
											? real.length === 1
												? "Your wallet isn't running"
												: 'None of your wallets are running'
											: `${counted.length} of ${real.length} wallets, the rest aren't running`}
									</span>
								)}
							</div>
							{real.length > 0 && (
								<>
									<Total sats={onchain + lightning} className="figure" />
									<RailSplit onchain={onchain} lightning={lightning} />
									<div className="rail-legend">
										<span className="rail-key onchain">
											On-chain <b>{fmtSats(onchain)}</b>
										</span>
										<span className="rail-key lightning">
											Lightning <b>{fmtSats(lightning)}</b>
										</span>
										{held > 0 && (
											<span>
												On hold <b>{fmtSats(held)}</b>
											</span>
										)}
									</div>
								</>
							)}
						</div>
						<Button variant="primary" className="lg" onClick={(e) => openNewWallet('create', e)}>
							<Icon name="plus" stroke={2.2} /> New wallet
						</Button>
					</section>
					{real.length > 0 && grid(real)}
					{tests.length > 0 && (
						<>
							{real.length > 0 && <h2 className="home-section">Test networks</h2>}
							{grid(tests)}
						</>
					)}
				</>
			)}

			{deleting && (
				<DeleteModal
					wallet={deleting.wallet}
					origin={deleting.origin}
					onClose={() => setDeleting(null)}
					onDeleted={() => {
						setDeleting(null);
						toast('Wallet deleted', 'success');
						refresh();
					}}
				/>
			)}
		</div>
	);
}

/**
 * Creating or importing a wallet, start to finish in one dialog: the form,
 * then the recovery phrase to write down, then the wallet itself.
 */
export function NewWalletFlow({ config, mode, origin, onClose, onOpen }) {
	const [seed, setSeed] = useState(null); // { name, mnemonic, wallet } | null
	const { data: wallets } = usePoll(() => manager.listWallets().catch(() => []), 0, []);
	const finish = (wallet) => {
		onClose();
		if (wallet) onOpen(wallet);
	};
	return (
		<Modal title={seed ? `Backup seed for "${seed.name}"` : 'New wallet'} onClose={onClose} origin={origin} wide>
			<AnimatePresence mode="wait" initial={false}>
				<m.div key={seed ? 'seed' : 'form'} {...viewMotion}>
					{seed ? (
						<SeedStep mnemonic={seed.mnemonic} onDone={() => finish(seed.wallet)} />
					) : (
						<NewWallet
							config={config}
							wallets={wallets}
							initialTab={mode}
							onDone={announceWallets}
							onSeed={setSeed}
							onOpen={finish}
							onImported={finish}
						/>
					)}
				</m.div>
			</AnimatePresence>
		</Modal>
	);
}

function emptyElectrum(config) {
	return config.defaultElectrum
		? { ...config.defaultElectrum }
		: { host: '', port: 50001, tls: false };
}

export function NewWallet({ config, onDone, onSeed, onOpen, onImported, wallets, initialTab = 'create' }) {
	const toast = useToast();
	const [tab, setTab] = useState(initialTab);
	const [lfbw, setLfbw] = useState({ ...EMPTY_LFBW });
	const [name, setName] = useState('');
	const [network, setNetwork] = useState(config.defaultNetwork);
	const [wordCount, setWordCount] = useState(24);
	const [mnemonic, setMnemonic] = useState('');
	const [custom, setCustom] = useState(!config.defaultElectrum);
	const [electrum, setElectrum] = useState(emptyElectrum(config));

	// The network mode (umbrel #193): hybrid is the posture a new wallet always
	// had, direct dials with the onion announced when announcing is on, plus a
	// public address once one is entered.
	const [networkMode, setNetworkMode] = useState('hybrid');
	const [publicHost, setPublicHost] = useState('');
	const [announce, setAnnounce] = useState(false);
	const [iroh, setIroh] = useState(false);
	const [irohRelays, setIrohRelays] = useState('');
	const announced = announce && (usesOnion(networkMode) || (usesPublic(networkMode) && !!publicHost.trim()));
	const [onchainOnly, setOnchainOnly] = useState(false);
	// Channel backup defaults to seed only until peer-storage restore is
	// reachable end to end; the choice is there for anyone opting in now.
	const [recoveryMode, setRecoveryMode] = useState('off');
	// The one-time answer a peer-storage import asks for: is the previous
	// device stopped? With it the daemon applies the newest checkpoint its
	// peers return by itself (beignet #690). Import only: a fresh wallet has
	// nothing anywhere to restore.
	const [recoveryAutoApply, setRecoveryAutoApply] = useState(false);
	// Serve the reference guardian to other beignet nodes at this wallet's
	// Lightning address (beignet #699). Off by default: it is an obligation
	// to stay online for whoever pins this node.
	const [guardianServe, setGuardianServe] = useState(false);
	const asksGuardianServe = !!config.guardianHostingAvailable && !onchainOnly;
	// Settle offline receives for siblings (FFOR, beignet #729). Off by
	// default: each book locks its whole amount on this wallet's side.
	const [fforBlock, setFforBlock] = useState({ settle: { enabled: false }, witness: { enabled: false }, issuer: { enabled: false } });
	const asksFfor = !!config.fforAvailable && !onchainOnly;
	const [busy, setBusy] = useState(false);
	// The manager refuses a server on another chain than the wallet (even the
	// app default, against the network chosen here); the refusal is shown
	// under the fields with a way through. It is filed under the server and
	// network it was for and shown only while the form still says those, so
	// a refusal that lands after an edit cannot wave the new server through.
	const [chainError, setChainError] = useState(null);
	const electrumKey = chainKey(custom ? electrum : null, network);
	const guardiansConfigured = (config.recoveryGuardians || []).length === 3;
	const asksAutoApply =
		tab === 'import' && !onchainOnly && recoveryMode === 'peer-storage' && !!config.recoveryAutoApplyAvailable;
	// Both of these live under Advanced, which may be collapsed, so the button
	// says why it is disabled rather than leaving the reason out of sight.
	const blocked = onchainOnly
		? null
		: !lfbwComplete(lfbw)
		? 'Lightning-first needs a primary node. Choose one under Advanced.'
		: networkMode === 'clearnet' && !publicHost.trim()
		? 'Clearnet needs a public address. Enter one under Advanced.'
		: null;

	const submit = async (allow = false) => {
		const asked = electrumKey;
		setBusy(true);
		try {
			const elec = custom ? electrumBody(electrum) : undefined;
			const override = allow ? { allowChainMismatch: true } : {};
			if (tab === 'create') {
				const r = await manager.createWallet({
					name,
					network,
					wordCount,
					electrum: elec,
					...override,
					networkMode,
					...(config.irohAvailable ? { iroh: irohBody(iroh && !onchainOnly, irohRelays) } : {}),
					publicHost,
					announce,
					onchainOnly,
					recoveryMode: onchainOnly ? 'off' : recoveryMode,
					...(asksGuardianServe ? { guardianServe } : {}),
					...(asksFfor ? { ffor: fforBlock } : {}),
					...(config.lfbwAvailable && !onchainOnly ? { lfbw: lfbwBody(lfbw) } : {})
				});
				onSeed({ name: r.record.name, mnemonic: r.mnemonic, wallet: r.record });
			} else {
				const r = await manager.importWallet({
					name,
					network,
					mnemonic,
					electrum: elec,
					...override,
					networkMode,
					...(config.irohAvailable ? { iroh: irohBody(iroh && !onchainOnly, irohRelays) } : {}),
					publicHost,
					announce,
					onchainOnly,
					recoveryMode: onchainOnly ? 'off' : recoveryMode,
					...(asksAutoApply ? { recoveryAutoApply } : {}),
					...(asksGuardianServe ? { guardianServe } : {}),
					...(asksFfor ? { ffor: fforBlock } : {}),
					...(config.lfbwAvailable && !onchainOnly ? { lfbw: lfbwBody(lfbw) } : {})
				});
				toast('Wallet imported. It will sync in the background.', 'success');
				// A guardian-mode import may land in the restore hold (the
				// guardians already hold this seed's channels); the wallet page
				// is where that is answered, so go there.
				if (!onchainOnly && (recoveryMode === 'async-remote' || recoveryMode === 'quorum') && r?.record?.id) {
					setName('');
					setMnemonic('');
					onDone();
					onOpen(r.record);
					return;
				}
			}
			setName('');
			setMnemonic('');
			setLfbw({ ...EMPTY_LFBW });
			onDone();
			if (tab === 'import') onImported?.();
		} catch (e) {
			if (e.code === 'ELECTRUM_WRONG_CHAIN') setChainError({ key: asked, error: e });
			else toast(e.message, 'error');
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="new-wallet">
			<Segmented
				id="new-wallet"
				value={tab}
				onChange={setTab}
				options={[
					['create', 'Create wallet'],
					['import', 'Import wallet']
				]}
			/>

			<div className="row">
				<Field label="Name">
					<input value={name} placeholder="My wallet" onChange={(e) => setName(e.target.value)} />
				</Field>
				<Field label="Network">
					<select value={network} onChange={(e) => setNetwork(e.target.value)}>
						{config.supportedNetworks.map((n) => (
							<option key={n} value={n}>
								{n}
							</option>
						))}
					</select>
				</Field>
				{tab === 'create' && (
					<Field label="Seed length">
						<select value={wordCount} onChange={(e) => setWordCount(parseInt(e.target.value, 10))}>
							<option value={24}>24 words</option>
							<option value={12}>12 words</option>
						</select>
					</Field>
				)}
			</div>

			{tab === 'import' && (
				<Field label="Recovery phrase">
					<textarea
						rows={3}
						value={mnemonic}
						placeholder="Enter your 12 or 24 word seed phrase"
						onChange={(e) => setMnemonic(e.target.value)}
					/>
				</Field>
			)}

			<label className="checkbox field" style={{ marginTop: 4 }}>
				<input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} />
				{config.defaultElectrum ? 'Use a different Electrum server for this wallet' : 'Electrum server'}
			</label>
			{!config.defaultElectrum && !custom && (
				<div className="info-note">No default Electrum server set. Choose one here or in Settings.</div>
			)}
			{custom && (
				<ElectrumFields
					presets={config.electrumPresets}
					publicServers={config.electrumPublicServers}
					value={electrum}
					onChange={setElectrum}
					verifyAvailable={!!config.electrumTlsVerifyAvailable}
					network={network}
				/>
			)}
			<ChainMismatchNote error={chainError && chainError.key === electrumKey ? chainError.error : null} busy={busy} onProceed={() => submit(true)} />

			<label className="checkbox field">
				<input
					type="checkbox"
					checked={onchainOnly}
					onChange={(e) => setOnchainOnly(e.target.checked)}
				/>
				On-chain only (no Lightning)
				<Help>
					A plain Bitcoin wallet: addresses, transactions and coins, with the Lightning apparatus
					put away and no Lightning listener running. The same seed backs both modes, so Lightning
					can be switched on later from the wallet's Edit dialog without touching the seed.
					{tab === 'import'
						? " Importing reads the seed's history off the chain itself, reaching back to before this wallet existed, as far as the standard address scan finds use."
						: ''}
				</Help>
			</label>

			{/* Lightning only, and most wallets want the defaults. A native
			    disclosure keeps its children mounted while collapsed, so the
			    fields' own local state (the FFOR limits toggle) survives it. */}
			{!onchainOnly && (
				<details className="field" data-testid="new-wallet-advanced">
					<summary>Advanced</summary>
					{config.recoveryAvailable && (
						<RecoveryModeField
							value={recoveryMode}
							onChange={setRecoveryMode}
							guardiansConfigured={guardiansConfigured}
							settingsGuardians={config.recoveryGuardians || []}
							importing={tab === 'import'}
						/>
					)}
					{asksAutoApply && <RecoveryAutoApplyField value={recoveryAutoApply} onChange={setRecoveryAutoApply} />}

					{asksGuardianServe && <GuardianServeField value={guardianServe} onChange={setGuardianServe} announced={announced} />}
					{asksFfor && <FforSettleField value={fforBlock} onChange={setFforBlock} />}

					{config.lfbwAvailable && (
						<LfbwFields value={lfbw} onChange={setLfbw} candidates={primaryCandidates(wallets, { network })} />
					)}

					<NetworkModeField
						mode={networkMode}
						onMode={setNetworkMode}
						publicHost={publicHost}
						onPublicHost={setPublicHost}
						announce={announce}
						onAnnounce={setAnnounce}
						torAvailable={!!config.torAvailable}
						torProxyScopeAvailable={config.torProxyScopeAvailable !== false}
						irohAvailable={!!config.irohAvailable}
						iroh={iroh}
						onIroh={setIroh}
						irohRelays={irohRelays}
						onIrohRelays={setIrohRelays}
					/>
				</details>
			)}

			{blocked && (
				<div className="field-hint" data-testid="new-wallet-blocked" style={{ marginBottom: 10 }}>
					{blocked}
				</div>
			)}
			<Button variant="primary" className="lg" busy={busy} onClick={() => submit()} disabled={!!blocked}>
				{tab === 'create' ? 'Create wallet' : 'Import wallet'}
			</Button>
		</div>
	);
}

function SeedStep({ mnemonic, onDone }) {
	const toast = useToast();
	return (
		<>
			<div className="error-note">
				Write these words down in order and keep them offline. Anyone with this phrase can spend
				your funds. You can show it again later from Edit on the wallet's page.
			</div>
			<SeedWords mnemonic={mnemonic} />
			<div className="center-actions">
				<Button variant="primary" onClick={onDone}>
					I have saved it
				</Button>
				<Button
					onClick={async () => {
						const ok = await copy(mnemonic);
						toast(ok ? 'Seed copied' : 'Copy failed', ok ? 'info' : 'error');
					}}
				>
					Copy phrase
				</Button>
			</div>
		</>
	);
}

/**
 * A wallet whose assets the last box backup was written without, said in the
 * list the way its other standing conditions are: one quiet line, with what
 * to do about it. Settings names the same wallets beside the backup buttons.
 */
/**
 * The bitcoin on a wallet's side of its asset channels. It is in neither
 * balance the row totals, so it is said on a quiet line of its own and
 * added to nothing, with when it comes home: the list has no help to say
 * it in. `balance` is the daemon's GET /balance, or nothing for a wallet
 * that was not asked.
 */
export function AssetChannelBitcoinLine({ wallet, balance }) {
	const lines = assetChannelBitcoin(balance);
	if (!lines) return null;
	return (
		<div className="wallet-meta" data-testid={`wallet-asset-channel-sats-${wallet.id}`}>
			{lines.map((line) => `+ ${fmtSats(line.sats)} ${line.words}${line.home ? `, ${line.home}` : ''}`).join(' · ')}
		</div>
	);
}

export function AssetsBackupLine({ wallet }) {
	const gap = assetsNotArchived(wallet);
	if (!gap) return null;
	return (
		<div className="wallet-meta" data-testid={`wallet-assets-backup-${wallet.id}`}>
			{gap.text}
		</div>
	);
}

export function DeleteModal({ wallet, origin, onClose, onDeleted }) {
	const toast = useToast();
	const [purge, setPurge] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refused, setRefused] = useState(null);
	const dependents = refused?.dependents || wallet.lfbwDependents || [];
	// A wallet that holds assets loses more than its coins' keys: the phrase
	// does not bring assets back, so whether a backup has them is said here.
	const assetsNote = deleteAssetsNote(wallet);
	return (
		<Modal title={`Delete "${wallet.name}"`} onClose={onClose} origin={origin}>
			<div className="error-note">
				Deleting removes this wallet from Beignet. If you also erase its data and have not backed
				up the seed, any funds will be lost permanently.
			</div>
			{assetsNote && (
				<div className={assetsNote.safe ? 'info-note' : 'error-note'} data-testid="delete-assets-note">
					{assetsNote.text}
				</div>
			)}
			{dependents.length > 0 && (
				<div className="error-note" role="alert">
					This wallet is the primary node of {dependents.map((d) => `"${d.name}"`).join(', ')}: their
					home channel, inbound capacity and deposits all run through it. Change their primary node
					or delete them first.
				</div>
			)}
			<label className="checkbox field">
				<input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
				Also erase wallet data (seed, database) from disk
			</label>
			<div className="center-actions">
				<Button
					variant="danger"
					busy={busy}
					onClick={async () => {
						setBusy(true);
						try {
							await manager.deleteWallet(wallet.id, purge);
							onDeleted();
						} catch (e) {
							if (e.code === 'PRIMARY_IN_USE') setRefused(e.details || { dependents: [] });
							toast(e.message, 'error');
							setBusy(false);
						}
					}}
					disabled={dependents.length > 0}
				>
					Delete wallet
				</Button>
				<Button onClick={onClose}>Cancel</Button>
			</div>
		</Modal>
	);
}
