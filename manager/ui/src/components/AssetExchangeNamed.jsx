import { useState } from 'react';
import { manager } from '../api.js';
import { Row } from './AssetExchangeStock.jsx';
import { Button, ErrorNote, Field } from './ui.jsx';
import { isEmpty } from '../lib/asset-exchange.js';
import { shortId } from '../lib/format.js';

/** The wallets that it sells to. Where it has to be told them, that is one of the things to do. */
export function NamedRow({ state, busy, onView, onDrop }) {
	const { named, warnings } = state;
	const short = (warnings ?? []).filter(({ press }) => press === 'named');
	const empty = isEmpty(state);
	return (
		<Row label="Wallets it sells to" lines={[]} short={short} empty={empty}>
			{named.map(({ nodeId, name }) => (
				<div key={nodeId} style={{ flexBasis: '100%' }} data-testid="exchange-named">
					{name && `${name} `}
					<span className="mono" title={nodeId}>
						{shortId(nodeId)}
					</span>{' '}
					<Button className="sm" disabled={!!busy} onClick={() => onDrop(nodeId)}>
						Take it off the list
					</Button>
				</div>
			))}
			<Button className="sm" variant={short.length && !empty ? 'primary' : 'ghost'} disabled={!!busy} onClick={() => onView('named')}>
				Name a wallet
			</Button>
			{named.length > 0 && <div className="field-hint">One that you take off can no longer change to an asset. It can still pay, be paid and change back.</div>}
		</Row>
	);
}

/** Puts one on the list. `given` is the ID of a wallet that has a channel already. */
export function NameWallet({ id, given = '', busy, error, act, onBack }) {
	const [wallet, setWallet] = useState(given);
	const [name, setName] = useState('');
	return (
		<>
			<div className="info-note">It sells only to the wallets that you name. The wallet's own app shows its ID, with a button to copy it.</div>
			<Field label="The wallet's ID, or its link">
				<input className="mono" value={wallet} autoComplete="off" spellCheck={false} data-testid="named-wallet" onChange={(e) => setWallet(e.target.value)} />
			</Field>
			<Field label="A name for it" hint="Only you see it.">
				<input value={name} autoComplete="off" data-testid="named-name" onChange={(e) => setName(e.target.value)} />
			</Field>
			<ErrorNote error={error} />
			<div className="center-actions">
				<Button variant="primary" busy={busy === 'name'} disabled={!wallet.trim() || !name.trim()} onClick={() => act('name', () => manager.nameAssetExchangeWallet(id, { wallet, name }), onBack)}>
					Add it
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}
