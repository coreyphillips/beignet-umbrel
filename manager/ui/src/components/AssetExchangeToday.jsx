import { useState } from 'react';
import { manager } from '../api.js';
import { useAsked } from './AssetExchangeStock.jsx';
import { Button, DetailRow, ErrorNote, Skeleton } from './ui.jsx';
import { assetName } from '../lib/asset-exchange.js';
import { STOP_ALL, STOP_SELLING, closeLines, offerLines, pressLabel, priceLine, raiseLine, roomLine, said, todayLines, tradingLine, walletLine, when } from '../lib/asset-offer.js';
import { shortId } from '../lib/format.js';

const WHOLE = { style: { flexBasis: '100%' } };
const FINE = new Set(['trades', 'buys', 'no-units', 'none']);

/**
 * Whether it trades, and the two ways to stop it, which stand there in every
 * state and wait for nothing else that was pressed.
 */
export function Trading({ state, old, busy, halting, onStop, onStart, onSelling }) {
	const { ready, trading, offer } = state;
	const line = old && trading ? 'The app does not answer, so whether it trades is not known.' : tradingLine(state);
	if (!line) return null;
	const { state: now } = trading;
	const stopped = now === 'stopped';
	const starting = busy === 'start-trading';
	const counts = !!offer?.counts;
	return (
		<>
			<div role="status" className={!old && ready && FINE.has(now) && !trading.unwritten ? 'info-note' : 'error-note'} data-testid="exchange-trading">
				{line}
			</div>
			{(offer || stopped || now === 'stopping') && (
				<div style={{ marginBottom: 14 }}>
					<div className="center-actions" style={{ marginBottom: 8 }}>
						{(!stopped || starting) && (
							<Button variant="danger" busy={halting.all} onClick={onStop}>
								Stop everything
							</Button>
						)}
						{(stopped || now === 'stopping') && ready && (
							<Button variant={stopped ? 'primary' : 'ghost'} busy={starting} disabled={!!busy} onClick={onStart}>
								Start again
							</Button>
						)}
						{counts && offer.selling && (
							<Button busy={halting.sales} onClick={() => onSelling(false)}>
								Stop selling
							</Button>
						)}
						{counts && !offer.selling && ready && (
							<Button busy={busy === 'sell'} disabled={!!busy} onClick={() => onSelling(true)}>
								Sell again
							</Button>
						)}
					</div>
					{!stopped && <div className="field-hint">Stop everything: {STOP_ALL}</div>}
					{counts && offer.selling && <div className="field-hint">Stop selling: {STOP_SELLING(assetName(offer))}</div>}
				</div>
			)}
		</>
	);
}

