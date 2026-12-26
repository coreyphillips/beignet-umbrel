import { useMemo } from 'react';
import { usePoll } from '../hooks/usePoll.js';
import { useAssetActivity } from '../hooks/useAssets.js';
import { activityRows, signedSats } from '../lib/activity-history.js';
import { bitcoinPayments } from '../lib/channels.js';
import { fmtDay, fmtTime } from '../lib/format.js';
import { anchorIndex, anchorLabel, assetsShown } from '../lib/wallet-assets.js';
import { Badge, Button, Card, Skeleton } from './ui.jsx';
import RailDisc from './RailDisc.jsx';

const SHOWN = 5;
const NEWEST = { key: 'when', direction: 'descending' };
const ASSET_ROWS = { limit: 200 };
const FAILED = /^(failed|dropped)$/i;
const DONE = /^(completed|confirmed)$/i;

/** The last few things that moved, with the way to the rest of them. */
export default function RecentActivity({ api, rec, config, tick, go }) {
	const onchainOnly = !!rec?.onchainOnly;
	const { data } = usePoll(
		async () => {
			const [txs, payments] = await Promise.all([
				api.get('/transactions').catch(() => []),
				// Bitcoin payments only: what an asset channel carried is told under Assets.
				onchainOnly ? [] : api.get('/payments').then(bitcoinPayments).catch(() => [])
			]);
			return { txs: Array.isArray(txs) ? txs : [], payments: Array.isArray(payments) ? payments : [] };
		},
		10000,
		[api, tick, onchainOnly]
	);
	// Which of the transactions carried an asset, so one reads as what it was.
	const { rows: assetRows } = useAssetActivity(api, tick, ASSET_ROWS, assetsShown(config, rec));
	const anchors = useMemo(() => anchorIndex(assetRows), [assetRows]);
	const rows = useMemo(() => activityRows(data, 'all', NEWEST).slice(0, SHOWN), [data]);

	return (
		<Card
			title="Recent activity"
			actions={
				rows.length > 0 && go ? (
					<Button variant="quiet" className="sm" onClick={() => go('activity')}>
						See all
					</Button>
				) : null
			}
		>
			{!data ? (
				<Skeleton height={180} />
			) : rows.length === 0 ? (
				<div className="empty">Nothing has moved yet. What you send and receive shows up here.</div>
			) : (
				<ul className="recent">
					{rows.map((row) => {
						const anchor = row.kind === 'tx' && anchors.get(row.id);
						const status = String(row.status || '').toLowerCase();
						return (
							<li key={row.key} className={FAILED.test(status) ? 'failed' : undefined}>
								<RailDisc rail={row.rail} type={row.type} />
								<span className="recent-what">
									<span className="recent-type">
										{anchor ? anchorLabel(anchor) : row.type === 'received' ? 'Received' : 'Sent'}
										{!DONE.test(status) && <Badge tone={FAILED.test(status) ? 'red' : 'yellow'}>{status}</Badge>}
									</span>
									<span className="recent-when">{row.when ? `${fmtDay(row.when)}, ${fmtTime(row.when)}` : 'Waiting for a block'}</span>
								</span>
								<span className={`recent-amount ${row.type === 'received' ? 'in' : ''}`}>{signedSats(row.amount, row.type)}</span>
							</li>
						);
					})}
				</ul>
			)}
		</Card>
	);
}
