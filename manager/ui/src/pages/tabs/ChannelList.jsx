import PeerName from '../../components/PeerName.jsx';
import { MobileTableSort, SortableHeaders, useTableSort } from '../../components/TableSort.jsx';
import { Badge, BalanceBar, Button } from '../../components/ui.jsx';
import { channelAge } from '../../lib/channel-age.js';
import { fmtSats, shortId } from '../../lib/format.js';
import { heldReason, isHeldChannel } from '../../lib/held-channel.js';
import { peerLabel } from '../../lib/node-names.js';

const STATE_TONES = {
	NORMAL: 'green',
	SPLICING: 'yellow',
	AWAITING_CHANNEL_READY: 'yellow',
	AWAITING_FUNDING_CONFIRMED: 'yellow',
	AWAITING_REESTABLISH: 'yellow',
	SHUTTING_DOWN: 'yellow',
	NEGOTIATING_CLOSING: 'yellow',
	FORCE_CLOSED: 'red'
};

export const channelStateTone = (state) => STATE_TONES[state] || 'muted';

function stateLabel(state) {
	if (state === 'AWAITING_FUNDING_CONFIRMED') return 'Awaiting confirmation';
	if (!state) return 'Unknown';
	return state[0] + state.slice(1).toLowerCase().replaceAll('_', ' ');
}

const COLUMNS = [
	['peer', 'Peer', 'ascending'],
	['capacitySats', 'Capacity', 'descending'],
	['localBalanceSats', 'Local', 'descending'],
	['remoteBalanceSats', 'Remote', 'descending'],
	['age', 'Age', 'descending'],
	['state', 'State', 'ascending']
];

const textOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function compare(a, b, key, direction) {
	const left = a[key];
	const right = b[key];
	// Missing ages always follow known ages, including when sorting oldest first.
	if (left == null || right == null) return Number(left == null) - Number(right == null);
	const order = typeof left === 'string' ? textOrder.compare(left, right) : left - right;
	return direction === 'ascending' ? order : -order;
}

export default function ChannelList({ channels, dates, closed, peerOffline, onDetails }) {
	const [sort, selectSort] = useTableSort(COLUMNS, 'peer');
	const now = Date.now();
	const rows = channels.map((c) => {
		const age = channelAge(c, dates?.get(c.channelId), now);
		return {
			channel: c,
			peer: peerLabel(c.peerName).text,
			capacitySats: c.capacitySats,
			localBalanceSats: c.localBalanceSats,
			remoteBalanceSats: c.remoteBalanceSats,
			state: isHeldChannel(c) ? 'On hold' : stateLabel(c.state),
			age: age.value,
			ageDisplay: age
		};
	});
	rows.sort((a, b) => compare(a, b, sort.key, sort.direction)
		|| textOrder.compare(a.channel.peerPubkey, b.channel.peerPubkey)
		|| textOrder.compare(a.channel.channelId, b.channel.channelId));
	const columns = COLUMNS.map(([key, label]) => [key, closed && key === 'age' ? 'Age at close' : label]);
	return (
		<div className="channel-list">
			<MobileTableSort columns={columns} sort={sort} onSort={selectSort} />
			<div className="table-wrap">
				<table aria-label={closed ? 'Closed channels' : 'Open channels'}>
					<thead>
						<tr>
							<SortableHeaders columns={columns} sort={sort} onSort={selectSort} />
							<th scope="col"><span className="visually-hidden">Channel details</span></th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ channel: c, peer, state, ageDisplay }) => (
							<tr key={c.channelId} className="row-clickable" onClick={(e) => onDetails(c, e)}>
								<td className="channel-peer">
									<div className="peer-id">
										<PeerName name={c.peerName} />
										<span className="mono wallet-meta" title={c.peerPubkey}>{shortId(c.peerPubkey)}</span>
									</div>
								</td>
								<td className="channel-capacity" data-label="Capacity">
									{fmtSats(c.capacitySats)}
									<BalanceBar local={c.localBalanceSats} remote={c.remoteBalanceSats} />
								</td>
								<td className="channel-local" data-label="Local">{fmtSats(c.localBalanceSats)}</td>
								<td className="channel-remote" data-label="Remote">{fmtSats(c.remoteBalanceSats)}</td>
								<td className="channel-age" data-label={closed ? 'Age at close' : 'Age'} title={ageDisplay.title}>
									{ageDisplay.text}
								</td>
								<td className="channel-state">
									<div title={c.state} className="channel-badges">
										<Badge tone={isHeldChannel(c) ? 'red' : channelStateTone(c.state)}>{state}</Badge>
										{c.isPrivate && <Badge tone="muted">private</Badge>}
										{peerOffline(c) && <Badge tone="red">peer offline</Badge>}
									</div>
								</td>
								<td className="channel-details">
									<Button variant="quiet" className="sm" aria-label={`Details for ${peer} channel ${shortId(c.channelId)}`}>
										Details
									</Button>
								</td>
								{isHeldChannel(c) && <td className="channel-held">{heldReason(c, 'Details, Close channel')}</td>}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
