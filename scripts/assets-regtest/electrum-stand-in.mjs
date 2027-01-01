// The stack's Electrum server with two words of its own before it: what blocks
// cost, which nobody can say on regtest, and whether it gives the headers that
// a block is checked with. It runs in a thread of its own: while a script waits
// for docker, everything else in that script stands still.
import { once } from 'node:events';
import net from 'node:net';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

function eachLine(socket, take) {
	let rest = '';
	socket.setEncoding('utf8').on('data', (text) => {
		const lines = (rest + text).split('\n');
		rest = lines.pop();
		for (const line of lines) if (line) take(line);
	});
}

/** `rate` is in sat/vB. */
export async function electrumServer({ host, port, rate }) {
	const thread = new Worker(new URL(import.meta.url), { workerData: { host, port, rate } });
	const [own] = await once(thread, 'message');
	return { port: own, say: (now) => thread.postMessage(now), close: () => thread.terminate() };
}

if (!isMainThread) {
	const { host, port, rate } = workerData;
	const says = { rate, headers: true };
	parentPort.on('message', (now) => Object.assign(says, now));
	const own = ({ id, method }) => {
		if (method === 'blockchain.estimatefee') return { id, result: says.rate / 1e5 };
		if (!says.headers && /^blockchain\.block\.headers?$/.test(method)) return { id, error: { code: 1, message: 'not now' } };
		return null;
	};
	const server = net.createServer((asks) => {
		const stack = net.connect(port, host);
		eachLine(asks, (line) => {
			const answer = own(JSON.parse(line));
			if (answer) asks.write(JSON.stringify({ jsonrpc: '2.0', ...answer }) + '\n');
			else stack.write(line + '\n');
		});
		eachLine(stack, (line) => asks.write(line + '\n'));
		for (const [one, other] of [[asks, stack], [stack, asks]]) one.on('error', () => {}).on('close', () => other.destroy());
	});
	server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
}
