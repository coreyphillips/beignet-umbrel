import test from 'node:test';
import assert from 'node:assert/strict';
import { channelAge, readChannelDates } from './channel-age.js';

test('closed channel age ends at close, even if other channel events come later', async () => {
	const day = 86400000;
	const channel = { channelId: '1', state: 'FORCE_CLOSED' };
	const dates = await readChannelDates([channel], async () => [
		{ channelId: '1', event: 'channel:opening', timestamp: day },
		{ channelId: '1', event: 'channel:force-closing', timestamp: day * 4 },
		{ channelId: '1', event: 'channel:resolved', timestamp: day * 7 }
	], () => assert.fail('Both dates are recorded'));
	assert.equal(channelAge(channel, dates.get('1'), day * 9).text, '3 days');
	assert.equal(channelAge(channel, { opened: day }, day * 9).value, null);
});

test('restored channels use their oldest known funding or ready record as a lower bound', async () => {
	const channel = { channelId: '2', state: 'NORMAL', previousFundingTxids: ['open', 'first-splice'], fundingTxid: 'current' };
	const dates = await readChannelDates([channel], async () => { throw Error('no log'); }, async () => [
		{ txid: 'open', confirmed: true, confirmTimestamp: 1000 },
		{ txid: 'current', confirmed: true, confirmTimestamp: 5000 }
	]);
	assert.equal(channelAge(channel, dates.get('2'), 11000).text, 'At least 10 seconds');
	assert.equal(channelAge(channel, { ...dates.get('2'), ready: 500 }, 11500).text, 'At least 11 seconds');
	assert.equal(channelAge(channel, { confirmed: 1000 }, 1000 + 2.6 * 86400000).text, 'At least 2 days');
});

test('unconfirmed funding and a missing original funding transaction leave age unknown', async () => {
	const channels = [
		{ channelId: '2', state: 'SPLICING', previousFundingTxids: ['open'], fundingTxid: 'splice' },
		{ channelId: '3', state: 'AWAITING_FUNDING_CONFIRMED', fundingTxid: 'pending' }
	];
	const dates = await readChannelDates(channels, async () => [], async () => [
		{ txid: 'splice', confirmed: true, confirmTimestamp: 1000 },
		{ txid: 'pending', confirmed: false, timestamp: 1000 }
	]);
	for (const c of channels) assert.equal(channelAge(c, dates.get(c.channelId), 11000).text, 'Unknown');
});
