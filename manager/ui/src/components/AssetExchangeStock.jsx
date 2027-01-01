import { useEffect, useState } from 'react';
import { manager } from '../api.js';
import AssetAmountField from './AssetAmountField.jsx';
import { Button, CopyText, DetailRow, ErrorNote, Field, QR, Skeleton } from './ui.jsx';
import { STAYS, assetAmount, assetName, bitcoinLines, channelLines, isEmpty, sats, sendingLines, unitLines } from '../lib/asset-exchange.js';
import { oneAssetLine, readWhole } from '../lib/asset-offer.js';
import { shortId } from '../lib/format.js';

const LEAST_SATS = 100000;
// What the forms begin with: the largest wallet that there can be where the network limits it (limits.js of the server), and a channel for two of them.
const WALLET_SATS = 1000000;
const CHANNEL_SATS = 4000000;
const MOST_WALLETS = 10;
const PRICE_MS = 30000;
const ID = /^[0-9a-f]{64}$/;

/** One row: how it stands, what is short, and what can be pressed. */
export function Row({ label, lines, short, empty, children }) {
	return (
		<DetailRow label={label}>
			{lines.map((line, i) => (
				<div key={i} style={{ flexBasis: '100%' }}>
					{line}
				</div>
			))}
			{short.map(({ code, message }) => (
				<div key={message} className={empty ? 'info-note' : 'error-note'} data-code={code} style={{ flexBasis: '100%', margin: 0 }}>
					{message}
				</div>
			))}
			{children}
		</DetailRow>
	);
}

/** What it holds and what it is short of: bitcoin, units, and its way to the network. `children` stand before the last one. */
export function StockRows({ state: { stock, channel, warnings, limits, sending }, busy, onView, children }) {
	// Those that keep a wallet from coming back stand above everything else.
	const short = (...presses) => (warnings ?? []).filter(({ press, first }) => !first && presses.includes(press));
	const press = (view, label, primary) => (
		<Button className="sm" variant={primary ? 'primary' : 'ghost'} disabled={!!busy} onClick={() => onView(view)}>
			{label}
		</Button>
	);
	const unread = ['It cannot be read now.'];
	const { state, even } = channel;
	const sent = sending?.status === 'confirmed' ? [] : sendingLines(sending);
	// While nothing has come in, nothing is wrong either, and one thing comes first.
	const empty = isEmpty({ stock, channel });
	return (
		<>
			<Row label="Bitcoin" lines={[...(stock ? bitcoinLines(stock.bitcoin) : unread), ...sent]} short={short('bitcoin')} empty={empty}>
				{['sent', 'waiting'].includes(sending?.status) && <CopyText value={sending.txid} truncate />}
				{stock && press('bitcoin', 'Add bitcoin', empty || short('bitcoin').length > 0 || (stock.bitcoin.keeps && !stock.bitcoin.keep))}
				{((stock && stock.bitcoin.freeSats !== 0) || sending) && press('out', 'Send bitcoin out')}
			</Row>
			<Row label="Units" lines={stock ? unitLines(stock, !!limits) : unread} short={short('units')} empty={empty}>
				{stock && press('units', 'Add units', !empty && short('units').length > 0)}
			</Row>
			{children}
			<Row label="Channel to the network" lines={channelLines(channel)} short={short('channel', 'even')} empty={empty}>
				{state === 'none' && press('open', 'Open one', !empty)}
				{even && press('even', 'Even it out', true)}
				{state === 'open' && press('close', 'Close it')}
			</Row>
		</>
	);
}

/** Asks the app for something when it is shown, and again whenever `on` changes. A price is also asked for again once it has stood there for a while. */
export function useAsked(ask, on, price = false) {
	const [said, setSaid] = useState({ answer: null, error: null, at: null });
	const [again, setAgain] = useState(0);
	useEffect(() => {
		let alive = true;
		const show = (next) => {
			if (alive) setSaid({ ...next, at: Date.now() });
		};
		if (ask) ask().then((answer) => show({ answer, error: null }), (error) => show({ answer: null, error }));
		return () => {
			alive = false;
		};
	}, [...on, again]);
	// The dialog draws itself anew every few seconds.
	const late = price && said.at !== null && Date.now() - said.at > PRICE_MS;
	useEffect(() => {
		if (late) setAgain((times) => times + 1);
	}, [late]);
	return said;
}

