import { Fragment, useMemo, useState } from 'react';
import { usePoll } from '../../hooks/usePoll.js';
import { useAssetActivity } from '../../hooks/useAssets.js';
import { useToast } from '../../components/Toast.jsx';
import { MobileTableSort, SortableHeaders, useTableSort } from '../../components/TableSort.jsx';
import {
	Badge,
	Button,
	Card,
	CopyText,
	DetailRow,
	ExplorerLink,
	Field,
	Modal,
	Segmented
} from '../../components/ui.jsx';
import { fmtDate, fmtDay, fmtSats, fmtTime, shortId } from '../../lib/format.js';
import { bitcoinPayments } from '../../lib/channels.js';
import { ACTIVITY_COLUMNS, ACTIVITY_PAGE_SIZE, activityRows, signedSats } from '../../lib/activity-history.js';
import RailDisc from '../../components/RailDisc.jsx';
import { addressUrl, txUrl } from '../../lib/explorer.js';
import { describeFallback, persistFallback } from '../../lib/direct-funding.js';
import { manager } from '../../api.js';
import { FundingSteps } from '../../components/FundingSteps.jsx';
import { pendingCount } from '../../lib/assets.js';
import {
	NO_ASSET_BUMP,
	anchorAmounts,
	anchorAssetKey,
	anchorIndex,
	anchorLabel,
	assetsShown,
	bumpVerdict
} from '../../lib/wallet-assets.js';

const STATUS_TONE = { COMPLETED: 'green', CONFIRMED: 'green', PENDING: 'yellow', FAILED: 'red' };

// As many asset rows as the wallet hands over in one answer. The ones that
// matter most here, the unconfirmed, are the newest and come first.
const ASSET_ROWS = { limit: 200 };

const confirmations = (tx, tipHeight) =>
	tx.confirmed && tx.height ? Math.max(1, tipHeight - tx.height + 1) : 0;

const HISTORY = {
	all: { title: 'All activity', empty: 'No activity yet.' },
	onchain: { title: 'On-chain transactions', empty: 'No on-chain transactions yet.', headings: { type: 'Type', status: 'Confirmations', id: 'Txid' } },
	lightning: { title: 'Lightning payments', empty: 'No Lightning payments yet.', headings: { id: 'Hash' } }
};

