/**
 * Run with: npm test (from manager/ui).
 *
 * The reduction of the daemon's four-layer recovery status to the one line
 * the dashboard shows, pinned case by case against the wire contract of
 * beignet 0.9.2 (GET /recovery/status).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeRecovery, restoreProgress, channelOutcome, capsuleOffer, autoApplyState, RESTORE_STEPS, isNodeUri, isBolt8Entry, guardianEntryLabel, unresolvedPayments, autoApplyRefusal, skippedAssetChannels } from './recovery.js';

const node = (extra = {}) => ({
	gate: 'confirmed',
	durability: 'quorum',
	startupRepairPending: false,
	lastDurableSequence: '0',
	awaitingDurabilityCount: 0,
	fenced: false,
	backfillLost: false,
	channels: [],
	...extra
});

test('no status at all (a 404 from an older engine) is seed only, and not an alarm', () => {
	const d = describeRecovery(null, {});
	assert.equal(d.tier, 'Seed only');
	assert.equal(d.degraded, false);
	assert.equal(d.tone, 'yellow', 'a Lightning wallet with no backup is worth a yellow');
	assert.equal(describeRecovery(null, { onchainOnly: true }).tone, 'muted');
	assert.equal(describeRecovery({ state: 'unsupported' }, {}).tier, 'Seed only');
});

test('disabled reads as seed only with the consequence named', () => {
	const d = describeRecovery({ mode: 'off', state: 'disabled', node: null, guardians: [] }, {});
	assert.equal(d.tier, 'Seed only');
	assert.equal(d.detail, 'Channels close on restore.');
	assert.equal(d.degraded, false);
});

test('peer storage says what it does and what it cannot do yet', () => {
	const d = describeRecovery(
		{ mode: 'peer-storage', state: 'running', node: node({ durability: 'local', gate: 'disabled' }) },
		{}
	);
	assert.equal(d.tier, 'Checkpoints via peer storage');
	assert.match(d.about, /recovery from the newest checkpoint/);
	assert.equal(d.detail, '', 'a steady tier says nothing under its badge');
	assert.equal(d.degraded, false);
});

test('quorum mode says what the barrier has cost once a step has waited', () => {
	const quiet = describeRecovery({ mode: 'quorum', state: 'running', node: node({ barrierLatency: null }) }, {});
	assert.doesNotMatch(quiet.detail, /Guardian receipts have held/);
	const fresh = describeRecovery(
		{ mode: 'quorum', state: 'running', node: node({ barrierLatency: { released: 0, refused: 0, sampled: 0, lastMs: null, meanMs: null, p50Ms: null, p95Ms: null, maxMs: null } }) },
		{}
	);
	assert.doesNotMatch(fresh.detail, /Guardian receipts have held/);
	const measured = describeRecovery(
		{
			mode: 'quorum',
			state: 'running',
			node: node({ barrierLatency: { released: 41, refused: 1, sampled: 41, lastMs: 610, meanMs: 700, p50Ms: 640, p95Ms: 1150, maxMs: 2900 } })
		},
		{}
	);
	assert.match(measured.detail, /held 41 steps so far, typically 640 ms each \(95% within 1\.1 s, the last one 610 ms\)/);
	assert.match(measured.detail, /1 step timed out and had to be withheld/);
	// Async mode never parks a step, so it never speaks of the barrier.
	const a = describeRecovery(
		{ mode: 'async-remote', state: 'running', node: node({ durability: 'async-remote', barrierLatency: null }) },
		{}
	);
	assert.doesNotMatch(a.detail, /Guardian receipts/);
});

test('the guardian tiers carry the durable sequence untouched', () => {
	const big = '18446744073709551617'; // past Number's exact range, a string on the wire
	const q = describeRecovery(
		{ mode: 'quorum', state: 'running', node: node({ lastDurableSequence: big }) },
		{}
	);
	assert.equal(q.tier, `Continuity: quorum, durable to seq ${big}`);
	assert.equal(q.tone, 'green');
	const a = describeRecovery(
		{ mode: 'async-remote', state: 'running', node: node({ durability: 'async-remote', lastDurableSequence: '42' }) },
		{}
	);
	assert.equal(a.tier, 'Guardians (async), durable to seq 42');
	assert.equal(a.degraded, false);
});

test('channels waiting on receipts are mentioned, not alarmed about', () => {
	const d = describeRecovery(
		{ mode: 'quorum', state: 'running', node: node({ awaitingDurabilityCount: 2 }) },
		{}
	);
	assert.match(d.detail, /2 channels waiting on guardian receipts/);
	assert.equal(d.degraded, false);
});

test('state running with a quarantined gate is a degraded wait, not running', () => {
	const d = describeRecovery({ mode: 'quorum', state: 'running', node: node({ gate: 'quarantined' }) }, {});
	assert.equal(d.tier, 'Waiting for guardians to confirm');
	assert.equal(d.degraded, true);
	assert.equal(d.tone, 'yellow');
	const r = describeRecovery(
		{ mode: 'async-remote', state: 'running', node: node({ startupRepairPending: true }) },
		{}
	);
	assert.equal(r.degraded, true);
});

test('fenced wins over everything else and is red', () => {
	for (const status of [
		{ mode: 'quorum', state: 'fenced', node: node({ fenced: true, gate: 'fenced' }) },
		{ mode: 'quorum', state: 'running', node: node({ fenced: true }) },
		{ mode: 'quorum', state: 'running', node: node({ gate: 'fenced' }) }
	]) {
		const d = describeRecovery(status, {});
		assert.match(d.tier, /Another device took over/);
		assert.equal(d.tone, 'red');
		assert.equal(d.degraded, true);
	}
});

test('backfill lost is its own red state, distinct from fenced', () => {
	const d = describeRecovery({ mode: 'quorum', state: 'running', node: node({ backfillLost: true }) }, {});
	assert.equal(d.tier, 'Recovery journal broken');
	assert.equal(d.tone, 'red');
	assert.equal(d.degraded, true);
});

test('restore required and restoring are yellow and degraded', () => {
	const r = describeRecovery(
		{ mode: 'quorum', state: 'restore-required', node: null, restore: { inProgress: false } },
		{}
	);
	assert.equal(r.tier, 'Restore required');
	assert.equal(r.degraded, true);
	const p = describeRecovery(
		{
			mode: 'quorum',
			state: 'restoring',
			node: null,
			restore: { inProgress: true, lastEvent: { type: 'frames:downloaded', detail: '3 records through sequence 7' } }
		},
		{}
	);
	assert.equal(p.tier, 'Restoring');
	assert.equal(p.detail, '3 records through sequence 7');
});

test('every per-channel status has an owner-facing outcome and the closing ones are never errors', () => {
	assert.equal(channelOutcome('active').kind, 'resumed');
	for (const s of ['reestablishing', 'replay_required', 'quarantined']) {
		assert.equal(channelOutcome(s).kind, 'pending', s);
	}
	for (const s of ['local_data_loss', 'state_uncertain', 'force_closing']) {
		const o = channelOutcome(s);
		assert.equal(o.kind, 'closing', s);
		assert.equal(o.label, 'closing safely, funds return on-chain');
	}
});

test('restore progress follows the order of the latest event, not the events seen', () => {
	const ready = restoreProgress({ mode: 'quorum', state: 'restore-required', node: null, restore: { inProgress: false } });
	assert.equal(ready.phase, 'ready');
	assert.ok(ready.steps.every((s) => !s.done && !s.current));

	const mid = restoreProgress({
		mode: 'quorum',
		state: 'restoring',
		node: null,
		restore: { inProgress: true, lastEvent: { type: 'frames:downloaded', detail: '3 records through sequence 7' } }
	});
	assert.equal(mid.phase, 'restoring');
	assert.deepEqual(
		mid.steps.map((s) => (s.done ? 'done' : s.current ? 'current' : 'todo')),
		['done', 'done', 'done', 'current', 'todo', 'todo']
	);
	assert.equal(mid.steps[3].detail, '3 records through sequence 7');

	const retry = restoreProgress({
		mode: 'quorum',
		state: 'restoring',
		node: null,
		restore: { inProgress: true, lastEvent: { type: 'epoch:cas-retry', detail: 'attempt 2 collected 1 of 2 certificates' } }
	});
	assert.equal(retry.steps[2].current, true, 'a CAS retry keeps the ownership step current');
	assert.match(retry.steps[2].detail, /attempt 2/);

	const begun = restoreProgress({ mode: 'quorum', state: 'restoring', node: null, restore: { inProgress: true } });
	assert.equal(begun.steps[0].current, true, 'no event yet means the first step is under way');
	assert.equal(RESTORE_STEPS.length, 6);
});

test('a restore is never complete while a channel is still reconciling or the gate is shut', () => {
	const ch = (status, i) => ({ channelId: String(i).repeat(64), status, awaitingDurability: false });
	const mixed = restoreProgress({
		mode: 'quorum',
		state: 'running',
		node: node({ channels: [ch('active', 1), ch('reestablishing', 2), ch('local_data_loss', 3)] })
	});
	assert.equal(mixed.phase, 'channels');
	assert.ok(mixed.steps.every((s) => s.done), 'the node is up, so every restore step is behind us');
	assert.deepEqual(
		{ total: mixed.channels.total, resumed: mixed.channels.resumed, closing: mixed.channels.closing, pending: mixed.channels.pending },
		{ total: 3, resumed: 1, closing: 1, pending: 1 }
	);
	assert.equal(mixed.complete, false);

	const settled = restoreProgress({
		mode: 'quorum',
		state: 'running',
		node: node({ channels: [ch('active', 1), ch('force_closing', 2)] })
	});
	assert.equal(settled.complete, true, 'a channel closing safely is a landed outcome');

	const shut = restoreProgress({
		mode: 'quorum',
		state: 'running',
		node: node({ gate: 'quarantined', channels: [ch('active', 1)] })
	});
	assert.equal(shut.complete, false, 'the gate decides too');

	const fenced = restoreProgress({ mode: 'quorum', state: 'fenced', node: node({ fenced: true, gate: 'fenced' }) });
	assert.equal(fenced.phase, 'fenced');
	assert.equal(fenced.complete, false);
});

test('a database replaced by a checkpoint restore reads as restarting, yellow', () => {
	const d = describeRecovery({ mode: 'peer-storage', state: 'restart-required', node: null, capsules: { candidates: 1, best: null } }, {});
	assert.equal(d.tier, 'Restarting on restored state');
	assert.equal(d.degraded, true);
	assert.equal(d.tone, 'yellow');
});

test('a capsule is offered only to a peer-storage wallet with nothing to lose', () => {
	const best = { writerEpoch: '1', latestSequence: '412', inline: true, channelCount: 2, guardians: [], fromPeer: '02' + 'a'.repeat(64), receivedAt: 1 };
	const status = { mode: 'peer-storage', state: 'running', node: node({ durability: 'local', gate: 'disabled' }), capsules: { candidates: 2, best } };
	const offer = capsuleOffer(status, { openChannelCount: 0, channelCount: 0 });
	assert.deepEqual(
		{ channelCount: offer.channelCount, sequence: offer.sequence, inline: offer.inline, candidates: offer.candidates },
		{ channelCount: 2, sequence: '412', inline: true, candidates: 2 }
	);
	assert.equal(capsuleOffer(status, { openChannelCount: 1, channelCount: 3 }), null, 'a wallet with channels is not a restore target');
	assert.equal(capsuleOffer({ ...status, capsules: { candidates: 0, best: null } }, { openChannelCount: 0 }), null);
	assert.equal(capsuleOffer({ ...status, mode: 'quorum' }, { openChannelCount: 0 }), null, 'guardian modes restore through the guardians');
	assert.equal(capsuleOffer({ mode: 'peer-storage', state: 'running', node: null }, { openChannelCount: 0 }), null, 'an engine without the capsules key offers nothing');
	assert.equal(
		capsuleOffer({ ...status, autoApply: { enabled: true, phase: 'settling' } }, { openChannelCount: 0 }),
		null,
		'a wallet that applies checkpoints by itself is not offered one'
	);
	assert.ok(capsuleOffer({ ...status, autoApply: { enabled: false, phase: 'idle' } }, { openChannelCount: 0 }), 'reported but not enabled is the old offer');
	assert.ok(
		capsuleOffer({ ...status, autoApply: { enabled: true, phase: 'refused', lastReason: 'the capsule names guardians' } }, { openChannelCount: 0 }),
		'a daemon that refused to apply it by itself hands the choice back'
	);
});

test('the in-process rebuild reads as applying, not as a guardian restore', () => {
	const d = describeRecovery(
		{ mode: 'peer-storage', state: 'restoring', node: null, capsules: { candidates: 1, best: null }, autoApply: { enabled: true, phase: 'applying' }, restore: { inProgress: true, lastEvent: { type: 'capsule:resuming', detail: 'rebuilding the node on the restored database' } } },
		{}
	);
	assert.equal(d.tier, 'Applying the checkpoint');
	assert.equal(d.detail, 'rebuilding the node on the restored database');
	assert.equal(d.degraded, true);
});

test('the automatic checkpoint restore is narrated phase by phase in the Backup row', () => {
	const ps = (autoApply, extra = {}) => ({
		mode: 'peer-storage',
		state: 'running',
		node: node({ durability: 'local', gate: 'disabled' }),
		capsules: { candidates: 0, best: null },
		autoApply,
		...extra
	});
	assert.equal(autoApplyState(ps(undefined)), null, 'an engine without the field');
	assert.equal(autoApplyState(ps({ enabled: false, phase: 'idle' })), null, 'not answered at import');
	const idle = describeRecovery(ps({ enabled: true, phase: 'idle' }), {});
	assert.equal(idle.tier, 'Checkpoints via peer storage, restored by itself');
	assert.match(idle.detail, /the newest is applied by itself/);
	assert.equal(idle.degraded, false);
	const settling = describeRecovery(ps({ enabled: true, phase: 'settling', settleUntil: 1 }), {});
	assert.equal(settling.tier, 'Checkpoint found, about to apply it');
	assert.equal(settling.tone, 'yellow');
	assert.equal(settling.degraded, true, 'the header waves while it is happening');
	assert.equal(describeRecovery(ps({ enabled: true, phase: 'applying' }), {}).tier, 'Applying the checkpoint');
	const applied = describeRecovery(
		ps({ enabled: true, phase: 'applied' }, { restore: { inProgress: false, lastEvent: { type: 'capsule:uncovered', detail: 'abcd (Bitrefill) closes safely' } } }),
		{}
	);
	assert.equal(applied.tier, 'Restored from a peer checkpoint');
	assert.match(applied.detail, /came back from it, held/);
	assert.match(applied.detail, /did not carry close safely and their funds return on-chain: abcd \(Bitrefill\) closes safely/);
	assert.equal(applied.tone, 'blue');
	assert.equal(applied.degraded, false);
	const refused = describeRecovery(ps({ enabled: true, phase: 'refused', lastReason: 'the capsule names guardians' }), {});
	assert.equal(refused.tier, 'Checkpoint found, not applied');
	assert.match(refused.detail, /was not applied: the capsule names guardians/);
	assert.equal(refused.degraded, true);
});

test('a node URI is not an entry, a bolt8 entry names a beignet node, and both read for people', () => {
	const node = '02' + 'ab'.repeat(32);
	const key = 'cd'.repeat(32);
	assert.equal(isNodeUri(`${node}@umbrel.local:9101`), true);
	assert.equal(isNodeUri(`${node}@${'a'.repeat(56)}.onion:9101`), true);
	assert.equal(isNodeUri(` ${node}@10.21.0.5:9101 `), true, 'pasted with whitespace');
	assert.equal(isNodeUri(`${key}@https://g.example`), false, 'a guardian entry is not a node URI');
	assert.equal(isNodeUri(`${key}@bolt8://${node}@h:1`), false);
	assert.equal(isNodeUri(`${node}@h`), false, 'no port');
	assert.equal(isBolt8Entry(`${key}@bolt8://${node}@h:9101`), true);
	assert.equal(isBolt8Entry(`${key}@https://g.example`), false);
	assert.equal(isBolt8Entry(`${node}@h:9101`), false);
	assert.equal(guardianEntryLabel(`${key}@bolt8://${node}@friend.onion:9101`), `beignet node ${node.slice(0, 8)}… at friend.onion:9101`);
	assert.equal(guardianEntryLabel(`${key}@https://guardian.example.net`), 'https guardian at guardian.example.net');
	assert.equal(guardianEntryLabel(`${key}@http://127.0.0.1:8701`), 'guardian at 127.0.0.1:8701');
	assert.equal(guardianEntryLabel('garbage'), 'garbage');
});

test('a restore the engine refused over an asset channel is said in a sentence, and any other error is left alone', async () => {
	const { assetRestoreRefusal } = await import('./recovery.js');
	assert.match(assetRestoreRefusal({ code: 'ASSET_RESTORE_REFUSED', message: 'aux channel 03ab' }), /holds an asset channel, which a restore does not bring back, so nothing was restored and nothing was written\. The wallet is as it was\.$/);
	assert.match(assetRestoreRefusal({ code: 'AUXILIARY_GUARDIAN_RESTORE_REFUSED' }), /^The channel state the guardians keep for this wallet holds an asset channel, which a guardian backup does not cover, so nothing was restored and nothing was written\./);
	for (const other of [null, undefined, {}, { code: 'RESTORE_NO_QUORUM', message: 'no' }, { code: 'toString' }, new Error('the wire gave out')]) {
		assert.equal(assetRestoreRefusal(other), null);
	}
});

test('the asset channels a capsule restore was refused over are read from the refusal, and only from it', async () => {
	const { refusedAssetChannels, restoreAssetChannels, assetRestoreRefusal, OMIT_ASSET_CHANNELS_PHRASE } = await import('./recovery.js');
	const list = [
		{ channelId: 'aa'.repeat(32), peerPubkey: '02' + 'b'.repeat(64), capacitySats: 100000 },
		{ channelId: 'cc'.repeat(32), peerPubkey: '03' + 'd'.repeat(64), capacitySats: '250000' }
	];
	const named = [
		{ channelId: 'aa'.repeat(32), peerPubkey: '02' + 'b'.repeat(64), capacitySats: 100000 },
		{ channelId: 'cc'.repeat(32), peerPubkey: '03' + 'd'.repeat(64), capacitySats: 250000 }
	];
	assert.deepEqual(refusedAssetChannels({ code: 'ASSET_RESTORE_REFUSED', details: { assetChannels: list } }), named);
	assert.deepEqual(refusedAssetChannels({ code: 'ASSET_PROVIDER_REQUIRED', details: { assetChannels: [list[0]] } }), [named[0]]);
	// No list, an empty one, or another refusal: nothing to offer.
	assert.equal(refusedAssetChannels({ code: 'ASSET_RESTORE_REFUSED', details: null }), null);
	assert.equal(refusedAssetChannels({ code: 'ASSET_RESTORE_REFUSED', details: { assetChannels: [] } }), null);
	assert.equal(refusedAssetChannels({ code: 'CAPSULE_RESTORE_TARGET_DIRTY', details: { assetChannels: list } }), null);
	assert.equal(refusedAssetChannels({ code: 'AUXILIARY_GUARDIAN_RESTORE_REFUSED', details: { assetChannels: list } }), null, 'the guardian restore has no such option');
	assert.equal(refusedAssetChannels(null), null);
	// What is malformed is left out of a list, and a channel with no capacity said keeps none.
	assert.deepEqual(restoreAssetChannels([null, { channelId: 'x' }, { channelId: 'ee', peerPubkey: '02ff' }]), [{ channelId: 'ee', peerPubkey: '02ff', capacitySats: null }]);
	assert.deepEqual(restoreAssetChannels(undefined), []);
	assert.match(assetRestoreRefusal({ code: 'ASSET_PROVIDER_REQUIRED' }), /the assets part of this wallet is not running to take it, so nothing was restored and nothing was written/);
	assert.equal(OMIT_ASSET_CHANNELS_PHRASE, 'leave them out');
});

test('the payments a restore left unresolved are counted from its answer, whatever shape the count comes in', () => {
	assert.equal(unresolvedPayments({ unresolvedPayments: ['a1'.repeat(32), 'b2'.repeat(32)] }), 2);
	assert.equal(unresolvedPayments({ unresolvedPayments: 4 }), 4);
	for (const answer of [null, undefined, {}, { unresolvedPayments: [] }, { unresolvedPayments: 'three' }, { unresolvedPayments: -1 }]) assert.equal(unresolvedPayments(answer), 0);
});

const AUTO_CHANNELS = [
	{ channelId: 'aa'.repeat(32), peerPubkey: '02' + 'b'.repeat(64), capacitySats: 100000 },
	{ channelId: 'cc'.repeat(32), peerPubkey: '03' + 'd'.repeat(64), capacitySats: 250000 }
];
const waiting = (autoApply) => ({
	mode: 'peer-storage',
	state: 'running',
	capsules: { candidates: 1, best: { channelCount: 2, latestSequence: '9', writerEpoch: '1', inline: true, fromPeer: '02' + 'a'.repeat(64) } },
	autoApply
});

test('a checkpoint the daemon would not apply by itself over asset channels: the list is read from the status and from the event, and the offer carries it', () => {
	const refusal = { code: 'ASSET_RESTORE_REFUSED', assetChannels: AUTO_CHANNELS };
	const named = { code: 'ASSET_RESTORE_REFUSED', channels: AUTO_CHANNELS };
	const status = waiting({ enabled: true, phase: 'refused', settleUntil: null, lastReason: 'ASSET_RESTORE_REFUSED: the capsule holds asset channels', refusal });
	assert.deepEqual(autoApplyRefusal(status.autoApply), named);
	assert.deepEqual(autoApplyRefusal({ type: 'capsule:auto-refused', detail: 'ASSET_RESTORE_REFUSED: the capsule holds asset channels', refusal }), named);
	// A refusal that is not about asset channels has no such field, and one that names none is not one to act on.
	for (const said of [null, undefined, {}, { refusal: null }, { refusal: 'ASSET_RESTORE_REFUSED' }, { refusal: { code: 'ASSET_RESTORE_REFUSED', assetChannels: [] } }, { lastReason: 'CAPSULE_RESTORE_GUARDIANS: it names guardians' }]) {
		assert.equal(autoApplyRefusal(said), null);
	}

	// The offer of the manual ways out carries the list, so the card opens on it.
	assert.deepEqual(capsuleOffer(status, { openChannelCount: 0 }).refused, named);
	assert.equal(capsuleOffer(waiting({ enabled: true, phase: 'refused', lastReason: 'CAPSULE_RESTORE_GUARDIANS: it names guardians' }), { openChannelCount: 0 }).refused, null);
	assert.equal(capsuleOffer(waiting({ enabled: false, phase: 'idle' }), { openChannelCount: 0 }).refused, null);
	// From the event, before the status has been read again. Never once a restore is installed.
	const heard = { type: 'capsule:auto-refused', detail: 'ASSET_RESTORE_REFUSED: the capsule holds asset channels', refusal };
	const early = waiting({ enabled: true, phase: 'applying', lastReason: null });
	assert.equal(capsuleOffer(early, { openChannelCount: 0 }), null);
	assert.deepEqual(capsuleOffer(early, { openChannelCount: 0 }, heard).refused, named);
	assert.equal(capsuleOffer(waiting({ enabled: true, phase: 'applied' }), { openChannelCount: 0 }, heard), null);
	assert.equal(capsuleOffer(early, { openChannelCount: 0 }, { type: 'capsule:auto-refused', detail: 'CAPSULE_RESTORE_GUARDIANS: it names guardians' }), null);

	// The Backup row says it in words, and not in the daemon's code words.
	const row = autoApplyState(status);
	assert.equal(
		row.detail,
		'The checkpoint a peer returned was not applied by itself: it holds 2 asset channels, which this wallet cannot bring back from it. Nothing was changed, and the checkpoint still waits. It can be restored without them from the card on this page.'
	);
	assert.deepEqual(row.refusal, named);
	const one = autoApplyState(waiting({ enabled: true, phase: 'refused', refusal: { code: 'ASSET_RESTORE_REFUSED', assetChannels: AUTO_CHANNELS.slice(0, 1) } }));
	assert.match(one.detail, /it holds an asset channel, which this wallet cannot bring back from it\. .* It can be restored without it from the card on this page\.$/);
	// Any other refusal keeps the daemon's reason.
	const other = autoApplyState(waiting({ enabled: true, phase: 'refused', lastReason: 'CAPSULE_RESTORE_GUARDIANS: it names guardians' }));
	assert.match(other.detail, /was not applied: CAPSULE_RESTORE_GUARDIANS: it names guardians\./);
	assert.equal(other.refusal, null);
});

test('asset channels a backup-only checkpoint skipped are read from the answer of a restore and from the status of an automatic one', () => {
	assert.deepEqual(skippedAssetChannels({ tier: 1, skippedAssetChannels: AUTO_CHANNELS }), AUTO_CHANNELS);
	for (const answer of [null, undefined, {}, { skippedAssetChannels: null }, { skippedAssetChannels: [{ channelId: 7 }] }]) assert.deepEqual(skippedAssetChannels(answer), []);
	const applied = autoApplyState(waiting({ enabled: true, phase: 'applied', skippedAssetChannels: AUTO_CHANNELS }));
	assert.deepEqual(applied.skipped, AUTO_CHANNELS);
	assert.match(applied.detail, / 2 asset channels of the backup were skipped: the backup carried no state for them, so this wallet has no record of them\.$/);
	const plain = autoApplyState(waiting({ enabled: true, phase: 'applied' }));
	assert.deepEqual(plain.skipped, []);
	assert.doesNotMatch(plain.detail, /skipped/);
});
