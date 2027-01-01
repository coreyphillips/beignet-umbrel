import { useEffect, useRef, useState } from 'react';
import { manager } from '../api.js';
import { Back, Row, Unread } from './AssetExchangeStock.jsx';
import { Button, CopyText, DetailRow, ErrorNote, Field } from './ui.jsx';
import { sats, sendingLines } from '../lib/asset-exchange.js';

/** A look holds the bitcoin of the exchange, so it is taken back when its reader leaves, unless it was pressed. */
function useTakenBack(id, sending) {
	const pressed = useRef(false);
	const left = useRef(false);
	const stands = useRef(null);
	stands.current = sending?.status === 'review' ? sending.requestId : null;
	const takeBack = (requestId) => {
		// Nobody is there any more to read what it answers. The app itself takes back what is ten minutes old.
		if (requestId && !pressed.current) void manager.cancelAssetExchangeSending(id, requestId).catch(() => {});
	};
	useEffect(() => {
		const leave = () => takeBack(stands.current);
		left.current = false;
		window.addEventListener('pagehide', leave);
		return () => {
			left.current = true;
			window.removeEventListener('pagehide', leave);
			// In development React takes a view away and puts it back in one go.
			queueMicrotask(() => left.current && leave());
		};
	}, []);
	return {
		/** Of a look whose answer comes after that. */
		looked: (next) => {
			if (left.current && next.sending?.status === 'review') takeBack(next.sending.requestId);
			return next;
		},
		/** One that the app refused stands there again. After a lost answer it may be on its way. */
		pressing: (ask) => {
			pressed.current = true;
			return ask().catch((refusal) => {
				pressed.current = !refusal.status;
				throw refusal;
			});
		}
	};
}

/** All bitcoin that may go, in one payment: an address, then what arrives, what it costs and what stays, then the press. */
export function SendBitcoin({ id, state: { sending }, busy, error, act, onBack }) {
	const { looked, pressing } = useTakenBack(id, sending);
	const [typed, setTyped] = useState(sending?.status === 'review' ? sending.address : '');
	const { status, requestId, address, amountSats, feeSats, satsPerVbyte, txid, stays, warning } = sending ?? {};
	const note = (line, kind = 'info-note') => <div className={kind}>{line}</div>;
	if (status === 'unread') return <Unread onBack={onBack} />;
	if (status === 'review') {
		return (
			<>
				<div className="detail">
					<DetailRow label="Arrives">{sats(amountSats)}</DetailRow>
					<DetailRow label="At">
						<span className="mono">{address}</span>
					</DetailRow>
					{/* The engine says what the signed payment came to, which is no whole number. */}
					<DetailRow label="Network fee">{`${sats(feeSats)} (${Number(satsPerVbyte.toFixed(1))} sat/vB)`}</DetailRow>
					<Row label="Stays" lines={stays.length ? stays : ['No free bitcoin stays in it.']} short={[]} />
				</div>
				{warning && note(warning, 'error-note')}
				{note('While this stands here, the exchange cannot use this bitcoin, for ten minutes at most.')}
				<ErrorNote error={error} />
				<div className="center-actions">
					<Button variant="primary" busy={busy === 'send'} disabled={!!busy} onClick={() => act('send', () => pressing(() => manager.confirmAssetExchangeSending(id, requestId)))}>
						Send it
					</Button>
					<Button busy={busy === 'take-back'} disabled={!!busy} onClick={() => act('take-back', () => manager.cancelAssetExchangeSending(id, requestId))}>
						Back
					</Button>
				</div>
			</>
		);
	}
	const last = status && (
		<>
			{note(sendingLines(sending))}
			<div className="detail">
				<DetailRow label="At">
					<span className="mono">{address}</span>
				</DetailRow>
				<DetailRow label="Transaction">
					<CopyText value={txid} />
				</DetailRow>
			</div>
		</>
	);
	if (status === 'sent' || status === 'waiting') {
		return (
			<>
				{last}
				<ErrorNote error={error} />
				<Back onBack={onBack} />
			</>
		);
	}
	return (
		<>
			{last}
			{note('All bitcoin that is free goes out, in one payment. Before anything is sent you see what arrives, what it costs and what stays.')}
			<Field label="Bitcoin address">
				<input className="mono" value={typed} autoComplete="off" spellCheck={false} data-testid="exchange-out-address" onChange={(e) => setTyped(e.target.value)} />
			</Field>
			<ErrorNote error={error} />
			<div className="center-actions">
				<Button variant="primary" busy={busy === 'look'} disabled={!!busy || !typed.trim()} onClick={() => act('look', () => manager.lookAtAssetExchangeSending(id, typed.trim()).then(looked))}>
					Look at it
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}
