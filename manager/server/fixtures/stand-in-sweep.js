'use strict';

/**
 * The engine's sweeps, over the coins of the stand-in world (stand-in-lightning.js).
 * One is a signed transaction that takes the coins that it was given, each whole. The
 * states, refusals and freezes are those of src/cli/onchain-sweep.ts of 0.47.15. Each
 * step is in the world's file before it is answered for, so a daemon that was killed
 * knows it again. What changes one stands in a queue, as the engine's sends do, and a
 * read does not. In says.json, `busy` is something else at the head of that queue,
 * `unheard` is a network that takes nothing, and `age` how long ago the next one seems
 * to have been signed.
 */
const crypto = require('node:crypto');

const LEAST_OUT = 294;
const refusal = (status, code, message) => ({ status, error: { code, message } });

function sweeps({ act, wallet, says }) {
	const own = (world) => ((world.sweeps ??= {})[wallet] ??= {});
	const coinsOf = (world, points) => (world.coins[wallet] ?? []).filter(({ txid, vout }) => points.some((one) => one.txid === txid && one.vout === vout));
	const hold = (world, points, frozen) => coinsOf(world, points).forEach((coin) => { coin.frozen = frozen; });
	const shown = (world, { inputs, at, ...sweep }) => ({ ...sweep, ...(world.height > at && { status: 'confirmed' }) });
	const of = (step) => ({ requestId }) => act((world) => {
		const sweep = own(world)[requestId];
		return sweep ? step(world, sweep) ?? shown(world, sweep) : refusal(404, 'NOT_FOUND', 'Sweep not found');
	});
	const look = of(() => {});
	let last = Promise.resolve();
	const queued = (step) => (asked) => {
		const done = last.then(async () => {
			while (says().busy) await new Promise((resolve) => setTimeout(resolve, 20));
			return step(asked);
		});
		last = done.catch(() => {});
		return done;
	};
	const sends = {
		'POST /onchain/sweep/prepare': ({ requestId, address, satsPerVbyte, inputOutpoints: inputs, debitSats, maxFeeSats }) => act((world) => {
			if (own(world)[requestId]) return shown(world, own(world)[requestId]);
			const coins = coinsOf(world, inputs);
			if (coins.length !== inputs.length) return refusal(400, 'SWEEP_INPUT_UNAVAILABLE', 'A reviewed sweep input is no longer in this wallet');
			if (coins.some(({ frozen }) => frozen)) return refusal(400, 'SWEEP_INPUT_UNAVAILABLE', 'A reviewed sweep input is frozen or pledged to another operation');
			if (coins.reduce((sum, { valueSats }) => sum + valueSats, 0) !== debitSats || !(maxFeeSats < debitSats)) return refusal(400, 'SWEEP_QUOTE_EXPIRED', 'The reviewed sweep input value changed');
			const sweep = own(world)[requestId] = { requestId, address, status: 'preparing', debitSats, createdAt: Date.now() - (says().age ?? 0), inputs };
			hold(world, inputs, true);
			const feeSats = (42 + 68 * inputs.length) * satsPerVbyte;
			if (feeSats > maxFeeSats || debitSats - feeSats < LEAST_OUT) return refusal(400, 'SEND_FAILED', 'Insufficient funds');
			Object.assign(sweep, { status: 'prepared', txid: crypto.createHash('sha256').update('sweep ' + requestId).digest('hex'), amountSats: debitSats - feeSats, feeSats, satsPerVbyte });
			return shown(world, sweep);
		}),
		'POST /onchain/sweep/submit': of((world, sweep) => {
			if (!['prepared', 'submitted'].includes(sweep.status)) return refusal(409, 'SWEEP_NOT_PREPARED', 'The sweep is not ready to submit');
			sweep.status = 'submitted';
			if (says().unheard) {
				sweep.error = 'No server took it';
				return;
			}
			delete sweep.error;
			sweep.broadcastAccepted = true;
			sweep.at ??= world.height;
			const gone = coinsOf(world, sweep.inputs);
			world.coins[wallet] = world.coins[wallet].filter((coin) => !gone.includes(coin));
		}),
		'POST /onchain/sweep/cancel': of((world, sweep) => {
			if (sweep.status === 'submitted') return refusal(409, 'SWEEP_ALREADY_SUBMITTED', 'A submitted sweep cannot be cancelled');
			hold(world, sweep.inputs, false);
			sweep.status = 'cancelled';
		})
	};
	return {
		'GET /onchain/sweep': (_, query) => look({ requestId: query.get('requestId') }),
		...Object.fromEntries(Object.entries(sends).map(([route, step]) => [route, queued(step)]))
	};
}

module.exports = { sweeps };
