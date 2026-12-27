import { useState } from 'react';
import { manager } from '../api.js';
import { Button, DetailRow, ErrorNote, Modal, Skeleton } from './ui.jsx';
import { fmtDuration } from '../lib/format.js';
import { fmtDollars, namesOf, verdict, whyNone } from '../lib/price-sources.js';

/** One exchange's answer: its price, how old it is and how long it took, or what failed. */
function Answer({ price, ageMs, tookMs, error }) {
	if (!price) return <div className="field-hint">{whyNone(error)}</div>;
	const age = ageMs < 1000 ? 'Less than a second' : fmtDuration(ageMs / 1000);
	return (
		<>
			{fmtDollars(price)}
			<div className="field-hint">
				{age} old. Answered in {(tookMs / 1000).toFixed(1)} seconds.
			</div>
		</>
	);
}

/**
 * Whether the exchanges tell this Umbrel the price of bitcoin over Tor. Nobody
 * is asked before the button is pressed, and it says who will be, and what
 * they see, while that can still be decided.
 */
export default function PriceSourcesModal({ names, torAvailable, origin, onClose }) {
	const [result, setResult] = useState(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(null);

	const ask = async () => {
		setBusy(true);
		setError(null);
		setResult(null);
		try {
			setResult(await manager.testPriceSources());
		} catch (e) {
			// Without a status nobody answered, and the browser has words of its own for that.
			setError(e.status ? e : new Error('The app did not answer. Try again in a moment.'));
		} finally {
			setBusy(false);
		}
	};

	const came = result && verdict(result);
	return (
		<Modal title="Test price sources" onClose={onClose} origin={origin}>
			<div className="info-note">
				This asks {namesOf(names)} once what a bitcoin costs in dollars. The question goes through this
				Umbrel&apos;s Tor, so each of them sees a Tor exit, not your home. It says nothing about you, your wallets
				or this app.
			</div>
			{!torAvailable && (
				<div className="error-note">Tor is not available on this Umbrel, and they are never asked without it.</div>
			)}
			{busy &&
				names.map((name) => (
					<DetailRow key={name} label={name}>
						<Skeleton height={18} width={120} />
					</DetailRow>
				))}
			{result &&
				result.sources.map((s) => (
					<DetailRow key={s.id} label={s.name}>
						<Answer {...s} />
					</DetailRow>
				))}
			<div role="status">
				{busy && <div className="field-hint">Asking over Tor. This can take a while.</div>}
				{came && (
					<div className={came.good ? 'info-note' : 'error-note'} data-testid="price-verdict">
						{came.good && <>A bitcoin costs {fmtDollars(result.price)}. </>}
						{came.text}
					</div>
				)}
			</div>
			<ErrorNote error={error} />
			<div className="center-actions">
				<Button variant="primary" busy={busy} disabled={!torAvailable} onClick={ask} data-testid="price-test">
					{result ? 'Ask again' : 'Ask them now'}
				</Button>
				<Button onClick={onClose}>Close</Button>
			</div>
		</Modal>
	);
}
