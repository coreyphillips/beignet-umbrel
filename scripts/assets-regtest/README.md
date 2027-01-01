# Taproot Assets regtest scenarios

Drive a local manager through Taproot Assets against real beignet daemons, a
regtest chain and tapd, Lightning Labs' daemon. tapd verifies every proof it
is handed, so a mint it lists and a transfer it credits are its own word that
what this app produced is valid. Each script prints `PASS`/`FAIL` lines, ends
with a JSON line naming the wallets it made, and exits non-zero if any check
failed.

## The chain

`stack.sh` starts doberge's own Docker stack (bitcoind, electrs and lnd), with
Lightning Labs' released tapd v0.8.9 in it, under a project name and ports of
its own, so it runs beside any other stack on the machine:

```sh
DOBERGE_DIR=/path/to/doberge scripts/assets-regtest/stack.sh up
source scripts/assets-regtest/.state/env.sh
```

| | Default |
| --- | --- |
| Compose project | `umbrel-assets-regtest` (`ASSETS_REGTEST_PROJECT`) |
| bitcoind RPC | `127.0.0.1:18543`, `taptest`/`taptest`, wallet `mining` |
| electrs | `127.0.0.1:60501` |
| tapd REST | `https://localhost:18189`, certificate copied to `.state/tapd.cert` |
| tapd gRPC | `127.0.0.1:10129` |

`env.sh` holds what the manager needs to find them: the Electrum server, and
the regtest universe (`ASSETS_REGTEST_UNIVERSE_COURIER`, `_REST` and `_CA`).
Regtest has no public universe, so without those three a regtest wallet's
assets host has no proof server and says so.

`stack.sh up` also tells tapd's universe to take proofs from outside
(`tapcli universe federation config global --allow_insert true` for issuance
and transfer proofs). A stock tapd refuses them, and a mint here would then
finish with its proof unpublished and the wallet saying so.

The stack's tapd also runs with `--proofactivationheight=1` and
`--splittreeactivationheight=1` (`compose.override.yml`). A stock regtest tapd
keeps the proof rules of before v0.8.5, and the proof format of before
v0.8.9, for ever; with the flags it applies today's from the first block, the
ones mainnet, testnet3 and testnet4 have a block for. `env.sh` gives the
manager the same height (`BEIGNET_ASSETS_SPLIT_TREE_HEIGHT`), so the wallets
make and take the format tapd asks for. So what tapd accepts here is what
those networks' rules accept, and a proof made the old way would be refused
here as it would be there.

| Before `stack.sh up` | Default | Meaning |
| --- | --- | --- |
| `ASSETS_SPLIT_TREE_HEIGHT` | `1` | The block from which only the current proof format is taken, by tapd and by the wallets. `0` for never: both keep the older one |
| `ASSETS_TAPD_IMAGE` | `lightninglabs/taproot-assets:v0.8.9`, by digest | Another released tapd, v0.8.9 or later: an earlier one does not know the second flag. `lightninglabs/taproot-assets:v0.9.2` was run too |

`stack.sh down` stops this project's containers and keeps the chain;
`stack.sh wipe` deletes it.

## The engine

Assets need an engine with the host extension contract and the two doberge
packages installed beside it. Make a prefix the way the image does:

```sh
scripts/engine-prefix.sh .engine-prefix                    # the release the image is built on
scripts/engine-prefix.sh .engine-prefix /path/to/beignet-0.47.15.tgz  # or an `npm pack` of a checkout
```

It ends by saying whether assets are available on that prefix, and prints
the `BEIGNET_BIN` to use.

## The manager

```sh
scripts/assets-regtest/manager.sh [<engine prefix>]
```

It reads `.state/env.sh`, points `BEIGNET_BIN` at the prefix (`.engine-prefix`
by default), keeps its wallets under `.state/data`, and listens on
`127.0.0.1:3900` with the wallets' daemons on the ports after it. `PORT` and
`DATA_DIR` in the environment change those.

