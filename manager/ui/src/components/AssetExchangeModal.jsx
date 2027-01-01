import { useEffect, useRef, useState } from 'react';
import { manager } from '../api.js';
import { useToast } from './Toast.jsx';
import { Button, CopyText, DetailRow, ErrorNote, Field, Modal, QR, SeedWords, Skeleton } from './ui.jsx';
import ElectrumFields, { electrumBody } from './ElectrumFields.jsx';
import { NameWallet, NamedRow } from './AssetExchangeNamed.jsx';
import { Offer, Price } from './AssetExchangeOffer.jsx';
import { SendBitcoin } from './AssetExchangeOut.jsx';
import { Bitcoin, CloseChannel, Even, OpenChannel, StockRows, Units } from './AssetExchangeStock.jsx';
import { CloseWallet, OfferRow, TradeRows, Trading, Wallets, Warnings } from './AssetExchangeToday.jsx';
import { WARNING, isEmpty, stateLine } from '../lib/asset-exchange.js';

const POLL_MS = 3000;
// So long after the last answer, what it said of money counts no more.
const OLD_MS = 60000;
const NOTHING_YET = 'It trades nothing before you have made an offer: which asset, at which price, and how much of it a day.';
const MONEY = { bitcoin: Bitcoin, out: SendBitcoin, units: Units, offer: Offer, price: Price, named: NameWallet, open: OpenChannel, even: Even, close: CloseChannel, wallet: CloseWallet };
// Those of the app's warnings that stand in a row of the list. The others stand above it.
const IN_ROWS = new Set(['offer', 'raise', 'bitcoin', 'units', 'named', 'channel', 'even']);