/** For how many wallets it has to be enough, and then where bitcoin is sent to. */
export function Bitcoin({ id, state, busy, error, act, onBack }) {
	const { stock, warnings } = state;
	const { keep, keeps, freeSats, comingSats } = stock?.bitcoin ?? {};
	const [wallets, setWallets] = useState(String(keep?.wallets ?? 2));
	const [size, setSize] = useState(String(keep?.sats ?? WALLET_SATS));
	const asks = !!keep || keeps === false;
	// After each payment the address is another one.
	const { answer, error: none } = useAsked(asks ? () => manager.assetExchangeBitcoinAddress(id) : null, [id, asks, freeSats, comingSats]);
	const wish = { wallets: readWhole(wallets), sats: readWhole(size) };
	const right = wish.wallets >= 1 && wish.wallets <= MOST_WALLETS && wish.sats >= LEAST_SATS;
	if (!stock) return <Unread onBack={onBack} />;
	return (
		<>
			{keeps && (
				<>
					<Field label={`For how many wallets at a time, up to ${MOST_WALLETS}`}>
						<input value={wallets} inputMode="numeric" data-testid="exchange-wallets" onChange={(e) => setWallets(e.target.value)} />
					</Field>
					<Field
						label="How large the channel of each one is, in sats"
						hint={`From ${sats(LEAST_SATS)}. The exchange keeps its bitcoin in coins of the right size for that. Now and then this costs a network fee out of its own bitcoin.`}
					>
						<input value={size} inputMode="numeric" data-testid="exchange-size" onChange={(e) => setSize(e.target.value)} />
					</Field>
					<div className="center-actions" style={{ marginBottom: 14 }}>
						<Button variant={keep ? 'ghost' : 'primary'} busy={busy === 'wallets'} disabled={!right} onClick={() => act('wallets', () => manager.assetExchangeWallets(id, wish))}>
							Save
						</Button>
					</div>
				</>
			)}
			<ErrorNote error={error ?? none} />
			{asks && (
				<>
					{bitcoinLines(stock.bitcoin).map((line) => (
						<div key={line} className="info-note">
							{line}
						</div>
					))}
					{(warnings ?? []).filter(({ press }) => press === 'bitcoin').map(({ message }) => (
						<div key={message} className="error-note">
							{message}
						</div>
					))}
					{answer && (
						<div style={{ textAlign: 'center', marginBottom: 14 }}>
							<QR value={answer.address} size={200} title="Bitcoin address of the asset exchange" />
							<div style={{ margin: '12px 0 6px' }}>
								<CopyText value={answer.address} />
							</div>
							<div className="field-hint">Send bitcoin to this address once, best in one payment. After that there is a new one here.</div>
						</div>
					)}
				</>
			)}
			<Back onBack={onBack} />
		</>
	);
}

const OTHER = 'other';

