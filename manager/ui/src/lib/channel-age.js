import { isClosedChannel } from './channels.js';
import { fmtDate } from './format.js';

const originalFunding = (channel) => channel.previousFundingTxids?.[0] || channel.fundingTxid;
const validTime = (timestamp) => Number.isFinite(timestamp) && timestamp > 0;
const AGE_UNITS = [[86400000, 'day'], [3600000, 'hour'], [60000, 'minute']];

export async function readChannelDates(channels, getEvents, getTransactions) {
	const dates = new Map(channels.map((c) => [c.channelId, {}]));
	if (!channels.length) return dates;

	for (const entry of (await getEvents().catch(() => [])) || []) {
		const row = dates.get(entry.channelId);
		if (!row || !validTime(entry.timestamp)) continue;
		if (entry.event === 'channel:opening') {
			row.opened = Math.min(row.opened ?? Infinity, entry.timestamp);
		}
		if (entry.event === 'channel:ready') {
			row.ready = Math.min(row.ready ?? Infinity, entry.timestamp);
		}
		if (entry.event === 'channel:closed' || entry.event === 'channel:force-closing') {
			row.closed = Math.min(row.closed ?? Infinity, entry.timestamp);
		}
	}

	// The manager retains a bounded history. Older channels can still be
	// dated from the block timestamp of their original funding transaction.
	// Matching the current funding after a splice would reset their age.
	const missing = channels.filter((c) => !dates.get(c.channelId).opened && originalFunding(c));
	if (missing.length) {
		const txs = await getTransactions().catch(() => []);
		const confirmed = new Map((txs || [])
			.filter((tx) => tx.confirmed && validTime(tx.confirmTimestamp))
			.map((tx) => [tx.txid, tx.confirmTimestamp]));
		for (const c of missing) {
			const row = dates.get(c.channelId);
			row.confirmed = confirmed.get(originalFunding(c));
		}
	}
	return dates;
}

export function channelAge(channel, dates, now) {
	const { opened, ready, confirmed } = dates || {};
	const closed = isClosedChannel(channel);
	const end = closed ? dates?.closed : now;
	// The first ready record or the oldest known funding only proves the
	// channel already existed then. Older stores may lack pre-splice txids.
	const start = opened ?? Math.min(ready ?? Infinity, confirmed ?? Infinity);
	const source = opened ? 'Funding broadcast' : start === ready ? 'Channel ready' : 'Funding confirmed';
	const title = [
		Number.isFinite(start) && `${source} ${fmtDate(start)}`,
		closed && end && `Closed ${fmtDate(end)}`
	].filter(Boolean).join(' · ');
	if (!end || end < start || end > now) {
		return { value: null, text: 'Unknown', title: title || 'Funding date unavailable' };
	}
	const value = end - start;
	// Round down so a lower bound of three and a half days stays true.
	const [unitMs, unit] = AGE_UNITS.find(([ms]) => value >= ms) || [1000, 'second'];
	const amount = Math.floor(value / unitMs);
	const duration = `${amount} ${unit}${amount === 1 ? '' : 's'}`;
	return { value, text: opened ? duration : `At least ${duration}`, title };
}
