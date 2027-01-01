import { useEffect, useRef, useState } from 'react';
import { manager } from '../api.js';
import { useAsked } from './AssetExchangeStock.jsx';
import { Button, DetailRow, ErrorNote, Field } from './ui.jsx';
import { assetName } from '../lib/asset-exchange.js';
import { compareLine, isAtEdge, limitLines, meansLines, mostHint, numbersLines, oneAssetLine, priceLine, riskLine, sourceLines, worthHint } from '../lib/asset-offer.js';
import { shortId } from '../lib/format.js';

const PAUSE_MS = 300;

/** Asks what comes of `typed` once nobody has typed for a moment. `fresh`: the answer is to what stands there now. */
function useComesTo(typed, ask, on) {
	const text = JSON.stringify(typed);
	const [settled, setSettled] = useState(text);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(text), PAUSE_MS);
		return () => clearTimeout(timer);
	}, [text]);
	const { answer, error } = useAsked(ask ? () => ask(JSON.parse(settled)).then((said) => ({ said, of: settled })) : null, [settled, !!ask, ...on], true);
	return { answer: answer?.said ?? null, error, asked: answer && JSON.parse(answer.of), fresh: answer?.of === text };
}

/** `old`: it is about what stood there before. */
const Notes = ({ lines, tone = 'info-note', old = false }) => lines.map((line) => (
	<div key={line} className={tone} style={old ? { opacity: 0.5 } : undefined}>
		{line}
	</div>
));

/**
 * The form of an offer: the asset, what one unit is worth, what is earned, how
 * much a wallet and a day may take. What that comes to is worked out by the app
 * and stands there before the press, which takes exactly that.
 */