/** Addresses for units, one for each piece. */
export function Units({ id, state, busy, error, act, onBack }) {
	const { stock, limits } = state;
	const { answer, error: none } = useAsked(() => manager.assetExchangeAssets(id), [id]);
	const [chosen, setChosen] = useState(null);
	const [typed, setTyped] = useState('');
	const [amount, setAmount] = useState({ text: '', units: null });
	const [count, setCount] = useState(null);
	if (!stock) return <Unread onBack={onBack} />;
	const { units, waiting } = stock;
	const own = answer?.assets ?? [];
	// Those that were asked for here come first, and an asset that a wallet here holds says how much of it there is.
	const known = [...units.filter(({ asked }) => asked), ...own.filter(({ assetId }) => !units.some((one) => one.asked && one.assetId === assetId))];
	const problemOf = (one) => own.find((held) => held.assetId === one.assetId)?.problem ?? null;
	const pick = chosen ?? (known.find((one) => !problemOf(one)) ?? known[0])?.assetId ?? OTHER;
	const assetId = pick === OTHER ? typed.trim().toLowerCase() : pick;
	const asset = known.find((one) => one.assetId === assetId) ?? { assetId, name: null, decimals: null };
	// One for each wallet and one to spare, without those that are there or on their way.
	const lacking = (stock.bitcoin.keep?.wallets ?? 1) + 1 - (asset.pieces?.length ?? 0) - waiting.filter((one) => one.assetId === assetId).length;
	const pieces = count === null ? Math.max(1, lacking) : readWhole(count);
	const inWallets = own.find((one) => one.assetId === assetId);
	const problem = problemOf(asset);
	return (
		<>
			<div className="error-note">Units leave this exchange only when a wallet buys them, and they are gone with this Umbrel's disk.</div>
			{waiting.length > 0 && (
				<div className="info-note">
					Send to each address once. It leaves this list when its units are here. If nobody will pay it, take it off the list, because
					the exchange cannot be removed before that. Units that are sent to it once the exchange is removed are lost.
				</div>
			)}
			{waiting.length > 0 && (
				<div className="detail">
					{waiting.map((one) => (
						<DetailRow key={one.address} label={assetAmount(one.units, units.find((here) => here.assetId === one.assetId) ?? { ...one, name: null, decimals: null })}>
							<CopyText value={one.address} label={shortId(one.address)} />
							<Button className="sm" disabled={!!busy} onClick={() => act('forget', () => manager.forgetAssetExchangeUnitAddress(id, one.address))}>
								Take it off the list
							</Button>
						</DetailRow>
					))}
				</div>
			)}
			{limits && <div className="info-note">{oneAssetLine(limits)} Units of any other would stay in it.</div>}
			<Field label="Asset">
				<select value={pick} data-testid="exchange-asset" onChange={(e) => setChosen(e.target.value)}>
					{known.map((one) => (
						<option key={one.assetId} value={one.assetId}>
							{assetName(one)} ({shortId(one.assetId)})
						</option>
					))}
					<option value={OTHER}>Another one, by its ID</option>
				</select>
			</Field>
			{inWallets && (
				<div className="field-hint" style={{ marginBottom: 14 }}>
					There are {assetAmount(inWallets.units, inWallets)} in {inWallets.wallets.join(', ')}.
				</div>
			)}
			{problem && <div className="error-note">{problem}</div>}
			{pick === OTHER && (
				<Field label="The whole ID of the asset">
					<input className="mono" value={typed} autoComplete="off" spellCheck={false} data-testid="exchange-asset-id" onChange={(e) => setTyped(e.target.value)} />
				</Field>
			)}
			<AssetAmountField
				label="How much goes into each piece"
				asset={{ name: asset.name, decimalDisplay: asset.decimals }}
				value={amount.text}
				onChange={(text, inUnits) => setAmount({ text, units: inUnits })}
				hint={asset.decimals === null ? 'In the smallest unit of the asset, because how many decimal places it has is not known here.' : undefined}
				testId="exchange-units"
			/>
			<Field label="How many pieces" hint="One for each wallet, and one to spare: two wallets cannot use the same piece at the same time. Each gets an address of its own, and their amounts differ a little, which tells them apart.">
				<input value={count ?? String(pieces)} inputMode="numeric" data-testid="exchange-pieces" onChange={(e) => setCount(e.target.value)} />
			</Field>
			<ErrorNote error={error ?? none} />
			<div className="center-actions">
				<Button
					variant="primary"
					busy={busy === 'units'}
					disabled={!ID.test(assetId) || !amount.units || amount.units === '0' || !(pieces >= 1) || !!problem}
					onClick={() => act('units', () => manager.assetExchangeUnitAddresses(id, { assetId, units: amount.units, pieces }))}
				>
					Show the addresses
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

/** Which wallet opens the channel to the network, how large it is, and what that costs. */
export function OpenChannel({ id, state, busy, error, act, onBack }) {
	const keep = state.stock?.bitcoin.keep;
	const [typed, setTyped] = useState(String(keep ? 2 * keep.wallets * keep.sats : CHANNEL_SATS));
	const [chosen, setChosen] = useState(null);
	const size = readWhole(typed);
	const right = size >= LEAST_SATS;
	const { answer, error: none } = useAsked(right ? () => manager.assetExchangeChannelOffers(id, size) : null, [id, right && size, error], true);
	const offers = right && answer?.sats === size ? answer : null;
	const able = offers?.wallets.filter(({ problem }) => !problem) ?? [];
	// Who pays is the one that stood here first or was chosen. When that one no longer can, no other one takes its place by itself.
	const pays = chosen ?? (able.find(({ provider }) => provider) ?? able[0])?.id ?? null;
	useEffect(() => {
		setChosen(pays);
	}, [pays]);
	const one = able.find((wallet) => wallet.id === pays);
	return (
		<>
			<Field label="How large the channel is, in sats" hint={`From ${sats(LEAST_SATS)}. Twice what the wallets behind it have together is a good size.`}>
				<input value={typed} inputMode="numeric" data-testid="exchange-channel-size" onChange={(e) => setTyped(e.target.value)} />
			</Field>
			{right && !offers && !none && <Skeleton height={90} />}
			{offers && (
				<Field label="Which wallet opens it">
					<select value={one?.id ?? ''} disabled={!able.length} data-testid="exchange-channel-wallet" onChange={(e) => setChosen(e.target.value)}>
						{!one && <option value="">{able.length ? 'Choose one' : 'None can'}</option>}
						{able.map((wallet) => (
							<option key={wallet.id} value={wallet.id}>
								{wallet.name}: {sats(wallet.freeSats)} free
							</option>
						))}
					</select>
				</Field>
			)}
			{offers?.wallets.filter(({ problem }) => problem).map((wallet) => (
				<div key={wallet.id} className="field-hint" style={{ marginBottom: 14 }}>
					{wallet.name} cannot. {wallet.problem}
				</div>
			))}
			{one && (
				<>
					<div className="info-note" data-testid="exchange-channel-cost">
						<strong>{one.name}</strong> opens a channel of {sats(size)} with this exchange from its own bitcoin, and pays a network fee of{' '}
						{sats(one.feeSats)} ({one.satsPerVbyte} sat/vB). Once it is open, half of it, {sats(offers.halfSats)}, moves to the exchange, so that
						payments can go both ways. That costs nothing. Everybody can see on the network that these two nodes belong together.
					</div>
					<div className="info-note">
						{one.name} keeps {sats(one.keepsSats)} free.{one.provider && ' It also opens channels for the wallets behind it out of them.'}
					</div>
					<div className="error-note">{STAYS}</div>
				</>
			)}
			<ErrorNote error={error ?? none} />
			<div className="center-actions">
				<Button
					variant="primary"
					busy={busy === 'open'}
					disabled={!one}
					onClick={() => act('open', () => manager.openAssetExchangeChannel(id, { walletId: one.id, sats: size, satsPerVbyte: one.satsPerVbyte, feeSats: one.feeSats }), onBack)}
				>
					Open the channel
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

/** Moves what evens the channel out, from the side that has more. */
export function Even({ id, state: { channel }, busy, error, act, onBack }) {
	// What is pressed is what stood here first, so that it does not change under the finger.
	const [{ even, wallet }] = useState(channel);
	if (!even) return <Unread onBack={onBack} />;
	const [from, to] = even.to === 'exchange' ? [wallet, 'the exchange'] : ['the exchange', wallet];
	return (
		<>
			<div className="info-note">
				{sats(even.sats)} move from {from} to {to} over the channel between them, so that each side has half of it. That costs nothing.
			</div>
			{even.to === 'exchange' ? (
				<div className="error-note">{STAYS}</div>
			) : (
				<div className="info-note">They belong to {wallet} from then on.</div>
			)}
			<ErrorNote error={error} />
			<div className="center-actions">
				<Button variant="primary" busy={busy === 'even'} onClick={() => act('even', () => manager.evenAssetExchangeChannel(id, even), onBack)}>
					Even it out
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

/** Ends the channel together with the wallet. The engine only estimates the fee before the two agree on it. */
export function CloseChannel({ id, state: { channel }, busy, error, act, onBack }) {
	const { answer: quote, error: none } = useAsked(() => manager.assetExchangeChannelClosing(id), [id, error], true);
	const { wallet } = channel;
	const byExchange = quote?.paidBy === 'exchange';
	return (
		<>
			{!quote && !none && <Skeleton height={90} />}
			{quote && (
				<>
					<div className="info-note">
						Closing it costs a network fee of about {sats(quote.feeSats)}, which {byExchange ? 'the exchange' : wallet} pays. {wallet} gets{' '}
						{!byExchange && 'about '}
						{sats(quote.walletSats)} back.
					</div>
					<div className="error-note">
						{byExchange && 'About '}
						{sats(quote.exchangeSats)} go to the exchange. Without this channel the wallets behind it can pay only each other.
					</div>
				</>
			)}
			<ErrorNote error={error ?? none} />
			<div className="center-actions">
				<Button
					variant="danger"
					busy={busy === 'close'}
					disabled={!quote}
					onClick={() => act('close', () => manager.closeAssetExchangeChannel(id, { channelId: quote.channelId, feeSats: quote.feeSats, paidBy: quote.paidBy }), onBack)}
				>
					Close the channel
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

export function Back({ onBack }) {
	return (
		<div className="center-actions">
			<Button onClick={onBack}>Back</Button>
		</div>
	);
}

export function Unread({ onBack }) {
	return (
		<>
			<div className="info-note">That cannot be read now.</div>
			<Back onBack={onBack} />
		</>
	);
}
