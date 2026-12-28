'use strict';

/**
 * Run with: npm test (from manager/).
 *
 * The engine's single-instance lock records {pid, hostname} but verifies
 * liveness by probing the pid in the current pid namespace, so a lock left
 * by a hard-killed daemon can point at an unrelated live process once an app
 * update recreates the container, or once the same one starts again, and the
 * wallet refuses to start forever. The manager clears such a lock before
 * spawning: one naming another hostname, and one whose number now belongs to
 * what can never hold it. Everything else stays.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WalletManager } = require('./wallet-manager');

function managerInTmp() {
	const m = Object.create(WalletManager.prototype);
	m.logs = [];
	m._log = (_id, line) => m.logs.push(line);
	m.runtime = new Map();
	const data = fs.mkdtempSync(path.join(os.tmpdir(), 'beignet-lock-test-'));
	return { m, data, rec: { id: 'w1', network: 'mainnet' }, p: { data } };
}

/**
 * What becomes of a lock that a daemon of this host left with the number
 * `pid`. `runs` says to which process each number belongs now, null when that
 * cannot be read, and `daemons` the number of each wallet's daemon.
 */
function ofThisHost({ pid = 26, runs, daemons = {} }) {
	const { m, data, rec, p } = managerInTmp();
	const lock = path.join(data, 'mainnet.lock');
	fs.writeFileSync(lock, JSON.stringify({ pid, hostname: os.hostname(), createdAt: 1 }));
	const proc = path.join(data, 'proc');
	for (const [id, process] of Object.entries(runs ?? {})) {
		const status = path.join(proc, id, 'status');
		fs.mkdirSync(process ? path.dirname(status) : status, { recursive: true });
		if (process) fs.writeFileSync(status, `Name:\tnode\nTgid:\t${process}\nPid:\t${id}\nPPid:\t1\n`);
	}
	for (const [id, number] of Object.entries(daemons)) m.runtime.set(id, { proc: number && { pid: number } });
	m._clearStaleInstanceLock(rec, p, proc);
	return { there: fs.existsSync(lock), logs: m.logs };
}

test('a lock from another container (hostname mismatch) is cleared', () => {
	const { m, data, rec, p } = managerInTmp();
	const lock = path.join(data, 'mainnet.lock');
	fs.writeFileSync(
		lock,
		JSON.stringify({ pid: 23, hostname: 'dead-container', createdAt: 1 })
	);
	m._clearStaleInstanceLock(rec, p);
	assert.equal(fs.existsSync(lock), false);
	assert.ok(m.logs.some((l) => l.includes('cleared stale instance lock')));
});

for (const [now, lock] of [
	['a thread', { runs: { 26: 7 } }],
	['this manager', { pid: process.pid }],
	["another wallet's daemon", { runs: { 26: 26 }, daemons: { w1: null, w2: 26 } }]
]) {
	test(`a lock from this host is cleared once its number is that of ${now}`, () => {
		const { there, logs } = ofThisHost(lock);
		assert.equal(there, false);
		assert.equal(logs.length, 1);
		assert.match(logs[0], /cleared stale instance lock/);
	});
}

for (const [now, lock] of [
	['a process that this manager does not know', { runs: { 26: 26 }, daemons: { w1: null, w2: 40, w3: null } }],
	["this wallet's own daemon", { runs: { 26: 26 }, daemons: { w1: 26 } }],
	['a process that cannot be read', { runs: { 26: null } }],
	['no process', { runs: { 7: 7 } }],
	['a process on a system without /proc', {}]
]) {
	test(`a lock from this host is left to the engine when its number is that of ${now}`, () => {
		const { there, logs } = ofThisHost(lock);
		assert.equal(there, true);
		assert.equal(logs.length, 0);
	});
}

test('no lock and corrupt lock are both quiet no-ops', () => {
	const { m, data, rec, p } = managerInTmp();
	m._clearStaleInstanceLock(rec, p);
	const lock = path.join(data, 'mainnet.lock');
	fs.writeFileSync(lock, 'not json');
	m._clearStaleInstanceLock(rec, p);
	assert.equal(fs.existsSync(lock), true, 'the engine reclaims corrupt locks');
	assert.equal(m.logs.length, 0);
});