export function Offer({ id, state, busy, error, act, onBack }) {
	const { offer, stock, trading, today, limits } = state;
	// What is typed here stays, whatever the app says of the offer meanwhile.
	const [form, setForm] = useState(state.form);
	const [typed, setTyped] = useState('');
	const own = (stock?.units ?? []).filter(({ asked, assetId }) => asked || assetId === form.assetId);
	const known = own.some(({ assetId }) => assetId === form.assetId) || !form.assetId ? own : [{ assetId: form.assetId, name: offer?.name ?? null }, ...own];
	const assetId = form.assetId ?? (known.length === 1 ? known[0].assetId : null);
	const given = { ...form, assetId, ...(typed.trim() && { typed }) };
	const { answer, error: none, asked, fresh } = useComesTo(given, assetId ? (typedNow) => manager.assetExchangeOfferNumbers(id, typedNow) : null, [id, error]);
	const { problem, numbers, price, far, risks, revision } = answer ?? {};
	// The one that this form was opened on. Another window may have made another one since.
	const opened = useRef(null);
	if (answer && opened.current === null) opened.current = revision;
	const elsewhere = !!answer && revision !== opened.current;
	const wantsPrice = !!typed || ['NO_PRICE', 'BAD_PRICE'].includes(problem?.code);
	const write = (field) => (e) => setForm({ ...form, [field]: e.target.value });
	const { kind, amount } = form.worth;
	const name = assetName(known.find((one) => one.assetId === assetId) ?? { assetId: assetId ?? '', name: 'unit' });
	const edge = isAtEdge(numbers);
	return (
		<>
			{!known.length && <div className="info-note">It has no units yet. Press "Add units" first: only an asset that is here can be offered.</div>}
			{limits && <div className="info-note">{oneAssetLine(limits)}</div>}
			<Field label="The asset" hint="Choose it by its whole ID. Anybody can give an asset any name.">
				<select value={assetId ?? ''} data-testid="offer-asset" onChange={write('assetId')}>
					{!assetId && <option value="">Choose one</option>}
					{known.map((one) => (
						<option key={one.assetId} value={one.assetId}>
							{assetName(one)} ({shortId(one.assetId)})
						</option>
					))}
				</select>
			</Field>
			{assetId && (
				<div className="field-hint mono" style={{ marginBottom: 14, overflowWrap: 'anywhere' }}>
					{assetId}
				</div>
			)}
			<Field label={`What one ${name} is worth`} hint={kind === 'usdt' ? 'Only if it is USDT. A price that you type then counts one USDT as one dollar.' : undefined}>
				<select value={kind} data-testid="offer-worth" onChange={(e) => setForm({ ...form, worth: { kind: e.target.value, amount: e.target.value === 'usdt' ? null : amount ?? '' } })}>
					<option value="dollars">a number of dollars</option>
					<option value="sats">a number of sats</option>
					<option value="usdt">what USDT trades at</option>
				</select>
			</Field>
			{kind !== 'usdt' && (
				<Field label={kind === 'sats' ? 'How many sats' : 'How many dollars'} hint={worthHint(risks)}>
					<input value={amount ?? ''} inputMode="decimal" data-testid="offer-amount" onChange={(e) => setForm({ ...form, worth: { kind, amount: e.target.value } })} />
				</Field>
			)}
			<Field
				label="What you earn, in percent"
				hint="About 355 sats of bitcoin go with each payment in the asset for good, from whoever pays to whoever is paid. When a payment to a wallet comes in two parts, the second 355 come out of what you earn."
			>
				<input value={form.earn} inputMode="decimal" data-testid="offer-earn" onChange={write('earn')} />
			</Field>
			<Field label="Largest wallet, in sats">
				<input value={form.largest} inputMode="numeric" data-testid="offer-largest" onChange={write('largest')} />
			</Field>
			<Field label="Most a day, in sats" hint={mostHint(today?.endsAt)}>
				<input value={form.most} inputMode="numeric" data-testid="offer-most" onChange={write('most')} />
			</Field>
			<Notes lines={limitLines(limits)} />
			{wantsPrice && (
				<Field label="What one bitcoin costs, in dollars" hint="It counts for 24 hours, and nothing checks it.">
					<input value={typed} inputMode="decimal" data-testid="offer-price" onChange={(e) => setTyped(e.target.value)} />
				</Field>
			)}
			{risks && <Notes lines={[riskLine(risks, asked.worth.kind === 'sats' ? 'sats' : (wantsPrice || price?.typed) && 'typed')]} tone="error-note" old={!fresh} />}
			{numbers && <Notes lines={numbersLines({ numbers, price }, asked)} old={!fresh} />}
			{numbers && (
				<details className="field" open={edge} data-testid="offer-means">
					<summary>What these numbers mean for your wallets</summary>
					<Notes lines={meansLines(numbers, { ...asked, limits }, today?.endsAt)} old={!fresh} />
				</details>
			)}
			{problem && (
				<div className="error-note" role="status" data-testid="offer-problem" style={fresh ? undefined : { opacity: 0.5 }}>
					{problem.message}
				</div>
			)}
			{far && !problem && <Notes lines={[far]} tone="error-note" old={!fresh} />}
			{elsewhere && <Notes lines={['The offer was changed in another window since you opened this. Go back and open it again.']} tone="error-note" />}
			{['stopped', 'stopping'].includes(trading?.state) && <Notes lines={['It stays stopped until you press "Start again".']} />}
			{offer?.counts && !offer.selling && <Notes lines={['It still sells none until you press "Sell again".']} />}
			<ErrorNote error={error ?? none} />
			<div className="center-actions">
				<Button
					variant={far ? 'danger' : 'primary'}
					busy={busy === 'offer'}
					disabled={!!busy || !fresh || !!problem || elsewhere || !numbers}
					onClick={() => act('offer', () => manager.setAssetExchangeOffer(id, { ...asked, shown: { units: numbers.units, revision }, ...(far && { sure: true }) }), onBack)}
				>
					{far ? 'Offer it all the same' : 'Offer it'}
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}

/** Bitcoin's price by hand, for a time in which the exchanges give none, and the way back to theirs. */
export function Price({ id, state: { price, offer }, busy, error, act, onBack }) {
	const [dollars, setDollars] = useState('');
	const typed = dollars.trim();
	const { answer, error: none, fresh } = useComesTo(typed, typed ? (now) => (now ? manager.assetExchangeTypedPrice(id, now) : Promise.resolve(null)) : null, [id, error]);
	const far = !!answer && (!answer.compared || answer.compared.far);
	if (!price?.market || !offer?.counts) {
		return (
			<>
				<div className="info-note">There is no offer now that takes a price.</div>
				<div className="center-actions">
					<Button onClick={onBack}>Back</Button>
				</div>
			</>
		);
	}
	const use = (body) => () => act('price', () => manager.setAssetExchangePrice(id, body), onBack);
	return (
		<>
			<Notes lines={[priceLine(price)]} />
			<div className="detail">
				{sourceLines(price).map(({ name, said }) => (
					<DetailRow key={name} label={name}>
						{said}
					</DetailRow>
				))}
			</div>
			{price.typed && (
				<>
					<div className="center-actions" style={{ margin: '14px 0 6px' }}>
						<Button busy={busy === 'price'} disabled={!!busy} onClick={use({ dollars: null, revision: offer.revision })}>
							Use the exchanges again
						</Button>
					</div>
					<div className="field-hint" style={{ marginBottom: 14 }}>
						Until they agree, no wallet can trade.
					</div>
				</>
			)}
			<Field label="What one bitcoin costs, in dollars" hint={price.market === 'usdt' ? 'It counts one USDT as one dollar.' : undefined}>
				<input value={dollars} inputMode="decimal" data-testid="exchange-price" onChange={(e) => setDollars(e.target.value)} />
			</Field>
			{answer && typed && <Notes lines={[compareLine(answer)]} tone={far ? 'error-note' : 'info-note'} old={!fresh} />}
			<ErrorNote error={error ?? (typed ? none : null)} />
			<div className="center-actions">
				<Button
					variant={far ? 'danger' : 'primary'}
					busy={busy === 'price'}
					disabled={!!busy || !answer || !fresh}
					onClick={use({ dollars: answer?.dollars, revision: answer?.revision, ...(far && { sure: true }) })}
				>
					{far ? 'Use it all the same' : 'Use it for 24 hours'}
				</Button>
				<Button onClick={onBack}>Back</Button>
			</div>
		</>
	);
}
