# Beignet App Store

A [community app store](https://github.com/getumbrel/umbrel-community-app-store) for [Umbrel](https://umbrel.com) that packages the [beignet](https://github.com/coreyphillips/beignet) wallet engine as a multi-wallet Bitcoin and Lightning dashboard.

## Install on Umbrel

1. In umbrelOS, open the **App Store**, then **Community App Stores**.
2. Add this store by URL: `https://github.com/coreyphillips/beignet-umbrel`
3. Install **Beignet** from the store.

**No full node required.** Beignet depends on no other app. Point it at any Electrum server, or, if you run the **Electrs** or **Fulcrum** app on your Umbrel, use the one-click presets in **Settings**. Set an app-wide default Electrum server and network for new wallets, and override them per wallet.

**Want a node of your own without Bitcoin Core?** **rbitcoin**, a Rust full node that serves Electrum from the same process, has its own community store: add `https://github.com/coreyphillips/rbitcoin-umbrel` and install it from there. Beignet has a one-click preset for it. It is x86_64 only, needs hundreds of GiB and a day or more to sync, and is early software; read [its README](https://github.com/coreyphillips/rbitcoin-umbrel#readme) before installing it. It used to be in this store, as `beignet-rbitcoin`: an install of that app keeps running but gets no more updates, and [Moving from the Beignet store](https://github.com/coreyphillips/rbitcoin-umbrel#moving-from-the-beignet-store) carries its synced chain over without a new sync.

## Connecting to an Electrum server

Every wallet talks to one Electrum server. The fields for it are in **Settings** (the default for new wallets), on the create and import form, and in each wallet's **Edit** dialog. Wherever they appear:

- **On this Umbrel.** The preset buttons name the Electrum servers an Umbrel may run (Electrs, Fulcrum, and the rbitcoin app from the rbitcoin store, offered to mainnet wallets). When the fields open, each preset is probed and says what it found: reachable, on which chain and at what height, or *not found* when that app is not installed. **Refresh** asks again. The chain comes from `server.features`, or from block 0's header for a server that does not offer it, as Bitkit's does not.
- **Public servers, when this Umbrel has none.** If no preset answers on the wallet's chain, a second row offers public servers for that chain instead: on mainnet BlueWallet and ACINQ, then Bitkit (`bitkit.to:9999`, the server the Bitkit wallet uses) and Blockstream; on testnet Blockstream's; on regtest Bitkit's staging server. Bitkit's and Blockstream's answer a transaction only in raw form, and on them a wallet shows a received payment unconfirmed until it is 100 blocks deep, so they come last. They are probed only while that row shows, so a box with its own Electrum server never contacts them. Each is TLS with a publicly signed certificate, and picking one turns certificate verification on. Someone else runs these servers: each sees the wallet's addresses and balance and your Umbrel's IP address, so install Electrs or Fulcrum to keep that at home.
- **On another Umbrel on your network.** Umbrel's Electrs app publishes port 50001 and Fulcrum port 50002 on that box, so one Electrum server can serve every Beignet install in the house. Enter the other Umbrel's LAN IP address (for example `192.168.1.20`), not `umbrel.local`: mDNS names do not resolve inside the app. Press **Test** to see what answers before saving.
- **Anywhere else.** Any Electrum server works, by IP or host name. For a TLS server you can have the wallet verify its certificate, and pin a self-signed one by its fingerprint; **Test** reports the fingerprint it saw. Test also says when the TLS box is the wrong way round for the server, the commonest mistake with these fields (port 50002 is often TLS but not always: Umbrel's Fulcrum is plaintext on it).
- **The chain check.** A server that is known to serve another chain than the wallet (a testnet server for a mainnet wallet, say) is refused when you save, with the reason and a **Save anyway** button if you mean it. A server that is down or does not say which chain it is on is accepted as before: the wallet waits for it and starts once it answers.

Inside the app, the presets reach their servers by Umbrel's internal addresses or container names, which Docker resolves on the shared app network. Those are not reachable from outside the Umbrel; from another machine use the LAN IP and published port.

## Features

Hover or tap the **?** beside a setting in the dashboard for what it does.

### Wallets

- **Many wallets at once**, each an independent node with its own on-chain wallet and Lightning identity. The wallet's name is its Lightning alias.
- **Create** a new wallet (12 or 24 words) or **import** a recovery phrase, on mainnet, testnet or regtest.
- **On-chain-only wallets**: a plain Bitcoin wallet with Lightning put away. Switch Lightning on or off later from Edit, on the same seed.
- **Lightning-first wallets**: one balance held in a single channel with a primary node (one of your wallets or an external beignet node). Deposits move into the channel by themselves, and invoices are payable before the channel exists. See [docs/LFBW.md](docs/LFBW.md).
- **Supervised daemons**: a wallet that crashes restarts with backoff, and one whose chain height stalls is restarted.

### Sending and receiving

- **Send** on-chain (address or BIP21, to another of your wallets, Max, fee presets with the exact fee quoted) or over Lightning (BOLT11 invoices, BOLT12 offers, keysend, LNURL and Lightning addresses), with a fee and route preview. An LNURL or Lightning address pasted in either box is recognized and paid over Lightning with nothing extra to do. See [docs/LNURL.md](docs/LNURL.md). A pubky is looked up and paid from what it publishes: by direct funding, on-chain or over Lightning. See [docs/PAYKIT.md](docs/PAYKIT.md).
- **Receive** with a BIP21 QR that can carry the Lightning invoice too, and invoices that flip to a paid receipt.
- **Receive offline**: an opt-in on the invoice form that prepares an invoice payable while the wallet is stopped, settled by a node that stays online and credited when the wallet is back. Manual voucher books sit under Advanced offline receive. See [docs/FFOR.md](docs/FFOR.md).
- **Offers**: create, share, pay and delete BOLT12 offers.
- **Activity**: on-chain and Lightning history, coins, and fee bumping (RBF or CPFP) for unconfirmed transactions.
- **Notifications** when money arrives, a payment settles or fails, or a channel opens or closes.

### Taproot Assets

- **Create** your own assets: a normal asset with a supply and decimals, or a collectible, with metadata and the choice of minting more later. The cost in sats is shown before you confirm.
- **Receive** by picking an asset you hold, or looking one up by its ID, and sharing the address as text or a QR. The row follows the payment from the chain to a verified proof by itself.
- **Send** by pasting an asset address: the asset, the amount, where the proof goes and the exact fee are shown first, and nothing is broadcast until you confirm. **Burn** an amount for good from the asset's page.
- **On mainnet, testnet and regtest**, for Lightning and on-chain only wallets, interoperable with Lightning Labs' `tapd` v0.8.9 or later.
- **Over Lightning**, on an engine that can carry asset channels: open a channel that holds an asset with another wallet of this app, make an invoice for an amount of the asset, pay an invoice with it, and close together or alone. Beignet 0.43.0 is the first that can. On an older engine this stays hidden.
- **Know the limits first**: a recovery phrase alone does not restore assets (the box backup does), there is no fee bumping for asset transactions yet, and none of it has had an independent security review. No backup brings an asset channel back, and a wallet with one has to come online regularly and keep some confirmed bitcoin on-chain for fees. See [docs/ASSETS.md](docs/ASSETS.md).

### Channels and peers

- **Open** a channel to any node or to one of your own wallets (zero-conf between your own), **splice** funds in or out where the peer supports it, **close** cooperatively or by force, and set each channel's routing fees.
- **Closed channels keep their story**: who closed it and why, the closing transaction, what is being swept and when a force close's balance becomes spendable, with a rebroadcast button for a close the network may not have.
- **Peers**: connect and disconnect peers, and copy this node's address to hand out (local network, clearnet or Tor).
- **Network mode**: the app runs its own Tor, and each wallet chooses Tor (every peer over Tor, only the Tor address announced), Clearnet (clearnet peers dialed directly, Tor peers over Tor, a public address you enter announced) or Hybrid (both addresses announced), plus a switch for whether it announces at all. The wallets' Lightning ports are published on the Umbrel (19101 and up), so peers on your home network dial them directly and, with a router forward, so can anyone.

The optional [Iroh phone link](docs/IROH.md) pairs Chicory without port forwarding. It is experimental and opt-in per wallet; the phone and relay can see your IP address, or only the relay with Relay only turned on beside the link. Relay only covers the Iroh link alone: [what it does not do](docs/IROH.md#relay-only) lists what else can show the address. Defaults also use n0 discovery; custom relay settings disable that discovery service.

### Serving other nodes

Every role is off until you switch it on for a wallet, except that a wallet picked as a lightning-first primary becomes a liquidity provider by itself. See [docs/SERVING.md](docs/SERVING.md).

- **Liquidity provider**: fund channels just in time for lightning-first wallets, with your own fees and caps.
- **Swaps** let this wallet provide reverse swaps (Lightning to on-chain) and submarine swaps (on-chain to Lightning). For a reverse swap, the provider can settle Lightning as soon as it verifies the claim in the mempool. If Electrum misses the notification, the next block scan can still find the claim. The funding confirmation requirement stays the same.
- **Guardian**: hold encrypted channel-state journals for other beignet nodes.
- **Offline receive**: settle, witness and issue invoices for wallets receiving while offline.

### Backups

- **Channel backup** per wallet: seed only, checkpoints via peer storage, or three guardians (async or strict quorum), with guardian rotation and restore. See [docs/CHANNEL-BACKUP.md](docs/CHANNEL-BACKUP.md).
- **One encrypted backup of the whole box** (every wallet's seed, API token, settings and roles), with a restore flow on a fresh install. It carries each wallet's Taproot Assets too, which a recovery phrase alone cannot bring back. Settings shows when it was last written and which wallets changed since. An asset exchange is never in it. See [docs/BACKUP.md](docs/BACKUP.md).
- **Recovery phrase** of any wallet, shown again on request from the wallet's Edit dialog, behind a warning, so a lost note of it can be written out again.

### Tools

- **Search or pay** (Cmd+K or Ctrl+K anywhere): jump to a wallet, a page or a setting, or paste an address, invoice or offer to open Send already filled in. Nothing is sent from the search box itself.
- A per-wallet **API explorer** (Swagger UI) over the full beignet JSON API, and a **Console** for calling it directly.
- **Logs** per wallet, filterable and downloadable, with the recent node errors.
- **Sign and verify** messages with the node key (lncli-compatible).
- **LNURL**: pay a link or a Lightning address, withdraw from a link, or log in to a site with a key the wallet keeps for that one site. See [docs/LNURL.md](docs/LNURL.md).
- **Paykit**: publish how to pay this wallet under a pubky derived from its seed, with one button, so another beignet wallet can pay it from the pubky alone (by direct funding, Lightning or on-chain); keep it up to date on its own; look up any pubky's payment details. See [docs/PAYKIT.md](docs/PAYKIT.md).
- Light and dark themes.

Controls for a feature stay hidden until the bundled engine has the routes behind it, so an older image never shows a button that cannot work.

### Pay a Chicory request over Iroh

In Chicory, create an online receive request and copy the full Bitcoin URI. Paste it into **Send on-chain** and leave **Pay as direct funding** checked. Keep Chicory open until the payment completes. A Lightning invoice on its own does not carry the `bgnq` extension. If Iroh funding is declined before signing, uncheck the box and send again only if you want an ordinary address payment.

When this wallet is Chicory's primary, the payment uses the phone's Iroh connection. Another payer can use a connection to the primary it already has. Neither case needs a Tor fallback. Private pairing links stay out of the request.

For a new connection, the payer needs a trusted primary. On mainnet, a wallet already using relay-only Iroh with `https://use1-1.relay.n0.iroh.link./` in its relay list recognizes Chicory's published primary. For a different primary, the operator can set `BEIGNET_DF_IROH_PEER` to its independently verified `pubkey@iroh:endpoint?relay=...` link before starting the manager. That setting applies to all wallets. With the listener off, the daemon uses an outbound relay-only endpoint and restricts dials to learned TCP addresses to the proxy. The relay sees the payer's IP. An existing listener retains its own privacy and relay settings. Pasting a request alone never opens a new Iroh connection.

## Architecture

```
Umbrel app_proxy, or umbrelOS 2's app gateway (SSO)
        |
        v
   manager (this app)                 one beignet daemon per wallet
   - serves the dashboard    ---->    127.0.0.1:3101  wallet A
   - management API                   127.0.0.1:3102  wallet B
   - reverse-proxies /wallets/:id/api 127.0.0.1:3103  wallet C
                                              |
                                +-------------+-------------+
                                v                           v
                     electrs (Umbrel) or           the app's Tor container
                     any Electrum server           (Tor peers, one onion)
```

A single **manager** service (Node) supervises one `beignet` daemon process per wallet, each with its own isolated `HOME`, data directory, mnemonic, internal port, and Electrum configuration. The manager reverse-proxies API calls to the right wallet daemon and injects that wallet's bearer token server-side, so tokens never reach the browser. All wallets share one onion address, each on its own port. Each wallet's Lightning listen port (9101 and up inside the container) is also published on the host at 19101 and up, thirty in all, the same window the onion maps, so a wallet in Clearnet or Hybrid mode can be dialed directly.

Repository layout:

- `umbrel-app-store.yml`: the community store manifest.
- `beignet-wallet/`: the Umbrel app (manifest, compose, Tor config, icon and gallery).
- `manager/`: the manager service (`server/`) and the dashboard UI source (`ui/`). `manager/server/assets-host/` is the Taproot Assets module each wallet's daemon loads, and `manager/server/exchange/` the asset exchange.
- `vendor/`: the two doberge tarballs the image installs beside the engine, with their checksums and the commit they were built from (`scripts/vendor-doberge.sh`).
- `docker/`: Dockerfile and entrypoint for the app image.
- `docs/`: feature documentation.
- `scripts/lfbw-regtest/`: end-to-end scenarios against real daemons on regtest.
- `scripts/swaps-regtest/` checks reverse swap settlement in a locally built app image.
- `scripts/assets-regtest/`: end-to-end Taproot Assets scenarios against real daemons, a regtest chain and `tapd`.
- `scripts/engine-prefix.sh`: installs an engine and the vendored packages side by side, the way the image does, for development and CI.
- `.github/workflows/`: `build-image.yml` (multi-arch image to GHCR), `tests.yml`, `check-release.yml` (see Releasing).

## Development

Run the manager against a local beignet daemon and a regtest Electrum server. The manager needs a Node release with the October 21, 2026 security fixes, as its `engines` range says: 22.23.4 or later on 22.x, 24.22.1 or later on 24.x, or 26.12.1 and later. The app image and CI run 24.22.1.

```sh
# 1. Build beignet locally
cd /path/to/beignet && yarn install && yarn build

# 2. Start a regtest chain. This repo ships no stack of its own; use
#    bitcoin-regtest-dashboard, which bundles bitcoind and an electrs on
#    :60401 and adds an HTTP API for mining, funding and reorgs.
#    https://github.com/coreyphillips/bitcoin-regtest-dashboard
cd /path/to/bitcoin-regtest-dashboard && docker compose up -d
curl -s http://localhost:3000/api/health

# 3. Run the manager. BEIGNET_TRUST_ALL is needed outside Umbrel: without
#    app_proxy in front, the manager's API is otherwise restricted to it
#    and to loopback.
cd /path/to/beignet-umbrel/manager && npm install
DATA_DIR=/tmp/beignet-mgr \
DEFAULT_ELECTRUM_HOST=127.0.0.1 \
DEFAULT_ELECTRUM_PORT=60401 \
DEFAULT_NETWORK=regtest \
BEIGNET_TRUST_ALL=1 \
BEIGNET_BIN=/path/to/beignet/dist/cli/cli.js \
npm start
# open http://localhost:3000
```

The manager serves the dashboard build in `manager/public`, so run
`cd manager/ui && npm run build` first if the UI source changed, or
`npm run dev` there for a Vite server on :5199 that proxies to the manager.

**Demo mode.** With `npm run dev` running, open `http://localhost:5199/?demo`
to drive the whole dashboard against an in-memory mock, with no manager or
daemon at all.

**Tests.** `npm test` in `manager/` runs the server tests, and `npm test` in
`manager/ui/` runs the dashboard's unit and render tests (no browser needed).

For the lightning-first scenarios against real daemons, see
[scripts/lfbw-regtest/README.md](scripts/lfbw-regtest/README.md).

### Verify reverse swap settlement

From the repository root, build the app with the engine selected for release and run the isolated test. Keep `vendor/beignet-local.tgz` absent to use the published version.

```sh
docker pull btcpayserver/bitcoin:31.0
docker pull getumbrel/electrs:v0.10.10
engine=$(sed -nE 's/^  BEIGNET_VERSION: "([^"]+)".*/\1/p' .github/workflows/build-image.yml)
docker build -f docker/Dockerfile --build-arg BEIGNET_VERSION="$engine" -t beignet-app:swap-test .
scripts/swaps-regtest/run.sh beignet-app:swap-test
docker pull lightninglabs/lnd:v0.20.0-beta
scripts/swaps-regtest/run.sh beignet-app:swap-test lnd
```

Each run creates a temporary internal Docker network with a new Bitcoin Core chain, Electrs and the app. It publishes no ports. The manager starts a wallet with reverse swaps enabled. The first run uses a Beignet client for both the swap and the Lightning payment. The second uses a separate LND wallet to pay the hold invoice over a funded channel while the client handles the Bitcoin claim.

The test stops mining until the provider reports a verified claim with zero confirmations and the payer reports completion. It checks that the claim is still in the mempool, then mines one block to confirm the 19,534 sat payout. The script removes its containers and network on exit.

## Build the image

```sh
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --build-arg BEIGNET_VERSION=<published-npm-version> \
  -f docker/Dockerfile -t ghcr.io/coreyphillips/beignet-app:<tag> .
```

CI builds and pushes multi-arch images to GHCR on any `v*` tag. The engine version it bundles is pinned as `BEIGNET_VERSION` in `.github/workflows/build-image.yml`.

The image also installs the two doberge tarballs in `vendor/` beside the engine, after checking them against `vendor/SHA256SUMS`, and fails the build if that leaves two copies of the engine, of doberge or of a package whose objects they hand each other, or an engine outside the range the adapter was built for. Bumping `BEIGNET_VERSION` past that range therefore needs a doberge build for the new engine first: `scripts/vendor-doberge.sh <doberge checkout> <commit>` rebuilds both tarballs from one commit and rewrites the checksums and `vendor/doberge.lock.json`. See [docs/ASSETS.md](docs/ASSETS.md#for-operators-and-developers).

## Releasing

umbrelOS installs this app straight from `main`, so the moment a commit lands there, every Umbrel that syncs the store tries to pull the image named in `docker-compose.yml`. Name an image that does not exist yet and the pull fails, the manager container is never created, and app_proxy waits forever on a backend that will never appear: the app hangs on **"Starting"** with nothing to explain why. The image is built from the tag, so it cannot exist until after the tag is pushed.

Release in three steps, so `main` never advertises an image that is not there:

1. **Merge the code.** Leave `version` in `umbrel-app.yml` and the image in `docker-compose.yml` alone. Nothing about what Umbrel installs has changed yet.
2. **Tag it** (`git tag v0.7.0 && git push origin v0.7.0`) and let the build publish the image.
3. **Bump, in one commit:** `version` and `releaseNotes` in `umbrel-app.yml`, and the image tag *and digest* in `docker-compose.yml`. Take the digest from the published image:

   ```sh
   docker buildx imagetools inspect ghcr.io/coreyphillips/beignet-app:0.7.0 | grep Digest
   ```

That last commit is the only one that changes what Umbrel is told to install, and by then the image is real.

The `check-release` workflow enforces this: it requires every image in the compose file to be pinned to a digest, requires the app image's tag to match the app version, requires that digest to actually resolve in the registry, and requires the release notes to name the bundled beignet version. A digest cannot be known before the build, so a digest that resolves is proof the image exists. It blocks the merge, rather than reporting the breakage after users have already hit it.

## Security notes

- Each wallet's seed is stored on your Umbrel under the app data directory (`wallets/<id>/secrets/mnemonic`, mode 600). This is a single-tenant home-server model, the same as other Umbrel wallet apps. Back up your seed phrase: it is shown at creation, and again on request with **Show recovery phrase** in the wallet's **Edit** dialog. That route answers only what fronts the app with Umbrel's sign-in and loopback, like the backup routes, and each read is noted in the wallet's log. An [asset exchange](docs/ASSETS.md#an-asset-exchange) keeps its words in the same way, in `asset-exchange/<id>/secrets/mnemonic`.
- The backup archive holds the seed of every wallet in the list, and nothing of an asset exchange. It is encrypted with your passphrase and nothing else, so a weak passphrase is the security of every wallet in it, and a lost one cannot be recovered.
- The manager's API is restricted to what enforces Umbrel's single sign-on and to loopback, so other apps on your Umbrel's shared network cannot reach the wallet control plane directly. On legacy Umbrel and umbrelOS 1.x that is the app's `app_proxy` container. umbrelOS 2 has no such container: its app gateway runs in umbreld on the host, so the manager trusts the Docker bridge host, found from its container's default route. The host is trusted on the older versions too, where it is Umbrel itself. Apps that share the host's network (`network_mode: host`) connect from that same address, so they are not kept out. Until the manager knows which of the two fronts it, the rest of the API allows every source, but the backup and recovery phrase routes never do: they answer loopback and the host only. It knows once `app_proxy` resolves, or once Docker DNS answers for the manager's own container but not for `app_proxy`. If you run the manager outside Umbrel, or your setup resolves `app_proxy` differently, set `BEIGNET_TRUST_ALL=1` to disable the restriction (or `APP_PROXY_HOST` to point at the right host).
- The manager makes web requests of its own only for LNURL, Paykit and the price of bitcoin. LNURL requests go out only when you paste a link. A wallet in Tor mode sends them through Umbrel's Tor (and refuses rather than going direct if Tor is down), and an onion address always goes over Tor. Requests are https only, never reach addresses on your own network, and the invoice a service hands back is checked against what you were shown before anything is paid. See [docs/LNURL.md](docs/LNURL.md).
- Paykit talks to Pubky homeservers when you look up a pubky or publish, every fifteen minutes for a wallet whose published details are kept up to date, and right after a direct funding lands on such a wallet. It follows the wallet's network mode the same way. What a wallet publishes is public. The phrase behind a wallet's pubky is shown only on request, from the same loopback and host only route as the recovery phrase. See [docs/PAYKIT.md](docs/PAYKIT.md).
- **Test price sources**, in Settings, asks Kraken, Coinbase and Bitfinex once what a bitcoin costs, when you press it. An [asset exchange](docs/ASSETS.md#what-it-offers) asks them every 30 seconds while it has an offer, and nothing else in the app ever does. The question always goes through the app's Tor, whatever network mode your wallets use, to each exchange over a circuit of its own. If Tor is down, nobody is asked. It carries no key, no cookie and nothing about you, your wallets or this app: an exchange sees a question from a Tor exit. No wallet takes part in it.
- The wallet daemons' HTTP APIs bind only to `127.0.0.1` inside the container and are never exposed to your network. Their Lightning listen ports are published on the host (19101 to 19130) so peers can dial them; that transport is authenticated and encrypted end to end (BOLT 8), and a port answers nothing to anyone without the node's public key. Behind a home router nothing reaches them from the internet unless you forward a port; an Umbrel with a public IPv6 address is reachable on them directly, as it is on the LND app's port.

## License

MIT