export default function ActivityTab({ id, api, info, rec, tick, bump, config, go, assets }) {
	const [selectedTab, setTab] = useState('all');
	const [allLimit, setAllLimit] = useState(ACTIVITY_PAGE_SIZE);
	const [sort, selectSort] = useTableSort(ACTIVITY_COLUMNS, 'when');
	const onchainOnly = !!rec?.onchainOnly;
	const tab = onchainOnly && selectedTab !== 'utxos' ? 'onchain' : selectedTab;
	const [bumping, setBumping] = useState(null);
	// The row the user opened, if any. Every list here is a summary of something
	// with more to it than the columns can hold.
	const [detail, setDetail] = useState(null);
	const tipHeight = info?.blockHeight || 0;
	const network = rec?.network || info?.network;

	const { data } = usePoll(
		async () => {
			const [txs, payments, utxos, fallbacks] = await Promise.all([
				api.get('/transactions').catch(() => []),
				// Without the payments an asset channel carried: those are told in
				// units of the asset, under Assets.
				onchainOnly ? [] : api.get('/payments').then(bitcoinPayments).catch(() => []),
				api.get('/utxos').catch(() => []),
				// Payments that were meant to be direct fundings and are not. The
				// daemon has no idea: it was asked for an ordinary send and made
				// one. The manager holds the pair (umbrel #121).
				manager.directFundingFallbacks(id).catch(() => [])
			]);
			return { txs, payments, utxos, fallbacks };
		},
		8000,
		[id, tick, onchainOnly]
	);
	const rows = useMemo(() => activityRows(data, tab, sort), [data, tab, sort]);
	const visibleRows = tab === 'all' ? rows.slice(0, allLimit) : rows;
	// Newest or oldest first, the list reads as a ledger under its days. Sorted
	// by anything else, a day would head one row and say nothing.
	const byDay = tab !== 'all' || sort.key === 'when';
	const dayOf = (row) => (row && byDay ? (row.when ? fmtDay(row.when) : 'Waiting for a block') : null);
	// txid -> the fallback recorded against it, newest wins. One transaction is
	// one payment, so a second entry for a txid is a re-record rather than a
	// second story.
	const fellBack = {};
	for (const f of data?.fallbacks || []) if (f.txid) fellBack[f.txid] = f;
	const { data: boostable } = usePoll(
		() => api.get('/transactions/boostable').catch(() => null),
		8000,
		[id, tick]
	);
	// txid -> 'rbf' | 'cpfp' (rbf wins when a tx appears in both lists)
	const boostMethod = {};
	for (const t of boostable?.cpfp || []) boostMethod[t.txid] = 'cpfp';
	for (const t of boostable?.rbf || []) boostMethod[t.txid] = 'rbf';

	// Taproot Assets. A transaction that carries an asset looks like any other
	// taproot spend in the wallet's own history, so the asset rows are asked
	// which ones they are: those get named, and are never offered a fee bump.
	const showAssets = assetsShown(config, rec);
	const { rows: assetRows, error: assetRowsError } = useAssetActivity(api, tick, ASSET_ROWS, showAssets);
	const anchors = useMemo(() => anchorIndex(assetRows), [assetRows]);
	const bumpContext = {
		anchors,
		known: !showAssets || !!assetRows,
		atStake:
			showAssets && (!!assets?.status?.holdsAssets || !!rec?.assets?.holdsAssets || pendingCount(assets?.status) > 0)
	};
	// The rows could not be read at all, for a wallet with assets: no pending
	// transaction can be cleared for a bump, and the page says why none is offered.
	const bumpsHeld =
		!bumpContext.known &&
		bumpContext.atStake &&
		!!assetRowsError &&
		(data?.txs || []).some((t) => !t.confirmed && !t.dropped && boostMethod[t.txid]);
	const openAsset = go
		? (row) => {
				const key = anchorAssetKey(row);
				go('assets', key ? { query: { asset: key } } : {});
		  }
		: null;

	return (
		<div>
			<Segmented
				id="activity-view"
				value={tab}
				onChange={setTab}
				options={
					onchainOnly
						? [
								['onchain', 'On-chain'],
								['utxos', 'Coins']
						  ]
						: [
								['all', 'All'],
								['onchain', 'On-chain'],
								['lightning', 'Lightning'],
								['utxos', 'Coins']
						  ]
				}
			/>

			{tab !== 'utxos' && (
				<Card title={HISTORY[tab].title}>
					{tab !== 'lightning' && bumpsHeld && (
						<div className="info-note" style={{ marginBottom: 12 }} data-testid="bump-held">
							Bump fee is held back for now. This wallet&apos;s asset activity could not be read, and a transaction
							that carries an asset must not be replaced.
						</div>
					)}
					{rows.length === 0 ? (
						<div className="empty">{data ? HISTORY[tab].empty : 'Loading activity…'}</div>
					) : (
						<div className="activity-list">
							{tab === 'all' && <MobileTableSort columns={ACTIVITY_COLUMNS} sort={sort} onSort={selectSort} />}
							<div className="table-wrap">
								<table aria-label={HISTORY[tab].title}>
									<thead>
										<tr>
											{tab === 'all' ? (
												<SortableHeaders columns={ACTIVITY_COLUMNS} sort={sort} onSort={selectSort} />
											) : ACTIVITY_COLUMNS.map(([key, label]) => (
												<th key={key} scope="col">{HISTORY[tab].headings[key] || label}</th>
											))}
											{tab !== 'lightning' && <th aria-label="Actions" />}
										</tr>
									</thead>
									<tbody>
										{visibleRows.map((row, i) => {
											const day = dayOf(row);
											return (
												<Fragment key={row.key}>
													{day && day !== dayOf(visibleRows[i - 1]) && (
														<tr className="day-row">
															<th scope="rowgroup" colSpan={ACTIVITY_COLUMNS.length + 1}>{day}</th>
														</tr>
													)}
													<ActivityRow
														row={row}
														tab={tab}
														underDay={!!day}
														tipHeight={tipHeight}
														fallbacks={fellBack}
														boostMethods={boostMethod}
														bumpContext={bumpContext}
														onOpen={setDetail}
														onBump={setBumping}
													/>
												</Fragment>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					)}
					{visibleRows.length < rows.length && (
						<div className="center-actions">
							<Button onClick={() => setAllLimit((limit) => limit + ACTIVITY_PAGE_SIZE)}>Show more</Button>
						</div>
					)}
				</Card>
			)}

			{tab === 'utxos' && (
				<Card title="Unspent outputs">
					{!data?.utxos || data.utxos.length === 0 ? (
						<div className="empty">No unspent outputs.</div>
					) : (
						<div className="table-wrap">
							<table>
								<thead>
									<tr>
										<th>Outpoint</th>
										<th>Address</th>
										<th>Amount</th>
										<th>Height</th>
									</tr>
								</thead>
								<tbody>
									{data.utxos.map((u) => (
										<tr
											key={`${u.txid}:${u.vout}`}
											className="row-clickable"
											onClick={() => setDetail({ kind: 'utxo', item: u })}
										>
											<td className="mono" title={`${u.txid}:${u.vout}`}>
												{shortId(u.txid)}:{u.vout}
											</td>
											{/* Plain text, not a copy button. A copy button here would sit in
											    the middle of a row whose job is to open the coin, so most clicks
											    aimed at the row would copy instead. The detail view has copy for
											    the address, the outpoint and the transaction id. */}
											<td className="mono trunc-cell" title={u.address}>
												{u.address}
											</td>
											<td>{fmtSats(u.valueSats)}</td>
											<td className="wallet-meta">{u.height || 'unconfirmed'}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</Card>
			)}

			{detail && (
				<DetailModal
					detail={detail}
					network={network}
					tipHeight={tipHeight}
					fallback={detail.kind === 'tx' ? fellBack[detail.item.txid] || null : null}
					anchor={detail.kind === 'tx' ? anchors.get(detail.item.txid) || null : null}
					onOpenAsset={openAsset}
					onClose={() => setDetail(null)}
				/>
			)}

			{bumping && (
				<BumpFeeModal
					api={api}
					tx={bumping.tx}
					method={bumping.method}
					// An RBF bump replaces the transaction id the fallback was
					// recorded against, so without moving it to the replacement the
					// reason leaves this list with the transaction it named.
					onReplaced={(txid) => {
						const f = fellBack[bumping.tx.txid];
						if (!f || !txid || txid === bumping.tx.txid) return null;
						return persistFallback({ ...f, txid }, (entry) =>
							manager.recordDirectFundingFallback(id, entry)
						);
					}}
					onClose={() => setBumping(null)}
					onDone={() => {
						setBumping(null);
						bump?.();
					}}
				/>
			)}
		</div>
	);
}

function ActivityRow({ row, tab, underDay, tipHeight, fallbacks, boostMethods, bumpContext, onOpen, onBump }) {
	const { kind, item, rail, type: direction, id, amount, fee, status, when } = row;
	const isTx = kind === 'tx';
	const pendingTx = isTx && !item.confirmed && !item.dropped;
	const anchor = isTx && bumpContext.anchors.get(id);
	const boostMethod = pendingTx && boostMethods[id];
	const open = () => onOpen({ kind, item });
	return (
		<tr className="row-clickable" onClick={open}>
			<td className="activity-rail"><RailDisc rail={rail} type={direction} /></td>
			<td className="activity-direction">
				<button
					type="button"
					className="activity-open"
					aria-haspopup="dialog"
					aria-label={`View ${direction} ${isTx ? 'on-chain transaction' : 'Lightning payment'} ${shortId(id)}`}
					onClick={(event) => {
						event.stopPropagation();
						open();
					}}
				>
					{direction}
				</button>
				{anchor && <Badge tone="asset">{anchorLabel(anchor)}</Badge>}
				{isTx && fallbacks[id] && <Badge tone="yellow">direct funding not taken</Badge>}
			</td>
			<td className="activity-when" title={fmtDate(when)}>{underDay ? (when ? fmtTime(when) : '') : fmtDate(when)}</td>
			<td className="activity-status">
				<Badge tone={STATUS_TONE[status?.toUpperCase()] || 'muted'}>
					{tab === 'onchain' && item.confirmed ? confirmations(item, tipHeight) || status : status}
				</Badge>
			</td>
			<td className="activity-id mono" title={id}>{shortId(id)}</td>
			<td className="activity-fee">{fmtSats(fee)}</td>
			<td className={`activity-amount${direction === 'received' ? ' in' : ''}`}>{signedSats(amount, direction)}</td>
			{tab !== 'lightning' && (
				<td className="activity-actions">
					{pendingTx && anchor && (
						<span className="wallet-meta tx-no-bump" data-testid="tx-no-bump">{NO_ASSET_BUMP}</span>
					)}
					{boostMethod && bumpVerdict(id, bumpContext) === 'yes' && (
						<button
							type="button"
							className="btn sm"
							onClick={(e) => {
								e.stopPropagation();
								onBump({ tx: item, method: boostMethod });
							}}
						>
							Bump fee
						</button>
					)}
				</td>
			)}
		</tr>
	);
}

function DetailModal({ detail, network, tipHeight, fallback, anchor, onOpenAsset, onClose }) {
	const { kind, item } = detail;
	const title =
		kind === 'tx' ? 'Transaction' : kind === 'payment' ? 'Lightning payment' : 'Coin';
	return (
		// The modal already carries a Close in its header; a second one at the foot
		// is just a second thing to read.
		<Modal title={title} onClose={onClose} wide>
			{kind === 'tx' && (
				<TxDetail
					tx={item}
					network={network}
					tipHeight={tipHeight}
					fallback={fallback}
					anchor={anchor}
					onOpenAsset={onOpenAsset}
				/>
			)}
			{kind === 'payment' && <PaymentDetail payment={item} />}
			{kind === 'utxo' && <UtxoDetail utxo={item} network={network} />}
		</Modal>
	);
}

function TxDetail({ tx, network, tipHeight, fallback, anchor, onOpenAsset }) {
	const confs = confirmations(tx, tipHeight);
	const url = txUrl(network, tx.txid);
	const assetAmounts = anchor ? anchorAmounts(anchor) : '';
	return (
		<div className="detail">
			{/* The one thing about this transaction that nothing else can say: it
			    was sent as a direct funding, the recipient's side did not take it,
			    and the payer's daemon gave a reason that used to outlive nothing.
			    Said first, because it is why the operator opened the row. */}
			{fallback && (
				<div className="info-note" style={{ marginBottom: 12 }}>
					{describeFallback(fallback)}
					<div className="wallet-meta" style={{ marginTop: 4 }}>
						Recorded {fmtDate(fallback.timestamp)}
						{fallback.nodeId ? ` · recipient node ${shortId(fallback.nodeId)}` : ''}
						{fallback.requestId ? ` · request ${shortId(fallback.requestId)}` : ''}
					</div>
					<FundingSteps steps={fallback.steps} />
				</div>
			)}
			<DetailRow label="Type">
				<Badge tone={tx.type === 'received' ? 'green' : 'blue'}>{tx.type}</Badge>
				{anchor && <Badge tone="asset">{anchorLabel(anchor)}</Badge>}
			</DetailRow>
			{/* What the transaction is for, which its bitcoin amount does not
			    say: the sats here are the fee and the output the asset sits in. */}
			{anchor && (
				<DetailRow label="Asset">
					<span data-testid="tx-asset">{assetAmounts || 'An asset of this wallet'}</span>
					{onOpenAsset && (
						<button
							type="button"
							className="btn sm tx-asset-link"
							data-testid="tx-asset-link"
							onClick={() => onOpenAsset(anchor)}
						>
							View in Assets
						</button>
					)}
				</DetailRow>
			)}
			<DetailRow label="Amount">{fmtSats(Math.abs(tx.valueSats))}</DetailRow>
			<DetailRow label="Fee">
				{tx.feeSats != null ? fmtSats(tx.feeSats) : 'not known for a received transaction'}
				{/* The rate is in the wallet's own record of the transaction and was
				    never shown anywhere: it is the number that decides how long a
				    pending transaction sits there. */}
				{tx.feeSats != null && tx.satsPerVbyte ? ` at ${tx.satsPerVbyte} sat/vB` : ''}
			</DetailRow>
			<DetailRow label="Status">
				{tx.confirmed ? (
					<>
						<Badge tone="green">{confs} confirmation{confs === 1 ? '' : 's'}</Badge>
						{tx.height ? <span className="wallet-meta"> in block {tx.height}</span> : null}
					</>
				) : tx.dropped ? (
					<>
						<Badge tone="muted">dropped, will not confirm</Badge>
						{/* The manager found it gone from the wallet's server
						    (#285): another transaction spent its coins, or every
						    mempool let it go. Its coins were never the wallet's. */}
						<div className="wallet-meta">
							The network no longer has this transaction. Another transaction spent the same coins, or it was
							dropped from the mempool, so it will not confirm and its amount is not in your balance.
						</div>
					</>
				) : (
					<>
						<Badge tone="yellow">pending, waiting for a block</Badge>
						{anchor && <div className="wallet-meta">{NO_ASSET_BUMP}</div>}
					</>
				)}
			</DetailRow>
			{tx.address && (
				<DetailRow label={tx.type === 'received' ? 'Received at' : 'Sent to'}>
					<CopyText value={tx.address} />
					<ExplorerLink url={addressUrl(network, tx.address)}>View address</ExplorerLink>
				</DetailRow>
			)}
			<DetailRow label="Transaction id">
				<CopyText value={tx.txid} />
				<ExplorerLink url={url}>View on mempool.space</ExplorerLink>
			</DetailRow>
			<DetailRow label="First seen">{fmtDate(tx.timestamp)}</DetailRow>
			{tx.confirmTimestamp && (
				<DetailRow label="Confirmed">{fmtDate(tx.confirmTimestamp)}</DetailRow>
			)}
			{!url && (
				<div className="field-hint">
					This wallet is on {network}, which no public explorer can see, so there is nothing
					to link to.
				</div>
			)}
			{url && (
				<div className="field-hint">
					Opening the explorer tells mempool.space which transaction you are looking at.
					Nothing is sent there unless you click.
				</div>
			)}
		</div>
	);
}

function PaymentDetail({ payment: p }) {
	const failed = p.status === 'FAILED';
	const hops = p.route?.hops || p.route?.totalHops || null;
	return (
		<div className="detail">
			<DetailRow label="Direction">
				<Badge tone={p.direction === 'INCOMING' ? 'green' : 'blue'}>
					{p.direction === 'INCOMING' ? 'received' : 'sent'}
				</Badge>
			</DetailRow>
			<DetailRow label="Amount">{fmtSats(p.amountSats)}</DetailRow>
			<DetailRow label="Routing fee">
				{p.feeSats != null ? fmtSats(p.feeSats) : '-'}
			</DetailRow>
			<DetailRow label="Status">
				<Badge tone={STATUS_TONE[p.status] || 'muted'}>{p.status}</Badge>
			</DetailRow>

			{/* A failed payment knows why it failed. The list said only "FAILED",
			    which is the least useful half of what the wallet has. */}
			{failed && (p.failureDescription || p.failureCode != null) && (
				<div className="error-note" style={{ marginBottom: 12 }}>
					{p.failureDescription || 'The payment failed.'}
					{p.failureCode != null && (
						<div className="wallet-meta" style={{ marginTop: 4 }}>
							Failure code {p.failureCode}
						</div>
					)}
				</div>
			)}

			<DetailRow label="Payment hash">
				<CopyText value={p.paymentHash} />
			</DetailRow>
			{p.preimage && (
				<DetailRow label="Preimage">
					<CopyText value={p.preimage} />
					<span className="field-hint">
						Proof this payment was made. Whoever holds it can prove the invoice was paid.
					</span>
				</DetailRow>
			)}
			{hops != null && <DetailRow label="Route">{hops} hops</DetailRow>}
			<DetailRow label="Started">{fmtDate(p.createdAt)}</DetailRow>
			{p.completedAt && <DetailRow label="Finished">{fmtDate(p.completedAt)}</DetailRow>}
		</div>
	);
}

function UtxoDetail({ utxo: u, network }) {
	return (
		<div className="detail">
			<DetailRow label="Amount">{fmtSats(u.valueSats)}</DetailRow>
			<DetailRow label="Status">
				{u.height ? (
					<>
						<Badge tone="green">confirmed</Badge>
						<span className="wallet-meta"> in block {u.height}</span>
					</>
				) : (
					<Badge tone="yellow">unconfirmed</Badge>
				)}
			</DetailRow>
			<DetailRow label="Address">
				<CopyText value={u.address} />
				<ExplorerLink url={addressUrl(network, u.address)}>View address</ExplorerLink>
			</DetailRow>
			<DetailRow label="Outpoint">
				<CopyText value={`${u.txid}:${u.vout}`} />
			</DetailRow>
			<DetailRow label="Transaction id">
				<CopyText value={u.txid} />
				<ExplorerLink url={txUrl(network, u.txid)}>View on mempool.space</ExplorerLink>
			</DetailRow>
		</div>
	);
}

function BumpFeeModal({ api, tx, method, onReplaced, onClose, onDone }) {
	const toast = useToast();
	const [feeRate, setFeeRate] = useState('');
	const [busy, setBusy] = useState(false);
	const { data: fees } = usePoll(() => api.get('/fees/estimates').catch(() => null), 30000, []);

	const boost = async () => {
		setBusy(true);
		try {
			const body = { txid: tx.txid };
			const rate = parseInt(feeRate, 10);
			if (rate > 0) body.satsPerVbyte = rate;
			const r = await api.post('/tx/boost', body);
			await onReplaced?.(r.txid);
			toast(
				`Fee bumped via ${r.boostType === 'cpfp' ? 'CPFP' : 'RBF'} · new fee ${fmtSats(r.feeSats)}`,
				'success'
			);
			onDone();
		} catch (e) {
			toast(e.message, 'error');
			setBusy(false);
		}
	};

	return (
		<Modal title="Bump transaction fee" onClose={onClose}>
			<table style={{ marginBottom: 14 }}>
				<tbody>
					<tr>
						<td className="wallet-meta">Transaction</td>
						<td className="mono">{shortId(tx.txid)}</td>
					</tr>
					<tr>
						<td className="wallet-meta">Amount</td>
						<td>{fmtSats(Math.abs(tx.valueSats))}</td>
					</tr>
					<tr>
						<td className="wallet-meta">Current fee</td>
						<td>{tx.feeSats != null ? fmtSats(tx.feeSats) : 'unknown'}</td>
					</tr>
				</tbody>
			</table>
			<Field
				label="New fee rate (sat/vB, optional)"
				hint={
					method === 'cpfp'
						? 'This transaction cannot be replaced, so a child transaction will spend its output at a higher fee (CPFP).'
						: 'The transaction will be replaced with a higher-fee version (RBF). Leave blank to let the wallet pick a rate.'
				}
			>
				<input value={feeRate} onChange={(e) => setFeeRate(e.target.value)} placeholder="auto" />
			</Field>
			{fees && (
				<div className="preset-row" style={{ marginBottom: 14 }}>
					{[
						['Fast', fees.fast],
						['Normal', fees.normal],
						['Slow', fees.slow]
					].map(([label, rate]) => (
						<button key={label} type="button" className="btn sm" onClick={() => setFeeRate(String(rate))}>
							{label} · {rate} sat/vB
						</button>
					))}
				</div>
			)}
			<div className="center-actions">
				<Button onClick={onClose}>Cancel</Button>
				<Button variant="primary" busy={busy} onClick={boost}>
					Bump fee
				</Button>
			</div>
		</Modal>
	);
}
