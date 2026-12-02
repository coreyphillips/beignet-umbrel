import { useState } from 'react';
import PeerName from '../../components/PeerName.jsx';
import { Badge, BalanceBar, Button } from '../../components/ui.jsx';
import { channelAge } from '../../lib/channel-age.js';
import { fmtSats, shortId } from '../../lib/format.js';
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
	['peer', 'Peer'],
	['capacitySats', 'Capacity'],
	['localBalanceSats', 'Local'],
	['remoteBalanceSats', 'Remote'],
	['age', 'Age'],
	['state', 'State']
];

const textOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const defaultDirection = (key) => key === 'peer' || key === 'state' ? 'ascending' : 'descending';
const opposite = (direction) => direction === 'ascending' ? 'descending' : 'ascending';

function compare(a, b, key, direction) {
	const left = a[key];
	const right = b[key];
	// Missing ages always follow known ages, including when sorting oldest first.
	if (left == null || right == null) return Number(left == null) - Number(right == null);
	const order = typeof left === 'string' ? textOrder.compare(left, right) : left - right;
	return direction === 'ascending' ? order : -order;
}

export function ChannelFundingActions({ channel, onDialog, closeLabel = 'Close' }) {
	return (
		<>
			{channel.peerSupportsSplicing !== false && (
				<>
					<Button className="sm" onClick={(e) => onDialog('splice', channel, e, 'in')}>Splice in</Button>
					<Button className="sm" onClick={(e) => onDialog('splice', channel, e, 'out')}>Splice out</Button>
				</>
			)}
			<Button className="sm" onClick={(e) => onDialog('close', channel, e)}>{closeLabel}</Button>
		</>
	);
}

export default function ChannelList({ channels, dates, closed, peerOffline, onDialog, onReconnect }) {
	const [sort, setSort] = useState({ key: 'peer', direction: 'ascending' });
	const selectSort = (key) => setSort((prev) => ({
		key, direction: key === prev.key ? opposite(prev.direction) : defaultDirection(key)
	}));
	const now = Date.now();
	const rows = channels.map((c) => {
		const age = channelAge(c, dates?.get(c.channelId), now);
		return {
			channel: c,
			peer: peerLabel(c.peerName).text,
			capacitySats: c.capacitySats,
			localBalanceSats: c.localBalanceSats,
			remoteBalanceSats: c.remoteBalanceSats,
			state: stateLabel(c.state),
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
			<div className="channel-mobile-sort">
				<label>Sort by
					<select value={sort.key} onChange={(e) => selectSort(e.target.value)}>
						{columns.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
					</select>
				</label>
				<Button className="sm" onClick={() => selectSort(sort.key)}>
					{sort.direction === 'ascending' ? 'Ascending ↑' : 'Descending ↓'}
				</Button>
			</div>
			<div className="table-wrap">
				<table className={closed ? undefined : 'channel-open-table'} aria-label={closed ? 'Closed channels' : 'Open channels'}>
					<thead>
						<tr>
							{columns.map(([key, label]) => {
								const active = sort.key === key;
								return (
									<th key={key} scope="col" aria-sort={active ? sort.direction : undefined}>
										<button type="button" onClick={() => selectSort(key)} className="channel-sort">
											{label}<span aria-hidden="true">{active ? (sort.direction === 'ascending' ? '↑' : '↓') : '↕'}</span>
										</button>
									</th>
								);
							})}
							<th scope="col" className={closed ? undefined : 'visually-hidden'}>
								{closed ? <span className="visually-hidden">Channel details</span> : 'Channel actions'}
							</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ channel: c, peer, state, ageDisplay }) => (
							<tr key={c.channelId} className="row-clickable" onClick={(e) => onDialog('detail', c, e)}>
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
										<Badge tone={channelStateTone(c.state)}>{state}</Badge>
										{c.isPrivate && <Badge tone="muted">private</Badge>}
										{peerOffline(c) && <Badge tone="red">peer offline</Badge>}
									</div>
								</td>
								<td className={closed ? 'channel-details' : 'channel-actions'} onClick={(e) => e.stopPropagation()}>
									<div className="channel-row-actions">
										{!closed && peerOffline(c) && (
											<Button className="sm" onClick={() => onReconnect(c.peerPubkey)}>Reconnect</Button>
										)}
										{!closed && <ChannelFundingActions channel={c} onDialog={onDialog} />}
										<Button
											className="sm channel-details-button"
											aria-label={`Details for ${peer} channel ${shortId(c.channelId)}`}
											onClick={(e) => onDialog('detail', c, e)}
										>
											Details
										</Button>
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
