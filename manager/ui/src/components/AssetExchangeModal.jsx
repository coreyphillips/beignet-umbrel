import { useEffect, useRef, useState } from 'react';
import { manager } from '../api.js';
import { useToast } from './Toast.jsx';
import { Button, CopyText, DetailRow, ErrorNote, Field, Modal, QR, SeedWords, Skeleton } from './ui.jsx';
import ElectrumFields, { electrumBody } from './ElectrumFields.jsx';
import { Bitcoin, CloseChannel, Even, OpenChannel, StockRows, Units } from './AssetExchangeStock.jsx';
import { shortId } from '../lib/format.js';
import { WARNING, isEmpty, stateLine } from '../lib/asset-exchange.js';

const POLL_MS = 3000;
// So long after the last answer, what it said of money counts no more.
const OLD_MS = 60000;
const NOT_YET = 'It cannot trade yet: a later version of this app will let you set a price.';
const MONEY = { bitcoin: Bitcoin, units: Units, open: OpenChannel, even: Even, close: CloseChannel };

/** What the app says of the exchange, asked again and again, and of an act what that one answered. */
function useExchange(id) {
	const [state, setState] = useState(null);
	const [fault, setFault] = useState(null);
	// An answer that was asked for before an act came back is older than what the act said.
	const acts = useRef(0);
	const heardAt = useRef(0);
	useEffect(() => {
		if (!id) return undefined;
		let timer;
		let alive = true;
		const ask = async () => {
			const before = acts.current;
			const [next, failed] = await manager.assetExchange(id).then((said) => [said, null], (e) => [null, e]);
			if (!alive) return;
			if (next) heardAt.current = Date.now();
			if (before === acts.current) {
				if (next) setState(next);
				setFault(failed);
			}
			timer = setTimeout(ask, POLL_MS);
		};
		void ask();
		return () => {
			alive = false;
			clearTimeout(timer);
		};
	}, [id]);
	const tell = (next) => {
		acts.current += 1;
		heardAt.current = Date.now();
		setState(next);
		setFault(null);
	};
	return { state, fault, tell, old: !!fault && Date.now() - heardAt.current > OLD_MS };
}

/** A server to type, and what is done with it. */
function Server({ config, network, electrum, busy, wait, error, press, onPress, children }) {
	const [typed, setTyped] = useState(electrum || { host: '', port: 50001, tls: false });
	return (
		<>
			<div className="field-label" style={{ marginBottom: 8 }}>
				Its Electrum server
			</div>
			<ElectrumFields
				presets={config.electrumPresets}
				publicServers={config.electrumPublicServers}
				value={typed}
				onChange={setTyped}
				verifyAvailable={!!config.electrumTlsVerifyAvailable}
				network={network}
			/>
			<ErrorNote error={error} />
			{busy && wait && (
				<div className="field-hint" role="status" style={{ marginBottom: 10 }}>
					{wait}
				</div>
			)}
			<div className="center-actions">
				<Button variant="primary" busy={busy} disabled={!typed.host.trim()} onClick={() => onPress(electrumBody(typed))}>
					{press}
				</Button>
				{children}
			</div>
		</>
	);
}

/** Its words. The app is asked for them only when they are to be seen. */
function Words({ words, pending, busy, error, onShow, onSaved, onBack }) {
	return (
		<>
			{pending && (
				<div className="field-hint" style={{ marginBottom: 14 }}>
					The words of the exchange come first. Its link is shown when you have written them down.
				</div>
			)}
			<div className="error-note">
				Anyone who sees these words can take the bitcoin of this exchange. Show them only where no one can see your
				screen, and never type them into a website or give them to anyone who asks.
			</div>
			<div className="info-note">
				These words bring back the bitcoin of this exchange that is on the chain, and nothing else. Units of an asset
				and money in channels do not come back with them.
			</div>
			{words && <SeedWords mnemonic={words} />}
			<ErrorNote error={error} />
			<div className="center-actions">
				{!words && (
					<Button variant="primary" busy={busy} onClick={onShow}>
						Show the words
					</Button>
				)}
				{words && pending && (
					<Button variant="primary" busy={busy} onClick={onSaved}>
						I have written them down
					</Button>
				)}
				{!pending && <Button onClick={onBack}>Back</Button>}
			</div>
		</>
	);
}

/** What stays lost with one that can never start here again. */
function Lost({ children }) {
	return (
		<div className="error-note">
			Any units in it are gone, and so is any money it has in channels. The wallets behind it have to close their
			channels by force. {children}
		</div>
	);
}

