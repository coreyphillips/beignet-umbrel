#!/usr/bin/env bash
#
# The regtest chain the assets scenarios run on: doberge's own Docker stack
# (bitcoind, electrs and lnd, with tapd as published), started under a project
# name and ports of its own so it runs beside anything else.
#
#   scripts/assets-regtest/stack.sh up        start it, fund lnd, write env.sh
#   scripts/assets-regtest/stack.sh upstream  start the upstream peer beside it
#   scripts/assets-regtest/stack.sh litd      start Lightning Terminal beside it
#   scripts/assets-regtest/stack.sh prices    write the certificate of 31-exchange-offer.mjs
#   scripts/assets-regtest/stack.sh down      stop it and keep its volumes
#   scripts/assets-regtest/stack.sh wipe      stop it and delete its volumes
#
# DOBERGE_DIR names the doberge checkout whose docker/compose.yml is used
# (default: ../doberge beside this repository). ASSETS_TAPD_IMAGE names another
# tapd, v0.8.9 or later. ASSETS_SPLIT_TREE_HEIGHT is the block from which tapd
# and the wallets apply the proof rules mainnet has from block 978,493 on
# (default 1; 0 for a chain that never does). Only this project's containers
# are ever started or stopped.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
DOBERGE_DIR="${DOBERGE_DIR:-$ROOT/../doberge}"
[ -f "$DOBERGE_DIR/docker/compose.yml" ] || { echo "no doberge checkout at $DOBERGE_DIR (set DOBERGE_DIR)" >&2; exit 1; }

export COMPOSE_PROJECT_NAME="${ASSETS_REGTEST_PROJECT:-umbrel-assets-regtest}"
export TAP_BITCOIND_PORT="${TAP_BITCOIND_PORT:-18543}"
export TAP_ELECTRUM_PORT="${TAP_ELECTRUM_PORT:-60501}"
export TAPD_REST_PORT="${TAPD_REST_PORT:-18189}"
export TAPD_RPC_PORT="${TAPD_RPC_PORT:-10129}"
export ASSETS_SPLIT_TREE_HEIGHT="${ASSETS_SPLIT_TREE_HEIGHT:-1}"
STATE="${ASSETS_REGTEST_STATE:-$HERE/.state}"
# compose.upstream.yml and compose.litd.yml add the two peers of
# 25-ln-upstream.mjs, which only `upstream` and `litd` start; naming them
# here lets `down` and `wipe` reach them too.
compose=(docker compose -p "$COMPOSE_PROJECT_NAME" -f "$DOBERGE_DIR/docker/compose.yml" -f "$HERE/compose.override.yml" -f "$HERE/compose.upstream.yml" -f "$HERE/compose.litd.yml")

btc() {
	"${compose[@]}" exec -T bitcoind bitcoin-cli -regtest -rpcport=18443 -rpcuser=taptest -rpcpassword=taptest "$@"
}