/** One warning with what ends it. A raise of the most a day says here what it can cost. */
function Warning({ one, busy, onView, onRaise }) {
	const { code, message, press, raise } = one;
	const label = pressLabel(one);
	return (
		<div className="error-note" data-code={code}>
			<div>
				<div>{said(message)}</div>
				{press === 'raise' && <div style={{ marginTop: 6 }}>{raiseLine(raise)}</div>}
				{label && (
					<div style={{ marginTop: 8 }}>
						<Button className="sm" busy={press === 'raise' && busy === 'raise'} disabled={!!busy} onClick={() => (press === 'raise' ? onRaise(raise) : onView(press === 'channel' ? 'open' : press))}>
							{label}
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}

/** What keeps a wallet from coming back, first, and whatever has no row of its own. */
export function Warnings({ list, ...acts }) {
	return list.map((one) => <Warning key={one.message} one={one} {...acts} />);
}

/** A row of the list: how it stands, and what can be pressed. */
function Row({ label, lines, warnings = [], children, ...acts }) {
	return (
		<DetailRow label={label}>
			{lines.map((line, i) => (
				<div key={i} {...WHOLE}>
					{line}
				</div>
			))}
			{warnings.length > 0 && (
				<div {...WHOLE}>
					<Warnings list={warnings} {...acts} />
				</div>
			)}
			{children}
		</DetailRow>
	);
}

/** What it offers. Without an offer it is one of the things to do. */
export function OfferRow({ state: { offer }, warnings, primary = false, ...acts }) {
	return (
		<Row label="Offer" lines={offer ? offerLines(offer) : ['There is none yet, so nothing is traded.']} warnings={warnings} {...acts}>
			<Button className="sm" variant={primary ? 'primary' : 'ghost'} disabled={!!acts.busy} onClick={() => acts.onView('offer')}>
				{offer ? 'Change the offer' : 'Make an offer'}
			</Button>
		</Row>
	);
}

/** The price that it trades by, and what it has traded today. */
export function TradeRows({ state: { offer, price, today }, warnings, ...acts }) {
	if (!offer?.counts) return null;
	return (
		<>
			{price?.market && (
				<Row label="Price of bitcoin" lines={[priceLine(price)]}>
					<Button className="sm" disabled={!!acts.busy} onClick={() => acts.onView('price')}>
						{price.typed ? 'Change the price' : 'Type a price'}
					</Button>
				</Row>
			)}
			<Row label="Today" lines={todayLines(today, offer)} warnings={warnings} {...acts} />
		</>
	);
}

/** Who is behind it, with what, and what a channel means for the owner. That stands there before the first wallet comes. */
export function Wallets({ wallets, limits, busy, onView }) {
	return (
		<>
			{!wallets && <div {...WHOLE}>The wallets behind it cannot be read now.</div>}
			{wallets?.length === 0 && <div {...WHOLE}>No wallet is behind it now.</div>}
			{wallets?.map(({ nodeId, name, named, connected, channel, seenAt, channels }) => (
				<div key={nodeId} {...WHOLE} data-testid="exchange-wallet">
					{name && `${name} `}
					<span className="mono" title={nodeId}>
						{shortId(nodeId)}
					</span>{' '}
					<span className="wallet-meta">
						{connected ? 'connected' : seenAt ? `last seen ${when(seenAt)}` : 'not connected'}
						{!channel && ', without a channel'}
					</span>
					{channels.map((one) => (
						<div key={one.channelId}>
							<div>{walletLine(one)}</div>
							{named && roomLine(one, limits) && <div>{roomLine(one, limits)}</div>}
							<Button className="sm" disabled={!!busy} onClick={() => onView('wallet', one.channelId)}>
								{one.closing ? 'What it waits for' : 'Close this channel'}
							</Button>
						</div>
					))}
					{channel && named === false && (
						<div>
							It is not on your list, so it cannot change to an asset. It can still pay, be paid and change back.{' '}
							<Button className="sm" disabled={!!busy} onClick={() => onView('named', nodeId)}>
								Add it to the list
							</Button>
						</div>
					)}
				</div>
			))}
			<div className="field-hint">
				The channel of a wallet is money that it holds together with this exchange. Until every one is closed, you cannot
				turn off or remove this exchange.
			</div>
		</>
	);
}

/** The end of one wallet's channel: together with it, or by force on a view of its own, with a box to tick before the press. What the exchange cannot do is not offered. */
export function CloseWallet({ id, given: channelId, busy, error, act, onBack }) {
	const [forced, setForced] = useState(false);
	const [sure, setSure] = useState(false);
	const { answer, error: none } = useAsked(() => manager.assetExchangeWalletClosing(id, channelId), [id, channelId, error], true);
	const byForce = forced && answer?.force.can !== false;
	const lines = answer && closeLines(answer);
	const close = (by) => {
		const { holdsSats, units, feeSats } = answer[by];
		return act('close', () => manager.closeAssetExchangeWalletChannel(id, channelId, { by, holdsSats, units, feeSats, ...(by === 'force' && { sure }) }), onBack);
	};
	return (
		<>
			{!answer && !none && <Skeleton height={90} />}
			{answer && (
				<div className="field-hint" style={{ marginBottom: 14 }}>
					The channel with <span className="mono">{shortId(answer.nodeId)}</span>
				</div>
			)}
			{lines && (byForce ? lines.force : lines.together).map((line) => (
				<div key={line} className={byForce || !answer.together.can ? 'error-note' : 'info-note'}>
					{line}
				</div>
			))}
			{answer && byForce && (
				<label className="checkbox field">
					<input type="checkbox" checked={sure} data-testid="close-sure" onChange={(e) => setSure(e.target.checked)} />
					Close this channel by force. I know that nothing takes that back.
				</label>
			)}
			<ErrorNote error={error ?? none} />
			<div className="center-actions">
				{answer && !byForce && !answer.closing && (
					<Button variant="primary" busy={busy === 'close'} disabled={!!busy || !answer.together.can} onClick={() => close('together')}>
						Close it together
					</Button>
				)}
				{answer && !byForce && answer.force.can && (
					<Button disabled={!!busy} onClick={() => setForced(true)}>
						By force instead
					</Button>
				)}
				{answer && byForce && (
					<Button variant="danger" busy={busy === 'close'} disabled={!!busy || !sure} onClick={() => close('force')}>
						Close by force
					</Button>
				)}
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}
