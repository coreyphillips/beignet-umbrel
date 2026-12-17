#!/usr/bin/env bash
# Run the release image's real manager and wallet against a disposable private chain.
set -euo pipefail
image=${1:?pass the locally built Beignet Umbrel image}
sender=${2:-beignet}
case "$sender" in
	beignet|lnd) ;;
	*) echo 'Expected beignet or lnd as the sender' >&2; exit 2 ;;
esac
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d)
network=
core=
indexer=
app=
lnd=
cleanup() {
	for id in "$lnd" "$app" "$indexer" "$core"; do
		[ -z "$id" ] || docker rm -fv "$id" >/dev/null || true
	done
	[ -z "$network" ] || docker network rm "$network" >/dev/null || true
	rm -f "$dir/electrs.toml"
	rmdir "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# No published ports, persistent volumes or contact with other regtest stacks.
network=$(docker network create --internal "swap-$(basename "$dir")")
core=$(docker run -d --pull=never --network "$network" --network-alias bitcoin \
	--tmpfs /data --entrypoint bitcoind btcpayserver/bitcoin:31.0 \
	-zmqpubrawblock=tcp://0.0.0.0:28334 -zmqpubrawtx=tcp://0.0.0.0:28335 \
	-datadir=/data -regtest -server -txindex -fallbackfee=0.00002 -port=18444 \
	-rpcbind=0.0.0.0 -rpcallowip=0.0.0.0/0 -rpcport=18443 -rpcuser=regtest -rpcpassword=localonly)
btc() { docker exec "$core" bitcoin-cli -rpcuser=regtest -rpcpassword=localonly -datadir=/data -regtest -rpcwait -rpcwaittimeout=30 "$@"; }
btc createwallet miner >/dev/null
btc generatetoaddress 110 "$(btc getnewaddress)" >/dev/null

printf '%s\n' 'auth = "regtest:localonly"' > "$dir/electrs.toml"
chmod 644 "$dir/electrs.toml"
indexer=$(docker run -d --pull=never --network "$network" --network-alias electrs \
	-v "$dir/electrs.toml:/data/electrs.toml:ro" \
	-e ELECTRS_NETWORK=regtest -e ELECTRS_ELECTRUM_RPC_ADDR=0.0.0.0:60001 \
	-e ELECTRS_DAEMON_RPC_ADDR=bitcoin:18443 -e ELECTRS_DAEMON_P2P_ADDR=bitcoin:18444 \
	getumbrel/electrs:v0.10.10)
app=$(docker run -d --init --pull=never --network "$network" --tmpfs /data \
	-e DEFAULT_NETWORK=regtest -e DEFAULT_ELECTRUM_HOST=electrs \
	-e DEFAULT_ELECTRUM_PORT=60001 -e DEFAULT_ELECTRUM_TLS=false "$image")
client() {
	docker exec -i --user 1000:1000 -e "SENDER=$sender" -w /opt/beignet "$app" node - < "$here/reverse.cjs"
}
if [ "$sender" = beignet ]; then
	client
else
	# LND pays the invoice while the Beignet client handles only the swap.
	# It shares the app's private loopback for the connection to the daemon.
	lnd=$(docker run -d --pull=never --network "container:$app" --tmpfs /root/.lnd \
		lightninglabs/lnd:v0.20.0-beta --noseedbackup --bitcoin.active --bitcoin.regtest --bitcoin.node=bitcoind \
		--bitcoind.rpchost=bitcoin:18443 --bitcoind.rpcuser=regtest --bitcoind.rpcpass=localonly \
		--bitcoind.zmqpubrawblock=tcp://bitcoin:28334 --bitcoind.zmqpubrawtx=tcp://bitcoin:28335 \
		--listen=127.0.0.1:17935)
	lnrpc() { docker exec "$lnd" lncli --network=regtest "$@"; }
	wait_file() {
		for _ in $(seq 1 60); do
			if docker exec "$app" test -s "/tmp/$1"; then
				docker exec "$app" cat "/tmp/$1"
				return
			fi
			sleep 1
		done
		echo "Timed out waiting for $1" >&2
		return 1
	}
	client &
	pid=$!
	for _ in $(seq 1 40); do
		if lnrpc getinfo 2>/dev/null | grep -q '"synced_to_chain":[[:space:]]*true'; then break; fi
		sleep 1
	done
	address=$(lnrpc newaddress p2wkh | docker exec -i "$app" node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).address')
	[[ "$address" == bcrt1* ]]
	btc sendtoaddress "$address" 0.03 >/dev/null
	btc generatetoaddress 3 "$(btc getnewaddress)" >/dev/null
	peer=$(wait_file swap-peer)
	lnrpc connect "$peer" >/dev/null
	lnrpc openchannel --node_key="${peer%@*}" --local_amt=1000000 --sat_per_vbyte=2 --private >/dev/null
	btc generatetoaddress 6 "$(btc getnewaddress)" >/dev/null
	for _ in $(seq 1 30); do
		if lnrpc listchannels | grep -q '"active":[[:space:]]*true'; then break; fi
		sleep 1
	done
	invoice=$(wait_file swap-invoice)
	[[ "$invoice" == lnbcrt* ]]
	lnrpc payinvoice --force --timeout 80s "$invoice" >/dev/null
	lnrpc listpayments | docker exec -i "$app" node -e '
		const { payments } = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
		const assert = require("node:assert/strict");
		assert.equal(payments.length, 1);
		assert.equal(payments[0].status, "SUCCEEDED");
		console.log("PASS LND reports SUCCEEDED");
	'
	docker exec "$app" touch /tmp/swap-paid
	wait "$pid"
fi