case "${1:-}" in
up)
	"${compose[@]}" up -d --wait bitcoind electrs lnd
	# A wallet to mine to, coinbase maturity, and coins for lnd, which funds
	# what tapd mints and sends.
	btc -named createwallet wallet_name=mining >/dev/null 2>&1 || btc loadwallet mining >/dev/null 2>&1 || true
	HEIGHT="$(btc getblockcount)"
	if [ "$HEIGHT" -lt 101 ]; then
		btc -rpcwallet=mining generatetoaddress $((101 - HEIGHT)) "$(btc -rpcwallet=mining getnewaddress)" >/dev/null
	fi
	LND_ADDR="$("${compose[@]}" exec -T lnd lncli --network=regtest newaddress p2wkh | sed -nE 's/.*"address": *"([^"]+)".*/\1/p')"
	btc -rpcwallet=mining sendtoaddress "$LND_ADDR" 10 >/dev/null
	btc -rpcwallet=mining generatetoaddress 6 "$(btc -rpcwallet=mining getnewaddress)" >/dev/null
	# tapd exits if lnd's chain notifier is still starting, which it is for a
	# moment after the blocks above: wait until lnd has caught up with them.
	for _ in $(seq 1 90); do
		if "${compose[@]}" exec -T lnd lncli --network=regtest getinfo 2>/dev/null | grep -q '"synced_to_chain": *true'; then break; fi
		sleep 1
	done
	# lnd says that it is synced a little before the notifier takes calls, so
	# one that ended at its start is started again.
	for try in 1 2 3; do
		if "${compose[@]}" up -d --no-build --wait tapd; then break; fi
		if [ "$try" = 3 ]; then
			"${compose[@]}" logs --tail 20 tapd >&2
			exit 1
		fi
		sleep 5
	done
	# A tapd universe takes proofs from nobody until it is told to. The app
	# publishes each issuance it creates and delivers each transfer proof
	# there, as it does to a public universe on the other networks.
	for proof_type in issuance transfer; do
		"${compose[@]}" exec -T tapd tapcli --network=regtest universe federation config global \
			--proof_type "$proof_type" --allow_insert true --allow_export true >/dev/null
	done
	mkdir -p "$STATE"
	"${compose[@]}" cp tapd:/root/.tapd/tls.cert "$STATE/tapd.cert" >/dev/null
	cat > "$STATE/env.sh" <<ENV
# Written by scripts/assets-regtest/stack.sh up. Source it before starting
# the manager and before running a scenario.
export ASSETS_REGTEST_PROJECT=$COMPOSE_PROJECT_NAME
export DOBERGE_DIR=$DOBERGE_DIR
export DEFAULT_NETWORK=regtest
export DEFAULT_ELECTRUM_HOST=127.0.0.1
export DEFAULT_ELECTRUM_PORT=$TAP_ELECTRUM_PORT
export DEFAULT_ELECTRUM_TLS=false
export ASSETS_REGTEST_UNIVERSE_COURIER=universerpc://tapd:10029
export ASSETS_REGTEST_UNIVERSE_REST=https://localhost:$TAPD_REST_PORT
export ASSETS_REGTEST_UNIVERSE_CA=$STATE/tapd.cert
export ASSETS_SPLIT_TREE_HEIGHT=$ASSETS_SPLIT_TREE_HEIGHT
export BEIGNET_ASSETS_SPLIT_TREE_HEIGHT=$([ "$ASSETS_SPLIT_TREE_HEIGHT" = 0 ] || echo "$ASSETS_SPLIT_TREE_HEIGHT")
ENV
	echo "stack up: electrs 127.0.0.1:$TAP_ELECTRUM_PORT, tapd REST https://localhost:$TAPD_REST_PORT"
	echo "source $STATE/env.sh"
	;;
upstream)
	# The peer of 25-ln-upstream.mjs: lnd and tapd of the upstream
	# implementation in one process, on this stack's chain. `up` first.
	image="${ASSETS_UPSTREAM_IMAGE:-doberge-native-interop:upstream}"
	if ! docker image inspect "$image" >/dev/null 2>&1; then
		echo "no image $image: doberge's npm run regtest:lightning:upstream builds it (docker/native-interop)" >&2
		exit 1
	fi
	"${compose[@]}" up -d --no-build --wait integrated
	echo "upstream peer up: 127.0.0.1:${ASSETS_UPSTREAM_P2P_PORT:-19835}, image $image"
	;;
litd)
	# The peer of 25-ln-upstream.mjs with ASSETS_UPSTREAM_PEER=litd:
	# Lightning Terminal v0.17.11 as published, on this stack's chain. `up`
	# first.
	image="${ASSETS_LITD_IMAGE:-doberge-native-interop:litd-v0.17.11}"
	if ! docker image inspect "$image" >/dev/null 2>&1; then
		echo "no image $image: doberge's NATIVE_INTEROP_PEER=litd npm run regtest:lightning:upstream builds it (docker/native-interop/Dockerfile.litd)" >&2
		exit 1
	fi
	"${compose[@]}" up -d --no-build --wait litd
	echo "litd up: 127.0.0.1:${ASSETS_LITD_P2P_PORT:-19836}, image $image"
	;;
prices)
	# The exchanges that 31-exchange-offer.mjs stands in for speak TLS under
	# their real names. Whoever is started with this certificate as
	# NODE_EXTRA_CA_CERTS believes them, and nobody else does.
	mkdir -p "$STATE"
	names="$(node -p "require('$ROOT/manager/server/price/sources').SOURCES.map(({ host }) => 'DNS:' + host).join()")"
	openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 -subj /CN=prices.regtest \
		-addext "subjectAltName=$names" -keyout "$STATE/prices.key" -out "$STATE/prices.pem" 2>/dev/null
	echo "$STATE/prices.pem speaks for $names"
	;;
down)
	"${compose[@]}" stop
	;;
wipe)
	"${compose[@]}" down -v
	rm -rf "$STATE"
	;;
*)
	sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//'
	exit 2
	;;
esac