`GET http://127.0.0.1:3900/api/config` should answer `assetsAvailable: true`.
If it does not, the manager's first lines say why (an engine without the
contract, or an assets host the daemon would refuse to load).

## Order

Each script makes its own wallets, so they run in any order and can be run
again on the same chain:

```sh
cd scripts/assets-regtest
node 01-mint.mjs       # normal, collectible, grouped and reissued, two in one transaction, refusals
node 02-tapd.mjs       # receive what tapd minted, send it back, send an asset minted here to tapd
node 03-wallets.mjs    # wallet to wallet with change, send back, burn, previews, every send refusal
node 04-restart.mjs    # restarts mid-mint and mid-send, idempotent replay, receive while stopped
node 05-backup.mjs     # archive, purge both wallets, restore, spend the restored assets
node 06-crash.mjs      # daemons killed outright mid-mint, mid-preview, mid-send and mid-receive
node 07-reorg.mjs      # the mint's block leaves the chain; tapd then judges the rebuilt proofs
node 08-settings.mjs   # broadcast again, test and change the proof server, assets off and on
node 09-proof-files.mjs  # the server refuses transfer proofs: the proof goes by file, twice, then to tapd
```

`09-proof-files.mjs` turns transfer proof inserts off in the stack's tapd
while it runs (`tapcli universe federation config global --proof_type
transfer --allow_insert=false`) and back on when it ends, whatever happened.
Run it by itself: any other scenario sending at the same time would have its
proofs refused too.

Every script leaves its wallets running, to be looked at afterwards, and each
one holds a connection to the stack's Electrum server. Past a few dozen, that
server (electrs 0.10) stops answering after the reorganisation in
`07-reorg.mjs`, and every wallet then waits on it. `node tidy.mjs` stops the
wallets earlier runs left, and `node tidy.mjs --delete` removes them and
their data, which also gives back the ports they hold (the manager refuses a
new wallet with `NO_PORT` once its range is used up). Run it between rounds,
and `docker compose -p umbrel-assets-regtest restart electrs` if the server
has already stopped answering.

`06-crash.mjs` finds a wallet's daemon by the port it listens on (`lsof`) and
sends it `SIGKILL`, so it needs the manager and the scripts on one machine.
`07-reorg.mjs` calls `invalidateblock` on the stack's bitcoind and mines a
longer chain; the wallets it made in earlier runs follow it like any other
reorganisation.

## Lightning

The scripts from 20 up drive asset channels between two wallets of this app.
They need an engine that can carry asset channels: `GET
http://127.0.0.1:3900/api/config` then answers `assetChannelsAvailable: true`,
and a wallet's assets status reads `lightning.mode: "full"`. Beignet 0.43.0 is
the first that can, and the library under `vendor/` takes 0.47.15 and later. On
a prefix of an older release both read off, the first check of
`20-ln-open.mjs` fails saying so, and the scripts above are unaffected.

```sh
node 20-ln-open.mjs           # what an open costs, the refusals before anything is funded, one open however often it is asked for
node 21-ln-pay.mjs            # an invoice and its payment both ways, replay, the limits each way, a price that is gone, both daemons restarted
node 22-ln-close.mjs          # closed together: each side's share back on-chain
node 23-ln-force-close.mjs    # closed alone with the peer stopped: the delay, the sweeps, the peer coming back
node 24-ln-crash-restore.mjs  # daemons killed before an open has answered, as it answers and with a payment in flight, then the opener restored from an archive
node 25-ln-upstream.mjs       # a peer that runs Lightning Labs' daemons: refused, or on a stack with ASSETS_SPLIT_TREE_HEIGHT=0 the same as above and payments it prices to and from a node with no asset
ASSETS_UPSTREAM_PEER=litd node 25-ln-upstream.mjs   # the same against Lightning Terminal v0.17.11 (stack.sh litd)
```