/** What the app says of the exchange, asked again and again, and of an act what that one answered. */
function useExchange(id) {
	const [state, setState] = useState(null);
	const [fault, setFault] = useState(null);
	// An answer that was asked for before an act came back is older than what the act said, and so is that of an act which was pressed before it.
	const acts = useRef(0);
	const pressed = useRef(0);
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
	/** Called at a press, it gives back what takes the answer to it. */
	const pressing = () => {
		const nth = (pressed.current += 1);
		return (next) => {
			heardAt.current = Date.now();
			setFault(null);
			if (nth < acts.current) return;
			acts.current = nth;
			setState(next);
		};
	};
	return { state, fault, pressing, old: !!fault && Date.now() - heardAt.current > OLD_MS };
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
						It can only be removed when no wallet has a channel with it, its channel to the network is closed, no units and
						less than 1,000 sats are left in it, and what it sent out is confirmed.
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

/** The exchange that is there: how it is, whether it trades, its link, who is behind it, and what can be done with it. */
function Overview({ state, old, busy, halting, error, onStart, onStop, onView, trade }) {
	const { ready, wanted, reason, electrum, offer } = state;
	const lost = reason?.code === 'CANNOT_START_HERE';
	const again = wanted && !ready && !reason.retrying && !lost;
	const warnings = state.warnings ?? [];
	const acts = { busy, onView, onRaise: trade.raise };
	const inRow = (...presses) => warnings.filter(({ press, first }) => !first && presses.includes(press));
	const rows = ready && state.channel && !old;
	const offers = <OfferRow state={state} warnings={inRow('offer')} primary={rows && !offer && !isEmpty(state)} {...acts} />;
	return (
		<>
			<div role="status" className={ready || reason.retrying || !wanted ? 'info-note' : 'error-note'} data-testid="exchange-state">
				{stateLine(state)}
			</div>
			{lost && <Lost>Its words still bring back bitcoin on the chain: remove it, then import them as a new wallet.</Lost>}
			{!lost && <Trading state={state} old={old} busy={busy} halting={halting} onStop={trade.stop} onStart={trade.start} onSelling={trade.selling} />}
			<ErrorNote error={error} />
			<Warnings list={warnings.filter(({ press, first }) => first || !IN_ROWS.has(press))} {...acts} />
			<Link {...state} />
			{rows && isEmpty(state) && (
				<div className="info-note">
					{state.named
						? 'Five things to do, from the top: bitcoin, units, an offer, the wallets it sells to, a channel to the network.'
						: 'Four things to do, from the top: bitcoin, units, an offer, a channel to the network.'}
				</div>
			)}
			{!lost && (
				<div className="detail">
					{rows && offer && <TradeRows state={state} warnings={inRow('raise')} {...acts} />}
					{rows && offer && offers}
					{rows && (
						<StockRows state={state} busy={busy} onView={onView}>
							{!offer && offers}
							{state.named && <NamedRow state={state} busy={busy} onView={onView} onDrop={trade.drop} />}
						</StockRows>
					)}
					{ready && (
						<DetailRow label="Wallets behind it">
							<Wallets {...state} busy={busy} onView={onView} />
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
				{!lost && wanted && (
					<Button busy={busy === 'stop'} disabled={!!busy} onClick={onStop}>
						Turn off
					</Button>
				)}
				{!lost && (!wanted || again) && (
					<Button variant="primary" busy={busy === 'start'} disabled={!!busy} onClick={onStart}>
						{again ? 'Try again' : 'Turn on'}
					</Button>
				)}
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
	const { state, fault, pressing, old } = useExchange(id);
	// Which part of it is shown, and what that is about.
	const [{ view, about }, setView] = useState({ view: 'overview' });
	const [words, setWords] = useState(null);
	const [busy, setBusy] = useState(null);
	// The two stops wait for nothing else that was pressed.
	const [halting, setHalting] = useState({});
	const [error, setError] = useState(null);

	const show = (next, of) => {
		setError(null);
		setWords(null);
		setView({ view: next, about: of });
	};
	const attempt = async (run) => {
		const tell = pressing();
		setError(null);
		try {
			await run(tell);
		} catch (e) {
			// Without a status nobody answered, and it may have been done all the same.
			setError(e.status ? e : new Error('The app did not answer, so it is not known whether that was done. Look again in a moment.'));
		}
	};
	const act = (what, run) => async (...given) => {
		setBusy(what);
		await attempt((tell) => run(tell, ...given));
		setBusy(null);
	};
	const halt = (what, ask) => async () => {
		setHalting((now) => ({ ...now, [what]: true }));
		await attempt(async (tell) => tell(await ask()));
		setHalting((now) => ({ ...now, [what]: false }));
	};
	const make = act('make', async (tell, electrum) => {
		const { exchange } = await manager.makeAssetExchange({ network, electrum });
		tell(exchange);
		setId(exchange.id);
	});
	const change = act('change', async (tell, electrum) => {
		tell(await manager.changeAssetExchange(id, { electrum }));
		show('overview');
	});
	const reveal = act('phrase', async () => setWords((await manager.assetExchangePhrase(id)).mnemonic));
	const saved = act('saved', async (tell) => {
		tell(await manager.assetExchangePhraseSaved(id));
		show('overview');
	});
	const start = act('start', async (tell) => tell(await manager.startAssetExchange(id)));
	const stop = act('stop', async (tell) => tell(await manager.stopAssetExchange(id)));
	const money = (what, ask, then) => act(what, async (tell) => {
		tell(await ask());
		then?.();
	})();
	const trade = {
		stop: halt('all', () => manager.stopAssetExchangeTrading(id)),
		start: () => money('start-trading', () => manager.startAssetExchangeTrading(id)),
		selling: (selling) => (selling ? money('sell', () => manager.assetExchangeSelling(id, true)) : halt('sales', () => manager.assetExchangeSelling(id, false))()),
		drop: (nodeId) => money('drop', () => manager.dropAssetExchangeWallet(id, nodeId)),
		raise: ({ mostSats, units, revision, far }) => money('raise', () => manager.raiseAssetExchangeOffer(id, { mostSats, units, revision, ...(far && { sure: true }) }))
	};
	const remove = act('remove', async (tell, name) => {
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
					<div className="info-note">{NOTHING_YET}</div>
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
		if (Money) return <Money key={about} id={id} state={state} given={about} busy={busy} error={error} act={money} onBack={back} />;
		return <Overview state={state} old={old} busy={busy} halting={halting} error={error} onStart={start} onStop={stop} onView={show} trade={trade} />;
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
