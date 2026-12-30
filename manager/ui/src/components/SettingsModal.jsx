import { useEffect, useState } from 'react';
import { manager } from '../api.js';
import { useToast } from './Toast.jsx';
import { Button, Field, Modal } from './ui.jsx';
import Sections, { Section } from './Sections.jsx';
import ElectrumFields, { electrumBody } from './ElectrumFields.jsx';
import { ChainMismatchNote, chainKey } from './ElectrumStatus.jsx';
import BackupStatus from './BackupStatus.jsx';
import PriceSourcesModal from './PriceSourcesModal.jsx';
import AssetExchangeModal from './AssetExchangeModal.jsx';
import WallpaperPicker from './WallpaperPicker.jsx';
import { guardianEntryLabel, isNodeUri } from '../lib/recovery.js';
import { openBackup } from '../lib/backup.js';
import { namesOf } from '../lib/price-sources.js';
import { settingsRows } from '../lib/asset-exchange.js';

/** What new wallets start out with, the guardians they share, and the backup of all of them. */
export default function SettingsModal({ config, onClose, onSaved }) {
	const toast = useToast();
	const [network, setNetwork] = useState(config.defaultNetwork);
	const [electrum, setElectrum] = useState(
		config.defaultElectrum || { host: '', port: 50001, tls: false }
	);
	// Three guardian slots, shown as three inputs; blank ones are dropped
	// before the save. A partial list saves as it stands: a set is often
	// collected one server at a time, and the all-three rule only has to
	// hold when a wallet turns a guardian mode on.
	const [guardians, setGuardians] = useState(() => {
		const list = (config.recoveryGuardians || []).slice(0, 3);
		while (list.length < 3) list.push('');
		return list;
	});
	const [busy, setBusy] = useState(false);
	// Where the button of the price test was pressed, while its dialog is open.
	const [priceTest, setPriceTest] = useState(null);
	// The asset exchange whose dialog is open, and the rows of its section, read again when that dialog closes.
	const [exchange, setExchange] = useState(null);
	const [exchangeRows, setExchangeRows] = useState([]);
	useEffect(() => {
		if (exchange) return undefined;
		let alive = true;
		const say = (answer) => alive && setExchangeRows(settingsRows(answer, config.defaultNetwork));
		manager.assetExchanges().then(say, (error) => say({ error }));
		return () => {
			alive = false;
		};
	}, [exchange, config.defaultNetwork]);
	// The default server is held to the default network by the manager; a
	// refusal sits under the fields with a way through. It is filed under the
	// server and network it was for and shown only while the dialog still
	// says those, so a late refusal cannot wave a changed server through.
	const [chainError, setChainError] = useState(null);
	const electrumKey = chainKey(electrum.host.trim() ? electrum : null, network);
	// A slot may hold a beignet node's Lightning URI rather than a finished
	// entry (beignet #699): the daemon asks that node's guardian for its id
	// and hands back the entry. Resolving happens on the Resolve button or
	// on save, so pasting a node URI and saving just works.
	const [resolving, setResolving] = useState(null);
	// The wallets on this Umbrel that serve as guardians, offered as one-click
	// candidates. A sibling on the same box protects against nothing this box
	// can suffer, so the note says to pair with other Umbrels for the rest.
	const [candidates, setCandidates] = useState([]);
	const [pick, setPick] = useState('');
	const hosting = !!config.recoveryAvailable && !!config.guardianHostingAvailable;
	useEffect(() => {
		if (!hosting) return undefined;
		let alive = true;
		manager
			.guardianCandidates()
			.then((list) => alive && setCandidates(list || []))
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [hosting]);

	// The backup section says where every wallet stands against the last
	// archive, so it reads the wallet list itself. A backup written from here
	// opens over this dialog and announces the new config when it is done;
	// both are read again then, so the status updates in place.
	const [wallets, setWallets] = useState(null);
	const [lastBackupAt, setLastBackupAt] = useState(config.lastBackupAt || null);
	useEffect(() => {
		let alive = true;
		const load = () =>
			manager
				.listWallets()
				.then((list) => alive && setWallets(list || []))
				.catch(() => alive && setWallets([]));
		load();
		const onConfig = (e) => {
			setLastBackupAt(e.detail?.lastBackupAt || null);
			load();
		};
		window.addEventListener('beignet:config', onConfig);
		return () => {
			alive = false;
			window.removeEventListener('beignet:config', onConfig);
		};
	}, []);

	const resolveSlot = async (i, uri) => {
		setResolving(i);
		try {
			const r = await manager.resolveGuardian(uri);
			setGuardians((prev) => prev.map((x, j) => (j === i ? r.entry : x)));
			return r.entry;
		} finally {
			setResolving(null);
		}
	};

	const addCandidate = async (id) => {
		const c = candidates.find((x) => x.id === id);
		setPick('');
		if (!c) return;
		const slot = guardians.findIndex((g) => !g.trim());
		if (slot < 0) {
			toast('All three guardian slots are filled. Clear one first.', 'error');
			return;
		}
		try {

			await resolveSlot(slot, c.onionUri || c.publicUri || c.localUri);
		} catch (e) {
			toast(e.message, 'error');
		}
	};

	const save = async (allow = false) => {
		const asked = electrumKey;
		setBusy(true);
		try {
			const patch = { defaultNetwork: network };
			patch.defaultElectrum = electrum.host.trim() ? electrumBody(electrum) : null;
			if (allow) patch.allowChainMismatch = true;
			if (config.recoveryAvailable) {
				const entries = [];
				for (let i = 0; i < guardians.length; i++) {
					const g = guardians[i].trim();
					if (!g) continue;
					entries.push(isNodeUri(g) && hosting ? await resolveSlot(i, g) : g);
				}
				patch.recoveryGuardians = entries;
			}
			await manager.updateSettings(patch);
			const c = await manager.config();
			onSaved(c);
		} catch (e) {
			if (e.code === 'ELECTRUM_WRONG_CHAIN') setChainError({ key: asked, error: e });
			else toast(e.message, 'error');
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
		<Modal
			title="Settings"
			help="Defaults for new wallets (each wallet can override). No full node required, point at any Electrum server, or use a preset if you run Electrs/Fulcrum here."
			onClose={onClose}
			sheet
			foot={
				<>
					<Button variant="primary" busy={busy} onClick={() => save()}>
						Save settings
					</Button>
					<Button onClick={onClose}>Cancel</Button>
				</>
			}
		>
			<Sections>
			<Section
				title="Background"
				help="Changes as you pick, with nothing to save. The choice stays in this browser, like the light and dark theme, and each background has a version for both."
			>
				<WallpaperPicker />
			</Section>
			<Section title="Network">
			<Field label="Default network">
				<select value={network} onChange={(e) => setNetwork(e.target.value)}>
					{config.supportedNetworks.map((n) => (
						<option key={n} value={n}>
							{n}
						</option>
					))}
				</select>
			</Field>
			</Section>
			<Section title="Electrum server" help="The server a new wallet starts out with. With none set, each wallet picks its own.">
			<ElectrumFields
				presets={config.electrumPresets}
				publicServers={config.electrumPublicServers}
				value={electrum}
				onChange={setElectrum}
				verifyAvailable={!!config.electrumTlsVerifyAvailable}
				network={network}
			/>
			<ChainMismatchNote error={chainError && chainError.key === electrumKey ? chainError.error : null} busy={busy} onProceed={() => save(true)} />
			<Button className="sm" onClick={() => setElectrum({ host: '', port: 50001, tls: false })}>
				Clear Electrum default
			</Button>
			</Section>
			{config.recoveryAvailable && (
				<Section
					title="Recovery guardians"
					help={
						<>
							Three guardians that hold an encrypted journal of channel state for wallets using a
							guardian backup mode. Fill in as many as you have and come back for the rest; a wallet
							needs all three before it can use a guardian mode.
							{hosting
								? ' Any beignet node that serves as a guardian counts: paste its Lightning address (<node id>@host:port) and it resolves to an entry. Three independent operators is the point, so pair with other Umbrels; a wallet on this box protects against nothing this box can suffer.'
								: ''}
						</>
					}
				>
					{/* Since beignet 0.13 a running wallet can rotate its set from the
					    Edit dialog; an older engine keeps the set for good. */}
					<div className="field-hint" style={{ marginBottom: 16 }}>
						{config.guardianRotationAvailable
							? 'A wallet keeps the set it registers with until you rotate it from its Edit dialog, so choose guardians you expect to keep.'
							: 'A wallet pins the set it first registers with and cannot move to another set later, so choose guardians you expect to keep.'}
					</div>
					{guardians.map((g, i) => (
						<Field key={i} label={`Guardian ${i + 1}`}>
							<div style={{ display: 'flex', gap: 6 }}>
								<input
									value={g}
									placeholder={
										hosting
											? '<node id>@host:port, or <64-hex pubkey>@https://guardian.example'
											: '<64-hex pubkey>@https://guardian.example'
									}
									spellCheck={false}
									data-testid={`guardian-${i}`}
									onChange={(e) =>
										setGuardians((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
									}
								/>
								{hosting && isNodeUri(g) && (
									<Button
										busy={resolving === i}
										onClick={() => resolveSlot(i, g.trim()).catch((e) => toast(e.message, 'error'))}
									>
										Resolve
									</Button>
								)}
							</div>
							{g.trim() && !isNodeUri(g) && (
								<div className="wallet-meta" style={{ marginTop: 4 }}>
									{guardianEntryLabel(g)}
								</div>
							)}
						</Field>
					))}
					{hosting && candidates.length > 0 && (
						<Field label="Add a wallet from this Umbrel">
							<select value={pick} data-testid="guardian-candidate" onChange={(e) => addCandidate(e.target.value)}>
								<option value="">Choose a wallet that serves as a guardian</option>
								{candidates.map((c) => (
									<option key={c.id} value={c.id} disabled={!c.running}>
										{c.name}

									{c.onionUri || c.publicUri ? '' : ' (no announced address: reachable from this box only)'}
										{c.running ? '' : ' (not running)'}
									</option>
								))}
							</select>
						</Field>
					)}
				</Section>
			)}
			<Section title="Bitcoin price">
				<div className="field-hint">
					Checks whether {namesOf(config.priceSources)} tell this Umbrel what bitcoin costs, over Tor. Nobody is
					asked until you start the test.
				</div>
				<div className="center-actions">
					<Button data-testid="settings-price" onClick={(e) => setPriceTest({ x: e.clientX, y: e.clientY })}>
						Test price sources
					</Button>
				</div>
			</Section>
			{exchangeRows.length > 0 && (
				<Section title="Asset exchange">
					{exchangeRows.map(({ text, press, id, network: on }) => (
						<div key={on || text}>
							<div className="field-hint">{text}</div>
							{press && (
								<div className="center-actions">
									<Button data-testid="settings-exchange" onClick={(e) => setExchange({ id, network: on, origin: { x: e.clientX, y: e.clientY } })}>
										{press}
									</Button>
								</div>
							)}
						</div>
					))}
				</Section>
			)}
			<Section
				title="Backup"
				help={`An encrypted archive of every wallet's recovery phrase, API token and record, with the defaults above. It is what a fresh box needs to become this one${
					exchangeRows.some(({ id }) => id) ? ', but for the asset exchange, which is never in it' : ''
				}.`}
			>
			<BackupStatus wallets={wallets} lastBackupAt={lastBackupAt} />
			{/* Opened over this dialog rather than in place of it, so settings
			    typed but not yet saved are still here afterwards. */}
			<div className="center-actions">
				<Button
					data-testid="settings-backup"
					onClick={(e) => openBackup('export', { x: e.clientX, y: e.clientY })}
				>
					Back up all wallets
				</Button>
				<Button
					data-testid="settings-restore"
					onClick={(e) => openBackup('restore', { x: e.clientX, y: e.clientY })}
				>
					Restore from backup
				</Button>
			</div>
			</Section>
			</Sections>
		</Modal>
		{/* Beside the settings, not in them: a press next to the inner dialog
		    would close both. */}
		{priceTest && (
			<PriceSourcesModal
				names={config.priceSources}
				torAvailable={config.torAvailable}
				origin={priceTest}
				onClose={() => setPriceTest(null)}
			/>
		)}
		{exchange && <AssetExchangeModal {...exchange} config={config} onClose={() => setExchange(null)} />}
		</>
	);
}