Each one makes two wallets, mints 100,000 units of an asset of its own on the
first, and opens a channel of 40,000 from it. Every stage ends on the same
count: what the two wallets hold between them, on-chain and in the channel,
is what was minted. After a close, the units that came out of the channel are
sent to the stack's tapd, which checks every proof in their history before it
credits them. So a share that left a channel is shown to be spendable by
someone else's software, and not only listed by this app.

`23-ln-force-close.mjs` stops the peer's wallet, and mines twelve blocks at a
time until the closer's share has waited out its delay and been swept.
`24-ln-crash-restore.mjs` kills daemons the way `06-crash.mjs` does. An open
cut before it has answered must end, on both wallets, as a channel that was
carried on or as an open that failed and says why, never as an open the peer
heard of that is simply gone; an open cut as it answers must become a channel
on both. Then it deletes the opener with its data and restores it from an
archive of the box.
What a restore cannot bring back is part of what it checks: the restored
wallet lists the channel as one its node does not hold, keeps everything it
had on-chain, and the peer, which still holds the channel, force closes it and
takes its own share home.

## The asset exchange

```sh
node 30-exchange.mjs          # made, reached by a wallet's node through its link, stopped, started, refused, removed, and what its words bring back
node 31-exchange-offer.mjs    # its offer: wallets change, are paid, pay and change back while the price servers agree, lie and fall silent, over power cuts, both stops and an update, up to the most a day, to the last channel closed
node 32-exchange-mainnet-rules.mjs  # by the rules of mainnet: what it can sell and to whom, how much can change, over a stop of the app and a silent Electrum server, its bitcoin sent out, and two closes by force that need a coin
```

It starts the node of an asset wallet from the engine that `BEIGNET_BIN`
names (`.engine-prefix` by default), and both reach each other over a public
Iroh relay, so this one needs the internet. It needs a manager without an
exchange and leaves none, but the two wallets that it imports from the
exchanges' words. For a manager in a container set `MANAGER_CONTAINER` to its
name: the exchange's daemon can only be asked from inside. Behind a router that
opens ports for whoever asks (UPnP, NAT-PMP) it has to be one: a link that would
give the address away is never opened, and the scenario then ends without it.

`31-exchange-offer.mjs` needs that container: it cuts its power several times
and pauses the exchange's daemon in it. It also needs an exchange that asks
price servers of its own. The scenario stands in for the three exchanges and
for the Tor that they are asked through, with a certificate that `stack.sh
prices` writes, and only a manager that is started with it believes them. So
the container takes, beside what `env.sh` says:

```sh
scripts/assets-regtest/stack.sh prices
docker run ... -v "$PWD/scripts/assets-regtest/.state/prices.pem:/prices.pem:ro" -e NODE_EXTRA_CA_CERTS=/prices.pem \
	-e TOR_PROXY_IP=host.docker.internal -e TOR_PROXY_PORT=19150 ...
```

It counts every unit after each step, and at the end every sat, by walking all
transactions since it began. It takes about a quarter of an hour. The day of the
exchange begins at 00:00 UTC, and a run over that moment fails at the most a
day.

