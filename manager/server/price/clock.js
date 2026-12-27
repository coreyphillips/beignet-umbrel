'use strict';

/**
 * Two clocks. The wall clock is what an exchange's time is held against, and
 * anybody can set it. The uptime counts from the machine's start, the same in
 * every process and through a sleep, and nobody can. How old something is, is
 * asked of both, and the older answer counts.
 */
const fs = require('fs');
const os = require('os');

let boot = null;

const systemClock = {
	now: () => Date.now(),
	uptime: () => Math.round(os.uptime() * 1000),
	/** Which start of the machine this is: the uptime of another one says nothing. */
	boot() {
		// The app only ever runs on Linux; elsewhere it is somebody working on it.
		boot ??= process.platform === 'linux' ? fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() : process.platform;
		return boot;
	}
};

/** How old a moment `{ at, up }` is, by whichever clock says more. */
const ageOf = (moment, clock) => Math.max(clock.now() - moment.at, clock.uptime() - moment.up);

module.exports = { systemClock, ageOf };