function Removal({ state, lost, busy, error, onRemove, onBack }) {
	const [name, setName] = useState('');
	return (
		<>
			{lost ? (
				<Lost />
			) : (
				<>
					<div className="error-note">
						The wallets behind it can then no longer change, pay or be paid through it, and its link leads to no exchange
						any more.
					</div>
					<div className="info-note">
						It can only be removed when no wallet has a channel with it, its channel to the network is closed, and no units
						and less than 1,000 sats are left in it.
					</div>
				</>
			)}
			<div className="info-note">
				Its files stay on the disk. Its words still bring back bitcoin on the chain: import them as a new wallet. Units of
				an asset never come back with the words.
			</div>
			<Field label={`Type "${state.name}" to remove it`}>
				<input value={name} autoComplete="off" spellCheck={false} data-testid="exchange-name" onChange={(e) => setName(e.target.value)} />
			</Field>
			<ErrorNote error={error} />
			<div className="center-actions">
				<Button variant="danger" busy={busy} disabled={name !== state.name} data-testid="exchange-remove" onClick={() => onRemove(name)}>
					Remove it
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

/** Its link, or why there is none now. */
function Link({ link, linkProblem }) {
	if (!link) return linkProblem ? <div className="info-note">{linkProblem}</div> : null;
	return (
		<div style={{ textAlign: 'center', marginBottom: 14 }}>
			<QR value={link} size={248} fluid title="Link of the asset exchange" />
			<div style={{ margin: '12px 0 6px' }}>
				<CopyText value={link} truncate />
			</div>
			<div className="field-hint">For an asset wallet only. Your everyday wallet keeps its own primary.</div>
			<div className="field-hint">
				The link does not give away this Umbrel's IP address, but the relay behind it, a server that n0 runs, sees it.
			</div>
		</div>
	);
}

/** Who is behind it, and what a channel means for the owner. That stands there before the first wallet comes. */
function Behind({ wallets }) {
	const line = { style: { flexBasis: '100%' } };
	return (
		<>
			{!wallets && <div {...line}>The wallets behind it cannot be read now.</div>}
			{wallets?.length === 0 && <div {...line}>No wallet is behind it yet.</div>}
			{wallets?.map(({ nodeId, connected, channel }) => (
				<div key={nodeId} {...line} data-testid="exchange-wallet">
					<span className="mono" title={nodeId}>
						{shortId(nodeId)}
					</span>{' '}
					<span className="wallet-meta">
						{connected ? 'connected' : 'not connected'}, {channel ? 'with' : 'without'} a channel
					</span>
				</div>
			))}
			<div className="field-hint">
				The channel of a wallet is money that it holds together with this exchange. In this version of the app only the
				wallet can close it. Until it has, you cannot stop or remove this exchange, not even when that wallet is gone for
				good.
			</div>
		</>
	);
}

/** The exchange that is there: how it is, its link, who is behind it, and what can be done with it. */
function Overview({ state, old, busy, error, onStart, onStop, onView }) {
	const { ready, wanted, reason, electrum, warnings } = state;
	const lost = reason?.code === 'CANNOT_START_HERE';
	const again = wanted && !ready && !reason.retrying && !lost;
	return (
		<>
			<div role="status" className={ready || reason.retrying || !wanted ? 'info-note' : 'error-note'} data-testid="exchange-state">
				{stateLine(state)}
			</div>
			{lost && <Lost>Its words still bring back bitcoin on the chain: remove it, then import them as a new wallet.</Lost>}
			<ErrorNote error={error} />
			{!lost && (
				<div className="center-actions" style={{ margin: '0 0 14px' }}>
					{wanted && (
						<Button busy={busy === 'stop'} disabled={!!busy} onClick={onStop}>
							Stop
						</Button>
					)}
					{(!wanted || again) && (
						<Button variant="primary" busy={busy === 'start'} disabled={!!busy} onClick={onStart}>
							{again ? 'Try again' : 'Start'}
						</Button>
					)}
				</div>
			)}
			{warnings?.filter(({ press }) => !press).map(({ code, message }) => (
				<div key={message} className="error-note" data-code={code}>
					{message}
				</div>
			))}
			{!lost && <div className="info-note">{NOT_YET}</div>}
			<Link {...state} />
			{ready && state.channel && !old && isEmpty(state) && (
				<div className="info-note">Three things to do, from the top: bitcoin, units, a channel to the network.</div>
			)}
			{!lost && (
				<div className="detail">
					{ready && state.channel && !old && <StockRows state={state} busy={busy} onView={onView} />}
					{ready && (
						<DetailRow label="Wallets behind it">
							<Behind {...state} />
						</DetailRow>
					)}
					<DetailRow label="Its Electrum server">
						<span className="mono">
							{electrum.host}:{electrum.port}
						</span>
						{electrum.tls && <span className="wallet-meta">TLS</span>}
						<Button className="sm" disabled={!!busy} onClick={() => onView('server')}>
							Change
						</Button>
					</DetailRow>
				</div>
			)}
			<div className="center-actions">
				<Button disabled={!!busy} onClick={() => onView('words')}>
					Show the words
				</Button>
				<Button disabled={!!busy} onClick={() => onView('removal')}>
					Remove
				</Button>
			</div>
		</>
	);
}

/**
 * The asset exchange of one network: made here, its words confirmed before
 * anything else, then its state, its link and the wallets behind it.
 */
export default function AssetExchangeModal({ id: given, network, config, origin, onClose }) {
	const toast = useToast();
	const [id, setId] = useState(given);
	const { state, fault, tell, old } = useExchange(id);
	const [view, setView] = useState('overview');
	const [words, setWords] = useState(null);
	const [busy, setBusy] = useState(null);
	const [error, setError] = useState(null);

	const show = (next) => {
		setError(null);
		setWords(null);
		setView(next);
	};
	const act = (what, run) => async (...given) => {
		setBusy(what);
		setError(null);
		try {
			await run(...given);
		} catch (e) {
			// Without a status nobody answered, and it may have been done all the same.
			setError(e.status ? e : new Error('The app did not answer, so it is not known whether that was done. Look again in a moment.'));
		} finally {
			setBusy(null);
		}
	};
	const make = act('make', async (electrum) => {
		const { exchange } = await manager.makeAssetExchange({ network, electrum });
		tell(exchange);
		setId(exchange.id);
	});
	const change = act('change', async (electrum) => {
		tell(await manager.changeAssetExchange(id, { electrum }));
		show('overview');
	});
	const reveal = act('phrase', async () => setWords((await manager.assetExchangePhrase(id)).mnemonic));
	const saved = act('saved', async () => {
		tell(await manager.assetExchangePhraseSaved(id));
		show('overview');
	});
	const start = act('start', async () => tell(await manager.startAssetExchange(id)));
	const stop = act('stop', async () => tell(await manager.stopAssetExchange(id)));
	const money = (what, ask, then) => act(what, async () => {
		tell(await ask());
		then?.();
	})();
	const remove = act('remove', async (name) => {
		await manager.removeAssetExchange(id, name);
		toast('Asset exchange removed');
		onClose();
	});

	const body = () => {
		const common = { busy: !!busy, error };
		const back = () => show('overview');
		if (!id) {
			return (
				<>
					<div className="info-note">
						It is a wallet of its own on this Umbrel, and your other wallets stay as they are. Asset wallets connect to
						it: wallets that hold an asset, for example a token that stands for dollars. Through it they change bitcoin
						into that asset and back, and pay.
					</div>
					<div className="info-note">
						Wallets reach it over a relay, a server on the internet that the company n0 runs. The relay sees this
						Umbrel's IP address, whatever network mode your wallets are in.
					</div>
					<div className="info-note">{NOT_YET}</div>
					<Server
						{...common}
						wait="It is being made. This can take a minute."
						config={config}
						network={network}
						electrum={config.defaultElectrum}
						press="Make it"
						onPress={make}
					/>
				</>
			);
		}
		if (fault?.code === 'NOT_FOUND') return <div className="info-note">This asset exchange was removed.</div>;
		if (!state) return fault ? null : <Skeleton height={180} />;
		if (state.phrasePending || view === 'words')
			return <Words {...common} words={words} pending={state.phrasePending} onShow={reveal} onSaved={saved} onBack={back} />;
		if (view === 'server')
			return (
				<>
					<div className="info-note">
						With another server the exchange starts again, which can take half a minute. It keeps the one it has until the
						new one has answered and is on {network}.
					</div>
					<Server {...common} config={config} network={network} electrum={state.electrum} press="Use this server" onPress={change}>
						<Button onClick={back}>Back</Button>
					</Server>
				</>
			);
		if (view === 'removal')
			return <Removal {...common} state={state} lost={state.reason?.code === 'CANNOT_START_HERE'} onRemove={remove} onBack={back} />;
		const Money = state.ready && !old ? MONEY[view] : null;
		if (Money) return <Money id={id} state={state} busy={busy} error={error} act={money} onBack={back} />;
		return <Overview state={state} old={old} busy={busy} error={error} onStart={start} onStop={stop} onView={show} />;
	};

	return (
		<Modal title={`Asset exchange (${network})`} onClose={onClose} origin={origin}>
			<div className="error-note" data-testid="exchange-warning">
				{WARNING}
			</div>
			{fault && fault.code !== 'NOT_FOUND' && (
				<div className="error-note" role="alert">
					{fault.status ? fault.message : 'The app does not answer. What stands here can be old.'}
				</div>
			)}
			{body()}
		</Modal>
	);
}