`32-exchange-mainnet-rules.mjs` needs the same container with the same price
servers, and an image whose engine makes an asset wallet on mainnet. It writes
`"mainnetRulesOnRegtest": true` into the engine's own settings file, for the
exchange and for each wallet, so all of it stays on regtest: no wallet is made on
another network. Two Electrum servers of its own stand before that of the stack
(`electrum-stand-in.mjs`), one for the exchange and one for the wallets, to say
what blocks cost and to keep the headers of blocks back. The container reaches
them at `host.docker.internal`. It counts like `31-exchange-offer.mjs`, and takes
as long.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MANAGER_URL` | `http://127.0.0.1:3900` | The manager |
| `ASSETS_REGTEST_PROJECT` | `umbrel-assets-regtest` | The compose project the scripts mine and call tapd in |
| `MANAGER_CONTAINER` | none | The container that the manager runs in, for the scripts of the asset exchange |
| `PRICES_TOR_PORT` | `19150` | The port of the Tor that `31-exchange-offer.mjs` and `32-exchange-mainnet-rules.mjs` stand in for |
| `EXCHANGE_OWNER` | `exchange-owner.mjs` | The module that does what the owner of the exchange presses |
| `EXCHANGE_WALLET` | none | A module whose `appWallet` gives `32-exchange-mainnet-rules.mjs` the asset wallet of an app, in the place of two of its nodes |
| `PRIMARY_LOCAL_HOST` | `127.0.0.1` | The host one wallet's node reaches the other's on, in the Lightning scripts |
| `CUT_OPEN_AFTER_MS` | `300` | How long after the open is asked for `24-ln-crash-restore.mjs` kills the opener the first time |
| `CUT_OPEN_WAIT_MS` | `60000` | How long it waits for both wallets to settle after that cut |

What the scripts do not cover, and why: a preview expiring by time (three
minutes, covered by the host's unit tests with a clock), fee bumping (the
library has none yet), and Tor (the stack has no Tor; the outbound rules are
covered by `manager/server/outbound.test.js` and the host's tests).

`25-ln-upstream.mjs` has two forms. With the height set, which is the
default, a channel with a peer that runs Lightning Labs' daemons is not
supported: the scenario checks that an open is refused with the reason and
that nothing moves, and ends. All that follows is the other form, on a stack
started with `ASSETS_SPLIT_TREE_HEIGHT=0`.

It needs a peer that runs Lightning Labs' daemons: lnd
and tapd in one process (`tapd-integrated`), built by doberge's
`docker/native-interop` from taproot-assets at the commit it pins, with no
patch. doberge's `npm run regtest:lightning:upstream` builds the image
(`doberge-native-interop:upstream`); `stack.sh upstream` starts it beside the
stack, on the stack's bitcoind, listening on `127.0.0.1:19835`
(`ASSETS_UPSTREAM_P2P_PORT`), with tapd's mock price oracle at 1.01 units a
sat (`ASSETS_UPSTREAM_UNITS_PER_BTC`). The scenario funds the peer, has its
universe learn the wallet's asset from the stack's tapd, and drives it
through the RPC client its image carries (`native-interop-client`): the
wallet opens to it, an invoice is paid each way, both restart, the stack's
lnd pays the wallet in bitcoin through the peer and the wallet pays an
invoice of the stack's lnd with the asset, then a cooperative close, a force
close by the peer and a force close by the wallet with the peer stopped,
every share sent to the stack's tapd. The amounts the peer pays the wallet
stay under what its bitcoin in the channel can carry: tapd lets an HTLC with
units out only while its spendable bitcoin covers the payment's whole value.

`ASSETS_UPSTREAM_PEER=litd` runs the same scenario against Lightning
Terminal v0.17.11 as published, lnd v0.21.8-beta and tapd from
taproot-assets v0.8.8 in one process. `stack.sh litd` starts it beside the
stack (`compose.litd.yml`, `127.0.0.1:19836`, `ASSETS_LITD_P2P_PORT`), from
the image doberge's `NATIVE_INTEROP_PEER=litd npm run
regtest:lightning:upstream` builds: the published image, pinned by digest,
with only the RPC client added. It has a volume of its own. litd checks
macaroons, so the scenario gives each call lnd's or tapd's. It advertises
neither of the asset features that say how a channel's first commitment is
derived; the wallet takes it to use the negotiated settings, as it does.
A bitcoin channel the scenario opens for the peer reaches the wallet's
graph a little after it is 6 blocks deep, and the scenario waits for that.

The Lightning scripts do not yet cover a force close with a payment in
flight, a held invoice, or a revoked commitment being punished (doberge's
own regtest example does), nor a channel that a peer running Lightning
Labs' daemons opens to the wallet.
